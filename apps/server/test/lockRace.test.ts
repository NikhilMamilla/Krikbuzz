import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '../src/errors';
import { placePrediction } from '../src/predictions/store';
import { writeNextBall, type MatchInfo } from '../src/sim/ballStore';
import { newPool } from './hubHelpers';
import { makeMatch, makeUser, setState } from './predHelpers';

// The race the row lock exists for: fans predict "the next over" while balls are written as fast as possible.
// For every accepted prediction, the first ball of its over must have a seq above placed_after_seq (the match's
// last_seq read under the lock), and no prediction may exist for an over whose first ball was committed before it.
const ITERATIONS = Number(process.env.LOCK_RACE_ITERATIONS ?? 500);
const PARALLEL = 5; // matches raced at once
const FANS = 10;
const WINDOW_MS = 40; // fans and the writer start at random moments inside this window
const BALLS = 3; // the first of them starts the over everyone is trying to predict

let pool: pg.Pool;
beforeAll(() => { pool = newPool(30); });
afterAll(() => pool.end());

type Place = (matchId: string, userId: string, innings: number, over: number) => Promise<void>;

const placeLocked: Place = async (matchId, userId, innings, over) => {
  await placePrediction(pool, { userId, matchId, innings, over, bucket: '6-10' });
};

// Control: the same rules but no lock. It checks that the over has not started, yields, then inserts, recording the
// last_seq at insert time. If the checker below cannot see a violation here, it could not see one in the real code either.
const placeUnlocked: Place = async (matchId, userId, innings, over) => {
  const started = await pool.query('SELECT 1 FROM balls WHERE match_id = $1 AND round = 1 AND innings = $2 AND over_idx = $3', [matchId, innings, over]);
  if (started.rowCount) throw new AppError(409, 'PREDICTION_LOCKED', 'locked');
  await new Promise((r) => setImmediate(r));
  await pool.query(
    `INSERT INTO predictions (user_id, match_id, round, innings, over_idx, bucket, placed_after_seq)
     VALUES ($1, $2, 1, $3, $4, '6-10', (SELECT last_seq FROM matches WHERE id = $2)) ON CONFLICT DO NOTHING`,
    [userId, matchId, innings, over],
  );
};

async function raceOnce(place: Place): Promise<{ accepted: number; rejected: number; violations: string[]; tight: number }> {
  // Over 0 is complete and over 1 has no ball yet: the very next ball is the one that locks over 1.
  const m = await setState(pool, await makeMatch(pool, 'lock'), { legalBalls: 6 });
  const fans = await Promise.all(Array.from({ length: FANS }, () => makeUser(pool)));
  let accepted = 0;
  let rejected = 0;

  const rnd = (n: number) => Math.floor(Math.random() * n);
  const writer = (async () => {
    await new Promise((r) => setTimeout(r, rnd(WINDOW_MS))); // the fans and the ball arrive at slightly different moments each time
    let info: MatchInfo = m;
    for (let i = 0; i < BALLS; i++) {
      const r = await writeNextBall(pool, info, Date.now());
      if (r === 'conflict') throw new Error('conflict');
      info = r.next;
    }
  })();

  // Each fan tries once to predict over 1 at a random moment: some arrive before the first ball, some while it is being
  // written, some after. Whatever the order, the stored data must tell the same story.
  const predictor = async (userId: string) => {
    await new Promise((r) => setTimeout(r, rnd(WINDOW_MS)));
    try {
      await place(m.id, userId, 1, 1);
      accepted++;
    } catch (err) {
      if (!(err instanceof AppError) || err.statusCode !== 409) throw err;
      rejected++;
    }
  };
  await Promise.all([writer, ...fans.map((f) => predictor(f.id))]);

  const { rows } = await pool.query<{ over_idx: number; placed_after_seq: number; first_seq: number | null }>(
    `SELECT p.over_idx, p.placed_after_seq, f.first_seq
     FROM predictions p
     LEFT JOIN LATERAL (SELECT min(seq) AS first_seq FROM balls b WHERE b.match_id = p.match_id AND b.round = p.round AND b.innings = p.innings AND b.over_idx = p.over_idx) f ON true
     WHERE p.match_id = $1`,
    [m.id],
  );
  const violations = rows.filter((r) => r.first_seq !== null && r.first_seq <= r.placed_after_seq).map((r) => `over ${r.over_idx}: first ball ${r.first_seq}, placed after seq ${r.placed_after_seq}`);
  const tight = rows.filter((r) => r.first_seq !== null && r.first_seq === r.placed_after_seq + 1).length; // accepted with the over's first ball the very next one
  return { accepted, rejected, violations, tight };
}

async function raceMany(place: Place, iterations: number) {
  const total = { iterations: 0, accepted: 0, rejected: 0, violations: [] as string[], tight: 0 };
  for (let i = 0; i < iterations; i += PARALLEL) {
    const batch = await Promise.all(Array.from({ length: Math.min(PARALLEL, iterations - i) }, () => raceOnce(place)));
    for (const r of batch) {
      total.iterations++;
      total.accepted += r.accepted;
      total.rejected += r.rejected;
      total.violations.push(...r.violations);
      total.tight += r.tight;
    }
  }
  return total;
}

describe('lock race', () => {
  it(`${ITERATIONS} iterations: no prediction is ever accepted for an over whose first ball already existed`, async () => {
    const t = await raceMany(placeLocked, ITERATIONS);
    console.log(`lock race: ${t.iterations} iterations, ${t.accepted} predictions accepted, ${t.rejected} rejected, ${t.tight} accepted with the over's first ball as the very next ball, ${t.violations.length} violations`);
    expect(t.iterations).toBe(ITERATIONS);
    expect(t.violations).toEqual([]);
    expect(t.accepted).toBeGreaterThan(0);
    expect(t.rejected).toBeGreaterThan(0); // the lock really did turn people away
    expect(t.tight).toBeGreaterThan(0); // and the race was close: accepted right up to the last moment
  }, 600_000);

  it('control: without the row lock the same checker finds violations', async () => {
    const t = await raceMany(placeUnlocked, 100);
    console.log(`control (no lock): ${t.iterations} iterations, ${t.violations.length} violations found by the checker`);
    expect(t.violations.length).toBeGreaterThan(0);
  }, 300_000);
});
