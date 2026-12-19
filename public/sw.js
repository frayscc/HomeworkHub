/* HomeworkHub service worker — cache fonts so they are downloaded once and
   then served from local cache on every refresh / reopen / hard refresh.
   Only /fonts/ is handled; everything else falls through to the network
   untouched. To ship new fonts, bump CACHE (or change the font filename) so
   the old cache is dropped and the new files are fetched once. */
const CACHE = "hh-fonts-v3";
const FONTS = [
  "/fonts/LXGWWenKai-UI.woff2"
];

self.addEventListener("install", event => {
  self.skipWaiting();
  event.waitUntil(caches.open(CACHE).then(c => c.addAll(FONTS)).catch(() => {}));
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.startsWith("hh-fonts-") && k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", event => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== location.origin || !FONTS.includes(url.pathname)) return;
  event.respondWith(
    caches.open(CACHE).then(cache =>
      cache.match(event.request).then(hit =>
        hit || fetch(event.request).then(res => {
          if (res.ok) cache.put(event.request, res.clone());
          return res;
        })
      )
    )
  );
});
