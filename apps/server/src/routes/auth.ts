import type { FastifyInstance } from 'fastify';
import { PATHS, signupBodySchema } from '@krikbuzz/shared';
import { insertUser, publicUser } from '../users';
import { parseBody } from '../errors';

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
}
