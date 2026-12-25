import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, startApp, uniqueEmail } from './helpers';
import { makeMatch } from './predHelpers';

let app: FastifyInstance;
let url: string;
beforeAll(async () => ({ app, url } = await startApp()));
afterAll(async () => app.close());

const signup = (name: string) => call(url, 'POST', '/api/auth/signup', { email: uniqueEmail('bad'), password: 'longenough1', name });

describe('input the database or the router cannot read', () => {
  it('answers 400, not 500, for a NUL character in a name, a chat message or a match id', async () => {
    const { json } = await signup('Fine');
    const { id } = await makeMatch(app.db, 'bad');
    const chat = await call(url, 'POST', `/api/matches/${id}/chat`, { text: 'good\u0000 shot' }, { authorization: `Bearer ${json.token}` });
    for (const res of [await signup('a\u0000b'), chat, await call(url, 'GET', '/api/matches/a%00b')]) {
      expect(res.status).toBe(400);
      expect(Object.keys(res.json).sort()).toEqual(['code', 'error']);
    }
  });

  it('answers a broken percent sequence in the address with the usual error shape', async () => {
    const res = await call(url, 'GET', '/api/matches/%E0%A4%A');
    expect(res.status).toBe(400);
    expect(res.json).toEqual({ error: 'Malformed request', code: 'BAD_REQUEST' });
  });
});
