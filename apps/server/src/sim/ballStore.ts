import type { Pool } from 'pg';
import { BALLS_PAGE_LIMIT, computeRunRate, formatOvers, type Ball, type Score } from '@krikbuzz/shared';
import { templateCommentary } from './commentary';
import { generateDelivery } from './outcome';
import { applyDelivery, initialInningsState, type ExtraType, type InningsState } from './rules';
import { buildRosters } from './teams';

// Everything the next ball needs, stored on the match row (matches.sim_state) in the same statement that inserts the ball.
// Reading it is the only read a writer needs, and a writer that remembers it needs none.
export interface SimState {
  v: 1;
  st: InningsState; // state before the next delivery
  lastAt: number; // epoch ms of the last ball
  last: { round: number; innings: 1 | 2; score: Score } | null; // what the scoreboard shows
}

export interface MatchInfo {
  id: string;
  title: string;
  teamA: string;
  teamB: string;
  status: string;
  lastSeq: number;
  state: SimState | null;
}

export async function ensureMatch(db: Pool, m: { id: string; title: string; teamA: string; teamB: string }): Promise<void> {
  await db.query(
    `INSERT INTO matches (id, title, team_a, team_b, status) VALUES ($1, $2, $3, $4, 'live') ON CONFLICT (id) DO NOTHING`,
    [m.id, m.title, m.teamA, m.teamB],
  );
}

export async function loadMatch(db: Pool, id: string): Promise<MatchInfo | null> {
  const { rows } = await db.query(
    'SELECT id, title, team_a, team_b, status, last_seq, sim_state FROM matches WHERE id = $1',
    [id],
  );
  const r = rows[0];
  if (!r) return null;
  return { id: r.id, title: r.title, teamA: r.team_a, teamB: r.team_b, status: r.status, lastSeq: r.last_seq, state: r.sim_state ?? null };
}

export type WriteResult = { ball: Ball; next: MatchInfo } | 'conflict';

// Writes the next ball with one statement and one round trip. The UPDATE only matches while last_seq is still what the
// caller read, and it locks the row for the rest of the statement, so two writers can never both add the same seq:
// the loser inserts nothing and gets 'conflict' (reload and retry). UNIQUE (match_id, seq) is the last safety net.
// Equivalent to the lock-then-insert sequence in ARCHITECTURE.md, minus three round trips (D34).
export async function writeNextBall(db: Pool, info: MatchInfo, nowMs: number): Promise<WriteResult> {
  const seq = info.lastSeq + 1;
  const before = info.state?.st ?? initialInningsState(1, 1);
  const { ball: f, next } = applyDelivery(before, generateDelivery(info.id, seq), buildRosters(info.teamA, info.teamB));
  const commentary = templateCommentary(f);
  const ts = new Date(nowMs).toISOString();
  const state: SimState = { v: 1, st: next, lastAt: nowMs, last: { round: f.round, innings: f.innings, score: f.score } };

  try {
    const res = await db.query(
      `WITH upd AS (
         UPDATE matches SET last_seq = $2::int, sim_state = $3::jsonb, round = $4::int, innings = $5::int, status = 'live'
         WHERE id = $1::text AND last_seq = $6::int RETURNING id
       )
       INSERT INTO balls (match_id, seq, round, innings, over_idx, ball_in_over, legal, batter, bowler, runs_bat,
                          extra_type, extra_runs, total_runs, wicket_kind, dismissed, inn_runs, inn_wickets, inn_legal_balls,
                          commentary, commentary_source, ts)
       SELECT $1::text, $2::int, $4::int, $5::int, $7::int, $8::int, $9::boolean, $10::text, $11::text, $12::int, $13::text, $14::int, $15::int,
              $16::text, $17::text, $18::int, $19::int, $20::int, $21::text, 'template', $22::timestamptz
       FROM upd`,
      [
        info.id, seq, JSON.stringify(state), f.round, f.innings, info.lastSeq,
        f.over, f.ball, f.legal, f.batter, f.bowler, f.runsBat,
        f.extra.type, f.extra.runs, f.totalRuns, f.wicket?.kind ?? null, f.wicket?.player ?? null,
        f.score.runs, f.score.wickets, f.score.legalBalls, commentary, ts,
      ],
    );
    if (res.rowCount === 0) return 'conflict';
  } catch (err) {
    if ((err as { code?: string }).code === '23505') return 'conflict'; // unique (match_id, seq): someone else wrote it
    throw err;
  }

  const ball: Ball = { type: 'ball', seq, matchId: info.id, ...f, commentary: { text: commentary, source: 'template' }, ts };
  return { ball, next: { ...info, status: 'live', lastSeq: seq, state } };
}

// ---- reading ----

export interface BallRow {
  match_id: string; seq: number; round: number; innings: 1 | 2; over_idx: number; ball_in_over: number; legal: boolean;
  batter: string; bowler: string; runs_bat: number; extra_type: ExtraType | null; extra_runs: number; total_runs: number;
  wicket_kind: string | null; dismissed: string | null; inn_runs: number; inn_wickets: number; inn_legal_balls: number;
  commentary: string | null; commentary_source: 'template' | 'ai' | null; ts: Date;
}

export const BALL_COLUMNS =
  'match_id, seq, round, innings, over_idx, ball_in_over, legal, batter, bowler, runs_bat, extra_type, extra_runs, total_runs, ' +
  'wicket_kind, dismissed, inn_runs, inn_wickets, inn_legal_balls, commentary, commentary_source, ts';

export function rowToBall(r: BallRow): Ball {
  return {
    type: 'ball', seq: r.seq, matchId: r.match_id, round: r.round, innings: r.innings, over: r.over_idx, ball: r.ball_in_over,
    legal: r.legal, batter: r.batter, bowler: r.bowler, runsBat: r.runs_bat,
    extra: { type: r.extra_type, runs: r.extra_runs }, totalRuns: r.total_runs,
    wicket: r.wicket_kind && r.dismissed ? { kind: r.wicket_kind, player: r.dismissed } : null,
    score: {
      runs: r.inn_runs, wickets: r.inn_wickets, legalBalls: r.inn_legal_balls,
      overs: formatOvers(r.inn_legal_balls), runRate: computeRunRate(r.inn_runs, r.inn_legal_balls),
    },
    commentary: r.commentary && r.commentary_source ? { text: r.commentary, source: r.commentary_source } : null,
    ts: r.ts.toISOString(),
  };
}

// Balls strictly after `since`, ascending, at most `limit` (one extra row is read to know whether more exist).
export async function readBalls(db: Pool, matchId: string, since: number, limit = BALLS_PAGE_LIMIT): Promise<{ balls: Ball[]; hasMore: boolean }> {
  const { rows } = await db.query<BallRow>(
    `SELECT ${BALL_COLUMNS} FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq LIMIT $3`,
    [matchId, since, limit + 1],
  );
  const hasMore = rows.length > limit;
  return { balls: rows.slice(0, limit).map(rowToBall), hasMore };
}
