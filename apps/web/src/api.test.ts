import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api, isWaking, login, logout, restoreSession, setExpiredHandler, signup, tokenStore } from './api';

const user = { id: '3f2b6c1e-8d4a-4b7e-9c11-0a1b2c3d4e5f', email: 'a@b.co', name: 'A', role: 'fan' };
const jsonRes = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function stubStorage() {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  });
  return data;
}

beforeEach(() => {
  stubStorage();
  logout();
});
afterEach(() => vi.unstubAllGlobals());

describe('api client', () => {
  it('stores the token on login and sends it as a Bearer header afterwards', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonRes(200, { token: 'tok-1', user })).mockResolvedValueOnce(jsonRes(200, { user }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await login({ email: 'a@b.co', password: 'pw' })).toEqual(user);
    expect(tokenStore.get()).toBe('tok-1');
    await restoreSession();
    const headers = (fetchMock.mock.calls[1]![1] as RequestInit).headers as Record<string, string>;
    expect(headers.authorization).toBe('Bearer tok-1');
  });

  it('signup posts the body as JSON and stores the token', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonRes(201, { token: 'tok-2', user }));
    vi.stubGlobal('fetch', fetchMock);
    await signup({ email: 'a@b.co', password: 'longenough1', name: 'A' });
    const init = fetchMock.mock.calls[0]![1] as RequestInit;
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({ email: 'a@b.co', password: 'longenough1', name: 'A' });
    expect(tokenStore.get()).toBe('tok-2');
  });

  it('turns an error body into ApiError with the server code and message', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonRes(401, { error: 'Invalid email or password', code: 'INVALID_CREDENTIALS' })));
    await expect(login({ email: 'a@b.co', password: 'bad' })).rejects.toMatchObject({ status: 401, code: 'INVALID_CREDENTIALS', message: 'Invalid email or password' });
    expect(tokenStore.get()).toBeNull();
  });

  it('keeps Retry-After from a 429 in seconds, and leaves it out when absent or nonsense', async () => {
    const res = (h: Record<string, string>) => new Response(JSON.stringify({ error: 'slow down', code: 'RATE_LIMITED' }), { status: 429, headers: { 'content-type': 'application/json', ...h } });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(res({ 'retry-after': '7' })).mockResolvedValueOnce(res({})).mockResolvedValueOnce(res({ 'retry-after': 'soon' })));
    const seen: ApiError[] = [];
    for (let i = 0; i < 3; i++) seen.push(await api('/x', { body: { text: 'hi' } }).then(() => { throw new Error('expected a 429'); }, (e: ApiError) => e));
    expect(seen.map((e) => [e.status, e.code, e.retryAfter])).toEqual([[429, 'RATE_LIMITED', 7], [429, 'RATE_LIMITED', undefined], [429, 'RATE_LIMITED', undefined]]);
  });

  it('clears a stored token when the server answers 401, and restoreSession returns null', async () => {
    tokenStore.set('stale');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonRes(401, { error: 'Missing or invalid token', code: 'UNAUTHORIZED' })));
    expect(await restoreSession()).toBeNull();
    expect(tokenStore.get()).toBeNull();
  });

  it('says that a session has ended, but not for a wrong password or a token that was replaced meanwhile', async () => {
    const expired = vi.fn();
    setExpiredHandler(expired);
    try {
      tokenStore.set('old');
      vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(jsonRes(401, { error: 'Invalid email or password', code: 'INVALID_CREDENTIALS' })));
      await expect(login({ email: 'a@b.co', password: 'bad' })).rejects.toMatchObject({ status: 401 });
      expect(expired).not.toHaveBeenCalled();
      vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => {
        tokenStore.set('new'); // a login finished while the old request was on its way
        return jsonRes(401, { error: 'Missing or invalid token', code: 'UNAUTHORIZED' });
      }));
      await expect(api('/x')).rejects.toMatchObject({ status: 401 });
      expect([expired.mock.calls.length, tokenStore.get()]).toEqual([0, 'new']);
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonRes(401, { error: 'Missing or invalid token', code: 'UNAUTHORIZED' })));
      await expect(api('/x')).rejects.toMatchObject({ status: 401 });
      expect([expired.mock.calls.length, tokenStore.get()]).toEqual([1, null]);
    } finally { setExpiredHandler(undefined); }
  });

  it('tells a sleeping host (its own 502, 503 or 504 page) from an error of our server, and keeps the token', async () => {
    tokenStore.set('keep-me');
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response('<html>Bad gateway</html>', { status: 502 }))
      .mockResolvedValueOnce(jsonRes(503, { error: 'Busy', code: 'BUSY' })));
    const failure = () => api('/x').then(() => null, (e: unknown) => e);
    expect(isWaking(await failure())).toBe(true);
    expect(isWaking(await failure())).toBe(false);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('', { status: 503 })));
    await expect(restoreSession()).rejects.toMatchObject({ code: 'WAKING' });
    expect(tokenStore.get()).toBe('keep-me');
  });

  it('does not call the server when there is no token', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(await restoreSession()).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reports a network failure as ApiError(0) and keeps the token', async () => {
    tokenStore.set('keep-me');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('failed')));
    await expect(api('/api/auth/me')).rejects.toBeInstanceOf(ApiError);
    await expect(restoreSession()).rejects.toMatchObject({ status: 0 });
    expect(tokenStore.get()).toBe('keep-me');
  });

  it('still works for the page session when localStorage throws', async () => {
    vi.stubGlobal('localStorage', {
      getItem: () => { throw new Error('blocked'); },
      setItem: () => { throw new Error('blocked'); },
      removeItem: () => { throw new Error('blocked'); },
    });
    tokenStore.set('mem');
    expect(tokenStore.get()).toBe('mem');
    tokenStore.clear();
    expect(tokenStore.get()).toBeNull();
  });
});
