'use strict';
// Keeps the installed app working offline. Scans live in IndexedDB, not here.
const CACHE = 'cam-scan-shell';
const SHELL = ['./', 'app.js', 'cv.js', 'local.js', 'pdf.js', 'worker.js', 'style.css', 'icon.png', 'manifest.webmanifest',
  'fonts/anton.woff2', 'fonts/bebas-neue.woff2', 'fonts/cormorant.woff2', 'fonts/cormorant-italic.woff2', 'fonts/inter-400.woff2', 'fonts/inter-500.woff2'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

// Newest version when online, saved copy when offline or the connection is slow.
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || !e.request.url.startsWith(self.registration.scope)) return;
  if (e.request.url.includes('/ocr-7/')) { // large and never changes: download once
    e.respondWith(caches.open(CACHE).then(async (c) => {
      const hit = await c.match(e.request.url);
      if (hit) return hit;
      const res = await fetch(e.request.url);
      if (res.ok) await c.put(e.request.url, res.clone());
      return res;
    }));
    return;
  }
  const fresh = fetch(e.request.url, { cache: 'no-cache' }).then(async (res) => {
    if (res.ok) await (await caches.open(CACHE)).put(e.request.url, res.clone());
    return res;
  });
  e.waitUntil(fresh.catch(() => {}));
  const saved = () => caches.match(e.request, { ignoreSearch: true });
  e.respondWith((async () => {
    const slow = new Promise((r) => setTimeout(r, 2500)).then(saved);
    try {
      return await Promise.race([fresh, slow]) || await fresh;
    } catch (err) {
      const copy = await saved();
      if (copy) return copy;
      throw err;
    }
  })());
});
