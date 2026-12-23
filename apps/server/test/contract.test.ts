import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { seedUsers } from '../src/seed';
import { ensureMatch } from '../src/sim/ballStore';
import { DEMO_MATCH } from '../src/sim/teams';
import { call, startApp, uniqueEmail } from './helpers';
import { newMatchId, until } from './hubHelpers';

// The contract of the problem statement (docs/problem-statement.md, "Required contract"), one block per line of it, over
// real HTTP and a real WebSocket. The shapes are written out here on purpose and not taken from the shared schemas: a
// change to a schema must not be able to change this test with it. No AI provider is configured.

let app: FastifyInstance; let url: string; let wsUrl: string;
const id = newMatchId('contract');
const at = (path: string) => `/api/matches/${id}${path}`;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const error = (code: string) => ({ error: expect.any(String), code });
const keys = (o: object) => Object.keys(o).sort();

const admin = { email: uniqueEmail('contract-admin'), password: 'Contract-Admin-1' };
const fan = { email: uniqueEmail('contract-fan'), password: 'Contract-Fan-1', name: 'Contract Fan' };
let adminToken = ''; let fanToken = '';

const post = (path: string, body?: unknown, token?: string) => call(url, 'POST', path, body, token ? bearer(token) : {});
const get = (path: string) => call(url, 'GET', path);
const signup = async (name: string) => (await post('/api/auth/signup', { email: uniqueEmail('contract'), password: 'Contract-Pass-1', name })).json.token as string;
// The next ball, bowled the only way the contract offers.
const bowl = async () => (await post(at('/simulate'), undefined, adminToken)).json.ball as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

beforeAll(async () => {
  ({ app, url, wsUrl } = await startApp({ DB_POOL_MAX: '5' }));
  await seedUsers(app.db, app.passwords, { ADMIN_EMAIL: admin.email, ADMIN_PASSWORD: admin.password });
  await ensureMatch(app.db, DEMO_MATCH);
  await ensureMatch(app.db, { id, title: 'Harbour Hawks vs Ridge Rovers', teamA: 'Harbour Hawks', teamB: 'Ridge Rovers' });
});
afterAll(() => app.close());

function expectBall(b: Record<string, any>) { // eslint-disable-line @typescript-eslint/no-explicit-any
  expect(b).toMatchObject({
    type: 'ball', matchId: id, legal: expect.any(Boolean), batter: expect.any(String), bowler: expect.any(String),
    extra: { runs: expect.any(Number) }, commentary: { text: expect.any(String), source: expect.stringMatching(/^(ai|template)$/) },
    score: { overs: expect.stringMatching(/^\d+\.[0-5]$/), runRate: expect.any(Number) },
  });
  for (const n of [b.seq, b.innings, b.over, b.ball, b.runsBat, b.totalRuns, b.score.runs, b.score.wickets]) expect(Number.isInteger(n)).toBe(true);
}

describe('GET /api/health', () => {
  it('answers exactly { "status": "ok" }', async () => {
    const r = await get('/api/health');
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toMatch(/application\/json/);
    expect(r.json).toEqual({ status: 'ok' });
  });
});

describe('POST /api/auth/signup and /api/auth/login', () => {
  it('signup {email,password,name} answers { token, user } and always makes a fan', async () => {
    const r = await post('/api/auth/signup', { ...fan, role: 'admin' });
    expect(r.status).toBe(201);
    expect(keys(r.json)).toEqual(['token', 'user']);
    expect(r.json.user).toEqual({ id: expect.stringMatching(UUID), email: fan.email, name: fan.name, role: 'fan' }); // no password, no hash
    expect(r.json.token).toMatch(/^\S+$/);
  });

  it('login {email,password} answers { token, user }', async () => {
    const r = await post('/api/auth/login', { email: fan.email, password: fan.password });
    expect(r.status).toBe(200);
    expect(keys(r.json)).toEqual(['token', 'user']);
    expect(r.json.user).toMatchObject({ email: fan.email, role: 'fan' });
    fanToken = r.json.token;
    const a = await post('/api/auth/login', { email: admin.email, password: admin.password });
    expect(a.json.user.role).toBe('admin');
    adminToken = a.json.token;
  });

  it('refuses a taken email, bad input and wrong credentials', async () => {
    expect(await post('/api/auth/signup', fan)).toMatchObject({ status: 409, json: error('EMAIL_TAKEN') });
    expect(await post('/api/auth/signup', { email: 'no', password: 'short', name: '' })).toMatchObject({ status: 400, json: error('VALIDATION_ERROR') });
    expect(await post('/api/auth/login', { email: fan.email, password: 'wrong' })).toMatchObject({ status: 401, json: error('INVALID_CREDENTIALS') });
    expect(await post('/api/auth/login', { email: uniqueEmail('nobody'), password: 'wrong' })).toMatchObject({ status: 401, json: error('INVALID_CREDENTIALS') });
  });
});

describe('POST /api/matches/:id/simulate is admin only', () => {
  it('401 without a token, with a broken one or a changed one; 403 for a fan; 200 for an admin', async () => {
    expect(await post(at('/simulate'))).toMatchObject({ status: 401, json: error('UNAUTHORIZED') });
    expect(await post(at('/simulate'), undefined, 'not-a-token')).toMatchObject({ status: 401, json: error('UNAUTHORIZED') });
    // the fan's token with its role changed to admin: the signature no longer fits
    const [head, body, sig] = fanToken.split('.') as [string, string, string];
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, 'base64url').toString()), role: 'admin' })).toString('base64url');
    expect(await post(at('/simulate'), undefined, `${head}.${forged}.${sig}`)).toMatchObject({ status: 401, json: error('UNAUTHORIZED') });
    expect(await post(at('/simulate'), undefined, fanToken)).toMatchObject({ status: 403, json: error('FORBIDDEN') });
    const r = await post(at('/simulate'), undefined, adminToken); // no body: bowls one ball
    expect(r).toMatchObject({ status: 200, json: { ok: true, running: false, lastSeq: 1 } });
    expectBall(r.json.ball);
  });
});

describe('GET /api/matches and /api/matches/:id/balls?since=', () => {
  it('lists the matches, the always-live demo among them, without a token', async () => {
    const r = await get('/api/matches');
    expect(r.status).toBe(200);
    const demo = r.json.matches.find((m: { id: string }) => m.id === 'demo');
    expect(demo).toMatchObject({ id: 'demo', status: 'live', title: expect.any(String), lastSeq: expect.any(Number) });
    expect(demo.score).toMatchObject({ runs: expect.any(Number), wickets: expect.any(Number), overs: expect.any(String), runRate: expect.any(Number) });
  });

  it('answers { "balls": [...] } with every ball after seq, in order', async () => {
    for (let i = 0; i < 9; i++) await bowl();
    const all = (await get(at('/balls?since=0'))).json.balls;
    expect(all.map((b: { seq: number }) => b.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    all.forEach(expectBall);
    expect((await get(at('/balls?since=7'))).json.balls).toEqual(all.slice(7));
    const none = await get(at('/balls?since=10'));
    expect([none.status, none.json.balls]).toEqual([200, []]);
    expect(await get(at('/balls?since=abc'))).toMatchObject({ status: 400, json: error('VALIDATION_ERROR') });
    expect(await get('/api/matches/unknown/balls?since=0')).toMatchObject({ status: 404, json: error('MATCH_NOT_FOUND') });
  });
});

describe('WebSocket /ws?matchId=<id>&since=<seq>', () => {
  const open = (query: string) => new Promise<{ ws: WebSocket; messages: Record<string, any>[]; closed: Promise<number> }>((resolve, reject) => { // eslint-disable-line @typescript-eslint/no-explicit-any
    const ws = new WebSocket(`${wsUrl}/ws?${query}`);
    const messages: Record<string, unknown>[] = [];
    const closed = new Promise<number>((r) => ws.on('close', r));
    ws.on('message', (d) => messages.push(JSON.parse(d.toString())));
    ws.on('open', () => resolve({ ws, messages, closed }));
    ws.on('error', reject);
  });

  it('replays every missed ball in order, then sends live ones, each with "type":"ball" and an integer "seq"', async () => {
    const c = await open(`matchId=${id}&since=4`); // no token: watching is open to everyone
    const balls = () => c.messages.filter((m) => m.type === 'ball');
    await until(() => balls().length === 6);
    await bowl(); await bowl();
    await until(() => balls().length === 8);
    expect(balls().map((b) => b.seq)).toEqual([5, 6, 7, 8, 9, 10, 11, 12]);
    balls().forEach(expectBall);
    expect(balls()).toEqual((await get(at('/balls?since=4'))).json.balls); // the same objects the REST endpoint gives
    for (const m of c.messages) expect('seq' in m).toBe(m.type === 'ball'); // nothing else can be mistaken for a ball

    // drop, miss two balls, come back with the last seq
    c.ws.close(); await c.closed;
    await bowl(); await bowl();
    const again = await open(`matchId=${id}&since=12`);
    await until(() => again.messages.filter((m) => m.type === 'ball').length === 2);
    await bowl();
    await until(() => again.messages.filter((m) => m.type === 'ball').length === 3);
    expect(again.messages.filter((m) => m.type === 'ball').map((b) => b.seq)).toEqual([13, 14, 15]);
    again.ws.close();
  });

  it('closes a socket that asks for an unknown match', async () => {
    expect(await (await open('matchId=unknown')).closed).toBe(4404);
  });
});

describe('POST /api/matches/:id/predictions {innings, over, bucket} and GET /api/matches/:id/leaderboard', () => {
  it('needs a token, takes one prediction per over, locks a started over, and pays 10 / 3 / 0', async () => {
    const next = (await get(at('/balls?since=0'))).json.balls.at(-1).over + 1;
    const body = { innings: 1, over: next, bucket: '6-10' };
    expect(await post(at('/predictions'), body)).toMatchObject({ status: 401, json: error('UNAUTHORIZED') });
    expect(await post(at('/predictions'), body, 'bad')).toMatchObject({ status: 401, json: error('UNAUTHORIZED') });
    expect(await post(at('/predictions'), { ...body, bucket: '7-9' }, fanToken)).toMatchObject({ status: 400, json: error('VALIDATION_ERROR') });
    expect(await post('/api/matches/unknown/predictions', body, fanToken)).toMatchObject({ status: 404, json: error('MATCH_NOT_FOUND') });

    const ok = await post(at('/predictions'), body, fanToken);
    expect(ok.status).toBe(201);
    expect(ok.json.prediction).toMatchObject({ id: expect.any(String), innings: 1, over: next, bucket: '6-10', status: 'pending' });
    expect(await post(at('/predictions'), { ...body, bucket: '0-5' }, fanToken)).toMatchObject({ status: 409, json: error('ALREADY_PREDICTED') });
    const [low, high] = [await signup('Low'), await signup('High')];
    expect((await post(at('/predictions'), { ...body, bucket: '0-5' }, low)).status).toBe(201);
    expect((await post(at('/predictions'), { ...body, bucket: '11+' }, high)).status).toBe(201);

    // Play until that over is complete. Its first ball locks it.
    let last = await bowl();
    while (last.over < next) last = await bowl();
    const late = await signup('Late');
    expect(await post(at('/predictions'), body, late)).toMatchObject({ status: 409, json: error('PREDICTION_LOCKED') });
    while (last.innings === 1 && last.over === next && !(last.legal && last.ball === 6)) last = await bowl();

    const runs = (await get(at('/balls?since=0'))).json.balls
      .filter((b: { innings: number; over: number }) => b.innings === 1 && b.over === next).reduce((a: number, b: { totalRuns: number }) => a + b.totalRuns, 0);
    const won = runs <= 5 ? 0 : runs <= 10 ? 1 : 2;
    const points = (bucket: number) => [10, 3, 0][Math.abs(bucket - won)];
    const r = await get(at('/leaderboard')); // no token
    expect(r.status).toBe(200);
    const rows: { rank: number; userId: string; name: string; points: number }[] = r.json.leaderboard;
    expect(Object.fromEntries(rows.map((x) => [x.name, x.points]))).toEqual({ Low: points(0), [fan.name]: points(1), High: points(2) });
    expect(rows.map((x) => x.rank)).toEqual([1, 2, 3]);
    expect([...rows].sort((a, b) => b.points - a.points)).toEqual(rows);
    expect(r.text).not.toContain('@'); // never an email
  });
});

describe('POST /api/matches/:id/chat {text}', () => {
  it('401 without a token, 400 for a bad body, 422 for abuse, and 429 for the sixth message in 10 seconds', async () => {
    const token = await signup('Chatter');
    const say = (text: unknown, t: string | undefined = token) => post(at('/chat'), { text }, t);
    expect(await post(at('/chat'), { text: 'hello' })).toMatchObject({ status: 401, json: error('UNAUTHORIZED') });
    expect(await say('hello', 'bad')).toMatchObject({ status: 401, json: error('UNAUTHORIZED') });
    expect(await say('   ')).toMatchObject({ status: 400, json: error('VALIDATION_ERROR') });

    const ok = await say('what a shot');
    expect(ok.status).toBe(201);
    expect(ok.json.message).toEqual({ id: expect.any(String), userId: expect.stringMatching(UUID), name: 'Chatter', text: 'what a shot', ts: expect.stringMatching(/^\d{4}-.*Z$/) });
    const blocked = await say('you are a fucking idiot');
    expect(blocked).toMatchObject({ status: 422, json: error('CONTENT_BLOCKED') });
    for (let i = 0; i < 3; i++) expect((await say(`over ${i}`)).status).toBe(201);
    const sixth = await say('one more');
    expect(sixth).toMatchObject({ status: 429, json: error('RATE_LIMITED') });
    expect(Number(sixth.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);

    const history = await get(at('/chat'));
    expect(history.json.messages.map((m: { text: string }) => m.text)).toEqual(['what a shot', 'over 0', 'over 1', 'over 2']); // the blocked one is gone
  });
});

describe('POST /api/matches/:id/ask {question}', () => {
  it('answers { "answer": "..." } from the stored balls, without a token', async () => {
    const r = await post(at('/ask'), { question: 'who is the top scorer?' });
    expect(r.status).toBe(200);
    expect(r.json.answer).toEqual(expect.any(String));
    const runs = new Map<string, number>();
    for (const b of (await get(at('/balls?since=0'))).json.balls) if (b.round === 1) runs.set(b.batter, (runs.get(b.batter) ?? 0) + b.runsBat);
    const most = Math.max(...runs.values());
    const best = [...runs].filter(([, n]) => n === most).map(([name]) => name);
    expect(best.some((name) => r.json.answer.includes(name))).toBe(true);
    expect(r.json.answer).toContain(String(most));
  });

  it('refuses what the data cannot answer, and a bad body', async () => {
    const r = await post(at('/ask'), { question: 'Who won the 2011 World Cup?' });
    expect(r).toMatchObject({ status: 200, json: { answer: expect.any(String), answerable: false } });
    expect(r.json.answer).not.toMatch(/\d/);
    expect(await post(at('/ask'), {})).toMatchObject({ status: 400, json: error('VALIDATION_ERROR') });
  });
});
