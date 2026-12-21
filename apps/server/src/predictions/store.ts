import type { Pool, PoolClient } from 'pg';
import { openWindow, resolveTarget, type MatchPosition, type OverTarget, type PredictionBucket } from '@krikbuzz/shared';
import { AppError } from '../errors';

interface MatchRow { last_seq: number; sim_state: { st?: { round: number; innings: 1 | 2; legalBalls: number } } | null }

// Where the match is, from the row itself: the innings the NEXT ball belongs to (already the new innings once one ends).
export function positionOf(row: MatchRow): MatchPosition {
  const st = row.sim_state?.st;
  return st ? { round: st.round, innings: st.innings, legalBalls: st.legalBalls } : { round: 1, innings: 1, legalBalls: 0 };
}

const notFound = () => new AppError(404, 'MATCH_NOT_FOUND', 'Match not found');
const locked = () => new AppError(409, 'PREDICTION_LOCKED', 'That over has already started, so predictions for it are closed');
const OVER_HAS_BALL = `EXISTS (SELECT 1 FROM balls WHERE match_id = $1::text AND round = $2::int AND innings = $3::int AND over_idx = $4::int)`;

export interface PlacedPrediction { id: string; round: number; innings: 1 | 2; over: number; bucket: PredictionBucket; status: 'pending' }

// The lock rule, and why it holds. Ball writes do `UPDATE matches ... WHERE last_seq = $expected`, which needs the match
// row exclusively. This transaction first takes that row FOR SHARE, so the two cannot interleave: either the ball's
// UPDATE committed before we got the lock, and then every later statement here (each takes a fresh snapshot after the
// lock is held) sees that ball and refuses; or our INSERT commits first, and the ball is written after it. A prediction
// is therefore never accepted for an over whose first ball already exists, and `placed_after_seq` (the last_seq read
// under that lock) is below the seq of that over's first ball, which the tests check from the data.
export async function placePrediction(
  db: Pool,
  input: { userId: string; matchId: string; innings: number; over: number; bucket: PredictionBucket },
): Promise<PlacedPrediction> {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const result = await placeLocked(client, input);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

async function placeLocked(client: PoolClient, input: { userId: string; matchId: string; innings: number; over: number; bucket: PredictionBucket }): Promise<PlacedPrediction> {
  const m = await client.query<MatchRow>('SELECT last_seq, sim_state FROM matches WHERE id = $1 FOR SHARE', [input.matchId]);
  if (!m.rows[0]) throw notFound();
  const check = resolveTarget(positionOf(m.rows[0]), input.innings, input.over);
  if (check.kind === 'locked') throw locked();
  if (check.kind === 'innings_inactive') throw new AppError(409, 'INNINGS_NOT_ACTIVE', 'That innings is not being played; you can only predict the current innings');
  const t = check.target;

  // NOT EXISTS is evaluated by a statement that starts after the lock was granted, so it sees every committed ball.
  const ins = await client.query<{ id: string }>(
    `INSERT INTO predictions (user_id, match_id, round, innings, over_idx, bucket, placed_after_seq)
     SELECT $5::uuid, $1::text, $2::int, $3::int, $4::int, $6::text, $7::int
     WHERE NOT ${OVER_HAS_BALL}
     ON CONFLICT (user_id, match_id, round, innings, over_idx) DO NOTHING
     RETURNING id`,
    [input.matchId, t.round, t.innings, t.over, input.userId, input.bucket, m.rows[0].last_seq],
  );
  if (ins.rows[0]) return { id: String(ins.rows[0].id), round: t.round, innings: t.innings, over: t.over, bucket: input.bucket, status: 'pending' };

  const existing = await client.query(
    'SELECT 1 FROM predictions WHERE user_id = $1 AND match_id = $2 AND round = $3 AND innings = $4 AND over_idx = $5',
    [input.userId, input.matchId, t.round, t.innings, t.over],
  );
  if (existing.rowCount) throw new AppError(409, 'ALREADY_PREDICTED', 'You already predicted this over; the first prediction stands');
  throw locked();
}

export interface PredictionView {
  id: string; round: number; innings: number; over: number; bucket: PredictionBucket;
  status: 'pending' | 'scored' | 'void'; points: number | null; actualRuns: number | null;
}

export async function listMine(db: Pool, matchId: string, userId: string): Promise<PredictionView[]> {
  const { rows } = await db.query(
    `SELECT id, round, innings, over_idx, bucket, status, points, actual_runs FROM predictions
     WHERE match_id = $1 AND user_id = $2 ORDER BY created_at DESC, id DESC LIMIT 50`,
    [matchId, userId],
  );
  return rows.map((r) => ({
    id: String(r.id), round: r.round, innings: r.innings, over: r.over_idx, bucket: r.bucket,
    status: r.status, points: r.points ?? null, actualRuns: r.actual_runs ?? null,
  }));
}

export interface WindowView { round: number; innings: number; over: number | null; nextInnings: OverTarget | null }

// Advisory only (no lock): the answer can be one ball old, and placePrediction decides for real.
export async function readWindow(db: Pool, matchId: string): Promise<WindowView> {
  const { rows } = await db.query<MatchRow>('SELECT last_seq, sim_state FROM matches WHERE id = $1', [matchId]);
  if (!rows[0]) throw notFound();
  const pos = positionOf(rows[0]);
  const over = Math.floor(pos.legalBalls / 6);
  const started = (await db.query(`SELECT ${OVER_HAS_BALL} AS started`, [matchId, pos.round, pos.innings, over])).rows[0].started as boolean;
  const w = openWindow(pos, started);
  return { round: pos.round, innings: pos.innings, over: w.next ? w.next.over : null, nextInnings: w.afterInnings };
}
