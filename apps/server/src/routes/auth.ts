import type { FastifyInstance, FastifyRequest } from 'fastify';
import { PATHS, loginBodySchema, signupBodySchema } from '@krikbuzz/shared';
import { findUserByEmail, findUserById, insertUser, publicUser } from '../users';
import { createWindowLimiter } from '../auth/rateLimit';
import { clientIp } from '../clientIp';
import { AppError, parseBody } from '../errors';

const AUTH_BODY_LIMIT = 16 * 1024;

const tooMany = (seconds: number) =>
  new AppError(429, 'RATE_LIMITED', 'Too many attempts, try again later', { 'Retry-After': String(seconds) });

export function registerAuthRoutes(app: FastifyInstance, limits: { ipPerMin: number; emailFailsPerMin: number; trustProxy: boolean }): void {
  const byIp = createWindowLimiter(limits.ipPerMin, 60_000);
  const failedByEmail = createWindowLimiter(limits.emailFailsPerMin, 60_000);

  // Every signup and login attempt counts against the caller's IP.
  const checkIp = (req: FastifyRequest) => {
    const ip = clientIp(req.raw, limits.trustProxy);
    const wait = byIp.retryAfter(ip);
    if (wait) throw tooMany(wait);
    byIp.record(ip);
  };
  app.post(PATHS.signup, { bodyLimit: AUTH_BODY_LIMIT }, async (req, reply) => {
    checkIp(req);
    const body = parseBody(signupBodySchema, req.body);
    const passwordHash = await app.passwords.hash(body.password);
    // role is never read from the request: signup always creates a fan
    const user = publicUser(await insertUser(app.db, { email: body.email, name: body.name, passwordHash, role: 'fan' }));
    const token = await app.tokens.sign({ id: user.id, role: user.role });
    return reply.code(201).send({ token, user });
  });

  app.post(PATHS.login, { bodyLimit: AUTH_BODY_LIMIT }, async (req, reply) => {
    checkIp(req);
    const body = parseBody(loginBodySchema, req.body);
    const wait = failedByEmail.retryAfter(body.email);
    if (wait) throw tooMany(wait);
    const row = await findUserByEmail(app.db, body.email);
    // An unknown email still runs a full hash comparison, so response time does not reveal which emails exist.
    const ok = row ? await app.passwords.verify(body.password, row.password_hash) : await app.passwords.verifyUnknownUser(body.password);
    if (!row || !ok) {
      failedByEmail.record(body.email); // counted for unknown emails too, so the limit reveals nothing
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
    }
    if (app.passwords.needsRehash(row.password_hash)) {
      // Upgrade a hash made with weaker settings; best effort, never delays or fails the login.
      // The WHERE clause keeps a concurrent password change from being overwritten.
      void app.passwords
        .hash(body.password)
        .then((h) => app.db.query('UPDATE users SET password_hash = $1 WHERE id = $2 AND password_hash = $3', [h, row.id, row.password_hash]))
        .catch(() => undefined);
    }
    const user = publicUser(row);
    return reply.send({ token: await app.tokens.sign({ id: user.id, role: user.role }), user });
  });

  app.get(PATHS.me, { preHandler: app.requireAuth }, async (req) => {
    const row = await findUserById(app.db, req.user!.id);
    if (!row) throw new AppError(401, 'UNAUTHORIZED', 'Missing or invalid token');
    return { user: publicUser(row) };
  });
}
