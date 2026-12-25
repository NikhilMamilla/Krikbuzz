import { SignJWT } from 'jose';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { meResponseSchema } from '@krikbuzz/shared';
import { TEST_JWT_SECRET, call, startApp, uniqueEmail } from './helpers';

let app: FastifyInstance;
let url: string;
beforeAll(async () => ({ app, url } = await startApp()));
afterAll(async () => app.close());

const key = new TextEncoder().encode(TEST_JWT_SECRET);
const bearer = (t: string) => ({ authorization: `Bearer ${t}` });
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');

async function newUser(role: 'fan' | 'admin' = 'fan') {
  const res = await call(url, 'POST', '/api/auth/signup', { email: uniqueEmail('g'), password: 'longenough1', name: 'G' });
  if (role === 'admin') await app.db.query("UPDATE users SET role = 'admin' WHERE id = $1", [res.json.user.id]);
  return { id: res.json.user.id as string, token: res.json.token as string };
}
const me = (headers?: Record<string, string>) => call(url, 'GET', '/api/auth/me', undefined, headers);
const simulate = (headers?: Record<string, string>) => call(url, 'POST', '/api/matches/demo/simulate', { action: 'stop' }, headers);

describe('GET /api/auth/me', () => {
  it('returns {user} for a valid token and matches the login user', async () => {
    const u = await newUser();
    const res = await me(bearer(u.token));
    expect(res.status).toBe(200);
    expect(meResponseSchema.parse(res.json).user.id).toBe(u.id);
    expect(res.text).not.toMatch(/scrypt\$|password/i);
  });

  it('accepts the scheme name in any letter case', async () => {
    const u = await newUser();
    for (const scheme of ['bearer', 'BEARER']) expect((await me({ authorization: `${scheme} ${u.token}` })).status).toBe(200);
  });

  it('returns 401 UNAUTHORIZED without a token and for malformed Authorization headers', async () => {
    const none = await me();
    expect(none.status).toBe(401);
    expect(none.json).toEqual({ error: 'Missing or invalid token', code: 'UNAUTHORIZED' });
    for (const h of ['Basic abc', 'Bearer', 'Bearer a b', 'bearer', 'Token xyz']) {
      expect((await me({ authorization: h })).status).toBe(401);
    }
  });

  it('rejects expired, tampered, wrong-algorithm, none-algorithm and foreign-secret tokens', async () => {
    const u = await newUser();
    const claims = { role: 'fan' as const };
    const expired = await new SignJWT(claims).setProtectedHeader({ alg: 'HS256' }).setSubject(u.id).setIssuedAt(1).setExpirationTime(2).sign(key);
    const [h, , s] = u.token.split('.');
    const forged = `${h}.${b64({ sub: u.id, role: 'admin', iat: 1, exp: 9999999999 })}.${s}`;
    const hs512 = await new SignJWT(claims).setProtectedHeader({ alg: 'HS512' }).setSubject(u.id).setIssuedAt().setExpirationTime('1h').sign(key);
    const none = `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ sub: u.id, role: 'admin', iat: 1, exp: 9999999999 })}.`;
    const foreign = await new SignJWT(claims).setProtectedHeader({ alg: 'HS256' }).setSubject(u.id).setIssuedAt().setExpirationTime('1h')
      .sign(new TextEncoder().encode('some-other-secret-some-other-secret-1234'));
    for (const t of [expired, forged, hs512, none, foreign]) {
      const res = await me(bearer(t));
      expect(res.status).toBe(401);
      expect(res.json.code).toBe('UNAUTHORIZED');
    }
  });

  it('returns 401 when the token is valid but its user no longer exists', async () => {
    const u = await newUser();
    await app.db.query('DELETE FROM users WHERE id = $1', [u.id]);
    expect((await me(bearer(u.token))).status).toBe(401);
  });
});

describe('POST /api/matches/:id/simulate (role guard)', () => {
  it('401 without a token, 403 for a fan, an admin passes the guard (stop on demo is refused with 409)', async () => {
    const fan = await newUser();
    const admin = await newUser('admin');
    // the admin's token was issued while they were a fan; the database role decides
    expect((await simulate()).status).toBe(401);
    const forbidden = await simulate(bearer(fan.token));
    expect(forbidden.status).toBe(403);
    expect(forbidden.json.code).toBe('FORBIDDEN');
    const ok = await simulate(bearer(admin.token));
    expect(ok.status).toBe(409);
    expect(ok.json.code).toBe('DEMO_ALWAYS_LIVE');
  });

  it('a fan token with a forged admin role claim is rejected as tampered', async () => {
    const fan = await newUser();
    const [h, , s] = fan.token.split('.');
    const forged = `${h}.${b64({ sub: fan.id, role: 'admin', iat: 1, exp: 9999999999 })}.${s}`;
    expect((await simulate(bearer(forged))).status).toBe(401);
  });

  it('a token whose claim says admin still gets 403 once the user is demoted', async () => {
    const admin = await newUser('admin');
    // sign a fresh token that carries the admin claim, then demote in the database
    const t = await app.tokens.sign({ id: admin.id, role: 'admin' });
    expect((await simulate(bearer(t))).status).toBe(409);
    await app.db.query("UPDATE users SET role = 'fan' WHERE id = $1", [admin.id]);
    expect((await simulate(bearer(t))).status).toBe(403);
  });

  it('401 for a valid admin token whose user was deleted', async () => {
    const admin = await newUser('admin');
    const t = await app.tokens.sign({ id: admin.id, role: 'admin' });
    await app.db.query('DELETE FROM users WHERE id = $1', [admin.id]);
    expect((await simulate(bearer(t))).status).toBe(401);
  });
});
