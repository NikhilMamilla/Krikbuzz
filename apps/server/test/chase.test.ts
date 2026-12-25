import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkInvariants } from '@krikbuzz/shared';
import { runQuery } from '../src/ask/answer';
import { loadContext } from '../src/ask/facts';
import { LlmClient } from '../src/llm/client';
import { ScorecardService } from '../src/scorecard';
import { loadMatch, readBalls, writeNextBall, type MatchInfo } from '../src/sim/ballStore';
import { createEventBus } from '../src/sim/eventBus';
import type { Delivery } from '../src/sim/rules';
import { readSummaries, SummaryService } from '../src/summary/service';
import { newPool } from './hubHelpers';
import { addPrediction, legal, makeMatch, makeUser, play, predictionsOf, setState, wide } from './predHelpers';

// A chase that is won: the same match seen by the ball writer, predictions, scorecard, Ask, summaries and the checker.
const script = vi.hoisted(() => ({ queue: [] as Delivery[] }));
vi.mock('../src/sim/outcome', async (orig) => {
  const real = await orig<typeof import('../src/sim/outcome')>();
  return { ...real, generateDelivery: (id: string, seq: number) => script.queue.shift() ?? real.generateDelivery(id, seq) };
});

let pool: pg.Pool;
beforeAll(() => { pool = newPool(4); });
afterAll(() => pool.end());
beforeEach(() => { script.queue.length = 0; });

const ALL_OUT_FOR_12 = [legal(6), legal(6), ...Array.from({ length: 10 }, () => legal(0, true))]; // the target is 13

describe('a won chase', () => {
  it('ends the match on that ball, and everything that reads the match agrees', async () => {
    const m = await makeMatch(pool, 'ch');
    const u = await makeUser(pool);
    for (const [round, innings, over] of [[1, 2, 0], [1, 2, 1], [1, 2, 7], [2, 1, 0]] as const) await addPrediction(pool, { userId: u.id, matchId: m.id, round, innings, over, bucket: '6-10' });
    script.queue.push(...ALL_OUT_FOR_12, legal(4), legal(4), legal(0), legal(0), legal(0), legal(0), legal(4), wide());
    const summaries = new SummaryService({ db: pool, bus: createEventBus(), llm: new LlmClient([], { dailyBudget: 0, providerTimeoutMs: 100 }), log: { info: () => undefined, warn: () => undefined }, watched: () => false });
    let info: MatchInfo = m;
    let last;
    for (let i = 0; i < 20; i++) {
      const r = await writeNextBall(pool, info, Date.now());
      if (r === 'conflict') throw new Error('conflict');
      info = r.next;
      last = r;
      summaries.onBall(r.ball, r.next);
    }
    expect(script.queue).toEqual([]);
    expect(last!.ball).toMatchObject({ innings: 2, over: 1, legal: false, score: { runs: 13, wickets: 0, legalBalls: 7 } });
    expect(last!.meta).toMatchObject({ settled: 1, voided: 1 });
    expect((await loadMatch(pool, m.id))!.state!.st).toMatchObject({ round: 2, innings: 1, runs: 0, legalBalls: 0 });

    // Like an all-out mid-over: the finished over is scored, the open one and later ones are void, the next match waits.
    expect((await predictionsOf(pool, m.id, u.id)).map((p) => `${p.round}.${p.innings}.${p.over_idx}:${p.status}:${p.points}`)).toEqual([
      '1.2.0:scored:10', '1.2.1:void:0', '1.2.7:void:0', '2.1.0:pending:null',
    ]);

    const card = (await new ScorecardService(pool).get(m.id))!;
    expect(card.innings.map((i) => [i.round, i.innings, i.current, i.runs, i.wickets, i.overs])).toEqual([[2, 1, true, 0, 0, '0.0'], [1, 2, false, 13, 0, '1.1']]);

    const c = (await loadContext(pool, m.id))!;
    const answer = async (query: 'result' | 'score' | 'target') => (await runQuery(pool, c, { query, match: 'previous' })).answer;
    expect(await answer('result')).toBe('Ridge Rovers won the previous match (round 1): Harbour Hawks made 12/10 and Ridge Rovers made 13/0.');
    expect(await answer('score')).toContain('Ridge Rovers made 13/0 in 1.1 overs');
    expect(await answer('target')).toContain('needed 13 to win');
    expect((await runQuery(pool, c, { query: 'target' })).answer).toMatch(/no target yet/);

    await vi.waitFor(async () => expect((await readSummaries(pool, m.id)).map((s) => [s.round, s.innings])).toEqual([[1, 2], [1, 1]]), 3000);
    expect((await readSummaries(pool, m.id))[0]!.highlights[0]).toContain('made 8 runs off 6 balls');
    await summaries.stop();

    await play(pool, info, 30); // on into the next match
    expect(checkInvariants((await readBalls(pool, m.id, 0)).balls)).toEqual([]);
  });

  it('on the sixth legal ball: the over is complete, so its prediction is scored', async () => {
    const m = await setState(pool, await makeMatch(pool, 'ch'), { innings: 2, target: 21, runs: 20, legalBalls: 5 });
    const u = await makeUser(pool);
    for (const over of [0, 1]) await addPrediction(pool, { userId: u.id, matchId: m.id, innings: 2, over, bucket: '0-5' });
    script.queue.push(legal(1));
    await play(pool, m, 1);
    expect((await predictionsOf(pool, m.id, u.id)).map((p) => `${p.over_idx}:${p.status}:${p.points}`)).toEqual(['0:scored:10', '1:void:0']);
  });

  it('a chase in progress when this version starts has no stored target: it is played out, and the history still passes', async () => {
    let info = await makeMatch(pool, 'ch');
    script.queue.push(...ALL_OUT_FOR_12);
    ({ info } = await play(pool, info, 12));
    await pool.query("UPDATE matches SET sim_state = sim_state #- '{st,target}' WHERE id = $1", [info.id]); // as the version before wrote it
    info = (await loadMatch(pool, info.id))!;
    script.queue.push(legal(6), legal(6), legal(6), legal(6), ...Array.from({ length: 10 }, () => legal(0, true)));
    ({ info } = await play(pool, info, 14));
    expect(info.state!.last).toMatchObject({ innings: 2, score: { runs: 24, wickets: 10 } });
    script.queue.push(...ALL_OUT_FOR_12, legal(6), legal(6), legal(1));
    ({ info } = await play(pool, info, 15));
    expect(info.state!.st).toMatchObject({ round: 3, innings: 1, legalBalls: 0 }); // the next match has a target again
    const { balls } = await readBalls(pool, info.id, 0);
    expect(balls).toHaveLength(41);
    expect(checkInvariants(balls)).toEqual([]);
  });
});
