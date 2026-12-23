import type { FastifyInstance } from 'fastify';
import { BALLS_PAGE_LIMIT, PATHS, type Score } from '@krikbuzz/shared';
import { AppError } from '../errors';
import { ScorecardService } from '../scorecard';
import { readBalls } from '../sim/ballStore';
import { readSummaries } from '../summary/service';

const ZERO_SCORE: Score = { runs: 0, wickets: 0, legalBalls: 0, overs: '0.0', runRate: 0 };
const MAX_SEQ = 2_147_483_647; // balls.seq is a 32-bit integer

interface MatchRow {
  id: string; title: string; team_a: string; team_b: string; status: string; round: number; innings: number; last_seq: number;
  sim_state: { last?: { score?: Score } | null } | null;
}

const summary = (r: MatchRow) => ({
  id: r.id, title: r.title, teamA: r.team_a, teamB: r.team_b, status: r.status,
  innings: r.innings, round: r.round, score: r.sim_state?.last?.score ?? ZERO_SCORE, lastSeq: r.last_seq,
});

const notFound = () => new AppError(404, 'MATCH_NOT_FOUND', 'Match not found');

// Reads need no token (rule 20). Every ball returned is already committed: the rows come straight from the table.
export function registerMatchRoutes(app: FastifyInstance): void {
  const scorecards = new ScorecardService(app.db);

  app.get(PATHS.matches, async () => {
    const { rows } = await app.db.query<MatchRow>(
      'SELECT id, title, team_a, team_b, status, round, innings, last_seq, sim_state FROM matches ORDER BY id',
    );
    return { matches: rows.map(summary) };
  });

  app.get<{ Params: { id: string } }>(`${PATHS.matches}/:id`, async (req) => {
    const { rows } = await app.db.query<MatchRow & { first_seq: number | null }>(
      `SELECT id, title, team_a, team_b, status, round, innings, last_seq, sim_state,
              (SELECT min(seq) FROM balls WHERE match_id = matches.id) AS first_seq
       FROM matches WHERE id = $1`,
      [req.params.id],
    );
    if (!rows[0]) throw notFound();
    return { ...summary(rows[0]), firstSeq: rows[0].first_seq ?? 0 };
  });

  app.get<{ Params: { id: string } }>(`${PATHS.matches}/:id/scorecard`, async (req) => {
    const card = await scorecards.get(req.params.id);
    if (!card) throw notFound();
    return card;
  });

  app.get<{ Params: { id: string } }>(`${PATHS.matches}/:id/summaries`, async (req) => {
    const summaries = await readSummaries(app.db, req.params.id);
    if (summaries.length === 0) {
      const known = await app.db.query('SELECT 1 FROM matches WHERE id = $1', [req.params.id]);
      if (known.rowCount === 0) throw notFound();
    }
    return { summaries };
  });

  app.get<{ Params: { id: string }; Querystring: { since?: string } }>(`${PATHS.matches}/:id/balls`, async (req) => {
    const raw = req.query.since;
    if (raw !== undefined && !(/^\d{1,10}$/.test(raw) && Number(raw) <= MAX_SEQ)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'since must be a non-negative integer');
    }
    const since = raw === undefined ? 0 : Number(raw);
    const { balls, hasMore } = await readBalls(app.db, req.params.id, since, BALLS_PAGE_LIMIT);
    if (balls.length === 0) {
      // Empty is only suspicious when the match does not exist; one more lookup, only on the empty path.
      const known = await app.db.query('SELECT 1 FROM matches WHERE id = $1', [req.params.id]);
      if (known.rowCount === 0) throw notFound();
    }
    app.commentary.onViewer(req.params.id, true); // reading balls counts as watching; it starts work but never waits for it
    return { balls, hasMore, nextSince: balls.length ? balls[balls.length - 1]!.seq : since };
  });
}
