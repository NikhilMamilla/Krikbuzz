import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { scorePrediction, type PredictionBucket } from '@krikbuzz/shared';
import { announceAfterBall } from '../src/predictions/announce';
import { Leaderboard } from '../src/predictions/leaderboard';
import { createEventBus, type RoomMessage } from '../src/sim/eventBus';
import { Simulator } from '../src/sim/simulator';
import { newPool, until } from './hubHelpers';
import { addPrediction, makeMatch, makeUser, setState } from './predHelpers';

let pool: pg.Pool;
beforeAll(() => { pool = newPool(4); });
afterAll(() => pool.end());

function rig(matchId: string) {
  const bus = createEventBus();
  const board = new Leaderboard(pool);
  const log = { info: () => undefined, warn: () => undefined };
  const messages: RoomMessage[] = [];
  bus.onMessage(matchId, (m) => messages.push(m));
  const sim = new Simulator({ db: pool, bus, matchId, tickMs: 60_000, log, afterCommit: (b, meta, next) => announceAfterBall({ bus, board, log }, b, meta, next) });
  return { sim, messages };
}

describe('announcements after a ball', () => {
  it('the first ball of an over locks it and opens the next one; a ball inside the over says nothing about windows', async () => {
    const m = await makeMatch(pool);
    const { sim, messages } = rig(m.id);
    await sim.fire();
    expect(messages).toEqual([
      { type: 'prediction_window', matchId: m.id, round: 1, innings: 1, over: 0, status: 'locked' },
      { type: 'prediction_window', matchId: m.id, round: 1, innings: 1, over: 1, status: 'open' },
    ]);
    messages.length = 0;
    await sim.fire(); // over 0 has already started, so it is not locked a second time
    expect(messages.filter((x) => x.status === 'locked' && x.over === 0)).toHaveLength(0);
  });

  it('settling an over sends the top of the leaderboard, with names and points but no private data', async () => {
    const m = await makeMatch(pool);
    const u = await makeUser(pool, 'Quincy');
    await addPrediction(pool, { userId: u.id, matchId: m.id, over: 0, bucket: '6-10' });
    const { sim, messages } = rig(m.id);
    for (let i = 0; i < 6; i++) await sim.fire();
    let board: RoomMessage | undefined;
    await until(() => (board = messages.find((x) => x.type === 'leaderboard')) !== undefined || messages.length > 50);
    const runs = (await pool.query('SELECT sum(total_runs)::int AS r, count(*) FILTER (WHERE legal)::int AS n FROM balls WHERE match_id = $1 AND over_idx = 0', [m.id])).rows[0];
    if (runs.n < 6) { // a wide or no-ball pushed the end of the over later: play on until it is complete
      for (let i = 0; i < 6 && !board; i++) await sim.fire();
    }
    await until(() => (board = messages.find((x) => x.type === 'leaderboard')) !== undefined);
    const final = (await pool.query('SELECT sum(total_runs)::int AS r FROM balls WHERE match_id = $1 AND over_idx = 0', [m.id])).rows[0].r as number;
    const rows = board!.leaderboard as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ rank: 1, name: 'Quincy', points: scorePrediction('6-10' as PredictionBucket, final).points });
    expect('seq' in board!).toBe(false);
    expect(JSON.stringify(board)).not.toMatch(/@|email|password/);
  });

  it('the ball that ends an innings opens over 0 of the next one', async () => {
    const m = await setState(pool, await makeMatch(pool), { legalBalls: 119, runs: 100 });
    const { sim, messages } = rig(m.id);
    for (let i = 0; i < 12 && !messages.some((x) => x.innings === 2 && x.over === 0 && x.status === 'open'); i++) await sim.fire();
    expect(messages).toContainEqual({ type: 'prediction_window', matchId: m.id, round: 1, innings: 2, over: 0, status: 'open' });
  });
});
