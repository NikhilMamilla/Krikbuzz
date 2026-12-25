import type { FastifyInstance, FastifyRequest, preHandlerAsyncHookHandler } from 'fastify';
import { AppError } from '../errors';
import { findUserById } from '../users';
import type { Role } from './tokens';

declare module 'fastify' {
  interface FastifyRequest {
    user?: { id: string; role: Role };
  }
  interface FastifyInstance {
    // Verifies the Bearer token; sets request.user from its claims. 401 if missing, malformed, expired or tampered.
    requireAuth: preHandlerAsyncHookHandler;
    // Like requireAuth, but re-reads the role from the database, so a demoted admin loses access at once.
    requireRole(role: Role): preHandlerAsyncHookHandler;
  }
}

const unauthorized = () => new AppError(401, 'UNAUTHORIZED', 'Missing or invalid token');

async function authenticate(app: FastifyInstance, req: FastifyRequest): Promise<void> {
  const match = /^Bearer (\S+)$/i.exec(req.headers.authorization ?? '');
  const claims = match ? await app.tokens.verify(match[1]!) : null;
  if (!claims) throw unauthorized();
  req.user = claims;
}

export function registerAuthGuards(app: FastifyInstance): void {
  app.decorate('requireAuth', async (req: FastifyRequest) => authenticate(app, req));

  app.decorate('requireRole', (role: Role): preHandlerAsyncHookHandler => async (req) => {
    await authenticate(app, req);
    const row = await findUserById(app.db, req.user!.id);
    if (!row) throw unauthorized(); // token outlived its user
    if (row.role !== role) throw new AppError(403, 'FORBIDDEN', 'You do not have permission to do this');
    req.user = { id: row.id, role: row.role };
  });
}
