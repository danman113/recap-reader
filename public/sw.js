// Offline support. The page itself is fetched network-first, so a new deploy shows up on the next
// visit; hashed build assets and Google Fonts are cache-first (their URLs change when they do).
// Paths are relative to this file, so the app works under any base path (e.g. GitHub Pages).
const CACHE = 'recap-v3';
const SHELL = ['./', './index.html', './manifest.webmanifest', './favicon.png', './icon-192.png'];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    await c.addAll(SHELL);
    // The first visit fetched the build's scripts and styles before this worker existed, so
    // cache the ones the page references now; otherwise the app would not open offline.
    const html = await (await c.match('./index.html')).text();
    const assets = [...new Set(html.match(/\.\/assets\/[^"'\s>]+/g) ?? [])];
    await c.addAll(assets);
  })());
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))),
  );
  self.clients.claim();
});

function put(req, res) {
  if (res.ok || res.type === 'opaque') {
    const copy = res.clone();
    caches.open(CACHE).then((c) => c.put(req, copy));
  }
  return res;
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const sameOrigin = url.origin === self.location.origin;
  const fonts = url.host === 'fonts.googleapis.com' || url.host === 'fonts.gstatic.com';
  // Model weights (Hugging Face) are cached by WebLLM itself; leave everything else alone.
  if (!sameOrigin && !fonts) return;

  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req).then((res) => put(req, res))
        .catch(() => caches.match(req).then((hit) => hit || caches.match('./index.html'))),
    );
    return;
  }
  e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((res) => put(req, res))));
});
