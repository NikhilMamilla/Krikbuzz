import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { authResponseSchema, errorBodySchema } from '@krikbuzz/shared';
import { call, startApp, uniqueEmail } from './helpers';

let app: FastifyInstance;
let url: string;
const email = uniqueEmail('login');
const password = 'longenough1';
beforeAll(async () => {
  ({ app, url } = await startApp());
  await call(url, 'POST', '/api/auth/signup', { email, password, name: 'Lou' });
});
afterAll(async () => app.close());

const login = (body: unknown) => call(url, 'POST', '/api/auth/login', body);

describe('POST /api/auth/login', () => {
  it('signup then login round trip returns 200 {token,user} for the same user', async () => {
    const signedUp = await call(url, 'POST', '/api/auth/signup', { email: uniqueEmail('rt'), password, name: 'Rae' });
    const res = await login({ email: signedUp.json.user.email, password });
    expect(res.status).toBe(200);
    const parsed = authResponseSchema.parse(res.json);
    expect(Object.keys(parsed.user).sort()).toEqual(['email', 'id', 'name', 'role']);
    expect(parsed.user.id).toBe(signedUp.json.user.id);
    expect(res.text).not.toMatch(/scrypt\$|password/i);
  });

  it('accepts the email in any letter case, with surrounding spaces', async () => {
    expect((await login({ email: `  ${email.toUpperCase()} `, password })).status).toBe(200);
  });

  it('wrong password and unknown email give the same 401 body', async () => {
    const wrong = await login({ email, password: 'not-the-password' });
    const unknown = await login({ email: uniqueEmail('nobody'), password });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(errorBodySchema.parse(wrong.json)).toEqual({ error: 'Invalid email or password', code: 'INVALID_CREDENTIALS' });
    expect(unknown.json).toEqual(wrong.json);
  });

  it.each([
    ['missing body', undefined],
    ['bad email', { email: 'nope', password }],
    ['empty password', { email, password: '' }],
    ['password over 128 chars', { email, password: 'p'.repeat(129) }],
  ])('returns 400 VALIDATION_ERROR for %s', async (_n, body) => {
    const res = await login(body);
    expect(res.status).toBe(400);
    expect(res.json.code).toBe('VALIDATION_ERROR');
  });
});
