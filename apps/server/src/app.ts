import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import type { ErrorBody } from '@krikbuzz/shared';
import type { Config } from './config';
import { createPool } from './db/pool';
import { registerHealthRoutes } from './routes/health';
import { attachWebSocket } from './ws';

declare module 'fastify' {
  interface FastifyInstance {
    db: Pool;
  }
}

const API_OR_WS = /^\/(api|ws)(\/|\?|$)/;

// Builds the app without listening, so tests can start it on a random port.
export function buildApp(config: Config): FastifyInstance {
  const app = Fastify({
    logger: { level: config.LOG_LEVEL, redact: ['req.headers.authorization', 'req.headers.cookie'] },
    requestIdHeader: 'x-request-id',
    genReqId: () => randomUUID(),
  });

  const pool = createPool(config.DATABASE_URL, config.DB_POOL_MAX);
  app.decorate('db', pool);
  app.addHook('onClose', async () => {
    await pool.end();
  });
  app.addHook('onSend', async (req, reply) => {
    reply.header('x-request-id', req.id);
  });

  registerHealthRoutes(app);
  attachWebSocket(app);
  registerWeb(app, config);
  return app;
}

// Serves the built SPA when it exists. API and WS paths always get JSON 404s, never index.html.
function registerWeb(app: FastifyInstance, config: Config): void {
  const webDist = config.WEB_DIST ?? join(__dirname, '..', '..', 'web', 'dist');
  const hasWeb = existsSync(join(webDist, 'index.html'));
  if (hasWeb) void app.register(fastifyStatic, { root: webDist });

  app.setNotFoundHandler((req, reply) => {
    const isRead = req.method === 'GET' || req.method === 'HEAD';
    if (hasWeb && isRead && !API_OR_WS.test(req.url)) return reply.sendFile('index.html');
    const body: ErrorBody = { error: 'Not found', code: 'NOT_FOUND' };
    return reply.code(404).send(body);
  });
}

