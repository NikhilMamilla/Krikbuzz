import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { healthDetailsSchema, type Ball } from '@krikbuzz/shared';
import { CommentaryService } from '../src/commentary/service';
import { LlmClient } from '../src/llm/client';
import { loadMatch, readBalls, writeNextBall, type MatchInfo } from '../src/sim/ballStore';
import { createEventBus, type RoomMessage } from '../src/sim/eventBus';
import { startFakeLlm, type Behaviour, type FakeLlm, type Seen } from './fakeLlm';
import { startApp } from './helpers';
import { FakeConn, makeHub, newPool, quietLog, seedBalls, settle, until } from './hubHelpers';
import { makeMatch } from './predHelpers';

interface Asked { id: number; bowler: string; batter: string; event: string }
const asked = (s: Seen) => JSON.parse(s.body.messages![1]!.content) as Asked[];
const event = (e: string) => e.replace('WICKET, ', 'WICKET! ').replace(/no run/, 'no run');
const goodLine = (a: Asked) => `${event(a.event)}, ${a.bowler} bowling to ${a.batter}.`;
const reply = (s: Seen, line: (a: Asked) => string = goodLine) => JSON.stringify({ lines: asked(s).map((a) => ({ id: a.id, text: line(a) })) });

let pool: pg.Pool;
const fakes: FakeLlm[] = [];
const services: CommentaryService[] = [];
let app: FastifyInstance | undefined;
beforeAll(() => { pool = newPool(4); });
afterEach(async () => {
  await app?.close();
  app = undefined;
  await Promise.all(services.splice(0).map((s) => s.stop()));
  await Promise.all(fakes.splice(0).map((f) => f.close()));
});
afterAll(() => pool.end());

async function setup(script: (n: number, s: Seen) => Behaviour, o: { batch?: number; viewers?: () => number; budget?: number; now?: () => number } = {}) {
  const fake = await startFakeLlm(script);
  fakes.push(fake);
  const bus = createEventBus();
  const llm = new LlmClient([{ name: 'fake', baseUrl: fake.url, apiKey: 'k', model: 'm', budget: { commentary: o.budget ?? 100, ask: 5, moderation: 5, summary: 5 } }], { dailyBudget: 1000, providerTimeoutMs: 5000 });
  const svc = new CommentaryService({ db: pool, bus, llm, log: quietLog, tickMs: 2500, batch: o.batch ?? 8, viewers: o.viewers ?? (() => 1), now: o.now });
  services.push(svc);
  let info: MatchInfo = await makeMatch(pool, 'cs');
  const messages: RoomMessage[] = [];
  bus.onMessage(info.id, (m) => messages.push(m));
  const bowl = async (n = 1): Promise<Ball[]> => {
    const out: Ball[] = [];
    for (let i = 0; i < n; i++) {
      const r = await writeNextBall(pool, info, Date.now(), (id, seq, b) => svc.lineFor(id, seq, b));
      if (r === 'conflict') throw new Error('conflict');
      info = r.next;
      out.push(r.ball);
      bus.publish(info.id, r.ball);
      svc.onBall(r.ball, r.next);
    }
    return out;
  };
  return { fake, svc, llm, bus, messages, bowl, id: info.id, state: () => info };
}
const ok = (s: Seen, line?: (a: Asked) => string): Behaviour => ({ kind: 'ok', text: reply(s, line) });

describe('CommentaryService', () => {
  it('asks once for a batch and attaches the lines to the balls when they are written', async () => {
    const t = await setup((_n, s) => ok(s));
    await t.bowl();
    await until(() => t.messages.length > 0); // the first ball was upgraded late
    expect(t.fake.seen).toHaveLength(1);
    expect(asked(t.fake.seen[0]!)).toHaveLength(8);
    const balls = await t.bowl(3);
    expect(balls.map((b) => b.commentary?.source)).toEqual(['ai', 'ai', 'ai']);
    const stored = (await readBalls(pool, t.id, 0)).balls;
    expect(stored.map((b) => b.commentary)).toEqual([{ text: t.messages[0]!.text, source: 'ai' }, ...balls.map((b) => b.commentary)]);
    for (const b of stored) expect(b.commentary!.text).toContain(b.batter);
  });

  it('keeps going: refills before the lines run out, one call at a time', async () => {
    const t = await setup((_n, s) => ok(s));
    await t.bowl();
    await until(() => t.messages.length > 0);
    const sources: string[] = [];
    for (let i = 0; i < 24; i++) {
      sources.push((await t.bowl())[0]!.commentary!.source);
      await settle(15); // the fake answers at once; a real tick is 2500 ms
    }
    expect(sources.every((s) => s === 'ai')).toBe(true);
    expect(t.fake.seen.length).toBeGreaterThanOrEqual(3);
    expect(t.fake.seen.length).toBeLessThanOrEqual(5); // 8 balls per call
  });

  it('a line that arrives late updates the stored ball and sends one commentary message without a seq', async () => {
    const t = await setup((_n, s) => ({ kind: 'ok', text: reply(s), afterMs: 400 }));
    const balls = await t.bowl(3); // all three written while the call is out
    expect(balls.every((b) => b.commentary?.source === 'template')).toBe(true);
    await until(() => t.messages.length === 3);
    expect(t.messages.map((m) => m.ballSeq)).toEqual([1, 2, 3]);
    for (const m of t.messages) expect(m).toMatchObject({ type: 'commentary', source: 'ai' });
    expect(t.messages.every((m) => !('seq' in m))).toBe(true);
    const stored = (await readBalls(pool, t.id, 0)).balls;
    expect(stored.map((b) => b.commentary!.text)).toEqual(t.messages.map((m) => m.text));
    // nothing but the commentary changed
    expect(stored.map((b) => ({ ...b, commentary: null, ts: '' }))).toEqual(balls.map((b) => ({ ...b, commentary: null, ts: '' })));
  });

  it('one bad line falls back to its template and does not fail the batch', async () => {
    const t = await setup((_n, s) => ok(s, (a) => (a.id === 3 ? `Virat Kohli makes 99 off ${a.bowler}.` : goodLine(a))));
    await t.bowl();
    await until(() => t.messages.length > 0);
    const balls = await t.bowl(3); // ids 2, 3, 4
    expect(balls.map((b) => b.commentary!.source)).toEqual(['ai', 'template', 'ai']);
    expect(balls[1]!.commentary!.text).toMatch(/after \d+\.\d overs\.$/);
    expect(t.svc.stats()).toMatchObject({ attached: 2, upgraded: 1, rejected: { name: 1 }, providers: { fake: { calls: 1, accepted: 7, rejected: 1 } } });
  });

  it('never uses a line on a ball whose facts differ from the ones it was written from', async () => {
    const t = await setup((_n, s) => ok(s));
    await t.bowl();
    await until(() => t.messages.length > 0);
    // Same seq, but the match has moved to another state (a restored database, another innings).
    const cur = t.state();
    const moved: MatchInfo = { ...cur, state: { ...cur.state!, st: { ...cur.state!.st, innings: 2, runs: 77, legalBalls: 30 } } };
    const r = await writeNextBall(pool, moved, Date.now(), (id, seq, b) => t.svc.lineFor(id, seq, b));
    expect(r).not.toBe('conflict');
    expect((r as { ball: Ball }).ball.commentary!.source).toBe('template');
  });

  it('does not call the model when nobody watches, and starts when a viewer arrives, newest balls first', async () => {
    let viewers = 0;
    const t = await setup((_n, s) => ok(s), { batch: 12, viewers: () => viewers });
    await t.bowl(10);
    await settle();
    expect(t.fake.seen).toHaveLength(0);
    viewers = 1;
    t.svc.onViewer(t.id, false);
    await until(() => t.messages.length === 6); // half the batch goes to the newest balls
    expect(t.messages.map((m) => m.ballSeq)).toEqual([5, 6, 7, 8, 9, 10]);
    expect((await t.bowl())[0]!.commentary!.source).toBe('ai'); // and the other half to the next ones
    expect(t.fake.seen).toHaveLength(1);
  });

  it('an HTTP read of balls counts as watching for a few minutes', async () => {
    let now = 1_000_000;
    const t = await setup((_n, s) => ok(s), { viewers: () => 0, now: () => now });
    await t.bowl();
    t.svc.onViewer(t.id, true);
    await until(() => t.messages.length > 0);
    now += 181_000;
    await t.bowl(8); // uses up the lines in hand; no new call
    await settle();
    expect(t.fake.seen).toHaveLength(1);
  });

  it('a failing or talkative model costs nothing but the lines, and is not asked on every ball', async () => {
    let now = 1_000_000;
    const t = await setup(() => ({ kind: 'ok', text: 'Sure! Here is some great commentary.' }), { now: () => now });
    for (let i = 0; i < 6; i++) { expect((await t.bowl())[0]!.commentary!.source).toBe('template'); await settle(20); }
    expect(t.fake.seen).toHaveLength(1);
    now += 10_001;
    await t.bowl();
    await until(() => t.fake.seen.length === 2);
    expect(t.messages).toHaveLength(0);
  });

  it('a hanging model never delays a ball', async () => {
    const t = await setup(() => ({ kind: 'hang' }));
    const times: number[] = [];
    for (let i = 0; i < 20; i++) { const t0 = performance.now(); await t.bowl(); times.push(performance.now() - t0); }
    expect(Math.max(...times)).toBeLessThan(1000);
    expect(t.fake.seen).toHaveLength(1);
  });

  it('commentary with no budget left stops, while moderation and Ask still get through', async () => {
    const t = await setup((n, s) => (s.body.messages!.length === 2 ? ok(s) : { kind: 'ok', text: 'pong' }), { budget: 1 });
    await t.bowl();
    await until(() => t.messages.length > 0);
    await t.bowl(12);
    await settle();
    expect(t.fake.seen).toHaveLength(1);
    for (const feature of ['moderation', 'ask'] as const) {
      expect((await t.llm.complete({ feature, messages: [{ role: 'user', content: 'ping' }] })).text).toBe('pong');
    }
    expect(t.llm.stats().features.commentary).toMatchObject({ usedToday: 1, budget: 1 });
  });

  it('two instances upgrading the same balls send the change once', async () => {
    const t = await setup((_n, s) => ({ kind: 'ok', text: reply(s), afterMs: 150 }));
    const other = new CommentaryService({ db: pool, bus: t.bus, llm: t.llm, log: quietLog, tickMs: 2500, batch: 8, viewers: () => 1 });
    services.push(other);
    const [b] = await t.bowl();
    other.onBall(b!, t.state());
    await until(() => t.fake.seen.length === 2 && t.messages.length > 0);
    await settle(300);
    expect(t.messages).toHaveLength(1);
  });
});

describe('a late line in the hub', () => {
  it('is what a later replay sends, from the ring and from the database, and reaches a socket in the middle of a replay', async () => {
    const { info } = await seedBalls(pool, `cr-${Date.now()}`, 30);
    const bus = createEventBus();
    const hub = makeHub(pool, bus, { ringSize: 10 });
    const live = new FakeConn();
    await hub.connect(live, info.id, undefined, 'a');
    const busy = new FakeConn(); // its send buffer is full, so its replay waits part-way
    const slow = await hub.connect(busy, info.id, 0, 'b');
    busy.buffered = 200_000;
    expect(slow).not.toBeNull();
    const upgrade = async (seq: number, text: string) => {
      await pool.query("UPDATE balls SET commentary = $3, commentary_source = 'ai' WHERE match_id = $1 AND seq = $2", [info.id, seq, text]);
      bus.emit(info.id, { type: 'commentary', matchId: info.id, ballSeq: seq, text, source: 'ai' });
    };
    await upgrade(28, 'new line in the ring');
    await upgrade(5, 'new line only in the database');
    expect(live.parsed.filter((m) => m.type === 'commentary').map((m) => m.ballSeq)).toEqual([28, 5]);
    busy.buffered = 0;
    await until(() => busy.seqs.length === 30 && busy.parsed.filter((m) => m.type === 'commentary').length === 2);
    expect(busy.seqs).toEqual(Array.from({ length: 30 }, (_, i) => i + 1)); // still every ball once, in order

    const lineOf = (c: FakeConn, seq: number) => (c.parsed.find((m) => m.type === 'ball' && m.seq === seq) as unknown as Ball).commentary;
    const fromRing = new FakeConn();
    await hub.connect(fromRing, info.id, 25, 'c');
    await until(() => fromRing.seqs.length === 5);
    expect(lineOf(fromRing, 28)).toEqual({ text: 'new line in the ring', source: 'ai' });
    const fromDb = new FakeConn();
    await hub.connect(fromDb, info.id, 0, 'd');
    await until(() => fromDb.seqs.length === 30);
    expect(lineOf(fromDb, 5)).toEqual({ text: 'new line only in the database', source: 'ai' });
    await hub.shutdown(50);
  });
});

describe('in the app', () => {
  it('the feed carries AI lines for a watching socket, a health ping starts nothing, and REST agrees with the socket', async () => {
    const fake = await startFakeLlm((_n, s) => ok(s));
    fakes.push(fake);
    const s = await startApp({ LLM_PROVIDERS: 'google', GOOGLE_API_KEY: 'k', GOOGLE_MODEL: 'm', GOOGLE_BASE_URL: fake.url, SIM_TICK_MS: '60', COMMENTARY_BATCH: '8' });
    app = s.app;
    const { id } = await makeMatch(pool, 'ca');
    app.sim.get(id).start();
    for (let i = 0; i < 5; i++) await fetch(`${s.url}/api/health/details`);
    await until(() => (app!.sim.status(id).lastSeq ?? 0) >= 5);
    expect(fake.seen).toHaveLength(0);

    const ws = new WebSocket(`${s.wsUrl}/ws?matchId=${id}`);
    const got: Record<string, unknown>[] = [];
    ws.on('message', (d) => got.push(JSON.parse(String(d))));
    await until(() => got.filter((m) => m.type === 'ball' && (m.commentary as { source: string }).source === 'ai').length >= 10, 10_000);
    await app.sim.get(id).stop();
    await settle(100);
    ws.close();

    const shown = new Map<number, string>();
    for (const m of got) {
      if (m.type === 'ball') shown.set(m.seq as number, (m.commentary as { text: string }).text);
      if (m.type === 'commentary') shown.set(m.ballSeq as number, m.text as string);
    }
    const { balls } = await readBalls(pool, id, 0);
    for (const b of balls) if (shown.has(b.seq)) expect(shown.get(b.seq)).toBe(b.commentary!.text);
    const seqs = got.filter((m) => m.type === 'ball').map((m) => m.seq as number);
    expect(seqs).toEqual(Array.from({ length: seqs.length }, (_, i) => seqs[0]! + i));
    const health = healthDetailsSchema.parse(await (await fetch(`${s.url}/api/health/details`)).json());
    expect(health.commentary.attached).toBeGreaterThan(5);
    expect(health.llm.features.commentary.ok).toBe(health.commentary.providers.google!.calls);
    expect((await loadMatch(pool, id))!.lastSeq).toBe(balls[balls.length - 1]!.seq);
  }, 20_000);
});
