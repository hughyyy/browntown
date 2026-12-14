/*
 * BrownTown app-shell cache (`D-32`, `FR-35`).
 *
 * Caches the shell only. `/api/*`, `/media/*`, `/ws` and `/healthz` are never
 * intercepted, so no message, transcript or avatar byte is ever served from the
 * cache. Navigations are network-first with the cached shell as the offline
 * fallback; hashed assets are stale-while-revalidate.
 *
 * Bump CACHE when the precache list changes.
 */
const CACHE = "browntown-shell-v1";
const SHELL = [
  "/",
  "/theme-boot.js",
  "/manifest.webmanifest",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
];

/** Paths that must always reach the server. */
const BYPASS = ["/api/", "/media/", "/ws", "/healthz"];

function isBypassed(url) {
  return BYPASS.some((prefix) => url.pathname === prefix || url.pathname.startsWith(prefix));
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin || isBypassed(url)) return;

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          void caches.open(CACHE).then((cache) => cache.put("/", copy));
          return response;
        })
        .catch(async () => (await caches.match("/")) ?? Response.error()),
    );
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      const refresh = fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            void caches.open(CACHE).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => cached ?? Response.error());
      return cached ?? refresh;
    }),
  );
});
