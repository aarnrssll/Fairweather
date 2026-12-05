// Service worker: keeps the app's own files on the phone so it opens offline.
// Weather data is saved by the app itself (localStorage), so other sites pass straight through.
//
// Updates: app files are loaded from the network whenever there's a connection ("network first"),
// so a reload always gets the latest version; the saved copy is used only offline or when the
// network is very slow. The deploy workflow replaces __BUILD__ with the commit id, so every deploy
// changes this file, the phone installs the new worker, and the page reloads itself (see app.js).

const VERSION = 'wx-__BUILD__';
const NETWORK_TIMEOUT_MS = 5000;
const SHELL = [
  './',
  './index.html',
  './styles.css',
  './manifest.webmanifest',
  './js/app.js',
  './js/storage.js',
  './js/settings.js',
  './js/cache.js',
  './js/theme.js',
  './js/gestures.js',
  './js/updates.js',
  './js/install.js',
  './js/nws-backup.js',
  './js/sun.js',
  './js/nowcast.js',
  './js/connection-log.js',
  './js/ensemble.js',
  './js/sections/alerts.js',
  './js/sections/now.js',
  './js/sections/daily.js',
  './js/sections/footer.js',
  './js/version.js',
  './js/themes.js',
  './js/moon.js',
  './js/format.js',
  './js/icons.js',
  './js/places.js',
  './js/weather.js',
  './js/meteogram.js',
  './js/locations-sheet.js',
  './js/settings-sheet.js',
  './js/sources/openmeteo.js',
  './js/sources/nws.js',
  './js/radar.js',
  './vendor/leaflet/leaflet.js',
  './vendor/leaflet/leaflet.css',
  './vendor/fonts/barlow-latin-400-normal.woff2',
  './vendor/fonts/barlow-latin-500-normal.woff2',
  './vendor/fonts/barlow-latin-600-normal.woff2',
  './vendor/fonts/barlow-condensed-latin-500-normal.woff2',
  './vendor/fonts/barlow-condensed-latin-600-normal.woff2',
  './icons/icon-192.png',
  './icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  // cache: 'reload' skips the browser's HTTP cache, so a new version never saves old copies.
  event.waitUntil(
    caches.open(VERSION)
      .then((c) => c.addAll(SHELL.map((url) => new Request(url, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      // Only Fairweather's own old caches: other apps on aarnrssll.github.io share this origin's caches.
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('wx-') && k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const key = req.mode === 'navigate' ? './index.html' : req;
    // 'no-cache' revalidates with the server (a cheap "not modified" when nothing changed).
    const netReq = req.mode === 'navigate'
      ? new Request(req.url, { cache: 'no-cache', credentials: 'same-origin' })
      : new Request(req, { cache: 'no-cache' });
    const network = fetch(netReq).then((res) => {
      if (res.ok) cache.put(key, res.clone());
      return res;
    });
    try {
      return await Promise.race([
        network,
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), NETWORK_TIMEOUT_MS)),
      ]);
    } catch {
      const cached = await cache.match(key, { ignoreSearch: true });
      if (cached) return cached;
      try { return await network; } catch { /* offline and nothing saved */ }
      return new Response('Offline', { status: 503, headers: { 'Content-Type': 'text/plain' } });
    }
  })());
});
