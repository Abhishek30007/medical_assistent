// Offline cache: app shell + data are cached so the schedule, precautions and
// diet chart work with no internet.
const CACHE = 'medpay-v1';
const ASSETS = [
  './', './index.html', './portal.html', './styles.css', './manifest.json', './icons/icon.svg',
  './js/app.js', './js/portal.js', './js/store.js', './js/schedule.js', './js/native.js', './js/ui.js',
  './js/data/medicines.js', './js/data/foods.js',
  './js/agents/validation.js', './js/agents/diet.js', './js/agents/helper.js',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

// Network first (fresh code while developing), cache fallback when offline.
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(
    fetch(e.request)
      .then((res) => { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); return res; })
      .catch(() => caches.match(e.request).then((r) => r || caches.match('./index.html')))
  );
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then((cs) => (cs[0] ? cs[0].focus() : self.clients.openWindow('./index.html#home'))));
});
