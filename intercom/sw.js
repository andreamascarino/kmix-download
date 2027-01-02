// La pagina si apre anche se la rete balla: prima la rete, così un aggiornamento arriva subito;
// senza rete vale la copia. Le richieste di incontro (POST e /prova/) non si toccano.
const CACHE = 'intercom-3';
const FILES = ['./', 'intercom.css', 'app.js', 'sessione.js', 'incontro.js',
  'manifest.webmanifest', 'icona.svg', 'icona-180.png', 'icona-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(names => Promise.all(names.filter(n => n.startsWith('intercom-') && n !== CACHE).map(n => caches.delete(n))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = e.request.url;
  if (e.request.method !== 'GET' || !url.startsWith(self.registration.scope) || url.includes('/prova/')) return;
  e.respondWith(fetch(e.request)
    .then(r => {
      if (r.ok) { const copy = r.clone(); e.waitUntil(caches.open(CACHE).then(c => c.put(e.request, copy))); }
      return r;
    })
    .catch(() => caches.match(e.request, { ignoreSearch: true })));
});
