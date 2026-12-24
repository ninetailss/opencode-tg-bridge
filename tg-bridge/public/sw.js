/* Service Worker PWA: кэш оболочки и статики; API и SSE всегда идут в сеть */
const CACHE = 'oc-bridge-v13';
const ASSETS = [
  '/',
  '/app.css',
  '/app.js',
  '/manifest.json',
  '/vendor/editor.js',
  '/vendor/highlight.js',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/apple-touch-icon.png',
];
// Оболочка и основные файлы — network-first, чтобы обновления моста сразу доходили до телефона.
const NETWORK_FIRST = new Set(['/', '/index.html', '/app.js', '/app.css', '/manifest.json']);

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(ASSETS))
      .catch(() => {})
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // API, healthz и SSE не кэшируем и не перехватываем
  if (url.pathname.startsWith('/api/') || url.pathname === '/healthz') return;

  const networkFirst = (cacheKey, fallbackReq) => {
    return fetch(fallbackReq)
      .then((resp) => {
        if (resp && resp.ok) {
          const copy = resp.clone();
          caches.open(CACHE).then((c) => c.put(cacheKey, copy)).catch(() => {});
        }
        return resp;
      })
      .catch(() => caches.match(cacheKey).then((r) => r || Response.error()));
  };

  if (req.mode === 'navigate') {
    event.respondWith(networkFirst('/', req));
    return;
  }

  if (NETWORK_FIRST.has(url.pathname)) {
    event.respondWith(networkFirst(url.pathname, req));
    return;
  }

  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      return fetch(req)
        .then((resp) => {
          if (resp && resp.ok) {
            const copy = resp.clone();
            caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
          }
          return resp;
        })
        .catch(() => cached || Response.error());
    })
  );
});
