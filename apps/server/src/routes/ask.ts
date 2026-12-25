import type { FastifyInstance, FastifyRequest } from 'fastify';
import { askBodySchema, PATHS } from '@krikbuzz/shared';
import { createWindowLimiter } from '../auth/rateLimit';
import { clientIp } from '../clientIp';
import { AppError, parseBody } from '../errors';

const BODY_LIMIT = 4 * 1024;

// No account needed: the limit is per user with a valid token, otherwise per IP. A bad token counts as no token.
export function registerAskRoute(app: FastifyInstance, limits: { max: number; windowMs: number; trustProxy: boolean }): void {
  const limiter = createWindowLimiter(limits.max, limits.windowMs);

  const caller = async (req: FastifyRequest): Promise<string> => {
    const token = /^Bearer (\S+)$/i.exec(req.headers.authorization ?? '')?.[1];
    const claims = token ? await app.tokens.verify(token) : null;
    return claims ? `user:${claims.id}` : `ip:${clientIp(req.raw, limits.trustProxy)}`;
  };

  app.post<{ Params: { id: string } }>(`${PATHS.matches}/:id/ask`, { bodyLimit: BODY_LIMIT }, async (req) => {
    const { question } = parseBody(askBodySchema, req.body);
    const key = await caller(req);
    const wait = limiter.retryAfter(key);
    if (wait) throw new AppError(429, 'RATE_LIMITED', 'You are asking too fast, wait a moment', { 'Retry-After': String(wait) });
    limiter.record(key);
    const out = await app.ask.ask(req.params.id, question);
    if (out.status === 'no_match') throw new AppError(404, 'MATCH_NOT_FOUND', 'Match not found');
    if (out.status === 'unavailable') throw new AppError(503, 'AI_UNAVAILABLE', 'The assistant is not available right now. Common questions such as "What is the score?" still work.');
    return out.result;
  });
}
