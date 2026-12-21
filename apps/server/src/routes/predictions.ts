import type { FastifyInstance } from 'fastify';
import { PATHS, predictionBodySchema } from '@krikbuzz/shared';
import { createWindowLimiter } from '../auth/rateLimit';
import { AppError, parseBody } from '../errors';
import { listMine, placePrediction, readWindow } from '../predictions/store';

const BODY_LIMIT = 2 * 1024;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

export function registerPredictionRoutes(app: FastifyInstance, limits: { perUserPerMin: number }): void {
  const byUser = createWindowLimiter(limits.perUserPerMin, 60_000);
  const base = `${PATHS.matches}/:id`;

  app.post<{ Params: { id: string } }>(`${base}/predictions`, { preHandler: app.requireAuth, bodyLimit: BODY_LIMIT }, async (req, reply) => {
    const userId = req.user!.id;
    const wait = byUser.retryAfter(userId);
    if (wait) throw new AppError(429, 'RATE_LIMITED', 'Too many predictions, slow down', { 'Retry-After': String(wait) });
    byUser.record(userId);
    const body = parseBody(predictionBodySchema, req.body);
    const placed = await placePrediction(app.db, { userId, matchId: req.params.id, innings: body.innings, over: body.over, bucket: body.bucket });
    app.leaderboard.invalidate(req.params.id); // a new name may now belong on the board
    return reply.code(201).send({ prediction: { id: placed.id, round: placed.round, innings: placed.innings, over: placed.over, bucket: placed.bucket, status: placed.status } });
  });

  app.get<{ Params: { id: string } }>(`${base}/predictions/me`, { preHandler: app.requireAuth }, async (req) => {
    await assertMatch(app, req.params.id);
    return { predictions: await listMine(app.db, req.params.id, req.user!.id) };
  });

  app.get<{ Params: { id: string } }>(`${base}/prediction-window`, async (req) => ({ matchId: req.params.id, ...(await readWindow(app.db, req.params.id)) }));

  app.get<{ Params: { id: string }; Querystring: { limit?: string } }>(`${base}/leaderboard`, async (req) => {
    const raw = req.query.limit;
    if (raw !== undefined && !/^\d{1,6}$/.test(raw)) throw new AppError(400, 'VALIDATION_ERROR', 'limit must be a positive integer');
    const limit = raw === undefined ? DEFAULT_LIMIT : Math.min(MAX_LIMIT, Number(raw));
    if (limit < 1) throw new AppError(400, 'VALIDATION_ERROR', 'limit must be a positive integer');
    await assertMatch(app, req.params.id);
    return { leaderboard: await app.leaderboard.get(req.params.id, limit) };
  });
}

async function assertMatch(app: FastifyInstance, id: string): Promise<void> {
  const { rowCount } = await app.db.query('SELECT 1 FROM matches WHERE id = $1', [id]);
  if (!rowCount) throw new AppError(404, 'MATCH_NOT_FOUND', 'Match not found');
}
