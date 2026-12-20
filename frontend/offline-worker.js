importScripts("./push-worker.js");

const scope = self.registration.scope;
const prefix = `chime-shell:${scope}:`;
const cacheName = prefix + release;
const shell = new URL("index.html", scope).href;
const staticUrls = new Set(assets.map((asset) => new URL(asset, scope).href));

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(cacheName).then((cache) =>
    cache.addAll([new Request(shell, { cache: "reload" }), ...staticUrls]),
  ));
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const old = (await caches.keys()).filter((name) => name.startsWith(prefix) && name !== cacheName);
    await Promise.all(old.map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  if (staticUrls.has(request.url)) {
    event.respondWith(caches.open(cacheName).then(async (cache) =>
      (await cache.match(request)) ?? fetch(request),
    ));
    return;
  }
  const url = new URL(request.url);
  if (request.mode !== "navigate" || !url.href.startsWith(scope)) return;
  const route = url.href.slice(scope.length).split(/[?#]/, 1)[0];
  if (!/^(?:|index\.html|signin|signup|moderation|feed(?:\/[a-f0-9]{24})?)\/?$/.test(route)) return;
  event.respondWith(fetch(request).catch(async () =>
    (await (await caches.open(cacheName)).match(shell)) ?? Response.error(),
  ));
});
