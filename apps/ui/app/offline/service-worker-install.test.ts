/**
 * The worker's install under safe mode's stop (offline PWA blueprint revision 6, OW3; H4 and the gated-writes row):
 * the real `service-worker.ts`, loaded over a Cache Storage double, gets the stop while its install is still at its
 * start. Once the stop is acknowledged and the page has swept, the install creates no cache and writes nothing.
 *
 * OW7 adds two rows on the same real worker: an update's install runs its diff batch when the active version is
 * settled, and a version-state question to a worker start that ran no batch names `no-headroom` when the next entry
 * does not fit.
 */
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  activeVersionPath,
  stopCachingMessageType,
  versionStateCacheName,
  versionStateMessageType,
} from '#offline/pwa-messages.js';
import { headroomMinimumBytes, versionRecordKeys } from '#offline/service-worker-store.js';
import { recordKey } from '#offline/version-records.js';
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

/** What a row changes about the loaded worker: more catalogue files, and the storage estimate. */
type WorkerOptions = Readonly<{
  lazy?: readonly string[];
  estimate?: () => Promise<{ usage?: number; quota?: number }>;
}>;

/** Load the real worker over the doubles; answers its listeners by type. */
const loadWorker = async (caches: ReturnType<typeof createCacheStorage>['storage'], options: WorkerOptions = {}) => {
  const listeners = new Map<string, Listener[]>();
  const lazy = options.lazy ?? [];
  vi.stubGlobal('__WB_MANIFEST', [{ url: '/index.html', revision: 'r1' }, '/assets/boot-abc123.js', ...lazy]);
  vi.stubGlobal('__TAU_PRECACHE_CLASSES', {});
  vi.stubGlobal('__TAU_BUILD_ID', 2);
  vi.stubGlobal('__TAU_CATALOGUE', [
    ['/index.html', 'boot', 10],
    ['/assets/boot-abc123.js', 'boot', 10],
    ...lazy.map((url) => [url, 'S1', 10]),
  ]);
  if (options.estimate !== undefined) {
    vi.stubGlobal('navigator', { onLine: true, storage: { estimate: options.estimate } });
  }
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

describe('a settled version (OW7)', () => {
  const lazyChunk = '/assets/lazy-def456.js';
  const { origin } = globalThis.location;

  it('should run an update’s diff batch when the active version is settled', async () => {
    const doubles = createCacheStorage({});
    const versions = await doubles.storage.open(versionStateCacheName);
    await versions.put(recordKey(origin, activeVersionPath), new Response('1'));
    await versions.put(
      versionRecordKeys.settled(origin, 1),
      Response.json({
        superseded: [],
        missing: [{ url: '/assets/blocked-aaa111.js', reason: 'blocked' }],
        shells: true,
      }),
    );
    doubles.puts.length = 0;
    const worker = await loadWorker(doubles.storage, { lazy: [lazyChunk] });

    await worker.dispatch('install', {});

    const precached = doubles.puts.filter((put) => put.startsWith('tau-precache-')).map((put) => put.split(' ')[1]);
    expect(precached).toContain(`${origin}${lazyChunk}`);
  });

  /** Ask the loaded worker the version-state question, as Settings' row does, and return its answer. */
  const askVersionState = async (worker: Awaited<ReturnType<typeof loadWorker>>): Promise<Record<string, unknown>> =>
    new Promise((resolve) => {
      // async-iife: bootstrap -- the worker answers on the port; the answer is what the row waits for.
      void worker.dispatch('message', {
        data: { type: versionStateMessageType },
        ports: [
          {
            postMessage: (answer: Record<string, unknown>) => {
              resolve(answer);
            },
          },
        ],
      });
    });

  it('should name no-headroom to a worker start that ran no batch when its next entry does not fit, and no cause with room', async () => {
    const quota = 4 * headroomMinimumBytes;
    const tight = await loadWorker(createCacheStorage({}).storage, {
      lazy: [lazyChunk],
      // Five bytes of room above the headroom; every entry is ten.
      estimate: async () => ({ quota, usage: quota - headroomMinimumBytes - 5 }),
    });
    await expect(askVersionState(tight)).resolves.toMatchObject({ whole: false, cause: 'no-headroom' });

    vi.unstubAllGlobals();
    const roomy = await loadWorker(createCacheStorage({}).storage, {
      lazy: [lazyChunk],
      estimate: async () => ({ quota, usage: 0 }),
    });
    const answer = await askVersionState(roomy);
    expect(answer).toMatchObject({ whole: false });
    expect(answer).not.toHaveProperty('cause');
  });
});
