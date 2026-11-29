// Exists only to satisfy Chrome's install-prompt requirement (a registered
// service worker with a fetch handler). Deliberately does no caching — a
// prior version cached pages/assets and once served a stale JS bundle during
// dev, causing a React hydration mismatch. This one is a pure network
// passthrough, so it can never serve stale content.
self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", (event) => {
  const req = event.request;

  // Never touch non-GET requests or cross-origin (backend) calls — hand
  // them back to the browser untouched. A POST that this worker re-issues
  // itself can fail (observed on iOS Safari: "FetchEvent.respondWith
  // received an error") even after the backend already completed the
  // request, making a successful send look like a failure on the phone.
  if (req.method !== "GET") return;
  if (new URL(req.url).origin !== self.location.origin) return;

  event.respondWith(fetch(req));
});
