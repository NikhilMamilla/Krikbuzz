import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../src/auth/password';
import { call, startApp, uniqueEmail } from './helpers';

let app: FastifyInstance;
let url: string;
beforeAll(async () => ({ app, url } = await startApp())); // configured cost: N=2048
afterAll(async () => app.close());

const hashOf = async (email: string) => (await app.db.query('SELECT password_hash FROM users WHERE email = $1', [email])).rows[0].password_hash as string;

async function insertWithCost(N: number) {
  const email = uniqueEmail('rh');
  await app.db.query("INSERT INTO users (email, name, password_hash) VALUES ($1, 'R', $2)", [email, await hashPassword('longenough1', { N, r: 8, p: 1 })]);
  return email;
}
const waitFor = async (check: () => Promise<boolean>) => {
  for (let i = 0; i < 50; i++) {
    if (await check()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
};

describe('login-time rehash', () => {
  it('upgrades a hash made with a weaker cost, and the password still works', async () => {
    const email = await insertWithCost(1024);
    expect((await call(url, 'POST', '/api/auth/login', { email, password: 'longenough1' })).status).toBe(200);
    expect(await waitFor(async () => (await hashOf(email)).startsWith('scrypt$2048$8$1$'))).toBe(true);
    expect((await call(url, 'POST', '/api/auth/login', { email, password: 'longenough1' })).status).toBe(200);
  });

  it('leaves a stronger hash alone', async () => {
    const email = await insertWithCost(4096);
    const before = await hashOf(email);
    await call(url, 'POST', '/api/auth/login', { email, password: 'longenough1' });
    await new Promise((r) => setTimeout(r, 400));
    expect(await hashOf(email)).toBe(before);
  });

  it('does not rehash after a failed login', async () => {
    const email = await insertWithCost(1024);
    const before = await hashOf(email);
    expect((await call(url, 'POST', '/api/auth/login', { email, password: 'wrong-password' })).status).toBe(401);
    await new Promise((r) => setTimeout(r, 400));
    expect(await hashOf(email)).toBe(before);
  });
});
