/* Amalgative Redline offline app-shell service worker (web builds only). */
const CACHE_NAME = "redline-shell-v2";
const PRECACHE_URLS = [
  "/",
  "/manifest.webmanifest",
  "/redline.svg",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-maskable-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_URLS).catch(() => undefined)),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))),
    ),
  );
  self.clients.claim();
});

async function precacheFromManifest(entry) {
  let manifest;
  try {
    const res = await fetch("/sw-manifest.json", { cache: "no-store" });
    if (!res.ok) return;
    manifest = await res.json();
  } catch {
    return;
  }
  if (!entry || manifest.entry !== entry || !Array.isArray(manifest.files)) return;
  const cache = await caches.open(CACHE_NAME);
  const want = new Set(manifest.files.map((f) => new URL(f, self.location.origin).href));
  want.add(new URL("/", self.location.origin).href);
  for (const url of want) {
    if (await cache.match(url, { ignoreVary: true })) continue;
    try {
      const res = await fetch(url, { cache: "no-store" });
      if (res.ok) await cache.put(url, res);
    } catch {
      /* ignore individual fetch failure so remaining files still precache */
    }
  }
  for (const req of await cache.keys()) {
    if (!want.has(req.url)) await cache.delete(req);
  }
}

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  } else if (event.data && event.data.type === "PRECACHE") {
    event.waitUntil(precacheFromManifest(event.data.entry));
  }
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Build precache manifest and update probes must always come from network.
  if (url.pathname === "/sw-manifest.json") return;

  // Navigation / index.html: network-first so webUpdate.ts and fresh deploys win,
  // falling back to cached shell when offline.
  if (req.mode === "navigate" || url.pathname === "/" || url.pathname === "/index.html") {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            void caches.open(CACHE_NAME).then((c) => c.put("/", copy));
          }
          return res;
        })
        .catch(
          async () =>
            (await caches.match("/", { ignoreVary: true })) ||
            (await caches.match(req, { ignoreVary: true })) ||
            Response.error(),
        ),
    );
    return;
  }

  // Immutable hashed assets, icons, and manifest: cache-first with ignoreVary
  // so CDN `Vary: Origin` CORS module requests match precached entries offline.
  if (
    url.pathname.startsWith("/assets/") ||
    url.pathname.startsWith("/icons/") ||
    url.pathname === "/redline.svg" ||
    url.pathname === "/manifest.webmanifest"
  ) {
    event.respondWith(
      caches.match(req, { ignoreVary: true }).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((res) => {
          if (res.ok) {
            const copy = res.clone();
            void caches.open(CACHE_NAME).then((c) => c.put(req, copy));
          }
          return res;
        });
      }),
    );
  }
});
