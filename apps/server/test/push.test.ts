import { createECDH, randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { healthDetailsSchema, type Ball } from '@krikbuzz/shared';
import { createPushSend, type PushSend, type PushTarget } from '../src/push/send';
import { PushService, wicketMessage } from '../src/push/service';
import { areBrowserKeys, isPushEndpoint } from '../src/push/target';
import { call, startApp } from './helpers';
import { newPool } from './hubHelpers';
import { makeUser } from './predHelpers';

const pair = () => { const e = createECDH('prime256v1'); e.generateKeys(); return { publicKey: e.getPublicKey('base64url'), privateKey: e.getPrivateKey('base64url') }; };
const browser = (): PushTarget => ({
  endpoint: `https://fcm.googleapis.com/fcm/send/${randomBytes(12).toString('hex')}`,
  keys: { p256dh: pair().publicKey, auth: randomBytes(16).toString('base64url') },
});
const MATCH = { teamA: 'Harbour Hawks', teamB: 'Ridge Rovers' };
const ball = (over: Partial<Ball> = {}) => ({
  matchId: 'm', innings: 2, bowler: 'Bo', wicket: { kind: 'bowled', player: 'Al' }, score: { runs: 45, wickets: 3, overs: '7.2', runRate: 6 }, ...over,
}) as Ball;
const log = { info: vi.fn(), warn: vi.fn() };

let pool: pg.Pool;
beforeAll(() => { pool = newPool(3); });
beforeEach(async () => { await pool.query('DELETE FROM push_subscriptions'); log.warn.mockClear(); });
afterAll(() => pool.end());

describe('which addresses and keys are accepted', () => {
  it.each([
    'https://fcm.googleapis.com/fcm/send/abc', 'https://fcm.googleapis.com/wp/abc', 'https://updates.push.services.mozilla.com/wpush/v2/abc',
    'https://web.push.apple.com/abc', 'https://wns2-par02p.notify.windows.com/w/?token=abc',
  ])('accepts %s', (url) => expect(isPushEndpoint(url)).toBe(true));

  it.each([
    'http://fcm.googleapis.com/x', 'https://fcm.googleapis.com:8443/x', 'https://user:pw@fcm.googleapis.com/x', 'https://fcm.googleapis.com.evil.test/x',
    'https://evil.test/fcm.googleapis.com', 'https://evil.test#.push.apple.com', 'https://notify.windows.com.evil.test/', 'https://a.b.notify.windows.com/',
    'https://localhost/x', 'https://127.0.0.1/x', 'https://169.254.169.254/latest', 'https://[::1]/x', 'file:///etc/passwd', 'not a url', '',
  ])('refuses %s', (url) => expect(isPushEndpoint(url)).toBe(false));

  it('accepts real browser keys only', () => {
    const { keys } = browser();
    expect(areBrowserKeys(keys)).toBe(true);
    expect(areBrowserKeys({ ...keys, auth: 'AAAA' })).toBe(false);
    expect(areBrowserKeys({ ...keys, p256dh: 'AAAA' })).toBe(false);
    expect(areBrowserKeys({ ...keys, p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]).toString('base64url') })).toBe(false); // not on the curve
  });
});

describe('server keys', () => {
  const { publicKey, privateKey } = pair();
  const good = { VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: privateKey, VAPID_SUBJECT: 'https://app.test' };
  it('are used when they are complete and belong together', () => {
    expect(createPushSend(good, log)?.publicKey).toBe(publicKey);
    expect(log.warn).not.toHaveBeenCalled();
  });
  it('turn the feature off in silence when none is set', () => {
    expect(createPushSend({ VAPID_PUBLIC_KEY: '', VAPID_PRIVATE_KEY: '', VAPID_SUBJECT: '' }, log)).toBeNull();
    expect(log.warn).not.toHaveBeenCalled();
  });
  it.each([
    ['one is missing', { VAPID_PRIVATE_KEY: '' }], ['they are from two pairs', { VAPID_PRIVATE_KEY: pair().privateKey }],
    ['they are nonsense', { VAPID_PRIVATE_KEY: 'x' }], ['there is no contact', { VAPID_SUBJECT: '' }], ['the contact is no address', { VAPID_SUBJECT: 'me' }],
  ])('turn it off with a warning that shows no value when %s', (_name, change) => {
    const c = { ...good, ...change };
    expect(createPushSend(c, log)).toBeNull();
    expect(log.warn).toHaveBeenCalledTimes(1);
    const said = JSON.stringify(log.warn.mock.calls);
    for (const v of Object.values(c).filter((x) => x.length > 2)) expect(said).not.toContain(v);
  });
});

describe('sending', () => {
  // `script` answers for one endpoint; everything else is accepted.
  const make = (script: (endpoint: string) => unknown = () => undefined) => {
    const got: { endpoint: string; body: { title: string; body: string } }[] = [];
    const send: PushSend = async (t, payload) => { await script(t.endpoint); got.push({ endpoint: t.endpoint, body: JSON.parse(payload) as { title: string; body: string } }); };
    return { got, service: new PushService({ db: pool, log, sender: { publicKey: 'pk', send } }) };
  };
  const refuse = (statusCode: number) => { throw Object.assign(new Error('refused'), { statusCode }); };
  const wicket = async (s: PushService) => { s.onBall(ball(), MATCH); await s['run']; };
  const stored = async () => (await pool.query<{ endpoint: string }>('SELECT endpoint FROM push_subscriptions ORDER BY id')).rows.map((r) => r.endpoint);

  it('says who is out, for whom, and the score', () => {
    expect(wicketMessage(ball(), MATCH)).toEqual({ title: 'Wicket! Al is out', body: 'Ridge Rovers 45/3 after 7.2 overs. Bowler: Bo.', tag: 'wicket' });
    expect(wicketMessage(ball({ innings: 1 }), MATCH).body).toContain('Harbour Hawks');
  });

  it('tells every browser about a wicket, about nothing else, and at most once in 60 s', async () => {
    const { got, service } = make();
    const [a, b] = [await makeUser(pool), await makeUser(pool)];
    const targets = [browser(), browser(), browser()];
    for (const [i, t] of targets.entries()) await service.subscribe((i ? a : b).id, t);
    service.onBall(ball({ wicket: null }), MATCH);
    await service['run'];
    expect(got).toHaveLength(0);
    await wicket(service);
    expect(got.map((g) => g.endpoint).sort()).toEqual(targets.map((t) => t.endpoint).sort());

    await pool.query("UPDATE push_subscriptions SET last_wicket_at = now() - interval '55 seconds'");
    await wicket(service);
    expect(got).toHaveLength(3);
    await pool.query("UPDATE push_subscriptions SET last_wicket_at = now() - interval '61 seconds' WHERE endpoint <> $1", [targets[0]!.endpoint]);
    await wicket(service);
    expect(got.slice(3).map((g) => g.endpoint).sort()).toEqual([targets[1]!.endpoint, targets[2]!.endpoint].sort());
  });

  it('sends one message each when two processes see the same wicket', async () => {
    const [x, y] = [make(), make()];
    const u = await makeUser(pool);
    for (let i = 0; i < 6; i++) await x.service.subscribe(u.id, browser());
    await Promise.all([wicket(x.service), wicket(y.service)]);
    const all = [...x.got, ...y.got].map((g) => g.endpoint);
    expect([all.length, new Set(all).size]).toEqual([6, 6]);
  });

  it('removes a subscription answered with 404 or 410 and keeps one that failed otherwise', async () => {
    const [gone, missing, busy, dead, fine] = [browser(), browser(), browser(), browser(), browser()];
    const { got, service } = make((e) => {
      if (e === gone.endpoint) refuse(410);
      if (e === missing.endpoint) refuse(404);
      if (e === busy.endpoint) refuse(500);
      if (e === dead.endpoint) throw new Error('timeout');
    });
    const u = await makeUser(pool);
    for (const t of [gone, missing, busy, dead, fine]) await service.subscribe(u.id, t);
    await wicket(service);
    expect(got.map((g) => g.endpoint)).toEqual([fine.endpoint]);
    expect(await stored()).toEqual([busy, dead, fine].map((t) => t.endpoint));
    expect(service.stats()).toEqual({ enabled: true, sent: 1, failed: 2, removed: 2 });
    expect(JSON.stringify(log.warn.mock.calls)).not.toContain('googleapis');
  });

  it('keeps the 10 newest browsers of a user, and moves a browser to whoever is logged in there', async () => {
    const { service } = make();
    const [a, b] = [await makeUser(pool), await makeUser(pool)];
    const targets = Array.from({ length: 12 }, browser);
    for (const t of targets) await service.subscribe(a.id, t);
    expect(await stored()).toEqual(targets.slice(2).map((t) => t.endpoint));
    await service.subscribe(b.id, targets[5]!);
    expect(await service.test(a.id, targets[5]!.endpoint)).toBe('unknown');
    expect(await service.test(b.id, targets[5]!.endpoint)).toBe('sent');
    await service.unsubscribe(a.id, targets[5]!.endpoint); // not theirs any more
    expect(await stored()).toHaveLength(10);
  });
});

describe('/api/push', () => {
  let app: FastifyInstance | undefined;
  afterEach(async () => { await app?.close(); app = undefined; });

  async function start(send: PushSend | null = async () => undefined, extra: Record<string, string> = {}) {
    const s = await startApp(extra, send ? { push: { publicKey: 'the-key', send } } : {});
    app = s.app;
    const token = async () => `Bearer ${await s.app.tokens.sign({ id: (await makeUser(pool)).id, role: 'fan' })}`;
    const me = await token();
    const ask = (method: string, path: string, body?: unknown, auth: string | null = me) => call(s.url, method, `/api/push/${path}`, body, auth ? { authorization: auth } : {});
    return { ...s, ask, token };
  }

  it('without server keys: the key is null, subscribing is 503, and the rest of the app works', async () => {
    const { ask, url } = await start(null);
    expect(await ask('GET', 'key', undefined, null)).toMatchObject({ status: 200, json: { publicKey: null } });
    expect(await ask('POST', 'subscribe', browser())).toMatchObject({ status: 503, json: { code: 'PUSH_DISABLED' } });
    expect(await ask('POST', 'test', browser())).toMatchObject({ status: 503, json: { code: 'PUSH_DISABLED' } });
    expect(await ask('DELETE', 'subscribe', browser())).toMatchObject({ status: 200, json: { subscribed: false } });
    expect(healthDetailsSchema.parse((await call(url, 'GET', '/api/health/details')).json).push).toEqual({ enabled: false, sent: 0, failed: 0, removed: 0 });
  });

  it('needs a login for everything but the key', async () => {
    const { ask } = await start();
    expect((await ask('GET', 'key', undefined, null)).json).toEqual({ publicKey: 'the-key' });
    for (const [m, p] of [['POST', 'subscribe'], ['DELETE', 'subscribe'], ['POST', 'test']] as const) expect(await ask(m, p, browser(), null)).toMatchObject({ status: 401, json: { code: 'UNAUTHORIZED' } });
  });

  it('subscribes, tests and unsubscribes one browser; a second user can do nothing with it', async () => {
    const send = vi.fn<PushSend>(async () => undefined);
    const { ask, token } = await start(send);
    const b = browser();
    expect(await ask('POST', 'subscribe', { ...b, expirationTime: null })).toMatchObject({ status: 201, json: { subscribed: true } });
    const other = await token();
    expect(await ask('POST', 'test', { endpoint: b.endpoint }, other)).toMatchObject({ status: 404, json: { code: 'SUBSCRIPTION_NOT_FOUND' } });
    expect((await ask('DELETE', 'subscribe', { endpoint: b.endpoint }, other)).status).toBe(200);
    expect(send).not.toHaveBeenCalled();
    expect(await ask('POST', 'test', { endpoint: b.endpoint })).toMatchObject({ status: 200, json: { sent: true } });
    expect(send).toHaveBeenCalledWith(b, expect.stringContaining('This is a test'));
    expect((await ask('DELETE', 'subscribe', { endpoint: b.endpoint })).json).toEqual({ subscribed: false });
    expect((await ask('POST', 'test', { endpoint: b.endpoint })).status).toBe(404);
  });

  it('refuses other addresses, broken keys and bad bodies, and never calls them', async () => {
    const send = vi.fn<PushSend>(async () => undefined);
    const { ask } = await start(send);
    const b = browser();
    for (const body of [{ ...b, endpoint: 'https://127.0.0.1/x' }, { ...b, endpoint: `https://fcm.googleapis.com/${'x'.repeat(1100)}` }, { ...b, keys: { p256dh: 'x', auth: 'y' } }, { endpoint: b.endpoint }, {}, []]) {
      expect(await ask('POST', 'subscribe', body)).toMatchObject({ status: 400, json: { code: 'VALIDATION_ERROR' } });
    }
    expect(send).not.toHaveBeenCalled();
    expect((await pool.query('SELECT 1 FROM push_subscriptions')).rowCount).toBe(0);
  });

  it('allows 5 tests a minute and tells the truth when a message is refused', async () => {
    let status = 0;
    const { ask } = await start(async () => { if (status) throw Object.assign(new Error('no'), { statusCode: status }); });
    const b = browser();
    await ask('POST', 'subscribe', b);
    for (let i = 0; i < 3; i++) expect((await ask('POST', 'test', b)).status).toBe(200);
    status = 500;
    expect(await ask('POST', 'test', b)).toMatchObject({ status: 503, json: { code: 'PUSH_FAILED' } });
    status = 410;
    expect(await ask('POST', 'test', b)).toMatchObject({ status: 404, json: { code: 'SUBSCRIPTION_NOT_FOUND' } });
    const sixth = await ask('POST', 'test', b);
    expect([sixth.status, sixth.json.code, Number(sixth.headers.get('retry-after')) > 0]).toEqual([429, 'RATE_LIMITED', true]);
  });

  it('a push service that never answers does not delay a ball', async () => {
    const release: (() => void)[] = [];
    const send = vi.fn<PushSend>(() => new Promise<void>((done) => { release.push(done); }));
    const { ask, app: a } = await start(send, { DB_POOL_MAX: '1' });
    await ask('POST', 'subscribe', browser());
    const sim = a.sim.get('demo');
    for (let i = 0; i < 300 && send.mock.calls.length === 0; i++) await sim.fire(); // until the first wicket
    expect(send).toHaveBeenCalledTimes(1);
    const t0 = performance.now();
    for (let i = 0; i < 20; i++) await sim.fire();
    expect(performance.now() - t0).toBeLessThan(5000);
    expect(send).toHaveBeenCalledTimes(1);
    for (const r of release) r();
  });
});
