/**
 * HomeNet Planner service worker: keeps the app itself (HTML, scripts, styles, fonts, icons) so it
 * opens with no connection. The data comes from the offline copy in IndexedDB (src/lib/offline.ts);
 * this worker never touches the API, the live socket, extensions or agent downloads.
 *
 * The build (vite.config.ts) fills in the build's version and its files.
 */
const VERSION = '__HOMENET_SW_VERSION__';
const FILES = []; // the build fills this in
const CACHE = `homenet-${VERSION}`;
const PASS = /^\/(api|ws|ext|ext-sdk|dl|metrics|mcp)(\/|$)/;
/** How long a page load waits for the server before opening the saved app. */
const NAV_TIMEOUT_MS = 3000;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((c) => c.addAll(FILES))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k.startsWith('homenet-') && k !== CACHE).map((k) => caches.delete(k))),
      )
      .then(() => self.clients.claim()),
  );
});

/** The network, unless it fails or takes too long; then the saved app. */
function navigate(request) {
  return new Promise((resolve) => {
    let done = false;
    const fallback = () => {
      if (done) return;
      done = true;
      resolve(caches.match('/index.html').then((r) => r || new Response('Offline', { status: 503 })));
    };
    const timer = setTimeout(fallback, NAV_TIMEOUT_MS);
    fetch(request)
      .then((res) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(res);
      })
      .catch(() => {
        clearTimeout(timer);
        fallback();
      });
  });
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || PASS.test(url.pathname)) return;
  if (req.mode === 'navigate') {
    event.respondWith(navigate(req));
    return;
  }
  // Built files have content hashes in their names, so a saved one is always right.
  event.respondWith(caches.match(req, { ignoreSearch: true }).then((hit) => hit || fetch(req)));
});
