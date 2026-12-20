const CACHE_NAME = 'sizheng-v__SW_CACHE_VERSION__';
const PRECACHE_STATIC_URLS = [
  './favicon.png',
  './logo.png',
  './icon-512.png',
  './manifest.webmanifest',
];
const BUILD_ASSET_URLS = [];
const PRECACHE_URLS = [...PRECACHE_STATIC_URLS, ...BUILD_ASSET_URLS];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then(async (cache) => {
        await cache.addAll(PRECACHE_URLS);
        const indexRes = await fetch('./index.html', { cache: 'reload' });
        if (indexRes.ok) {
          await cache.put('./index.html', indexRes.clone());
          await cache.put('./', indexRes);
        }
      })
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))),
      )
      .then(() => self.clients.claim()),
  );
});

async function fetchWithTimeout(request, options, timeoutMs) {
  if (!timeoutMs || timeoutMs <= 0 || typeof AbortController === 'undefined') {
    return fetch(request, options);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(request, { ...(options || {}), signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchAndCache(request, isNavigate, cacheControlReload = false, timeoutMs = 0) {
  try {
    const options = cacheControlReload ? { cache: 'no-cache' } : undefined;
    const response = await fetchWithTimeout(request, options, timeoutMs);
    if (response && response.ok) {
      const cache = await caches.open(CACHE_NAME);
      await cache.put(request, response.clone());
      if (isNavigate) {
        const path = new URL(request.url).pathname;
        if (path === '/' || path.endsWith('/index.html')) {
          await cache.put('./index.html', response.clone());
          await cache.put('./', response.clone());
        }
      }
    }
    return response;
  } catch {
    return null;
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname === '/healthz' || url.pathname.startsWith('/api/')) return;

  const isNavigate = request.mode === 'navigate';
  const isImmutableAsset =
    url.pathname.includes('/assets/') ||
    /\/data\/courses\/[^/]+\/(bundle|vault)\.[a-f0-9]+\.(enc\.)?json$/.test(url.pathname);
  const isDynamicJson = !isImmutableAsset && url.pathname.startsWith('/data/');

  // Immutable hashed JS/CSS chunks and content-hashed course bundles: strict Cache-First
  if (isImmutableAsset) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(request);
        if (cached) return cached;
        const networkResponse = await fetchAndCache(request, false, false, 0);
        return networkResponse || Response.error();
      }),
    );
    return;
  }

  // Network-first with 1.8s fast fallback to cached shell/data
  if (isNavigate || isDynamicJson) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached =
          (await cache.match(request)) || (isNavigate ? await cache.match('./index.html') : null);

        if (cached) {
          const networkResponse = await fetchAndCache(request, isNavigate, true, 1800);
          if (networkResponse && networkResponse.ok) return networkResponse;
          event.waitUntil(fetchAndCache(request, isNavigate, true, 15000));
          return cached;
        }

        const networkResponse = await fetchAndCache(request, isNavigate, true, 0);
        return networkResponse || Response.error();
      }),
    );
    return;
  }

  // Other static assets (icons, manifest, images): instant cache + background refresh
  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      const cached = await cache.match(request);
      if (cached) {
        event.waitUntil(fetchAndCache(request, false, false, 10000));
        return cached;
      }
      const networkResponse = await fetchAndCache(request, false, false, 0);
      return networkResponse || Response.error();
    }),
  );
});
