import type { FastifyInstance } from 'fastify';
import { PATHS, pushEndpointSchema, pushSubscribeSchema } from '@krikbuzz/shared';
import { createWindowLimiter } from '../auth/rateLimit';
import { AppError, parseBody } from '../errors';
import { areBrowserKeys, isPushEndpoint } from '../push/target';

const BODY_LIMIT = 4 * 1024;
const SUBSCRIBES_PER_MIN = 20;
const TESTS_PER_MIN = 5;

export function registerPushRoutes(app: FastifyInstance): void {
  const limiters = { subscribe: createWindowLimiter(SUBSCRIBES_PER_MIN, 60_000), test: createWindowLimiter(TESTS_PER_MIN, 60_000) };
  const opts = { preHandler: app.requireAuth, bodyLimit: BODY_LIMIT };

  const limit = (kind: keyof typeof limiters, userId: string) => {
    const wait = limiters[kind].retryAfter(userId);
    if (wait) throw new AppError(429, 'RATE_LIMITED', 'Too many requests, wait a moment', { 'Retry-After': String(wait) });
    limiters[kind].record(userId);
  };
  const enabled = () => {
    if (!app.push.publicKey) throw new AppError(503, 'PUSH_DISABLED', 'Notifications are not set up on this server');
  };

  // The browser needs the public key to subscribe. null: the server has no keys and the page hides the feature.
  app.get(PATHS.pushKey, async () => ({ publicKey: app.push.publicKey }));

  app.post(PATHS.pushSubscribe, opts, async (req, reply) => {
    enabled();
    limit('subscribe', req.user!.id);
    const sub = parseBody(pushSubscribeSchema, req.body);
    if (!isPushEndpoint(sub.endpoint)) throw new AppError(400, 'VALIDATION_ERROR', 'endpoint: must be the https address of a known browser push service');
    if (!areBrowserKeys(sub.keys)) throw new AppError(400, 'VALIDATION_ERROR', 'keys: must be the keys of a browser subscription');
    if (!(await app.push.subscribe(req.user!.id, sub))) throw new AppError(401, 'UNAUTHORIZED', 'Missing or invalid token');
    return reply.code(201).send({ subscribed: true });
  });

  // Works without keys too, so somebody can always leave. The same answer whether or not the row existed.
  app.delete(PATHS.pushSubscribe, opts, async (req) => {
    const { endpoint } = parseBody(pushEndpointSchema, req.body);
    await app.push.unsubscribe(req.user!.id, endpoint);
    return { subscribed: false };
  });

  app.post(PATHS.pushTest, opts, async (req) => {
    enabled();
    limit('test', req.user!.id);
    const { endpoint } = parseBody(pushEndpointSchema, req.body);
    const outcome = await app.push.test(req.user!.id, endpoint);
    if (outcome === 'unknown' || outcome === 'gone') throw new AppError(404, 'SUBSCRIPTION_NOT_FOUND', 'This browser is no longer subscribed. Turn wicket alerts on again.');
    if (outcome === 'failed') throw new AppError(503, 'PUSH_FAILED', 'The notification service did not accept the message. Try again in a moment.');
    return { sent: true };
  });
}
