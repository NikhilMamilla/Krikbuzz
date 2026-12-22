import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BALLS_PER_OVER, OVERS_PER_INNINGS, resolveTarget } from '@krikbuzz/shared';
import { AppError } from '../src/errors';
import { placePrediction } from '../src/predictions/store';
import { writeNextBall } from '../src/sim/ballStore';
import { newPool } from './hubHelpers';
import { makeMatch, makeUser, play, setState } from './predHelpers';

const LAST_OVER = OVERS_PER_INNINGS - 1;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let pool: pg.Pool;
beforeAll(() => { pool = newPool(10); });
afterAll(() => pool.end());

const place = (matchId: string, userId: string, innings: number, over: number) =>
  placePrediction(pool, { userId, matchId, innings, over, bucket: '6-10' });
const errorOf = async (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as AppError);

describe('resolve_prediction_target (SQL) against resolveTarget (TypeScript)', () => {
  it('agrees on every position and every request', async () => {
    // rounds 1-3 x innings 1-2 x every legal-ball count of an innings x both innings x all 20 overs = 28,800 cases
    const { rows } = await pool.query<{ round: number; innings: 1 | 2; legal: number; req_innings: number; req_over: number; kind: string; t_round: number | null; t_innings: number | null; t_over: number | null }>(
      `SELECT r.v AS round, i.v AS innings, lb.v AS legal, ri.v AS req_innings, o.v AS req_over, f.kind, f.t_round, f.t_innings, f.t_over
       FROM generate_series(1, 3) r(v) CROSS JOIN generate_series(1, 2) i(v) CROSS JOIN generate_series(0, $1::int) lb(v)
            CROSS JOIN generate_series(1, 2) ri(v) CROSS JOIN generate_series(0, $2::int) o(v)
            CROSS JOIN LATERAL resolve_prediction_target(r.v, i.v, lb.v, ri.v, o.v, $3::int, $2::int) f`,
      [BALLS_PER_OVER * OVERS_PER_INNINGS - 1, LAST_OVER, BALLS_PER_OVER],
    );
    expect(rows).toHaveLength(3 * 2 * BALLS_PER_OVER * OVERS_PER_INNINGS * 2 * OVERS_PER_INNINGS);
    const seen = { ok: 0, locked: 0, innings_inactive: 0 };
    const mismatches: string[] = [];
    for (const r of rows) {
      const ts = resolveTarget({ round: r.round, innings: r.innings, legalBalls: r.legal }, r.req_innings, r.req_over);
      const sql = r.kind === 'ok' ? { kind: 'ok', target: { round: r.t_round, innings: r.t_innings, over: r.t_over } } : { kind: r.kind };
      const want = ts.kind === 'ok' ? { kind: 'ok', target: ts.target } : { kind: ts.kind };
      seen[ts.kind]++;
      if (JSON.stringify(sql) !== JSON.stringify(want)) mismatches.push(`${JSON.stringify(r)} sql=${JSON.stringify(sql)} ts=${JSON.stringify(want)}`);
    }
    expect(mismatches.slice(0, 5)).toEqual([]);
    // the comparison is only worth something if every kind of answer was actually compared
    expect(seen.ok).toBeGreaterThan(1000);
    expect(seen.locked).toBeGreaterThan(1000);
    expect(seen.innings_inactive).toBeGreaterThan(1000);
  });

  it('refuses a request outside the innings, as the TypeScript rules do', async () => {
    for (const [innings, over] of [[1, -1], [1, 20], [3, 0], [0, 0]] as const) {
      expect(() => resolveTarget({ round: 1, innings: 1, legalBalls: 0 }, innings, over)).toThrow('invalid target');
      await expect(pool.query('SELECT * FROM resolve_prediction_target(1, 1, 0, $1::int, $2::int, 6, 19)', [innings, over])).rejects.toThrow('invalid target');
    }
  });
});

describe('placePrediction', () => {
  it('costs one query and no dedicated connection', async () => {
    const m = await makeMatch(pool);
    const u = await makeUser(pool);
    let queries = 0;
    const counting = ((text: string, values?: unknown[]) => { queries++; return pool.query(text, values); }) as unknown as pg.Pool['query'];
    const placed = await placePrediction({ query: counting }, { userId: u.id, matchId: m.id, innings: 1, over: 0, bucket: '0-5' });
    expect(placed).toMatchObject({ round: 1, innings: 1, over: 0, bucket: '0-5', status: 'pending' });
    expect(queries).toBe(1);
  });

  it('answers every case the same way the endpoint documents', async () => {
    const m = await makeMatch(pool);
    const [a, b] = [await makeUser(pool), await makeUser(pool)];

    // a match with no stored state is at round 1, innings 1, before the first ball
    await place(m.id, a.id, 1, 0);
    const { rows } = await pool.query('SELECT placed_after_seq FROM predictions WHERE user_id = $1 AND match_id = $2', [a.id, m.id]);
    expect(rows[0].placed_after_seq).toBe(0);
    expect((await errorOf(place(m.id, a.id, 1, 0)))).toMatchObject({ statusCode: 409, code: 'ALREADY_PREDICTED' });
    expect((await errorOf(place('no-such-match', a.id, 1, 0)))).toMatchObject({ statusCode: 404, code: 'MATCH_NOT_FOUND' });
    expect((await errorOf(place(m.id, a.id, 2, 0)))).toMatchObject({ statusCode: 409, code: 'INNINGS_NOT_ACTIVE' });

    // over 2 in progress: overs before it are closed, later ones open
    await setState(pool, m, { legalBalls: 13 }, 13);
    expect((await errorOf(place(m.id, b.id, 1, 1)))).toMatchObject({ statusCode: 409, code: 'PREDICTION_LOCKED' });
    expect(await place(m.id, b.id, 1, 5)).toMatchObject({ over: 5, round: 1, innings: 1 });

    // during the last over, over 0 of the next innings opens, and nothing else of it
    await setState(pool, m, { legalBalls: 114 }, 114);
    expect(await place(m.id, a.id, 2, 0)).toMatchObject({ round: 1, innings: 2, over: 0 });
    expect((await errorOf(place(m.id, b.id, 2, 1)))).toMatchObject({ code: 'INNINGS_NOT_ACTIVE' });
  });

  it('refuses an over that has a ball, and an existing prediction is reported as such even then', async () => {
    const m = await makeMatch(pool);
    const [a, b] = [await makeUser(pool), await makeUser(pool)];
    await place(m.id, a.id, 1, 0);
    await play(pool, m, 1); // the first ball of over 0
    expect((await errorOf(place(m.id, b.id, 1, 0)))).toMatchObject({ statusCode: 409, code: 'PREDICTION_LOCKED' });
    expect((await errorOf(place(m.id, a.id, 1, 0)))).toMatchObject({ statusCode: 409, code: 'ALREADY_PREDICTED' });
    expect(await place(m.id, b.id, 1, 1)).toMatchObject({ over: 1 });
  });
});

describe('the lock is really taken', () => {
  const blockedAfter = async (p: Promise<unknown>, ms: number) => Promise.race([p.then(() => 'done', () => 'done'), sleep(ms).then(() => 'blocked')]);

  it('a ball cannot be written while a prediction transaction holds the match row', async () => {
    const m = await setState(pool, await makeMatch(pool), { legalBalls: 6 }, 6); // over 1 is the next unstarted over
    const u = await makeUser(pool);
    const holder = await pool.connect();
    try {
      await holder.query('BEGIN');
      await placePrediction(holder, { userId: u.id, matchId: m.id, innings: 1, over: 1, bucket: '6-10' }); // lock held until COMMIT
      const write = writeNextBall(pool, m, Date.now());
      expect(await blockedAfter(write, 400)).toBe('blocked');
      await holder.query('COMMIT');
      expect(await write).not.toBe('conflict');
    } finally {
      await holder.query('ROLLBACK').catch(() => undefined);
      holder.release();
    }
  });

  it('control: the same function without FOR SHARE does not hold the ball back (so the test above can fail)', async () => {
    const def = (await pool.query<{ d: string }>("SELECT pg_get_functiondef('place_prediction(uuid,text,int,int,text,int,int)'::regprocedure) AS d")).rows[0]!.d;
    const mutant = def.replace('FUNCTION public.place_prediction(', 'FUNCTION public.place_prediction_nolock(').replace('FOR SHARE OF m', '');
    expect(mutant).not.toContain('FOR SHARE');
    expect(mutant).toContain('place_prediction_nolock');
    await pool.query(mutant);
    const m = await setState(pool, await makeMatch(pool), { legalBalls: 6 }, 6);
    const u = await makeUser(pool);
    const holder = await pool.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT * FROM place_prediction_nolock($1::uuid, $2::text, 1, 1, $3::text, 6, 19)', [u.id, m.id, '6-10']);
      const write = writeNextBall(pool, m, Date.now());
      expect(await blockedAfter(write, 400)).toBe('done');
      await holder.query('COMMIT');
    } finally {
      await holder.query('ROLLBACK').catch(() => undefined);
      holder.release();
      await pool.query('DROP FUNCTION IF EXISTS place_prediction_nolock(uuid, text, int, int, text, int, int)');
    }
  });

  it('a prediction that waited for a ball being written sees that ball once it commits, and is refused', async () => {
    const m = await setState(pool, await makeMatch(pool), { legalBalls: 6 }, 6);
    const u = await makeUser(pool);
    const writer = await pool.connect();
    try {
      await writer.query('BEGIN');
      const r = await writeNextBall(writer as unknown as pg.Pool, m, Date.now()); // first ball of over 1, not yet committed
      expect(r).not.toBe('conflict');
      const attempt = errorOf(place(m.id, u.id, 1, 1));
      expect(await blockedAfter(attempt, 400)).toBe('blocked'); // waiting for the row lock
      await writer.query('COMMIT');
      expect(await attempt).toMatchObject({ statusCode: 409, code: 'PREDICTION_LOCKED' });
    } finally {
      await writer.query('ROLLBACK').catch(() => undefined);
      writer.release();
    }
    const { rowCount } = await pool.query('SELECT 1 FROM predictions WHERE match_id = $1', [m.id]);
    expect(rowCount).toBe(0);
  });
});
