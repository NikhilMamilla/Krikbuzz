import type { Pool } from 'pg';

export interface LeaderboardRow {
  rank: number; userId: string; name: string; points: number; score: number; correct: number; adjacent: number;
}

const CACHE_MS = 1000;
const MAX_ROWS = 100;

// One pass over the match's predictions. Ties: more points first, then whoever scored last earlier, then name.
// Users with only pending or void predictions are listed with 0. Emails are never selected.
const SQL = `
  SELECT u.id AS user_id, u.name,
         COALESCE(SUM(p.points) FILTER (WHERE p.status = 'scored'), 0)::int AS points,
         COUNT(*) FILTER (WHERE p.status = 'scored' AND p.points = 10)::int AS correct,
         COUNT(*) FILTER (WHERE p.status = 'scored' AND p.points = 3)::int AS adjacent,
         MAX(p.settled_at) FILTER (WHERE p.status = 'scored' AND p.points > 0) AS last_scoring
  FROM predictions p JOIN users u ON u.id = p.user_id
  WHERE p.match_id = $1
  GROUP BY u.id, u.name
  ORDER BY points DESC, last_scoring ASC NULLS LAST, u.name ASC, u.id ASC
  LIMIT ${MAX_ROWS}`;

// Reads are cached for about a second per match and dropped as soon as something changes the standings.
export class Leaderboard {
  private readonly cache = new Map<string, { at: number; rows: LeaderboardRow[] }>();
  private readonly versions = new Map<string, number>(); // bumped on every invalidate

  constructor(private readonly db: Pool, private readonly now: () => number = Date.now) {}

  async get(matchId: string, limit = 50): Promise<LeaderboardRow[]> {
    const hit = this.cache.get(matchId);
    if (hit && this.now() - hit.at < CACHE_MS) return hit.rows.slice(0, limit);
    const version = this.versions.get(matchId) ?? 0;
    const startedAt = this.now();
    const { rows } = await this.db.query(SQL, [matchId]);
    const list: LeaderboardRow[] = rows.map((r, i) => ({
      rank: i + 1, userId: r.user_id, name: r.name, points: r.points, score: r.points, correct: r.correct, adjacent: r.adjacent,
    }));
    // Only keep the result if nothing invalidated the cache while the query ran: it may predate the change.
    if ((this.versions.get(matchId) ?? 0) === version) this.cache.set(matchId, { at: startedAt, rows: list });
    return list.slice(0, limit);
  }

  invalidate(matchId: string): void {
    this.cache.delete(matchId);
    this.versions.set(matchId, (this.versions.get(matchId) ?? 0) + 1);
  }
}
