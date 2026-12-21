import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import type { PredictionBucket } from '@krikbuzz/shared';
import { ensureMatch, loadMatch, writeNextBall, type MatchInfo, type WriteMeta } from '../src/sim/ballStore';
import { initialInningsState, type Delivery, type InningsState } from '../src/sim/rules';

export const uid = (tag = 'p') => `${tag}-${randomBytes(5).toString('hex')}`;

export async function makeMatch(pool: pg.Pool, tag = 'pm'): Promise<MatchInfo> {
  const id = uid(tag);
  await ensureMatch(pool, { id, title: 'Harbour Hawks vs Ridge Rovers', teamA: 'Harbour Hawks', teamB: 'Ridge Rovers' });
  return (await loadMatch(pool, id))!;
}

// Puts the match into a given state without writing balls (for edge cases that are slow or impossible to reach by playing).
export async function setState(pool: pg.Pool, info: MatchInfo, st: Partial<InningsState>, lastSeq = info.lastSeq): Promise<MatchInfo> {
  const state = { v: 1, st: { ...initialInningsState(1, 1), ...st }, lastAt: 0, last: null };
  await pool.query('UPDATE matches SET sim_state = $2::jsonb, last_seq = $3 WHERE id = $1', [info.id, JSON.stringify(state), lastSeq]);
  return (await loadMatch(pool, info.id))!;
}

export async function makeUser(pool: pg.Pool, name = uid('Fan')): Promise<{ id: string; name: string }> {
  const { rows } = await pool.query<{ id: string }>(
    "INSERT INTO users (email, password_hash, name) VALUES ($1, 'x', $2) RETURNING id",
    [`${uid('u')}@krikbuzz.test`, name],
  );
  return { id: rows[0]!.id, name };
}

export async function addPrediction(
  pool: pg.Pool,
  p: { userId: string; matchId: string; round?: number; innings?: 1 | 2; over: number; bucket: PredictionBucket; placedAfterSeq?: number },
): Promise<void> {
  await pool.query(
    'INSERT INTO predictions (user_id, match_id, round, innings, over_idx, bucket, placed_after_seq) VALUES ($1,$2,$3,$4,$5,$6,$7)',
    [p.userId, p.matchId, p.round ?? 1, p.innings ?? 1, p.over, p.bucket, p.placedAfterSeq ?? 0],
  );
}

export interface PredictionRow { over_idx: number; round: number; innings: number; bucket: string; status: string; points: number | null; actual_runs: number | null; settled_at: Date | null }
export async function predictionsOf(pool: pg.Pool, matchId: string, userId?: string): Promise<PredictionRow[]> {
  const { rows } = await pool.query<PredictionRow>(
    `SELECT over_idx, round, innings, bucket, status, points, actual_runs, settled_at FROM predictions
     WHERE match_id = $1 AND ($2::uuid IS NULL OR user_id = $2) ORDER BY round, innings, over_idx`,
    [matchId, userId ?? null],
  );
  return rows;
}

export const legal = (runsBat: number, wicket = false): Delivery => ({ runsBat, extra: { type: null, runs: 0 }, wicket: wicket ? { kind: 'bowled' } : null });
export const wide = (runs = 1): Delivery => ({ runsBat: 0, extra: { type: 'wide', runs }, wicket: null });
export const noBall = (runsBat = 0): Delivery => ({ runsBat, extra: { type: 'no_ball', runs: 1 }, wicket: null });

// Writes n balls in a row and returns the final state and the metas.
export async function play(pool: pg.Pool, info: MatchInfo, n: number): Promise<{ info: MatchInfo; metas: WriteMeta[] }> {
  const metas: WriteMeta[] = [];
  let cur = info;
  for (let i = 0; i < n; i++) {
    const r = await writeNextBall(pool, cur, Date.now());
    if (r === 'conflict') throw new Error('unexpected conflict');
    cur = r.next;
    metas.push(r.meta);
  }
  return { info: cur, metas };
}
