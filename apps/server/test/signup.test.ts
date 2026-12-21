import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { authResponseSchema, errorBodySchema } from '@krikbuzz/shared';
import { call, startApp, uniqueEmail } from './helpers';

let app: FastifyInstance;
let url: string;
beforeAll(async () => ({ app, url } = await startApp()));
afterAll(async () => app.close());

const signup = (body: unknown) => call(url, 'POST', '/api/auth/signup', body);
const valid = () => ({ email: uniqueEmail('s'), password: 'longenough1', name: 'Ann' });

describe('POST /api/auth/signup', () => {
  it('returns 201 {token,user} with exactly the four public user fields', async () => {
    const body = valid();
    const res = await signup(body);
    expect(res.status).toBe(201);
    const parsed = authResponseSchema.parse(res.json);
    expect(Object.keys(res.json).sort()).toEqual(['token', 'user']);
    expect(Object.keys(parsed.user).sort()).toEqual(['email', 'id', 'name', 'role']);
    expect(parsed.user).toMatchObject({ email: body.email, name: 'Ann', role: 'fan' });
  });

  it('never returns or stores the password in a recognisable form', async () => {
    const body = valid();
    const res = await signup(body);
    expect(res.text).not.toContain(body.password);
    expect(res.text).not.toMatch(/scrypt\$|password/i);
  });

  it('ignores a role in the body: signup always creates a fan', async () => {
    const res = await signup({ ...valid(), role: 'admin' });
    expect(res.status).toBe(201);
    expect(res.json.user.role).toBe('fan');
  });

  it('normalises the email (trim, lower-case) and trims the name', async () => {
    const email = uniqueEmail('Mixed');
    const res = await signup({ email: `  ${email.toUpperCase()} `, password: 'longenough1', name: '  Bo  ' });
    expect(res.status).toBe(201);
    expect(res.json.user).toMatchObject({ email: email.toLowerCase(), name: 'Bo' });
  });

  it('returns 409 EMAIL_TAKEN for a duplicate, also with different letter case', async () => {
    const body = valid();
    expect((await signup(body)).status).toBe(201);
    for (const email of [body.email, body.email.toUpperCase()]) {
      const dup = await signup({ ...body, email });
      expect(dup.status).toBe(409);
      expect(errorBodySchema.parse(dup.json).code).toBe('EMAIL_TAKEN');
    }
  });

  it.each([
    ['missing body', undefined],
    ['empty object', {}],
    ['bad email', { ...valid(), email: 'not-an-email' }],
    ['email over 254 chars', { ...valid(), email: `${'a'.repeat(250)}@b.co` }],
    ['password too short', { ...valid(), password: 'short' }],
    ['password over 128 chars', { ...valid(), password: 'p'.repeat(129) }],
    ['blank name', { ...valid(), name: '   ' }],
    ['name over 60 chars', { ...valid(), name: 'n'.repeat(61) }],
    ['non-string password', { ...valid(), password: 12345678 }],
  ])('returns 400 VALIDATION_ERROR for %s', async (_n, body) => {
    const res = await signup(body);
    expect(res.status).toBe(400);
    expect(res.json.code).toBe('VALIDATION_ERROR');
    expect(res.json.error.length).toBeGreaterThan(5);
  });

  it('returns 400 for malformed JSON and 413 for a body over 16 KB, both as {error,code}', async () => {
    const bad = await signup('{"email": ');
    expect(bad.status).toBe(400);
    expect(errorBodySchema.safeParse(bad.json).success).toBe(true);
    const big = await signup({ ...valid(), name: 'x'.repeat(20_000) });
    expect(big.status).toBe(413);
    expect(big.json.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('concurrent signups with the same email create exactly one user', async () => {
    const body = valid();
    const results = await Promise.all(Array.from({ length: 8 }, () => signup(body)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(7);
    const { rows } = await app.db.query('SELECT count(*)::int AS n FROM users WHERE email = $1', [body.email]);
    expect(rows[0].n).toBe(1);
  });

  it('stores a scrypt hash, not the password', async () => {
    const body = valid();
    await signup(body);
    const { rows } = await app.db.query('SELECT password_hash FROM users WHERE email = $1', [body.email]);
    expect(rows[0].password_hash).toMatch(/^scrypt\$1024\$8\$1\$/);
    expect(rows[0].password_hash).not.toContain(body.password);
  });
});
