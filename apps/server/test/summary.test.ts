import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { healthDetailsSchema, summariesResponseSchema, wsMessageSchema, type Ball } from '@krikbuzz/shared';
import { LlmClient, LlmUnavailableError, type LlmRequest } from '../src/llm/client';
import { loadMatch, readBalls, writeNextBall, type MatchInfo } from '../src/sim/ballStore';
import { createEventBus, type RoomMessage } from '../src/sim/eventBus';
import { buildRosters } from '../src/sim/teams';
import { buildHighlights, validateHighlight, type Highlight } from '../src/summary/highlights';
import { readSummaries, SummaryService } from '../src/summary/service';
import { startFakeLlm, type Behaviour, type FakeLlm, type Seen } from './fakeLlm';
import { startApp } from './helpers';
import { newPool, quietLog, settle, until } from './hubHelpers';
import { makeMatch } from './predHelpers';

const rosters = buildRosters('Harbour Hawks', 'Ridge Rovers');
const PLAYERS = [...rosters[1].batters, ...rosters[2].batters, 'Harbour Hawks', 'Ridge Rovers'];
const make = (o: { out?: string | null; overWickets?: number } = {}) => buildHighlights(
  { innings: 1, batter: 'Kabir Rao', runs: 92, balls: 53, fours: 8, sixes: 4, out: o.out ?? null },
  { innings: 1, bowler: 'Theo Marlow', balls: 24, runs: 31, wickets: 3 },
  { innings: 1, over: 13, runs: 19, wickets: o.overWickets ?? 0, bowler: 'Finn Garrity', legal: 6 },
) as [Highlight, Highlight, Highlight];
const [bat, bowl, over] = make();
const batOut = make({ out: 'caught' })[0];
const overW = make({ overWickets: 1 })[2];

describe('highlight sentences and the check on rewordings', () => {
  it('writes the three sentences from the facts', () => {
    expect([bat, bowl, over, batOut, overW].map((h) => h.text)).toEqual([
      'Kabir Rao made 92 runs off 53 balls, not out, the highest score of the innings.',
      'Theo Marlow took 3 wickets for 31 runs in 4 overs, the best bowling of the innings.',
      'Over 14, bowled by Finn Garrity, went for 19 runs, the most runs in an over.',
      'Kabir Rao made 92 runs off 53 balls, the highest score of the innings.',
      'Over 14, bowled by Finn Garrity, went for 19 runs with 1 wicket, the most runs in an over.',
    ]);
  });
  it('its own sentences pass its own check', () => {
    for (const h of [bat, bowl, over, batOut, overW]) expect(validateHighlight(h.text, h, PLAYERS)).toEqual({ ok: true, text: h.text });
  });
  it.each<[string, Highlight, string]>([
    ['batting', bat, 'Kabir Rao lit up the innings with a brilliant 92 runs from 53 balls.'],
    ['batting, not out', bat, 'An unbeaten Kabir Rao powered his way to 92 runs in just 53 balls!'],
    ['bowling', bowl, 'Theo Marlow was superb, claiming 3 wickets for 31 runs across 4 overs.'],
    ['bowling with the surname', bowl, 'Marlow led the attack with 3 wickets while conceding 31 runs in 4 overs.'],
    ['the over', over, 'Finn Garrity suffered in over 14, leaking a painful 19 runs.'],
    ['the over with a wicket', overW, 'Over 14 brought drama as Finn Garrity gave up 19 runs but claimed 1 wicket.'],
  ])('accepts a rewording: %s', (_n, h, line) => expect(validateHighlight(line, h, PLAYERS)).toEqual({ ok: true, text: line }));

  it.each<[string, Highlight, string, string]>([
    ['the two numbers swapped', bat, 'Kabir Rao made 53 runs off 92 balls.', 'number'],
    ['a number left out', bat, 'Kabir Rao made 92 runs in style.', 'number'],
    ['a changed number', bowl, 'Theo Marlow took 4 wickets for 31 runs in 4 overs.', 'number'],
    ['a bowler\'s numbers swapped', bowl, 'Theo Marlow took 4 wickets for 31 runs in 3 overs.', 'number'],
    ['an extra number', bat, 'Kabir Rao made 92 runs off 53 balls with 8 fours.', 'number'],
    ['a longer number ending the same', bat, 'Kabir Rao made 192 runs off 53 balls.', 'number'],
    ['an extra number word', bat, 'Kabir Rao made 92 runs off 53 balls and fell eight short of glory.', 'number'],
    ['an ordinal', bat, 'Kabir Rao made 92 runs off 53 balls in the first innings.', 'number'],
    ['somebody else', bat, 'Rohan Iyer made 92 runs off 53 balls.', 'name'],
    ['a second player', bat, 'Kabir Rao made 92 runs off 53 balls with Rohan Iyer watching.', 'name'],
    ['a team', bat, 'Kabir Rao made 92 runs off 53 balls for the Rovers.', 'name'],
    ['nobody', bat, 'A superb 92 runs off 53 balls.', 'name'],
    ['the batter told as a bowler', bat, 'Kabir Rao conceded 92 runs off 53 balls.', 'invented'],
    ['the bowler told as a batter', over, 'Finn Garrity smashed 19 runs in over 14.', 'invented'],
    ['"not out" for a batter who was out', batOut, 'Kabir Rao finished not out with 92 runs off 53 balls.', 'invented'],
    ['"unbeaten" for a batter who was out', batOut, 'An unbeaten Kabir Rao made 92 runs off 53 balls.', 'invented'],
    ['out for a batter who was not', bat, 'Kabir Rao was out after 92 runs off 53 balls.', 'wicket'],
    ['a way of getting out', batOut, 'Kabir Rao was caught after 92 runs off 53 balls.', 'invented'],
    ['a wicket in an over without one', over, 'Finn Garrity gave 19 runs in over 14 but took a wicket.', 'invented'],
    ['the opposite of an expensive over', over, 'A tight over 14 from Finn Garrity went for 19 runs.', 'invented'],
    ['a win', bat, 'Kabir Rao won it with 92 runs off 53 balls.', 'invented'],
    ['a milestone', bat, 'Kabir Rao missed a century with 92 runs off 53 balls.', 'number'],
    ['a shot', bat, 'Kabir Rao drives his way to 92 runs off 53 balls.', 'invented'],
    ['markup', bat, '**Kabir Rao** made 92 runs off 53 balls.', 'shape'],
    ['empty', bat, ' ', 'shape'],
  ])('refuses %s', (_n, h, line, reason) => expect(validateHighlight(line, h, PLAYERS)).toEqual({ ok: false, reason }));
});

let pool: pg.Pool;
const fakes: FakeLlm[] = [];
const services: SummaryService[] = [];
let app: FastifyInstance | undefined;
beforeAll(() => { pool = newPool(4); });
afterEach(async () => {
  await app?.close();
  app = undefined;
  await Promise.all(services.splice(0).map((s) => s.stop()));
  await Promise.all(fakes.splice(0).map((f) => f.close()));
});
afterAll(() => pool.end());

const sentences = (s: Seen) => JSON.parse(s.body.messages![1]!.content) as { id: number; sentence: string }[];
const reply = (s: Seen, word: (t: string, id: number) => string): Behaviour => ({ kind: 'ok', text: JSON.stringify({ lines: sentences(s).map((x) => ({ id: x.id, text: word(x.sentence, x.id) })) }) });

async function setup(script?: (n: number, s: Seen) => Behaviour, o: { watched?: boolean; db?: pg.Pool; now?: () => number; info?: MatchInfo; llm?: LlmClient } = {}) {
  const fake = script ? await startFakeLlm(script) : undefined;
  if (fake) fakes.push(fake);
  const llm = o.llm ?? new LlmClient(fake ? [{ name: 'fake', baseUrl: fake.url, apiKey: 'k', model: 'm', budget: { commentary: 0, ask: 0, moderation: 0, summary: 50 } }] : [], { dailyBudget: 1000, providerTimeoutMs: 5000 });
  const bus = createEventBus();
  const svc = new SummaryService({ db: o.db ?? pool, bus, llm, log: quietLog, watched: () => o.watched ?? true, now: o.now });
  services.push(svc);
  let info = o.info ?? (await makeMatch(pool, 'su'));
  const messages: RoomMessage[] = [];
  bus.onMessage(info.id, (m) => messages.push(m));
  const bowl = async (): Promise<Ball> => {
    const r = await writeNextBall(pool, info, Date.now());
    if (r === 'conflict') throw new Error('conflict');
    info = r.next;
    svc.onBall(r.ball, r.next);
    return r.ball;
  };
  const finishInnings = async () => {
    const at = () => `${info.state?.st.round ?? 1}/${info.state?.st.innings ?? 1}`;
    for (const from = at(); at() === from;) await bowl();
  };
  return { fake, svc, bus, messages, bowl, finishInnings, id: info.id, state: () => info };
}

// The three facts counted from the ball list, without the SQL.
function byHand(balls: Ball[]) {
  const group = (key: (b: Ball) => string | number) => {
    const out = new Map<string | number, Ball[]>();
    for (const b of balls) out.set(key(b), [...(out.get(key(b)) ?? []), b]);
    return [...out];
  };
  const sum = (l: Ball[], f: (b: Ball) => number) => l.reduce((a, b) => a + f(b), 0);
  const bats = group((b) => b.batter).map(([name, l]) => ({ name, runs: sum(l, (b) => b.runsBat), balls: l.filter((b) => b.extra.type !== 'wide').length }));
  const bowls = group((b) => b.bowler).map(([name, l]) => ({
    name, wickets: l.filter((b) => b.wicket && b.wicket.kind !== 'run_out').length,
    runs: sum(l, (b) => b.runsBat + (b.extra.type === 'wide' || b.extra.type === 'no_ball' ? b.extra.runs : 0)),
  }));
  const overs = group((b) => b.over).map(([o, l]) => ({ over: Number(o) + 1, runs: sum(l, (b) => b.totalRuns), bowler: l[0]!.bowler }));
  return {
    bat: bats.sort((x, y) => y.runs - x.runs || x.balls - y.balls)[0]!,
    bowl: bowls.sort((x, y) => y.wickets - x.wickets || x.runs - y.runs)[0]!,
    over: overs.sort((x, y) => y.runs - x.runs || x.over - y.over)[0]!,
  };
}

describe('SummaryService', () => {
  it('stores and announces each innings once, with facts that match a separate count', async () => {
    const t = await setup();
    for (let i = 1; i <= 5; i++) {
      await t.finishInnings();
      await until(() => t.messages.length === i);
    }
    for (let i = 0; i < 5; i++) await t.bowl();
    await settle(50);
    expect(t.messages.map((m) => [m.type, m.round, m.innings])).toEqual([1, 2, 3, 4, 5].map((i) => ['innings_summary', Math.ceil(i / 2), i % 2 ? 1 : 2]));
    const { balls } = await readBalls(pool, t.id, 0, 5000);
    for (const m of t.messages) {
      expect(() => wsMessageSchema.parse(m)).not.toThrow();
      const h = byHand(balls.filter((b) => b.round === m.round && b.innings === m.innings));
      const [a, b, c] = m.highlights as [string, string, string];
      expect(a).toContain(`${h.bat.name} made ${h.bat.runs} runs off ${h.bat.balls} ball`);
      expect(b).toMatch(new RegExp(`^\\S+ \\S+ took ${h.bowl.wickets} wickets? for ${h.bowl.runs} runs? in `));
      expect(c).toContain(`Over ${h.over.over}, bowled by ${h.over.bowler}, went for ${h.over.runs} run`);
    }
    const stored = await readSummaries(pool, t.id);
    expect(stored.map((s) => [s.round, s.innings, s.source])).toEqual([[3, 1, 'template'], [2, 2, 'template'], [2, 1, 'template'], [1, 2, 'template'], [1, 1, 'template']]);
    expect(stored.map((s) => s.highlights).reverse()).toEqual(t.messages.map((m) => m.highlights));
  }, 60_000);

  it('gives every provider in the chain time to answer: nobody waits for a summary', async () => {
    const asked: LlmRequest[] = [];
    const llm = new LlmClient([{ name: 'fake', baseUrl: 'http://127.0.0.1:1', apiKey: 'k', model: 'm' }], { dailyBudget: 10, providerTimeoutMs: 1000 });
    llm.complete = async (req) => { asked.push(req); throw new LlmUnavailableError('failed'); };
    const t = await setup(undefined, { llm });
    await t.finishInnings();
    await until(() => t.messages.length === 1);
    expect(asked[0]!.providerTimeoutMs).toBeGreaterThanOrEqual(10_000);
    expect(asked[0]!.deadlineMs).toBeGreaterThanOrEqual(3 * asked[0]!.providerTimeoutMs!);
    expect((await readSummaries(pool, t.id))[0]!.source).toBe('template');
  });

  it('uses a good rewording and keeps the own sentence where the model changes a fact', async () => {
    const t = await setup((_n, s) => reply(s, (text, id) => (id === 2 ? text.replace(/took \d+/, 'took 9') : text.replace(/, the .*$/, ', what a moment!'))));
    await t.finishInnings();
    await until(() => t.messages.length === 1);
    const [a, b, c] = t.messages[0]!.highlights as [string, string, string];
    expect(a).toMatch(/what a moment!$/);
    expect(b).toMatch(/the best bowling of the innings\.$/);
    expect(c).toMatch(/what a moment!$/);
    expect((await readSummaries(pool, t.id))[0]!.source).toBe('ai');
    expect(t.fake!.seen).toHaveLength(1);
    expect(t.svc.stats()).toEqual({ stored: 1, reworded: 2, rejected: 1 });
  });

  it.each<[string, (n: number, s: Seen) => Behaviour]>([
    ['the provider fails', () => ({ kind: 'status', code: 500 })],
    ['the reply is not JSON', () => ({ kind: 'ok', text: 'Sure, here they are.' })],
  ])('falls back to its own sentences when %s', async (_n, script) => {
    const t = await setup(script);
    await t.finishInnings();
    await until(() => t.messages.length === 1);
    expect((await readSummaries(pool, t.id))[0]).toMatchObject({ source: 'template', highlights: t.messages[0]!.highlights });
  });

  it('asks no model while nobody watches, and still stores the summary', async () => {
    const t = await setup((_n, s) => reply(s, (x) => x), { watched: false });
    await t.finishInnings();
    await until(() => t.messages.length === 1);
    expect(t.fake!.seen).toHaveLength(0);
  });

  it('a slow model does not hold up the balls, and stopping does not wait for it', async () => {
    const t = await setup((_n, s) => ({ ...reply(s, (x) => x), afterMs: 4000 }) as Behaviour);
    await t.finishInnings();
    const before = Date.now();
    for (let i = 0; i < 3; i++) await t.bowl();
    await until(() => t.fake!.seen.length === 1);
    await t.svc.stop();
    expect(Date.now() - before).toBeLessThan(3000);
    expect(t.messages).toHaveLength(0);
    // the next start finds the innings without a summary and writes it on its first ball
    const again = await setup(undefined, { info: (await loadMatch(pool, t.id))! });
    await again.bowl();
    await until(() => again.messages.length === 1);
    expect(again.messages[0]).toMatchObject({ round: 1, innings: 1 });
    // ... and one more start does not write or announce it again
    const third = await setup(undefined, { info: (await loadMatch(pool, t.id))! });
    await third.bowl();
    await settle(100);
    expect(third.messages).toHaveLength(0);
    expect(await readSummaries(pool, t.id)).toHaveLength(1);
  });

  it('two processes finishing the same innings store and announce it once', async () => {
    const t = await setup();
    const other = new SummaryService({ db: pool, bus: t.bus, llm: new LlmClient([], { dailyBudget: 1, providerTimeoutMs: 1 }), log: quietLog, watched: () => true });
    services.push(other);
    await t.finishInnings();
    other.onBall({ matchId: t.id } as Ball, t.state());
    await until(() => t.messages.length >= 1);
    await settle(100);
    expect(t.messages).toHaveLength(1);
    expect(await readSummaries(pool, t.id)).toHaveLength(1);
  });

  it('tries again after a database error, but not on every ball', async () => {
    let clock = 1_000_000;
    let broken = 0;
    const db = { query: (...a: Parameters<pg.Pool['query']>) => (broken++ === 0 ? Promise.reject(new Error('blip')) : pool.query(...a)) } as unknown as pg.Pool;
    const t = await setup(undefined, { db, now: () => clock });
    await t.finishInnings();
    await settle(50);
    await t.bowl();
    await settle(50);
    expect(broken).toBe(1);
    clock += 30_000;
    await t.bowl();
    await until(() => t.messages.length === 1);
  });

  it('writes nothing when part of the innings is no longer stored', async () => {
    const t = await setup(undefined, { });
    await t.bowl();
    await pool.query('DELETE FROM balls WHERE match_id = $1 AND seq = 1', [t.id]);
    await t.finishInnings();
    await settle(100);
    expect(await readSummaries(pool, t.id)).toEqual([]);
  });
});

it('GET /summaries: public, newest first, 404 for an unknown match; health counts', async () => {
  const s = await startApp({});
  app = s.app;
  const t = await setup();
  const get = (id: string) => app!.inject({ method: 'GET', url: `/api/matches/${id}/summaries` });
  expect((await get(t.id)).json()).toEqual({ summaries: [] });
  await t.finishInnings();
  await until(() => t.messages.length === 1);
  await t.finishInnings();
  await until(() => t.messages.length === 2);
  const res = await get(t.id);
  expect(res.statusCode).toBe(200);
  expect(summariesResponseSchema.parse(res.json()).summaries.map((x) => x.innings)).toEqual([2, 1]);
  const missing = await get('nope');
  expect([missing.statusCode, missing.json().code]).toEqual([404, 'MATCH_NOT_FOUND']);
  const health = healthDetailsSchema.parse((await app.inject({ method: 'GET', url: '/api/health/details' })).json());
  expect(health.summaries).toEqual({ stored: 0, reworded: 0, rejected: 0 });
});
