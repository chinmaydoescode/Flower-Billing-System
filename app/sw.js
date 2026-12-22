// Keeps a copy of the customer app so it opens even with weak internet.
// CHANGE THE NUMBER with every upload: that throws away the old copy.
const CACHE = 'shop-v37';
// Only these files, and /vendor/, are ever kept. Nothing from the shop's /admin/ pages.
const FILES = ['/', '/style.css', '/config.js', '/common.js', '/customer.js', '/logo.svg', '/manifest.webmanifest',
  '/icons/flower.svg', '/icons/icon-192.png', '/i18n/en.json', '/i18n/hi.json', '/i18n/mr.json', '/vendor/fonts.css', '/vendor/qrcode.js'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(names => Promise.all(names.filter(n => n !== CACHE).map(n => caches.delete(n))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  const vendor = url.pathname.startsWith('/vendor/');   // fixed versions: use the saved copy first
  const path = e.request.mode === 'navigate' && url.pathname === '/' ? '/' : url.pathname;
  if (!vendor && !FILES.includes(path)) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const saved = await cache.match(path);
    if (vendor && saved) return saved;
    try {
      const res = await fetch(e.request);
      if (res.ok) cache.put(path, res.clone());
      return res;
    } catch (err) {
      if (saved) return saved;
      throw err;
    }
  })());
});
