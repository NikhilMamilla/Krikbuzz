import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { boot } from '../src/boot';
import { loadConfig } from '../src/config';
import { TEST_DB_URL } from './db';
import { TEST_JWT_SECRET, call, uniqueEmail } from './helpers';

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

const seedEnv = () => ({
  ADMIN_EMAIL: uniqueEmail('boot-admin'), ADMIN_PASSWORD: 'admin-pass-1', FAN_EMAIL: uniqueEmail('boot-fan'), FAN_PASSWORD: 'fan-pass-12',
});
const cfg = (extra: Record<string, string>) =>
  loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent', DATABASE_URL: TEST_DB_URL, DB_POOL_MAX: '3', JWT_SECRET: TEST_JWT_SECRET, ...extra });
const where = (a: FastifyInstance) => `http://127.0.0.1:${(a.server.address() as { port: number }).port}`;

describe('boot', () => {
  it('answers /api/health while the seed is still running, then the seeded logins work', async () => {
    const env = seedEnv();
    // a heavy hash cost makes seeding take long enough to observe
    const b = await boot(cfg({ SEED_USERS: 'true', SCRYPT_N: '32768', ...env }), { port: 0, host: '127.0.0.1' });
    app = b.app;
    let seedDone = false;
    void b.seeded.then(() => (seedDone = true));
    const health = await call(where(app), 'GET', '/api/health');
    expect(health.json).toEqual({ status: 'ok' });
    expect(seedDone).toBe(false); // health was answered before seeding finished

    expect(await b.seeded).toEqual({ [env.ADMIN_EMAIL]: 'created', [env.FAN_EMAIL]: 'created' });
    const login = await call(where(app), 'POST', '/api/auth/login', { email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD });
    expect(login.status).toBe(200);
    expect(login.json.user.role).toBe('admin');
  });

  it('a second boot with the same settings leaves the accounts unchanged', async () => {
    const env = seedEnv();
    const settings = { SEED_USERS: 'true', SCRYPT_N: '1024', ...env };
    const first = await boot(cfg(settings), { port: 0, host: '127.0.0.1' });
    await first.seeded;
    await first.app.close();
    const second = await boot(cfg(settings), { port: 0, host: '127.0.0.1' });
    app = second.app;
    expect(await second.seeded).toEqual({ [env.ADMIN_EMAIL]: 'unchanged', [env.FAN_EMAIL]: 'unchanged' });
    const { rows } = await app.db.query('SELECT count(*)::int AS n FROM users WHERE email = ANY($1)', [[env.ADMIN_EMAIL, env.FAN_EMAIL]]);
    expect(rows[0].n).toBe(2);
  });

  it('a seed failure is logged, not thrown: the server keeps answering', async () => {
    const b = await boot(
      cfg({ SEED_USERS: 'true', SCRYPT_N: '1024', DATABASE_URL: 'postgres://nobody:x@127.0.0.1:1/none', ...seedEnv() }),
      { port: 0, host: '127.0.0.1' },
    );
    app = b.app;
    expect(await b.seeded).toBeNull();
    expect((await call(where(app), 'GET', '/api/health')).status).toBe(200);
  });

  it('without SEED_USERS nothing is seeded', async () => {
    const b = await boot(cfg({}), { port: 0, host: '127.0.0.1' });
    app = b.app;
    expect(await b.seeded).toBeNull();
  });
});
