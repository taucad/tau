/**
 * The worker's install under safe mode's stop (offline PWA blueprint revision 6, OW3; H4 and the gated-writes row):
 * the real `service-worker.ts`, loaded over a Cache Storage double, gets the stop while its install is still at its
 * start. Once the stop is acknowledged and the page has swept, the install creates no cache and writes nothing.
 */
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { stopCachingMessageType, versionStateCacheName } from '#offline/pwa-messages.js';
import { deleteOrphanWorkerCaches } from '#offline/pwa-caches.js';

type Listener = (event: unknown) => void;

/** A gate the test opens: a Cache Storage call waits on it. */
const createGate = () => {
  let open: () => void = () => undefined;
  let entered: () => void = () => undefined;
  const reached = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return {
    reached,
    open,
    pass: async () => {
      entered();
      await opened;
    },
  };
};

/** A Cache Storage double that records every put; `keys` and `has` can wait on a gate. */
const createCacheStorage = (
  gates: Readonly<{ keys?: ReturnType<typeof createGate>; has?: ReturnType<typeof createGate> }>,
) => {
  const stores = new Map<string, Map<string, Response>>();
  const puts: string[] = [];
  const cacheOf = (name: string) => {
    const store = stores.get(name) ?? new Map<string, Response>();
    stores.set(name, store);
    return {
      put: async (key: RequestInfo | URL, response: Response) => {
        puts.push(`${name} ${String(key instanceof Request ? key.url : key)}`);
        store.set(String(key instanceof Request ? key.url : key), response);
      },
      match: async (key: RequestInfo | URL) => store.get(String(key instanceof Request ? key.url : key))?.clone(),
      keys: async () => [...store.keys()].map((url) => new Request(url)),
      delete: async (key: RequestInfo | URL) => store.delete(String(key instanceof Request ? key.url : key)),
    };
  };
  // Only the first call of each waits: the install's, or the index load's; the page's sweep never does.
  let keysGated = gates.keys !== undefined;
  let hasGated = gates.has !== undefined;
  const storage = {
    keys: async () => {
      if (keysGated) {
        keysGated = false;
        await gates.keys?.pass();
      }
      return [...stores.keys()];
    },
    has: async (name: string) => {
      if (hasGated) {
        hasGated = false;
        await gates.has?.pass();
      }
      return stores.has(name);
    },
    open: async (name: string) => cacheOf(name),
    delete: async (name: string) => stores.delete(name),
    match: async (key: RequestInfo | URL, options?: { cacheName?: string }) =>
      options?.cacheName === undefined || !stores.has(options.cacheName)
        ? undefined
        : cacheOf(options.cacheName).match(key),
  };
  return { storage, stores, puts };
};

/** Load the real worker over the doubles; answers its listeners by type. */
const loadWorker = async (caches: ReturnType<typeof createCacheStorage>['storage']) => {
  const listeners = new Map<string, Listener[]>();
  vi.stubGlobal('__WB_MANIFEST', [{ url: '/index.html', revision: 'r1' }, '/assets/boot-abc123.js']);
  vi.stubGlobal('__TAU_PRECACHE_CLASSES', {});
  vi.stubGlobal('__TAU_BUILD_ID', 2);
  vi.stubGlobal('__TAU_CATALOGUE', [
    ['/index.html', 'boot', 10],
    ['/assets/boot-abc123.js', 'boot', 10],
  ]);
  vi.stubGlobal('caches', caches);
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.stubGlobal('clients', { matchAll: async () => [], claim: async () => undefined });
  // oxlint-disable-next-line unicorn/no-null -- the platform's value for an empty place.
  vi.stubGlobal('registration', { installing: null, waiting: null });
  vi.stubGlobal('serviceWorker', { state: 'installing' });
  vi.stubGlobal('skipWaiting', async () => undefined);
  vi.stubGlobal('fetch', async () => new Response('file'));
  vi.stubGlobal('addEventListener', (type: string, listener: Listener) => {
    listeners.set(type, [...(listeners.get(type) ?? []), listener]);
  });
  vi.resetModules();
  await import('#offline/service-worker.js');
  const dispatch = async (type: string, event: Record<string, unknown>): Promise<unknown> => {
    const pending: Array<Promise<unknown>> = [];
    for (const listener of listeners.get(type) ?? []) {
      listener({
        ...event,
        waitUntil: (promise: Promise<unknown>) => {
          pending.push(promise);
        },
      });
    }
    return Promise.all(pending);
  };
  return { dispatch };
};

/** Safe mode's page: send the stop, wait for the acknowledgement, then sweep every worker cache (`use-pwa.ts`). */
const stopAndSweep = async (
  worker: Awaited<ReturnType<typeof loadWorker>>,
  caches: ReturnType<typeof createCacheStorage>['storage'],
): Promise<void> => {
  const acknowledged = new Promise<void>((resolve) => {
    // async-iife: bootstrap -- the worker's message event settles on its own; the ack is what the page waits for.
    void worker.dispatch('message', {
      data: { type: stopCachingMessageType },
      ports: [
        {
          postMessage: () => {
            resolve();
          },
        },
      ],
    });
  });
  await acknowledged;
  await deleteOrphanWorkerCaches(caches);
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('the install under safe mode’s stop (H4, gated writes)', () => {
  it('should create no cache and put nothing when the stop lands while the install reads the pre-fix caches', async () => {
    const keys = createGate();
    const doubles = createCacheStorage({ keys });
    const worker = await loadWorker(doubles.storage);

    const install = worker.dispatch('install', {});
    await keys.reached;
    await stopAndSweep(worker, doubles.storage);
    keys.open();
    await install;

    expect(doubles.puts).toStrictEqual([]);
    expect([...doubles.stores.keys()].filter((name) => name.startsWith('tau-precache-'))).toStrictEqual([]);
    expect(doubles.stores.has(versionStateCacheName)).toBe(false);
  });

  it('should create no cache and put nothing when the stop lands while the install waits for the index', async () => {
    const has = createGate();
    const doubles = createCacheStorage({ has });
    const worker = await loadWorker(doubles.storage);

    const install = worker.dispatch('install', {});
    // The index load, started with the worker, is held at its first lookup; the install waits for it.
    await has.reached;
    await stopAndSweep(worker, doubles.storage);
    has.open();
    await install;

    expect(doubles.puts).toStrictEqual([]);
    expect([...doubles.stores.keys()].filter((name) => name.startsWith('tau-precache-'))).toStrictEqual([]);
    expect(doubles.stores.has(versionStateCacheName)).toBe(false);
  });
});
