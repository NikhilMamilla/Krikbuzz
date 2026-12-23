import type { Pool } from 'pg';
import { initialInningsState, type InningsState, type Rosters } from '../sim/rules';
import { buildRosters } from '../sim/teams';

// Match facts computed in SQL from the stored balls. "Ask the match" and the innings summary both read from here, and
// nothing in this file or below it ever comes from a model.
//
// Scoring rules used: byes and leg byes are not charged to the bowler, wides and no-balls are; a run out is not the
// bowler's wicket; a wide is not a ball faced, a no-ball is; only legal balls count towards overs.

export interface MatchContext {
  id: string; teamA: string; teamB: string;
  upTo: number; // the newest ball when the question was asked; every query stops there, so one answer never mixes two moments
  state: InningsState; // the innings being played (after an innings ends: the next one, with no balls yet)
  rosters: Rosters;
}
export interface BattingLine { innings: 1 | 2; batter: string; runs: number; balls: number; fours: number; sixes: number; out: string | null }
export interface BowlingLine { innings: 1 | 2; bowler: string; balls: number; runs: number; wickets: number }
export interface InningsTotal { innings: 1 | 2; runs: number; wickets: number; balls: number; stored: boolean }
export interface ExtrasLine { innings: 1 | 2; total: number; wides: number; noBalls: number; byes: number; legByes: number }
export interface WicketLine { innings: 1 | 2; player: string; kind: string; bowler: string; runs: number; wickets: number; balls: number }
export interface OverLine { innings: 1 | 2; over: number; runs: number; wickets: number; bowler: string; legal: number }

export async function loadContext(db: Pool, matchId: string): Promise<MatchContext | null> {
  const { rows } = await db.query<{ team_a: string; team_b: string; last_seq: number; st: InningsState | null }>(
    `SELECT team_a, team_b, last_seq, sim_state->'st' AS st FROM matches WHERE id = $1`, [matchId]);
  const r = rows[0];
  if (!r) return null;
  return { id: matchId, teamA: r.team_a, teamB: r.team_b, upTo: r.last_seq, state: r.st ?? initialInningsState(1, 1), rosters: buildRosters(r.team_a, r.team_b) };
}

const WHERE = 'match_id = $1 AND seq <= $2 AND round = $3';
const rowsOf = async <T extends object>(db: Pool, c: MatchContext, round: number, sql: string, ...more: unknown[]): Promise<T[]> =>
  (await db.query<T>(sql, [c.id, c.upTo, round, ...more])).rows;

// One row per innings that has balls. `stored` is false when the oldest balls of the innings have been pruned.
export const totals = (db: Pool, c: MatchContext, round: number) => rowsOf<InningsTotal>(db, c, round,
  `SELECT innings, sum(total_runs)::int AS runs, count(wicket_kind)::int AS wickets, (count(*) FILTER (WHERE legal))::int AS balls,
          sum(total_runs) = max(inn_runs) AND count(*) FILTER (WHERE legal) = max(inn_legal_balls) AS stored
   FROM balls WHERE ${WHERE} GROUP BY innings ORDER BY innings`);

// Best first: most runs, then fewer balls, then whoever batted first.
export const batting = (db: Pool, c: MatchContext, round: number) => rowsOf<BattingLine>(db, c, round,
  `SELECT innings, batter, sum(runs_bat)::int AS runs, (count(*) FILTER (WHERE extra_type IS DISTINCT FROM 'wide'))::int AS balls,
          (count(*) FILTER (WHERE runs_bat = 4))::int AS fours, (count(*) FILTER (WHERE runs_bat = 6))::int AS sixes,
          max(wicket_kind) FILTER (WHERE dismissed = batter) AS out
   FROM balls WHERE ${WHERE} GROUP BY innings, batter ORDER BY runs DESC, balls, min(seq)`);

// Best first: most wickets, then fewer runs, then fewer balls.
export const bowling = (db: Pool, c: MatchContext, round: number) => rowsOf<BowlingLine>(db, c, round,
  `SELECT innings, bowler, (count(*) FILTER (WHERE legal))::int AS balls,
          sum(runs_bat + CASE WHEN extra_type IN ('wide', 'no_ball') THEN extra_runs ELSE 0 END)::int AS runs,
          (count(*) FILTER (WHERE wicket_kind <> 'run_out'))::int AS wickets
   FROM balls WHERE ${WHERE} GROUP BY innings, bowler ORDER BY wickets DESC, runs, balls DESC, min(seq)`);

export const extras = (db: Pool, c: MatchContext, round: number) => rowsOf<ExtrasLine>(db, c, round,
  `SELECT innings, sum(extra_runs)::int AS total, COALESCE(sum(extra_runs) FILTER (WHERE extra_type = 'wide'), 0)::int AS wides,
          COALESCE(sum(extra_runs) FILTER (WHERE extra_type = 'no_ball'), 0)::int AS "noBalls",
          COALESCE(sum(extra_runs) FILTER (WHERE extra_type = 'bye'), 0)::int AS byes,
          COALESCE(sum(extra_runs) FILTER (WHERE extra_type = 'leg_bye'), 0)::int AS "legByes"
   FROM balls WHERE ${WHERE} GROUP BY innings ORDER BY innings`);

export const wickets = (db: Pool, c: MatchContext, round: number, innings: number) => rowsOf<WicketLine>(db, c, round,
  `SELECT innings, dismissed AS player, wicket_kind AS kind, bowler, inn_runs AS runs, inn_wickets AS wickets, inn_legal_balls AS balls
   FROM balls WHERE ${WHERE} AND innings = $4 AND wicket_kind IS NOT NULL ORDER BY seq`, innings);

export const overs = (db: Pool, c: MatchContext, round: number, innings: number) => rowsOf<OverLine>(db, c, round,
  `SELECT innings, over_idx AS over, sum(total_runs)::int AS runs, count(wicket_kind)::int AS wickets, min(bowler) AS bowler,
          (count(*) FILTER (WHERE legal))::int AS legal
   FROM balls WHERE ${WHERE} AND innings = $4 GROUP BY innings, over_idx ORDER BY over_idx`, innings);

// Runs (extras included, as a scorecard counts them) and legal balls since the last wicket of the innings.
export const partnership = async (db: Pool, c: MatchContext, round: number, innings: number): Promise<{ runs: number; balls: number }> =>
  (await rowsOf<{ runs: number; balls: number }>(db, c, round,
    `SELECT COALESCE(sum(total_runs), 0)::int AS runs, (count(*) FILTER (WHERE legal))::int AS balls FROM balls
     WHERE ${WHERE} AND innings = $4
       AND seq > COALESCE((SELECT max(seq) FROM balls WHERE ${WHERE} AND innings = $4 AND wicket_kind IS NOT NULL), 0)`, innings))[0]!;
