import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { forgetBrowser, needsHomeScreen, pushSupported, restore, sendTest, turnOff, turnOn } from './push';

const KEY = 'AQID-_8'; // the bytes 1 2 3 251 255 in base64url
const keyBytes = new Uint8Array([1, 2, 3, 251, 255]).buffer;
const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/a';

let sub: { endpoint: string; options: { applicationServerKey: ArrayBuffer }; toJSON: () => object; unsubscribe: ReturnType<typeof vi.fn> } | null;
let asked: string[];
let answer: { status: number; body: object };
const subscribe = vi.fn();
const requestPermission = vi.fn();
const makeSub = () => ({
  endpoint: ENDPOINT, options: { applicationServerKey: keyBytes }, toJSON: () => ({ endpoint: ENDPOINT, keys: { p256dh: 'p', auth: 'a' } }),
  unsubscribe: vi.fn(async () => { sub = null; return true; }),
});

beforeEach(() => {
  sub = null; asked = []; answer = { status: 200, body: {} };
  subscribe.mockReset().mockImplementation(async () => (sub = makeSub()));
  requestPermission.mockReset().mockResolvedValue('granted');
  const registration = { pushManager: { getSubscription: async () => sub, subscribe } };
  vi.stubGlobal('navigator', { serviceWorker: { ready: Promise.resolve(registration), getRegistration: async () => registration } });
  vi.stubGlobal('window', { PushManager: class {}, Notification: class {} });
  vi.stubGlobal('Notification', { permission: 'granted', requestPermission });
  vi.stubGlobal('fetch', async (path: string, init: { method: string }) => {
    asked.push(`${init.method} ${path}`);
    return new Response(JSON.stringify(answer.body), { status: answer.status });
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('turning alerts on', () => {
  it('asks, subscribes with the server key and tells the server', async () => {
    expect(await turnOn(KEY)).toBe('on');
    expect(subscribe).toHaveBeenCalledWith({ userVisibleOnly: true, applicationServerKey: KEY });
    expect(asked).toEqual(['POST /api/push/subscribe']);
  });
  it.each([['denied', 'denied'], ['default', 'dismissed']])('permission %s: nothing is subscribed', async (permission, result) => {
    requestPermission.mockResolvedValue(permission);
    expect(await turnOn(KEY)).toBe(result);
    expect([subscribe.mock.calls.length, asked]).toEqual([0, []]);
  });
  it('undoes the subscription when the server does not take it', async () => {
    answer = { status: 429, body: { error: 'Too many requests', code: 'RATE_LIMITED' } };
    await expect(turnOn(KEY)).rejects.toThrow('Too many requests');
    expect(sub).toBeNull();
  });
  it('explains when the browser cannot reach its push service', async () => {
    subscribe.mockRejectedValue(new Error('AbortError'));
    await expect(turnOn(KEY)).rejects.toThrow('could not reach its notification service');
  });
});

describe('coming back to the page', () => {
  it('never asks for permission; off without a subscription', async () => {
    expect(await restore(KEY)).toBe(false);
    expect([requestPermission.mock.calls.length, asked]).toEqual([0, []]);
  });
  it('stays on and tells the server again', async () => {
    sub = makeSub();
    expect(await restore(KEY)).toBe(true);
    expect(asked).toEqual(['POST /api/push/subscribe']);
  });
  it('drops a subscription made with an older server key', async () => {
    sub = makeSub();
    expect(await restore('another')).toBe(false);
    expect([sub, asked]).toEqual([null, []]);
  });
});

describe('leaving', () => {
  it('turns the browser off even when the server cannot be reached', async () => {
    sub = makeSub();
    vi.stubGlobal('fetch', async () => { throw new TypeError('offline'); });
    await turnOff();
    expect(sub).toBeNull();
  });
  it('tells the server which browser left; a logout only unsubscribes', async () => {
    sub = makeSub();
    await turnOff();
    expect(asked).toEqual(['DELETE /api/push/subscribe']);
    sub = makeSub();
    await forgetBrowser();
    expect([sub, asked.length]).toEqual([null, 1]);
  });
  it('a test without a subscription says so and asks nothing', async () => {
    await expect(sendTest()).rejects.toMatchObject({ code: 'SUBSCRIPTION_NOT_FOUND' });
    expect(asked).toEqual([]);
  });
});

it('knows which browsers can do it', () => {
  expect(pushSupported()).toBe(true);
  vi.stubGlobal('window', {});
  expect(pushSupported()).toBe(false);
  const iPhone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)';
  expect([needsHomeScreen(iPhone, false), needsHomeScreen(iPhone, true), needsHomeScreen('Mozilla/5.0 (Windows NT 10.0)', false)]).toEqual([true, false, false]);
});
