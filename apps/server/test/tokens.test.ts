import { SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';
import { createTokenService } from '../src/auth/tokens';

const secret = 'unit-test-secret-unit-test-secret-12345';
const key = new TextEncoder().encode(secret);
const svc = createTokenService(secret, 7);
const id = '3f2b6c1e-8d4a-4b7e-9c11-0a1b2c3d4e5f';
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');

describe('token service', () => {
  it('round-trips id and role, with iat and a 7 day exp', async () => {
    const token = await svc.sign({ id, role: 'admin' });
    expect(await svc.verify(token)).toEqual({ id, role: 'admin' });
    const payload = JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString());
    expect(payload).toMatchObject({ sub: id, role: 'admin' });
    expect(payload.exp - payload.iat).toBe(7 * 86400);
  });

  it('rejects an expired token', async () => {
    const expired = await new SignJWT({ role: 'fan' })
      .setProtectedHeader({ alg: 'HS256' }).setSubject(id).setIssuedAt(Math.floor(Date.now() / 1000) - 100).setExpirationTime(Math.floor(Date.now() / 1000) - 10).sign(key);
    expect(await svc.verify(expired)).toBeNull();
  });

  it('rejects a tampered payload and a token signed with another secret', async () => {
    const token = await svc.sign({ id, role: 'fan' });
    const [h, , s] = token.split('.');
    const forged = `${h}.${b64({ sub: id, role: 'admin', iat: 1, exp: 9999999999 })}.${s}`;
    expect(await svc.verify(forged)).toBeNull();
    const other = await createTokenService('another-secret-another-secret-another-1', 7).sign({ id, role: 'fan' });
    expect(await svc.verify(other)).toBeNull();
  });

  it('rejects alg none and other algorithms signed with the right secret', async () => {
    const none = `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ sub: id, role: 'admin', iat: 1, exp: 9999999999 })}.`;
    expect(await svc.verify(none)).toBeNull();
    const hs512 = await new SignJWT({ role: 'admin' })
      .setProtectedHeader({ alg: 'HS512' }).setSubject(id).setIssuedAt().setExpirationTime('1h').sign(key);
    expect(await svc.verify(hs512)).toBeNull();
  });

  it('rejects tokens with a missing or unknown role, a missing subject, and garbage', async () => {
    const make = (claims: Record<string, unknown>, sub?: string) => {
      const t = new SignJWT(claims).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h');
      return (sub ? t.setSubject(sub) : t).sign(key);
    };
    expect(await svc.verify(await make({}, id))).toBeNull();
    expect(await svc.verify(await make({ role: 'root' }, id))).toBeNull();
    expect(await svc.verify(await make({ role: 'fan' }))).toBeNull();
    for (const junk of ['', 'abc', 'a.b.c', '....']) expect(await svc.verify(junk)).toBeNull();
  });
});
