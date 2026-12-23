// Service worker: makes the app installable and lets it open without a network.
// The build fills in the two placeholders below and writes the result to dist/sw.js (see vite.config.ts), so every build
// with different files is a different worker with its own cache.
//
// It handles two things only: opening the page, and the files of this build. Everything under /api and /ws goes straight
// to the network, so nobody's login, chat or predictions are ever stored here. The last scorecard is kept by the page
// itself (src/savedCard.ts).
const CACHE = 'krikbuzz-__VERSION__';
const FILES = __FILES__;

// Fetches the page and all files of this build before anything is stored: it is all of them or nothing. While a deploy
// is under way the old server may still answer some requests. Then the page does not name the scripts of this build, or
// a file is missing; the install fails, the previous worker stays, and the browser tries again on a later visit.
async function install() {
  const got = await Promise.all(
    ['/', ...FILES].map(async (path) => {
      const res = await fetch(path, { cache: 'no-cache' });
      const isPage = (res.headers.get('content-type') ?? '').includes('text/html');
      if (!res.ok || isPage !== (path === '/')) throw new Error(`cannot store ${path}`);
      return [path, res];
    }),
  );
  const page = await got[0][1].clone().text();
  if (FILES.some((f) => f.startsWith('/assets/') && !page.includes(f))) throw new Error('the page belongs to another build');
  const cache = await caches.open(CACHE);
  await Promise.all(got.map(([path, res]) => cache.put(path, res)));
  await self.skipWaiting();
}

async function activate() {
  const old = (await caches.keys()).filter((name) => name.startsWith('krikbuzz-') && name !== CACHE);
  await Promise.all(old.map((name) => caches.delete(name)));
  await self.clients.claim();
}

const stored = async (path) => (await caches.open(CACHE)).match(path);

// The page always comes from the network when there is one, so a deploy is visible on the next load. Only when the
// request fails altogether does the stored page open.
async function openPage(request) {
  try {
    return await fetch(request);
  } catch (err) {
    const page = await stored('/');
    if (page) return page;
    throw err;
  }
}

self.addEventListener('install', (event) => event.waitUntil(install()));
self.addEventListener('activate', (event) => event.waitUntil(activate()));
self.addEventListener('fetch', (event) => {
  const { request } = event;
  const { origin, pathname } = new URL(request.url);
  if (request.method !== 'GET' || origin !== self.location.origin || /^\/(api|ws)(\/|$)/.test(pathname)) return;
  if (request.mode === 'navigate') event.respondWith(openPage(request));
  else if (FILES.includes(pathname)) event.respondWith(stored(pathname).then((hit) => hit ?? fetch(request)));
});

// Wicket notifications. Every push must show something, so a message that cannot be read still gets a title.
self.addEventListener('push', (event) => {
  let message = {};
  try {
    message = event.data.json();
  } catch {
    /* shown with the defaults below */
  }
  const { title = 'Krikbuzz Live', body = 'Something happened in the match.', tag = 'wicket' } = message ?? {};
  // The same tag replaces the previous wicket instead of piling up; renotify still makes a sound for the new one.
  event.waitUntil(self.registration.showNotification(title, { body, tag, renotify: true, icon: '/icon-192.png', badge: '/badge-96.png' }));
});

// Opens the app, or brings its open window to the front.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((open) => (open[0] ? open[0].focus() : self.clients.openWindow('/'))));
});
