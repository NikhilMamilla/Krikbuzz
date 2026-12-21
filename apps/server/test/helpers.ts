import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app';
import { loadConfig } from '../src/config';
import { TEST_DB_URL } from './db';

export const TEST_JWT_SECRET = 'test-secret-test-secret-test-secret-0123';

export async function startApp(extra: Record<string, string> = {}): Promise<{ app: FastifyInstance; url: string; wsUrl: string }> {
  const config = loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent', DATABASE_URL: TEST_DB_URL, DB_POOL_MAX: '2', JWT_SECRET: TEST_JWT_SECRET, ...extra });
  const app = buildApp(config);
  await app.listen({ port: 0, host: '127.0.0.1' });
  const { port } = app.server.address() as { port: number };
  return { app, url: `http://127.0.0.1:${port}`, wsUrl: `ws://127.0.0.1:${port}` };
}
