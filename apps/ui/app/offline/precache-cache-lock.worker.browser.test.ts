/**
 * The service worker of the precache cache-lock acceptances (`precache-cache-lock.browser.test.ts`). A2: on install it
 * precaches one chunk with the production {@link installPrecache}, as `service-worker.ts` does with its boot tier. F4
 * (offline PWA blueprint revision 6, OW3): registered with `?mode=fill`, it installs nothing and, once active, runs one
 * fill batch over one chunk when a page asks, with the production {@link runBatch} and {@link fetchCatalogueFile}, as
 * `service-worker.ts`'s fill does. Its script URL names the run (`?run=`), so every run asks for its own chunk.
 */
import { fetchCatalogueFile, installPrecache, runBatch } from '#offline/service-worker-store.js';

/** The worker global, as far as this file uses it (the DOM library has no `ServiceWorkerGlobalScope`). */
type WorkerScope = Readonly<{
  addEventListener: ((
    type: 'install' | 'activate',
    listener: (event: { waitUntil: (promise: Promise<unknown>) => void }) => void,
  ) => void) &
    ((
      type: 'message',
      listener: (event: {
        readonly data: unknown;
        readonly ports: readonly MessagePort[];
        waitUntil: (promise: Promise<unknown>) => void;
      }) => void,
    ) => void);
  location: Location;
  caches: CacheStorage;
  fetch: typeof fetch;
  skipWaiting: () => Promise<void>;
}>;

const scope = globalThis as unknown as WorkerScope;
const parameters = new URL(scope.location.href).searchParams;
const run = parameters.get('run') ?? '';
const fills = parameters.get('mode') === 'fill';

scope.addEventListener('install', (event) => {
  if (fills) {
    // async-iife: bootstrap -- the F4 worker activates at once; it fills only when a page asks.
    void scope.skipWaiting();
    return;
  }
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

scope.addEventListener('message', (event) => {
  if (!fills || (event.data as { type?: unknown } | undefined)?.type !== 'fill') {
    return;
  }
  event.waitUntil(
    (async () => {
      const url = `/__precache-lock/chunk.js?run=${run}`;
      const cache = await scope.caches.open(`precache-lock-fill-${run}`);
      // Answered once the batch's fetch has started, so the page imports while it is in flight.
      event.ports[0]?.postMessage('started');
      await runBatch({
        entries: [{ url, cacheKey: url, group: 'S1', bytes: 0 }],
        clock: {
          now: () => Date.now(),
          setTimer: (milliseconds, callback) => {
            const timer = setTimeout(callback, milliseconds);
            return () => {
              clearTimeout(timer);
            };
          },
        },
        fetchEntry: async (entry, signal) =>
          fetchCatalogueFile(async (request) => scope.fetch(request), { origin: scope.location.origin, entry }, signal),
        write: async (cacheKey, response) => {
          await cache.put(cacheKey, response);
          return 'stored';
        },
      });
    })(),
  );
});
