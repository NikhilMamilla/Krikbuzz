import type { FastifyInstance } from 'fastify';
import { PATHS, loginBodySchema, signupBodySchema } from '@krikbuzz/shared';
import { findUserByEmail, findUserById, insertUser, publicUser } from '../users';
import { AppError, parseBody } from '../errors';

const AUTH_BODY_LIMIT = 16 * 1024;

export function registerAuthRoutes(app: FastifyInstance): void {
  app.post(PATHS.signup, { bodyLimit: AUTH_BODY_LIMIT }, async (req, reply) => {
    const body = parseBody(signupBodySchema, req.body);
    const passwordHash = await app.passwords.hash(body.password);
    // role is never read from the request: signup always creates a fan
    const user = publicUser(await insertUser(app.db, { email: body.email, name: body.name, passwordHash, role: 'fan' }));
    const token = await app.tokens.sign({ id: user.id, role: user.role });
    return reply.code(201).send({ token, user });
  });

  app.post(PATHS.login, { bodyLimit: AUTH_BODY_LIMIT }, async (req, reply) => {
    const body = parseBody(loginBodySchema, req.body);
    const row = await findUserByEmail(app.db, body.email);
    // An unknown email still runs a full hash comparison, so response time does not reveal which emails exist.
    const ok = row ? await app.passwords.verify(body.password, row.password_hash) : await app.passwords.verifyUnknownUser(body.password);
    if (!row || !ok) throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
    const user = publicUser(row);
    return reply.send({ token: await app.tokens.sign({ id: user.id, role: user.role }), user });
  });

  app.get(PATHS.me, { preHandler: app.requireAuth }, async (req) => {
    const row = await findUserById(app.db, req.user!.id);
    if (!row) throw new AppError(401, 'UNAUTHORIZED', 'Missing or invalid token');
    return { user: publicUser(row) };
  });
}
