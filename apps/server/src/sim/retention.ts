import type { Pool } from 'pg';
import { trimChat } from '../chat/store';
import type { Logger } from './simulator';

// D19: the free database is small, so balls older than 7 days are deleted in small batches.
// Each ball row carries its own cumulative score, so removing old rows never invalidates the newer ones.
export const RETENTION_LOCK = 727_002; // advisory lock key, so only one instance prunes at a time
export const MAX_AGE_MS = 7 * 24 * 3600 * 1000;
const BATCH = 500;
const PAUSE_MS = 50; // between batches, so the simulator's writes are never queued behind a long delete

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// Returns the number of rows deleted, or null when another instance holds the lock.
export async function pruneOldBalls(
  db: Pool,
  matchId: string,
  opts: { maxAgeMs?: number; batch?: number; pauseMs?: number; now?: () => number } = {},
): Promise<number | null> {
  const { maxAgeMs = MAX_AGE_MS, batch = BATCH, pauseMs = PAUSE_MS, now = Date.now } = opts;
  const cutoff = new Date(now() - maxAgeMs).toISOString();
  const client = await db.connect(); // advisory locks belong to one connection
  try {
    const lock = await client.query<{ ok: boolean }>('SELECT pg_try_advisory_lock($1) AS ok', [RETENTION_LOCK]);
    if (!lock.rows[0]!.ok) return null;
    try {
      let total = 0;
      for (;;) {
        // seq < last_seq: the newest ball is never deleted, whatever its age
        const res = await client.query(
          `DELETE FROM balls WHERE id IN (
             SELECT id FROM balls
             WHERE match_id = $1 AND ts < $2 AND seq < (SELECT last_seq FROM matches WHERE id = $1)
             ORDER BY seq LIMIT $3)`,
          [matchId, cutoff, batch],
        );
        total += res.rowCount ?? 0;
        if ((res.rowCount ?? 0) < batch) return total;
        await sleep(pauseMs);
      }
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [RETENTION_LOCK]);
    }
  } finally {
    client.release();
  }
}

// Hourly job. The first run is a minute after boot. Errors are logged, never thrown.
export function startRetention(db: Pool, matchId: string, log: Logger, intervalMs = 3_600_000, firstDelayMs = 60_000): () => void {
  let timer: NodeJS.Timeout;
  let stopped = false;
  const tick = () => {
    pruneOldBalls(db, matchId).then(
      (n) => n !== null && n > 0 && log.info({ matchId, deleted: n }, 'pruned old balls'),
      (err: unknown) => log.warn({ matchId, err }, 'retention failed; will retry next hour'),
    ).then(() => trimChat(db)).then(
      (n) => n > 0 && log.info({ deleted: n }, 'trimmed old chat messages'),
      (err: unknown) => log.warn({ err }, 'chat trim failed; will retry next hour'),
    ).finally(() => {
      if (!stopped) timer = setTimeout(tick, intervalMs).unref();
    });
  };
  timer = setTimeout(tick, firstDelayMs).unref();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
