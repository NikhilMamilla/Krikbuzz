import type { FastifyInstance } from 'fastify';
import { chatBodySchema, PATHS } from '@krikbuzz/shared';
import { createWindowLimiter } from '../auth/rateLimit';
import { moderateByRules } from '../chat/rules';
import { insertMessage, listMessages } from '../chat/store';
import { AppError, parseBody } from '../errors';

const BODY_LIMIT = 4 * 1024; // 500 characters is at most 2 KB of UTF-8 plus JSON around it
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

// Order of checks on a post: token (401), body shape (400, not counted), rate limit (429, counted on arrival, before
// any moderation, so blocked attempts count too), match (404), rules (422), model (422, fails open), then store,
// broadcast and answer. A blocked message is never stored and never broadcast; the 422 does not repeat the text.
export function registerChatRoutes(app: FastifyInstance, limits: { max: number; windowMs: number }): void {
  // In memory, one instance: the count is lost on restart and not shared between instances (documented trade-off).
  const byUser = createWindowLimiter(limits.max, limits.windowMs);
  const base = `${PATHS.matches}/:id/chat`;
  const blocked = () => new AppError(422, 'CONTENT_BLOCKED', 'This message was blocked by chat moderation');

  app.post<{ Params: { id: string } }>(base, { preHandler: app.requireAuth, bodyLimit: BODY_LIMIT }, async (req, reply) => {
    const userId = req.user!.id;
    const { text } = parseBody(chatBodySchema, req.body);
    // No await between the check and the record, so concurrent requests can not both see room for the last slot.
    const wait = byUser.retryAfter(userId);
    if (wait) throw new AppError(429, 'RATE_LIMITED', 'You are sending messages too fast, wait a moment', { 'Retry-After': String(wait) });
    byUser.record(userId);
    await assertMatch(app, req.params.id);
    if (moderateByRules(text).blocked) throw blocked();
    if ((await app.moderator.check(text)).blocked) throw blocked();
    const message = await insertMessage(app.db, req.params.id, userId, text);
    app.bus.emit(req.params.id, { type: 'chat', matchId: req.params.id, message });
    return reply.code(201).send({ message });
  });

  app.get<{ Params: { id: string }; Querystring: { limit?: string; before?: string } }>(base, async (req) => {
    const { limit: rawLimit, before } = req.query;
    if (rawLimit !== undefined && !/^\d{1,6}$/.test(rawLimit)) throw new AppError(400, 'VALIDATION_ERROR', 'limit must be a positive integer');
    if (before !== undefined && !/^\d{1,18}$/.test(before)) throw new AppError(400, 'VALIDATION_ERROR', 'before must be a message id');
    const limit = rawLimit === undefined ? DEFAULT_LIMIT : Math.min(MAX_LIMIT, Number(rawLimit));
    if (limit < 1) throw new AppError(400, 'VALIDATION_ERROR', 'limit must be a positive integer');
    await assertMatch(app, req.params.id);
    return listMessages(app.db, req.params.id, limit, before);
  });
}

async function assertMatch(app: FastifyInstance, id: string): Promise<void> {
  const { rowCount } = await app.db.query('SELECT 1 FROM matches WHERE id = $1', [id]);
  if (!rowCount) throw new AppError(404, 'MATCH_NOT_FOUND', 'Match not found');
}
