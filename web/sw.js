/**
 * Folio PWA Service Worker
 * - Versioned app shell cache (`folio-shell-v1`, CI-stamped per deploy)
 * - Immediate activation (`skipWaiting` + `clients.claim`) with `SW_ACTIVATED` broadcast
 * - Network-first for HTML/JS/CSS/manifest so updates land immediately when online
 * - Never intercepts `/api/*`, `version.json`, `ota-manifest.json`, or cross-origin requests
 */

const CACHE_NAME = 'folio-shell-v1';
const SW_VERSION = '1.0.0';

const APP_SHELL_ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/tokens.css',
  './css/layout.css',
  './css/reader.css',
  './css/overlays.css',
  './js/app.js',
  './js/config.js',
  './js/storage.js',
  './js/lexilab-sync.js',
  './js/cloud-sync.js',
  './js/demo-books.js',
  './js/parsers.js',
  './js/morphology.js',
  './js/translate-api.js',
  './js/tts.js',
  './js/library-view.js',
  './js/reader-view.js',
  './js/word-ui.js',
  './js/vocab-view.js',
  './data/quick-dict.json',
  './icons/icon.svg',
  './icons/icon-maskable.svg',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      await Promise.allSettled(
        APP_SHELL_ASSETS.map(async (assetUrl) => {
          try {
            const response = await fetch(new Request(assetUrl, { cache: 'reload' }));
            if (response && response.ok) {
              await cache.put(assetUrl, response.clone());
            }
          } catch {
            // Skip unreachable asset during install so SW still installs cleanly.
          }
        })
      );
      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      );

      await self.clients.claim();

      const clients = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });
      for (const client of clients) {
        client.postMessage({
          type: 'SW_ACTIVATED',
          version: SW_VERSION,
          cacheName: CACHE_NAME,
        });
      }
    })()
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  // Never intercept cross-origin requests (GitHub Gist API, dictionary/translate/AI/CDNs).
  if (url.origin !== self.location.origin) return;

  // Never intercept backend API requests.
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return;

  // Never serve cached deploy manifests — always hit the network directly.
  if (
    url.pathname.endsWith('/version.json') ||
    url.pathname.endsWith('/ota-manifest.json')
  ) {
    return;
  }

  // Network-first strategy for same-origin app shell & navigation requests.
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      try {
        const networkResponse = await fetch(request, { cache: 'no-cache' });
        if (networkResponse && networkResponse.ok && networkResponse.type === 'basic') {
          cache.put(request, networkResponse.clone()).catch(() => {});
        }
        return networkResponse;
      } catch {
        const cached = await cache.match(request, { ignoreSearch: false });
        if (cached) return cached;

        if (request.mode === 'navigate') {
          const indexFallback = await cache.match('./index.html');
          if (indexFallback) return indexFallback;
        }

        const looseCached = await cache.match(request, { ignoreSearch: true });
        if (looseCached) return looseCached;

        return new Response('Offline — resource not cached.', {
          status: 503,
          statusText: 'Service Unavailable',
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        });
      }
    })()
  );
});
