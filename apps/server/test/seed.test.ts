import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedUsers } from '../src/seed';
import { call, startApp, uniqueEmail } from './helpers';

let app: FastifyInstance;
let url: string;
beforeAll(async () => ({ app, url } = await startApp()));
afterAll(async () => app.close());

const conf = () => ({ ADMIN_EMAIL: uniqueEmail('seed-admin'), ADMIN_PASSWORD: 'admin-pass-1', FAN_EMAIL: uniqueEmail('seed-fan'), FAN_PASSWORD: 'fan-pass-12' });
const row = async (email: string) => (await app.db.query('SELECT id, role, name, password_hash FROM users WHERE email = $1', [email])).rows[0];
const login = (email: string, password: string) => call(url, 'POST', '/api/auth/login', { email, password });

describe('seedUsers', () => {
  it('creates an admin and a fan who can log in with the configured passwords', async () => {
    const c = conf();
    expect(await seedUsers(app.db, app.passwords, c)).toEqual({ [c.ADMIN_EMAIL]: 'created', [c.FAN_EMAIL]: 'created' });
    const a = await login(c.ADMIN_EMAIL, c.ADMIN_PASSWORD);
    const f = await login(c.FAN_EMAIL, c.FAN_PASSWORD);
    expect([a.json.user.role, f.json.user.role]).toEqual(['admin', 'fan']);
    expect((await call(url, 'POST', '/api/matches/demo/simulate', { action: 'stop' }, { authorization: `Bearer ${a.json.token}` })).status).toBe(409);
    expect((await call(url, 'POST', '/api/matches/demo/simulate', { action: 'stop' }, { authorization: `Bearer ${f.json.token}` })).status).toBe(403);
  });

  it('is idempotent: a second run changes nothing', async () => {
    const c = conf();
    await seedUsers(app.db, app.passwords, c);
    const before = await row(c.ADMIN_EMAIL);
    expect(await seedUsers(app.db, app.passwords, c)).toEqual({ [c.ADMIN_EMAIL]: 'unchanged', [c.FAN_EMAIL]: 'unchanged' });
    expect(await row(c.ADMIN_EMAIL)).toEqual(before);
    const { rows } = await app.db.query('SELECT count(*)::int AS n FROM users WHERE email = ANY($1)', [[c.ADMIN_EMAIL, c.FAN_EMAIL]]);
    expect(rows[0].n).toBe(2);
  });

  it('keeps an unchanged account as it is, even if its role was edited since', async () => {
    const c = conf();
    await seedUsers(app.db, app.passwords, c);
    await app.db.query("UPDATE users SET role = 'fan' WHERE email = $1", [c.ADMIN_EMAIL]);
    await seedUsers(app.db, app.passwords, c);
    expect((await row(c.ADMIN_EMAIL)).role).toBe('fan');
  });

  it('resets password and role when the configured password changed', async () => {
    const c = conf();
    await seedUsers(app.db, app.passwords, c);
    await app.db.query("UPDATE users SET role = 'fan' WHERE email = $1", [c.ADMIN_EMAIL]);
    const next = { ...c, ADMIN_PASSWORD: 'brand-new-pass-9' };
    expect((await seedUsers(app.db, app.passwords, next))[c.ADMIN_EMAIL]).toBe('updated');
    expect((await login(c.ADMIN_EMAIL, c.ADMIN_PASSWORD)).status).toBe(401);
    const ok = await login(c.ADMIN_EMAIL, next.ADMIN_PASSWORD);
    expect(ok.json.user.role).toBe('admin');
  });

  it('two instances seeding at once end with exactly one account each', async () => {
    const c = conf();
    await Promise.all([seedUsers(app.db, app.passwords, c), seedUsers(app.db, app.passwords, c)]);
    const { rows } = await app.db.query('SELECT count(*)::int AS n FROM users WHERE email = ANY($1)', [[c.ADMIN_EMAIL, c.FAN_EMAIL]]);
    expect(rows[0].n).toBe(2);
  });
});
