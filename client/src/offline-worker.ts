type WorkerEvent = { waitUntil(promise: Promise<unknown>): void };
type WorkerFetchEvent = WorkerEvent & { request: Request; respondWith(response: Promise<Response>): void };
type WorkerScope = {
  registration: { scope: string };
  clients: { claim(): Promise<void> };
  skipWaiting(): Promise<void>;
  addEventListener(type: "install" | "activate", listener: (event: WorkerEvent) => void): void;
  addEventListener(type: "fetch", listener: (event: WorkerFetchEvent) => void): void;
};

const CACHE_NAME = "workout-dashboard-shell-v2";

export function installOfflineWorker(): void {
  const worker = globalThis as unknown as WorkerScope;

  worker.addEventListener("install", (event) => {
    event.waitUntil((async () => {
      const cache = await caches.open(CACHE_NAME);
      try {
        const shellRequest = new Request(worker.registration.scope, { cache: "reload" });
        const shellResponse = await fetch(shellRequest);
        if (shellResponse.ok) {
          await cache.put(worker.registration.scope, shellResponse.clone());
          const html = await shellResponse.text();
          const assetUrls = Array.from(html.matchAll(/(?:src|href)=["']([^"']+)["']/g))
            .flatMap((match) => match[1] ? [match[1]] : [])
            .filter((value) => !value.startsWith("data:"))
            .map((value) => new URL(value, worker.registration.scope))
            .filter((url) => url.origin === new URL(worker.registration.scope).origin);
          await Promise.all(assetUrls.map(async (url) => {
            const response = await fetch(url);
            if (response.ok) await cache.put(url, response);
          }));
        }
      } catch {
        // A later connected load can still fill the runtime cache.
      }
      await worker.skipWaiting();
    })());
  });

  worker.addEventListener("activate", (event) => {
    event.waitUntil((async () => {
      const names = await caches.keys();
      await Promise.all(names.filter((name) => name.startsWith("workout-dashboard-shell-") && name !== CACHE_NAME).map((name) => caches.delete(name)));
      await worker.clients.claim();
    })());
  });

  worker.addEventListener("fetch", (event) => {
    const request = event.request;
    if (request.method !== "GET") return;
    const url = new URL(request.url);
    const scope = new URL(worker.registration.scope);
    if (url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return;

    if (request.mode === "navigate" || request.destination === "document") {
      event.respondWith((async () => {
        const cache = await caches.open(CACHE_NAME);
        try {
          const response = await fetch(request);
          if (response.ok) await cache.put(worker.registration.scope, response.clone());
          return response;
        } catch {
          return (await cache.match(worker.registration.scope)) || Response.error();
        }
      })());
      return;
    }

    if (["script", "style", "font", "image"].includes(request.destination)) {
      event.respondWith((async () => {
        const cache = await caches.open(CACHE_NAME);
        const cached = await cache.match(request);
        if (cached) return cached;
        const response = await fetch(request);
        if (response.ok) await cache.put(request, response.clone());
        return response;
      })());
    }
  });
}
