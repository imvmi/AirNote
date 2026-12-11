const CACHE = "qingjian-shell-__BUILD_ID__";
const ASSETS = __ASSETS__;
self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      const paths = [
        "/",
        "/theme-init.js",
        ...ASSETS,
        "/icon.svg",
        "/icon-180.png",
        "/icon-192.png",
        "/icon-512.png",
        "/manifest.webmanifest",
      ];
      try {
        for (const path of paths) {
          const r = await fetch(path, { cache: "reload" });
          if (
            !r.ok ||
            ((path.startsWith("/assets/") || path.endsWith(".js")) &&
              (r.headers.get("content-type") || "").includes("text/html"))
          )
            throw Error("Incomplete application release");
          await cache.put(path, r);
        }
      } catch (e) {
        await caches.delete(CACHE);
        throw e;
      }
    })(),
  );
});
self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys())
        if (name !== CACHE && name.startsWith("qingjian-shell-"))
          await caches.delete(name);
      await self.clients.claim();
    })(),
  );
});
self.addEventListener("message", (event) => {
  if (event.data?.type === "SKIP_WAITING") self.skipWaiting();
});
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (
    url.origin !== self.location.origin ||
    event.request.method !== "GET" ||
    url.pathname.startsWith("/api/") ||
    ["/recover", "/recover.html", "/recover.js"].includes(url.pathname)
  )
    return;
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      if (event.request.mode === "navigate")
        return (await cache.match("/")) || fetch(event.request);
      const cached = await cache.match(event.request);
      if (cached) return cached;
      const r = await fetch(event.request);
      if (
        r.ok &&
        (url.pathname.startsWith("/assets/") ||
          url.pathname.startsWith("/icon")) &&
        !(r.headers.get("content-type") || "").includes("text/html")
      )
        await cache.put(event.request, r.clone());
      return r;
    })(),
  );
});
