/* Mood Mapping service worker (opt-in offline mode). Generated at build time; see vite.config.ts.
 * Caches: the app shell (precache), hashed assets + basemap glyphs/sprites (on use), and the last snapshot
 * per city. Never cached: map tiles, mood submissions, the cooldown status call. No IDs, no analytics. */
const VERSION = "__VERSION__";
const PRECACHE = __PRECACHE__;
const SHELL = "mm-shell-" + VERSION;
const STATIC = "mm-static-v1";
const DATA = "mm-data-v1";

self.addEventListener("install", (e) => {
  // Best effort per file: right after a deploy an old page may race a new sw.js; one missing file must not block install.
  e.waitUntil(
    caches.open(SHELL)
      .then((c) => Promise.allSettled(PRECACHE.map((u) => c.add(u))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("mm-shell-") && k !== SHELL).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

async function networkFirst(req, cacheName, fallbackKey) {
  try {
    const res = await fetch(req);
    if (res.ok) {
      const c = await caches.open(cacheName);
      await c.put(fallbackKey || req, res.clone());
    }
    return res;
  } catch (err) {
    const hit = await caches.match(fallbackKey || req);
    if (hit) return hit;
    throw err;
  }
}

async function cacheFirst(req) {
  const hit = await caches.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) (await caches.open(STATIC)).put(req, res.clone());
  return res;
}

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const p = url.pathname;
  if (req.mode === "navigate") {
    // Network first; offline, fall back to the cached shell (query strings like ?live=1 are kept by the page).
    e.respondWith(networkFirst(req, SHELL, "/"));
    return;
  }
  // public, person-free data: the latest snapshot per city and the public config
  if (/^\/api\/(config|snapshot\/[a-z-]+)$/.test(p)) {
    e.respondWith(networkFirst(req, DATA));
    return;
  }
  if (p.startsWith("/api/") || p.startsWith("/tiles/") || p === "/sw.js") return; // never cached
  if (p.startsWith("/assets/") || p.startsWith("/basemap/") || PRECACHE.includes(p)) e.respondWith(cacheFirst(req));
});
