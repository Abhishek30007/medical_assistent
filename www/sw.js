// Offline cache: app shell + data are cached so the schedule, precautions and
// diet chart work with no internet.
const CACHE = 'medpay-v5';
const OCR_CACHE = 'medpay-ocr-v1'; // text-reader engine + English language data from the CDN
const ASSETS = [
  './', './index.html', './portal.html', './styles.css', './manifest.json', './icons/icon.svg',
  './js/app.js', './js/portal.js', './js/scanner.js', './js/store.js', './js/schedule.js', './js/native.js', './js/ui.js',
  './js/data/medicines.js', './js/data/foods.js',
  './js/agents/validation.js', './js/agents/diet.js', './js/agents/helper.js', './js/agents/retrieval.js',
  './js/agents/agent-client.js', './js/agents/agent-view.js', './js/agents/goal-agent.js', './js/agents/goal-view.js',
  './js/firebase-config.js', './js/cloud/cloud.js', './js/cloud/sync.js', './js/cloud/model.js',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== OCR_CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

// Network first (fresh code while developing), cache fallback when offline.
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  // OCR engine files are versioned on the CDN: cache-first so scanning works offline after the first use.
  if (e.request.method === 'GET' && url.hostname === 'cdn.jsdelivr.net' && /tesseract/.test(url.pathname)) {
    e.respondWith(caches.open(OCR_CACHE).then((c) => c.match(e.request).then((hit) => hit || fetch(e.request).then((res) => { if (res.ok) c.put(e.request, res.clone()); return res; }))));
    return;
  }
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  // Live AI/API answers are never cached: offline, the app must see that the backend is unreachable.
  if (url.pathname.includes('/api/')) return;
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
