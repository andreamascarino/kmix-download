// La pagina funziona senza rete una volta aperta: prima la rete, così un aggiornamento arriva
// subito; senza rete vale la copia.
const CACHE = 'taratura-3';
const FILES = ['./', 'manifest.webmanifest', 'icona.svg', 'icona-180.png', 'icona-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(names => Promise.all(names.filter(n => n.startsWith('taratura-') && n !== CACHE).map(n => caches.delete(n))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || !e.request.url.startsWith(self.registration.scope)) return;
  e.respondWith(fetch(e.request)
    .then(r => {
      if (r.ok) { const copy = r.clone(); e.waitUntil(caches.open(CACHE).then(c => c.put(e.request, copy))); }
      return r;
    })
    .catch(() => caches.match(e.request, { ignoreSearch: true })));
});
