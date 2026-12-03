/**
 * The service worker of the first-visit precache acceptance (A2, `precache-cache-lock.browser.test.ts`): on install it
 * precaches one chunk with the production {@link installPrecache}, as `service-worker.ts` does with its whole list. Its
 * script URL names the run (`?run=`), so every run asks for its own chunk.
 */
import { installPrecache } from '#offline/service-worker-store.js';

/** The worker global, as far as this file uses it (the DOM library has no `ServiceWorkerGlobalScope`). */
type WorkerScope = Readonly<{
  addEventListener: (
    type: 'install',
    listener: (event: { waitUntil: (promise: Promise<unknown>) => void }) => void,
  ) => void;
  location: Location;
  caches: CacheStorage;
  fetch: typeof fetch;
}>;

const scope = globalThis as unknown as WorkerScope;
const run = new URL(scope.location.href).searchParams.get('run') ?? '';

scope.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const url = `/__precache-lock/chunk.js?run=${run}`;
      await installPrecache({
        items: [{ url, cacheKey: url, revisioned: false }],
        stored: new Set(),
        fetchFile: async (request) => scope.fetch(request),
        cache: await scope.caches.open(`precache-lock-${run}`),
        origin: scope.location.origin,
      });
    })(),
  );
});
