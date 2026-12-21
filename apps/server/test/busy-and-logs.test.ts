import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { loadConfig } from '../src/config';
import { TEST_DB_URL } from './db';
import { TEST_JWT_SECRET, call, startApp, uniqueEmail } from './helpers';

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

describe('hash limiter at the HTTP layer', () => {
  it('answers 503 BUSY with Retry-After when hashing is saturated, and recovers', async () => {
    // one hash at a time, nobody may wait, and a heavy cost so requests overlap
    const s = await startApp({ HASH_CONCURRENCY: '1', HASH_QUEUE_MAX: '0', SCRYPT_N: '32768' });
    app = s.app;
    const results = await Promise.all(
      Array.from({ length: 6 }, () => call(s.url, 'POST', '/api/auth/signup', { email: uniqueEmail('busy'), password: 'longenough1', name: 'B' })),
    );
    const busy = results.filter((r) => r.status === 503);
    expect(results.filter((r) => r.status === 201).length).toBeGreaterThanOrEqual(1);
    expect(busy.length).toBeGreaterThanOrEqual(1);
    expect(busy[0]!.json).toEqual({ error: 'The server is busy, try again shortly', code: 'BUSY' });
    expect(Number(busy[0]!.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
    // once the burst is over, a normal request works again
    expect((await call(s.url, 'POST', '/api/auth/signup', { email: uniqueEmail('busy'), password: 'longenough1', name: 'B' })).status).toBe(201);
  });
});

describe('logging', () => {
  it('never writes passwords, hashes or tokens to the log', async () => {
    const lines: string[] = [];
    const logStream = new Writable({ write(chunk, _e, cb) { lines.push(chunk.toString()); cb(); } });
    const config = loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'trace', DATABASE_URL: TEST_DB_URL, DB_POOL_MAX: '2', JWT_SECRET: TEST_JWT_SECRET, SCRYPT_N: '1024' });
    app = buildApp(config, { logStream });
    await app.listen({ port: 0, host: '127.0.0.1' });
    const url = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;

    const password = 'Sup3r-Secret-Passw0rd!';
    const email = uniqueEmail('log');
    const signup = await call(url, 'POST', '/api/auth/signup', { email, password, name: 'L' });
    await call(url, 'POST', '/api/auth/login', { email, password });
    await call(url, 'POST', '/api/auth/login', { email, password: `${password}-wrong` });
    await call(url, 'GET', '/api/auth/me', undefined, { authorization: `Bearer ${signup.json.token}` });
    await call(url, 'POST', '/api/auth/signup', '{"password":"Sup3r-Secret-Passw0rd!"'); // malformed JSON containing the password

    const { rows } = await app.db.query('SELECT password_hash FROM users WHERE email = $1', [email]);
    const log = lines.join('');
    expect(lines.length).toBeGreaterThan(5); // the logger really was on
    expect(log).not.toContain(password);
    expect(log).not.toContain(rows[0].password_hash);
    expect(log).not.toContain(signup.json.token);
    expect(log).not.toContain(TEST_JWT_SECRET);
    // positive control: the same check does see a password when one really is logged
    app.log.info(`control ${password}`);
    expect(lines.join('')).toContain(password);
  });
});
