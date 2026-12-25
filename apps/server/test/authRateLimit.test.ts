import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { call, startApp, uniqueEmail } from './helpers';

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

const password = 'longenough1';

describe('auth rate limits', () => {
  it('blocks the 6th failed login for one email with 429 and Retry-After, even with the right password', async () => {
    const s = await startApp({ AUTH_RATE_EMAIL_FAILS_PER_MIN: '5' }) // small explicit value: the default is 20;
    app = s.app;
    const email = uniqueEmail('rl');
    await call(s.url, 'POST', '/api/auth/signup', { email, password, name: 'R' });
    for (let i = 0; i < 5; i++) expect((await call(s.url, 'POST', '/api/auth/login', { email, password: 'wrong-pass' })).status).toBe(401);
    const blocked = await call(s.url, 'POST', '/api/auth/login', { email, password });
    expect(blocked.status).toBe(429);
    expect(blocked.json.code).toBe('RATE_LIMITED');
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
    // a different email is unaffected
    const other = uniqueEmail('rl2');
    await call(s.url, 'POST', '/api/auth/signup', { email: other, password, name: 'R' });
    expect((await call(s.url, 'POST', '/api/auth/login', { email: other, password })).status).toBe(200);
  });

  it('counts unknown emails too, so the limit does not reveal which emails exist', async () => {
    const s = await startApp({ AUTH_RATE_EMAIL_FAILS_PER_MIN: '2' });
    app = s.app;
    const email = uniqueEmail('ghost');
    for (let i = 0; i < 2; i++) expect((await call(s.url, 'POST', '/api/auth/login', { email, password })).status).toBe(401);
    expect((await call(s.url, 'POST', '/api/auth/login', { email, password })).status).toBe(429);
  });

  it('limits attempts per IP across signup and login', async () => {
    const s = await startApp({ AUTH_RATE_IP_PER_MIN: '3' });
    app = s.app;
    expect((await call(s.url, 'POST', '/api/auth/signup', { email: uniqueEmail('ip'), password, name: 'I' })).status).toBe(201);
    expect((await call(s.url, 'POST', '/api/auth/login', { email: uniqueEmail('ip'), password })).status).toBe(401);
    expect((await call(s.url, 'POST', '/api/auth/signup', { email: uniqueEmail('ip'), password, name: 'I' })).status).toBe(201);
    const blocked = await call(s.url, 'POST', '/api/auth/login', { email: uniqueEmail('ip'), password });
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('retry-after')).toBeTruthy();
  });

  it('ignores X-Forwarded-For unless TRUST_PROXY is on, and uses it when it is', async () => {
    const fwd = (ip: string) => ({ 'x-forwarded-for': ip });
    const attempt = (url: string, ip: string) => call(url, 'POST', '/api/auth/login', { email: uniqueEmail('x'), password }, fwd(ip));

    const plain = await startApp({ AUTH_RATE_IP_PER_MIN: '2' });
    app = plain.app;
    await attempt(plain.url, '10.0.0.1');
    await attempt(plain.url, '10.0.0.2');
    expect((await attempt(plain.url, '10.0.0.3')).status).toBe(429); // spoofed header gives no fresh budget
    await plain.app.close();

    const proxied = await startApp({ AUTH_RATE_IP_PER_MIN: '2', TRUST_PROXY: 'true' });
    app = proxied.app;
    await attempt(proxied.url, '10.0.0.1');
    await attempt(proxied.url, '10.0.0.1');
    expect((await attempt(proxied.url, '10.0.0.1')).status).toBe(429);
    expect((await attempt(proxied.url, '10.0.0.9')).status).toBe(401); // a different client IP has its own budget
  });

  it('behind a proxy, a client cannot get a fresh budget by writing addresses in X-Forwarded-For itself', async () => {
    const s = await startApp({ AUTH_RATE_IP_PER_MIN: '2', ASK_RATE_MAX: '2', TRUST_PROXY: 'true' });
    app = s.app;
    const post = (path: string, body: object, headers: Record<string, string>) => call(s.url, 'POST', path, body, headers).then((r) => r.status);
    const login = (h: Record<string, string>) => post('/api/auth/login', { email: uniqueEmail('x'), password }, h);
    const ask = (h: Record<string, string>) => post('/api/matches/demo/ask', { question: 'What is the score?' }, h);
    for (const [send, limited] of [[login, 429], [ask, 429]] as const) {
      // The proxy appends the real address to what the client sent.
      const viaXff = [];
      for (let i = 1; i <= 3; i++) viaXff.push(await send({ 'x-forwarded-for': `10.1.0.${i}, 203.0.113.7` }));
      expect(viaXff[1]).not.toBe(limited);
      expect(viaXff[2]).toBe(limited);
      // The edge network's own header wins over everything a client can write.
      const viaEdge = [];
      for (let i = 1; i <= 3; i++) viaEdge.push(await send({ 'x-forwarded-for': `10.2.0.${i}`, 'cf-connecting-ip': '203.0.113.8' }));
      expect(viaEdge[2]).toBe(limited);
      expect(await send({ 'x-forwarded-for': '10.2.0.1', 'cf-connecting-ip': '203.0.113.9' })).not.toBe(limited); // another visitor
    }
  });
});
