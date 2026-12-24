/* Streamora service worker: installs the app shell so the page opens offline.
   API calls and cross-origin requests are never cached. */
const CACHE = 'streamora-shell-v2';
const SHELL = [
  './', 'index.html', 'styles.css', 'app.js', 'player.html', 'player.js',
  'manifest.json', 'zevryn-zn-favicon-transparent.png',
  'zevryn-main-logo-transparent.png', 'icon-192.png', 'icon-512.png'
];

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE)
      .then(c => c.addAll(SHELL))
      .catch(() => {})
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function save(req, res) {
  if (!res || !res.ok) return;
  const copy = res.clone();
  caches.open(CACHE).then(c => c.put(req, copy)).catch(() => {});
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  /* Icons and images: cache first, then update in the background. */
  if (/\.(png|jpg|jpeg|webp|svg|ico)$/i.test(url.pathname)) {
    e.respondWith(
      caches.match(req).then(hit => {
        const net = fetch(req).then(r => { save(req, r); return r; }).catch(() => hit);
        return hit || net;
      })
    );
    return;
  }

  /* Pages and scripts: network first, fall back to the cached shell offline. */
  e.respondWith(
    fetch(req)
      .then(r => { save(req, r); return r; })
      .catch(() =>
        caches.match(req).then(hit =>
          hit || (req.mode === 'navigate' ? caches.match('index.html') : Response.error())
        )
      )
  );
});
