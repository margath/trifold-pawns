/* The Tri-Fold Pawn Maker - offline service worker.
 *
 * Strategy:
 *   - navigations  : network-first, falling back to the cached shell, so a
 *                    freshly deployed build is picked up immediately when
 *                    online but the tool still opens at the table with no wifi.
 *   - static assets: stale-while-revalidate - instant from cache, refreshed in
 *                    the background for next launch.
 *
 * Bump CACHE_VERSION on every deploy; the activate handler evicts old caches.
 */
const CACHE_VERSION = 'trifold-v2026.11.30.04';
const SHELL = [
  './',
  './index.html',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
  './icons/favicon-64.png'
];

// The pages the app cannot open offline without. If either fails to cache the
// install is abandoned, so the previous worker (and its cache) stays in charge
// instead of being replaced by one with no shell to fall back on.
const REQUIRED = ['./', './index.html'];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_VERSION).then(cache =>
      // addAll rejects the whole batch if any single file 404s, which would
      // leave the app permanently uninstallable. Add them individually, and
      // only treat the required pages as fatal.
      Promise.all(SHELL.map(url =>
        cache.add(url).then(() => null, err => {
          console.warn('[sw] could not cache', url, err);
          return REQUIRED.includes(url) ? url : null;
        })
      )).then(failed => {
        const missing = failed.filter(Boolean);
        if (missing.length) {
          // Drop the half-filled cache; activate would otherwise keep it.
          return caches.delete(CACHE_VERSION).then(() => {
            throw new Error('shell not cached: ' + missing.join(', '));
          });
        }
      })
    ).then(() => self.skipWaiting())
  );
});

// Lookups only ever consult this build's cache, so the beta's cache (same
// origin) can never answer a request.
function cachedResponse(request) {
  return caches.open(CACHE_VERSION).then(c => c.match(request));
}

// Deletes one of this app's old caches. Early beta builds used the same
// 'trifold-v' names, so a cache holding only /beta/ files is left alone.
function dropOldCache(name) {
  const betaPath = new URL('beta/', self.registration.scope).pathname;
  return caches.open(name)
    .then(cache => cache.keys())
    .then(reqs => {
      const betaOnly = reqs.length > 0 && reqs.every(r => new URL(r.url).pathname.startsWith(betaPath));
      return betaOnly ? false : caches.delete(name);
    });
}

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        // Only this app's own 'trifold-v' caches: the beta app shares the origin.
        keys.filter(k => k.startsWith('trifold-v') && k !== CACHE_VERSION)
          .map(dropOldCache)
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;   // never touch cross-origin

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then(response => {
          const copy = response.clone();
          caches.open(CACHE_VERSION).then(c => c.put(request, copy));
          return response;
        })
        .catch(() => cachedResponse(request).then(r => r || cachedResponse('./index.html')))
    );
    return;
  }

  event.respondWith(
    cachedResponse(request).then(cached => {
      const network = fetch(request)
        .then(response => {
          if (response && response.status === 200 && response.type === 'basic') {
            const copy = response.clone();
            caches.open(CACHE_VERSION).then(c => c.put(request, copy));
          }
          return response;
        })
        .catch(() => cached);
      return cached || network;
    })
  );
});

// Lets the page trigger an immediate update rather than waiting for all tabs
// to close (see the "update ready" prompt in index.html).
self.addEventListener('message', event => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});
