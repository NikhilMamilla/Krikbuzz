import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app';
import { loadConfig } from '../src/config';
import { TEST_DB_URL } from './db';

export const TEST_JWT_SECRET = 'test-secret-test-secret-test-secret-0123';

export const uniqueEmail = (tag = 'u') => `${tag}-${randomBytes(6).toString('hex')}@krikbuzz.test`;

export async function call(url: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${url}${path}`, {
    method,
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await res.text();
  let json: unknown;
  try { json = JSON.parse(text); } catch { json = undefined; }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- tests read nested fields freely
  return { status: res.status, json: json as Record<string, any>, text, headers: res.headers };
}

export async function startApp(extra: Record<string, string> = {}, opts: Parameters<typeof buildApp>[1] = {}): Promise<{ app: FastifyInstance; url: string; wsUrl: string }> {
  const config = loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent', DATABASE_URL: TEST_DB_URL, DB_POOL_MAX: '2', JWT_SECRET: TEST_JWT_SECRET, SCRYPT_N: '2048', AUTH_RATE_IP_PER_MIN: '1000', AUTH_RATE_EMAIL_FAILS_PER_MIN: '1000', ...extra });
  const app = buildApp(config, opts);
  await app.listen({ port: 0, host: '127.0.0.1' });
  const { port } = app.server.address() as { port: number };
  return { app, url: `http://127.0.0.1:${port}`, wsUrl: `ws://127.0.0.1:${port}` };
}
