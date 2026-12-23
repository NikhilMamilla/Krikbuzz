import { describe, expect, it } from 'vitest';
import source from '../sw.js?raw';

// Runs the real worker file against small stand-ins for the browser's cache and network.
const FILES = ['/assets/index-1.js', '/assets/index-1.css', '/icon-192.png'];
const PAGE = '<script src="/assets/index-1.js"></script><link href="/assets/index-1.css">';
const html = (body: string, status = 200) => new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
const file = (body: string) => new Response(body, { headers: { 'content-type': 'application/octet-stream' } });

type Net = (path: string) => Response;
interface Ev { waitUntil(p: Promise<unknown>): void; respondWith(p: Promise<Response>): void; request?: unknown }

function worker(net: Net, store = new Map<string, Map<string, Response>>(), version = 'v1') {
  const handlers = new Map<string, (e: Ev) => void>();
  const state = { online: true, asked: [] as string[], skipped: false, claimed: false };
  const self = {
    location: { origin: 'https://app.test' },
    addEventListener: (type: string, fn: (e: Ev) => void) => void handlers.set(type, fn),
    skipWaiting: async () => void (state.skipped = true),
    clients: { claim: async () => void (state.claimed = true) },
  };
  const caches = {
    open: async (name: string) => {
      if (!store.has(name)) store.set(name, new Map());
      const cache = store.get(name)!;
      return { put: async (path: string, res: Response) => void cache.set(path, res), match: async (path: string) => cache.get(path)?.clone() };
    },
    keys: async () => [...store.keys()],
    delete: async (name: string) => store.delete(name),
  };
  const fetch = async (input: string | { url: string }) => {
    const path = typeof input === 'string' ? input : new URL(input.url).pathname;
    state.asked.push(path);
    if (!state.online) throw new TypeError('offline');
    return net(path);
  };
  const code = source.replace('__VERSION__', version).replace('__FILES__', JSON.stringify(FILES));
  new Function('self', 'caches', 'fetch', code)(self, caches, fetch);

  const run = async (type: string) => {
    let done: Promise<unknown> = Promise.resolve();
    handlers.get(type)!({ waitUntil: (p) => { done = p; }, respondWith: () => undefined });
    await done;
  };
  // undefined when the worker leaves the request to the browser
  const request = (path: string, init: { mode?: string; method?: string } = {}) => {
    let answer: Promise<Response> | undefined;
    const url = new URL(path, 'https://app.test').href;
    handlers.get('fetch')!({ request: { url, method: 'GET', mode: 'cors', ...init }, respondWith: (p) => { answer = p; }, waitUntil: () => undefined });
    return answer;
  };
  return { run, request, state, store };
}
const good: Net = (path) => (path === '/' ? html(PAGE) : file(`body of ${path}`));

describe('service worker install', () => {
  it('stores the page and every file of the build, then takes over at once', async () => {
    const w = worker(good);
    await w.run('install');
    expect([...w.store.get('krikbuzz-v1')!.keys()].sort()).toEqual(['/', ...FILES].sort());
    expect(w.state.skipped).toBe(true);
  });

  it.each<[string, Net]>([
    ['a script is answered with the page', (p) => (p.endsWith('.js') ? html(PAGE) : good(p))],
    ['a file is missing', (p) => (p.endsWith('.css') ? new Response('', { status: 404 }) : good(p))],
    ['the page names the scripts of another build', (p) => (p === '/' ? html('<script src="/assets/index-0.js">') : good(p))],
    ['the page is an error page', (p) => (p === '/' ? html(PAGE, 502) : good(p))],
  ])('stores nothing and does not take over when %s', async (_name, net) => {
    const w = worker(net);
    await expect(w.run('install')).rejects.toThrow();
    expect(w.store.size).toBe(0);
    expect(w.state.skipped).toBe(false);
  });

  it('removes the caches of older versions only when it takes over, and nobody else’s', async () => {
    const w = worker(good, new Map([['krikbuzz-v0', new Map()], ['something-else', new Map()]]));
    await w.run('install');
    expect([...w.store.keys()]).toContain('krikbuzz-v0');
    await w.run('activate');
    expect([...w.store.keys()].sort()).toEqual(['krikbuzz-v1', 'something-else']);
    expect(w.state.claimed).toBe(true);
  });
});

describe('service worker requests', () => {
  it('opens the page from the network while there is one, even when a stored page exists', async () => {
    let page = PAGE;
    const w = worker((p) => (p === '/' ? html(page) : good(p)));
    await w.run('install');
    page = 'the next deploy';
    expect(await (await w.request('/', { mode: 'navigate' }))!.text()).toBe('the next deploy');
  });

  it('opens the stored page and files without a network', async () => {
    const w = worker(good);
    await w.run('install');
    w.state.online = false;
    expect(await (await w.request('/any/path', { mode: 'navigate' }))!.text()).toBe(PAGE);
    expect(await (await w.request('/assets/index-1.js'))!.text()).toBe('body of /assets/index-1.js');
  });

  it('fails like the browser would when nothing is stored', async () => {
    const w = worker(good);
    w.state.online = false;
    await expect(w.request('/', { mode: 'navigate' })).rejects.toThrow('offline');
  });

  it('never touches the API, the socket, writes, other sites, or files of another build', () => {
    const w = worker(good);
    for (const path of ['/api/auth/me', '/api/matches/demo/chat', '/api/matches/demo/predictions/me', '/api/matches/demo/scorecard', '/ws?matchId=demo', '/assets/index-2.js', 'https://elsewhere.test/icon-192.png']) {
      expect(w.request(path), path).toBeUndefined();
    }
    expect(w.request('/api/health/details', { mode: 'navigate' })).toBeUndefined();
    expect(w.request('/', { method: 'POST' })).toBeUndefined();
    expect(w.state.asked).toEqual([]);
  });
});

describe('wicket notifications', () => {
  // The worker's own `self` with the parts a notification needs.
  function setup(open: { focus: () => unknown }[] = []) {
    const handlers = new Map<string, (e: unknown) => void>();
    const shown: unknown[][] = [];
    const opened: string[] = [];
    const self = {
      location: { origin: 'https://app.test' },
      addEventListener: (type: string, fn: (e: unknown) => void) => void handlers.set(type, fn),
      registration: { showNotification: async (...a: unknown[]) => void shown.push(a) },
      clients: { matchAll: async () => open, openWindow: async (path: string) => void opened.push(path) },
    };
    new Function('self', 'caches', 'fetch', source.replace('__VERSION__', 'v1').replace('__FILES__', '[]'))(self, {}, () => undefined);
    const fire = async (type: string, event: object) => {
      let done: Promise<unknown> = Promise.resolve();
      handlers.get(type)!({ ...event, waitUntil: (p: Promise<unknown>) => { done = p; } });
      await done;
    };
    return { fire, shown, opened };
  }

  it('shows what the server wrote, replacing the wicket before it', async () => {
    const { fire, shown } = setup();
    await fire('push', { data: { json: () => ({ title: 'Wicket! Al is out', body: '45/3', tag: 'wicket' }) } });
    expect(shown).toEqual([['Wicket! Al is out', { body: '45/3', tag: 'wicket', renotify: true, icon: '/icon-192.png', badge: '/badge-96.png' }]]);
  });

  it.each([['no data', null], ['no JSON', { json: () => { throw new SyntaxError('x'); } }], ['null', { json: () => null }]])('still shows something for %s', async (_name, data) => {
    const { fire, shown } = setup();
    await fire('push', { data });
    expect(shown[0]![0]).toBe('Krikbuzz Live');
  });

  it('a click brings the open page to the front, or opens the app', async () => {
    let focused = 0; let closed = 0;
    const click = { notification: { close: () => closed++ } };
    const one = setup([{ focus: () => focused++ }]);
    await one.fire('notificationclick', click);
    expect([focused, one.opened]).toEqual([1, []]);
    const none = setup();
    await none.fire('notificationclick', click);
    expect([none.opened, closed]).toEqual([['/'], 2]);
  });
});
