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
  fillMessageType,
  stopCachingMessageType,
  versionStateCacheName,
  versionStateMessageType,
} from '#offline/pwa-messages.js';
import { createCachingStop } from '#offline/service-worker-stop.js';
import { headroomMinimumBytes, readVersionList, versionRecordKeys } from '#offline/service-worker-store.js';
import {
  readBootTierStored,
  readFillRecord,
  readVersionPointers,
  readVersionWhole,
  recordKey,
} from '#offline/version-records.js';
import { deleteOrphanWorkerCaches } from '#offline/pwa-caches.js';

type Listener = (event: unknown) => void;

/** The content revision of `file`, the body every request answers by default, as the build writes it. */
const fileRevision = '3b9c358f36f0a31b6ad3e14f309c7cf1';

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

/** What a row changes about the loaded worker: more catalogue files, the storage estimate, its state and network. */
type WorkerOptions = Readonly<{
  lazy?: readonly string[];
  estimate?: () => Promise<{ usage?: number; quota?: number }>;
  /** The worker's lifecycle state; `installing` by default. */
  state?: string;
  /** Whether an update waits. */
  waiting?: boolean;
  /** The browser asks to save data, and no request is stored: the download is off. */
  saveData?: boolean;
  /** The network; every request answers `file` by default. */
  fetch?: (request: Request) => Promise<Response>;
  /** The IndexedDB the caching stop reads; a new one by default. */
  idbFactory?: IDBFactory;
  /** A lazy file's size in bytes, by path; ten by default. */
  bytes?: Readonly<Record<string, number>>;
}>;

/** Load the real worker over the doubles; answers its listeners by type. */
const loadWorker = async (caches: ReturnType<typeof createCacheStorage>['storage'], options: WorkerOptions = {}) => {
  const listeners = new Map<string, Listener[]>();
  const lazy = options.lazy ?? [];
  // The shell's revision is the content revision of the body the network double answers (`file`), so it stores.
  vi.stubGlobal('__WB_MANIFEST', [{ url: '/index.html', revision: fileRevision }, '/assets/boot-abc123.js', ...lazy]);
  vi.stubGlobal('__TAU_PRECACHE_CLASSES', {});
  vi.stubGlobal('__TAU_BUILD_ID', 2);
  // The worker's pack list (KA5a), which the build injects; with `kernelPacksOnWeb` on (KA-ON) the worker reads it.
  vi.stubGlobal('__TAU_PACK_FILES', []);
  vi.stubGlobal('__TAU_CATALOGUE', [
    ['/index.html', 'boot', 10],
    ['/assets/boot-abc123.js', 'boot', 10],
    ...lazy.map((url) => [url, 'S1', options.bytes?.[url] ?? 10]),
  ]);
  if (options.estimate !== undefined || options.saveData === true) {
    vi.stubGlobal('navigator', {
      onLine: true,
      ...(options.estimate === undefined ? {} : { storage: { estimate: options.estimate } }),
      ...(options.saveData === true ? { connection: { saveData: true } } : {}),
    });
  }
  vi.stubGlobal('caches', caches);
  vi.stubGlobal('indexedDB', options.idbFactory ?? new IDBFactory());
  vi.stubGlobal('clients', { matchAll: async () => [], claim: async () => undefined });
  // oxlint-disable-next-line unicorn/no-null -- the platform's value for an empty place.
  vi.stubGlobal('registration', { installing: null, waiting: options.waiting === true ? {} : null });
  const worker = { state: options.state ?? 'installing' };
  vi.stubGlobal('serviceWorker', worker);
  vi.stubGlobal('skipWaiting', async () => undefined);
  vi.stubGlobal('fetch', options.fetch ?? (async () => new Response('file')));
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
  /** A navigation's `fetch` event, answered by the browser's own navigation (the preload response). */
  const navigate = async (path = '/projects'): Promise<unknown> =>
    dispatch('fetch', {
      request: {
        method: 'GET',
        mode: 'navigate',
        url: new URL(path, globalThis.location.origin).href,
        headers: new Headers(),
      },
      preloadResponse: Promise.resolve(new Response('document')),
      respondWith: (response: Promise<Response> | Response) => {
        // async-iife: bootstrap -- the answer settles on its own; the row reads the caches.
        void (async () => {
          try {
            await response;
          } catch {
            // The browser's own navigation failed: the row reads the caches, not the answer.
          }
        })();
      },
    });
  /** A page's fill request; resolves with the worker's answer. */
  const requestFill = async (): Promise<Record<string, unknown>> =>
    new Promise((resolve) => {
      // async-iife: bootstrap -- the worker answers on the port.
      void dispatch('message', {
        data: { type: fillMessageType },
        ports: [
          {
            postMessage: (answer: Record<string, unknown>) => {
              resolve(answer);
            },
          },
        ],
      });
    });
  return { dispatch, navigate, requestFill, worker };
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

describe('the rebuild on the real worker (OW8, FL7)', () => {
  const { origin } = globalThis.location;
  const lazyChunk = '/assets/lazy-def456.js';
  const bootChunk = `${origin}/assets/boot-abc123.js`;
  const precacheOf = (doubles: ReturnType<typeof createCacheStorage>): Map<string, Response> | undefined =>
    [...doubles.stores.entries()].find(([name]) => name.startsWith('tau-precache-'))?.[1];

  /**
   * A network double that records the URL of each request past the HTTP cache (a hashed file is first read with
   * `only-if-cached`, which this double answers as a miss).
   */
  const recordingFetch = (answer: (url: string) => Promise<Response> = async () => new Response('file')) => {
    const fetched: string[] = [];
    return {
      fetched,
      fetch: async (request: Request | string): Promise<Response> => {
        const url = typeof request === 'string' ? request : request.url;
        if (typeof request !== 'string' && request.cache === 'only-if-cached') {
          throw new TypeError('not in the HTTP cache');
        }
        fetched.push(url);
        return answer(url);
      },
    };
  };

  it('should store the list, the pointer, the boot tier and its record at a navigation with the download off, and fetch no other catalogue file', async () => {
    const doubles = createCacheStorage({});
    const network = recordingFetch();
    const worker = await loadWorker(doubles.storage, {
      lazy: [lazyChunk],
      state: 'activated',
      saveData: true,
      fetch: network.fetch,
    });

    await worker.navigate();

    const versions = await doubles.storage.open(versionStateCacheName);
    await expect(readVersionList(versions, origin, 2)).resolves.toHaveLength(3);
    await expect(readVersionPointers(versions, origin)).resolves.toStrictEqual({ active: 2 });
    await expect(readBootTierStored(versions, origin, 2)).resolves.toBeTypeOf('string');
    expect([...(precacheOf(doubles)?.keys() ?? [])].toSorted()).toStrictEqual(
      [`${origin}/index.html?__WB_REVISION__=${fileRevision}`, bootChunk].toSorted(),
    );
    expect(network.fetched.filter((url) => url.endsWith(lazyChunk))).toStrictEqual([]);
  });

  it('should create nothing with a stop stored, answer stopped for a cache deleted after the check, and make no check in a start that ran its install', async () => {
    const factory = new IDBFactory();
    await createCachingStop(factory).stop();
    const stopped = createCacheStorage({});
    const started = await loadWorker(stopped.storage, { state: 'activated', idbFactory: factory });
    await started.navigate();
    expect([...stopped.stores.keys()]).toStrictEqual([]);

    vi.unstubAllGlobals();
    const present = createCacheStorage({});
    const installed = await loadWorker(present.storage, { lazy: [lazyChunk] });
    await installed.dispatch('install', {});
    installed.worker.state = 'activated';
    vi.unstubAllGlobals();
    const restarted = await loadWorker(present.storage, { lazy: [lazyChunk], state: 'activated' });
    await restarted.navigate();
    const precacheName = [...present.stores.keys()].find((name) => name.startsWith('tau-precache-')) ?? '';
    await present.storage.delete(precacheName);
    await expect(restarted.requestFill()).resolves.toMatchObject({ result: 'stopped' });
    expect(present.stores.has(precacheName)).toBe(false);

    vi.unstubAllGlobals();
    const fresh = createCacheStorage({});
    const sameStart = await loadWorker(fresh.storage, { lazy: [lazyChunk] });
    await sameStart.dispatch('install', {});
    sameStart.worker.state = 'activated';
    await Promise.all(Array.from(fresh.stores.keys(), async (name) => fresh.storage.delete(name)));
    await sameStart.navigate();
    expect([...fresh.stores.keys()]).toStrictEqual([]);
  });

  /** Caches as an install that could not fetch its boot chunk leaves them: the record written, the chunk missing. */
  const installedWithoutBootChunk = async (): Promise<ReturnType<typeof createCacheStorage>> => {
    const doubles = createCacheStorage({});
    const installer = await loadWorker(doubles.storage, {
      lazy: [lazyChunk],
      fetch: async (request) => {
        if (request.url === bootChunk) {
          throw new TypeError('Failed to fetch');
        }
        return new Response('file');
      },
    });
    await installer.dispatch('install', {});
    vi.unstubAllGlobals();
    expect(precacheOf(doubles)?.has(bootChunk)).toBe(false);
    return doubles;
  };

  it('should top up a missing boot-tier entry at a navigation, and only that entry', async () => {
    const doubles = await installedWithoutBootChunk();
    const network = recordingFetch();
    const worker = await loadWorker(doubles.storage, {
      lazy: [lazyChunk],
      state: 'activated',
      saveData: true,
      fetch: network.fetch,
    });
    await worker.navigate();
    expect(network.fetched).toStrictEqual([bootChunk]);
    expect(precacheOf(doubles)?.has(bootChunk)).toBe(true);
  });

  it('should record nothing when the top-up’s fetch rejects, so the next start fetches it again', async () => {
    const doubles = await installedWithoutBootChunk();
    const rejecting = recordingFetch(async () => {
      throw new TypeError('Failed to fetch');
    });
    const started = await loadWorker(doubles.storage, { state: 'activated', fetch: rejecting.fetch });
    await started.navigate();
    expect(rejecting.fetched).toStrictEqual([bootChunk]);
    const versions = await doubles.storage.open(versionStateCacheName);
    await expect(readFillRecord(versions, origin, 2)).resolves.not.toHaveProperty('bootTopUp');

    vi.unstubAllGlobals();
    const again = recordingFetch();
    const nextStart = await loadWorker(doubles.storage, { state: 'activated', fetch: again.fetch });
    await nextStart.navigate();
    expect(again.fetched).toStrictEqual([bootChunk]);
  });

  it('should record a top-up answered 404 and fetch nothing at a start within 24 hours', async () => {
    const doubles = await installedWithoutBootChunk();
    const missing = recordingFetch(async () => new Response('missing', { status: 404 }));
    const started = await loadWorker(doubles.storage, { state: 'activated', fetch: missing.fetch });
    await started.navigate();
    expect(missing.fetched).toStrictEqual([bootChunk]);
    const versions = await doubles.storage.open(versionStateCacheName);
    await expect(readFillRecord(versions, origin, 2)).resolves.toHaveProperty('bootTopUp');

    vi.unstubAllGlobals();
    const later = recordingFetch();
    const nextStart = await loadWorker(doubles.storage, { state: 'activated', fetch: later.fetch });
    await nextStart.navigate();
    expect(later.fetched).toStrictEqual([]);
  });

  it('should reload the index after a rebuild, so the next fill writes no whole record over a boot-tier-only precache', async () => {
    const doubles = createCacheStorage({});
    const installer = await loadWorker(doubles.storage, { lazy: [lazyChunk] });
    await installer.dispatch('install', {});
    installer.worker.state = 'activated';
    await installer.requestFill();
    expect(precacheOf(doubles)?.has(`${origin}${lazyChunk}`)).toBe(true);

    vi.unstubAllGlobals();
    // A start the store check does not run in (a subresource fetch or a version-state message): its index lists the
    // whole catalogue.
    const network = recordingFetch(async (url) => {
      if (url.endsWith(lazyChunk)) {
        throw new TypeError('Failed to fetch');
      }
      return new Response('file');
    });
    const started = await loadWorker(doubles.storage, { lazy: [lazyChunk], state: 'activated', fetch: network.fetch });
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
    // A page sweep with no stop deletes both caches; the next navigation's check rebuilds them.
    await Promise.all(Array.from(doubles.stores.keys(), async (name) => doubles.storage.delete(name)));
    await started.navigate();
    expect(precacheOf(doubles)?.has(`${origin}${lazyChunk}`)).toBe(false);

    await started.requestFill();

    const versions = await doubles.storage.open(versionStateCacheName);
    await expect(readVersionWhole(versions, origin, 2)).resolves.toBeUndefined();
    expect(network.fetched.filter((url) => url.endsWith(lazyChunk)).length).toBeGreaterThan(0);
  });

  it('should answer a fill request while the top-up’s fetch never settles', async () => {
    const doubles = await installedWithoutBootChunk();
    let bootRequests = 0;
    const neverAnswered: Array<(response: Response) => void> = [];
    const network = recordingFetch(async (url) => {
      if (url === bootChunk) {
        bootRequests += 1;
        if (bootRequests === 1) {
          // The top-up's fetch: never settles, and ignores its signal.
          return new Promise<Response>((resolve) => {
            neverAnswered.push(resolve);
          });
        }
      }
      return new Response('file');
    });
    const started = await loadWorker(doubles.storage, { lazy: [lazyChunk], state: 'activated', fetch: network.fetch });
    const timedOut = { result: 'timed-out' };
    const answer = await Promise.race([
      started.requestFill(),
      new Promise((resolve) => {
        setTimeout(() => {
          resolve(timedOut);
        }, 2000);
      }),
    ]);
    expect(network.fetched).toContain(bootChunk);
    expect(answer).not.toBe(timedOut);
    expect(answer).toMatchObject({ type: fillMessageType });
  });

  /** The fill record of build 2, as the version records hold it now. */
  const fillRecordOf = async (doubles: ReturnType<typeof createCacheStorage>) =>
    readFillRecord(await doubles.storage.open(versionStateCacheName), origin, 2);

  it('should keep the quota stop the fill records while a slow top-up is under way', async () => {
    const doubles = await installedWithoutBootChunk();
    let releaseTopUp: (response: Response) => void = () => undefined;
    let bootRequests = 0;
    const network = recordingFetch(async (url) => {
      if (url === bootChunk) {
        bootRequests += 1;
        if (bootRequests === 1) {
          // The top-up's fetch: answered only once the fill has recorded its quota stop.
          return new Promise<Response>((resolve) => {
            releaseTopUp = resolve;
          });
        }
      }
      return new Response('file');
    });
    // The precache refuses the lazy chunk for the quota: the fill's batch records a quota stop.
    const full = {
      ...doubles.storage,
      open: async (name: string) => {
        const cache = await doubles.storage.open(name);
        return name.startsWith('tau-precache-')
          ? {
              ...cache,
              put: async (key: RequestInfo | URL, response: Response) => {
                if (String(key instanceof Request ? key.url : key).endsWith(lazyChunk)) {
                  throw new DOMException('full', 'QuotaExceededError');
                }
                await cache.put(key, response);
              },
            }
          : cache;
      },
    };
    const started = await loadWorker(full, { lazy: [lazyChunk], state: 'activated', fetch: network.fetch });
    await started.requestFill();
    await expect(fillRecordOf(doubles)).resolves.toHaveProperty('quota');

    releaseTopUp(new Response('file'));
    await vi.waitFor(async () => {
      await expect(fillRecordOf(doubles)).resolves.toHaveProperty('bootTopUp');
    });
    await expect(fillRecordOf(doubles)).resolves.toHaveProperty('quota');
  });

  it('should keep the top-up’s time when the fill records a failed body after it', async () => {
    const doubles = await installedWithoutBootChunk();
    let releaseTopUp: (response: Response) => void = () => undefined;
    let releaseLazy: (response: Response) => void = () => undefined;
    let bootRequests = 0;
    const network = recordingFetch(async (url) => {
      if (url === bootChunk) {
        bootRequests += 1;
        if (bootRequests === 1) {
          return new Promise<Response>((resolve) => {
            releaseTopUp = resolve;
          });
        }
      }
      if (url.endsWith(lazyChunk)) {
        return new Promise<Response>((resolve) => {
          releaseLazy = resolve;
        });
      }
      return new Response('file');
    });
    // A put reads the body, as Cache Storage does: a body that fails after its 200 fails the write.
    const reading = {
      ...doubles.storage,
      open: async (name: string) => {
        const cache = await doubles.storage.open(name);
        return {
          ...cache,
          put: async (key: RequestInfo | URL, response: Response) => {
            await cache.put(key, new Response(await response.arrayBuffer(), response));
          },
        };
      },
    };
    const started = await loadWorker(reading, { lazy: [lazyChunk], state: 'activated', fetch: network.fetch });
    const answered = started.requestFill();
    // The fill has read the record and fetches the lazy chunk; the top-up records its time meanwhile.
    await vi.waitFor(() => {
      expect(network.fetched.filter((url) => url.endsWith(lazyChunk))).toHaveLength(1);
    });
    releaseTopUp(new Response('file'));
    await vi.waitFor(async () => {
      await expect(fillRecordOf(doubles)).resolves.toHaveProperty('bootTopUp');
    });
    // The lazy chunk's body fails after its 200: the fill records the failed body.
    releaseLazy(
      new Response(
        new ReadableStream({
          start: (controller) => {
            controller.error(new TypeError('connection cut'));
          },
        }),
      ),
    );
    await answered;
    const record = await fillRecordOf(doubles);
    expect(record.bodyFailures).toMatchObject([{ url: lazyChunk, count: 1 }]);
    expect(record.bootTopUp).toBeTypeOf('number');
  });

  it('should load the index once per start after a rebuild, so a fill request during a batch keeps the key it stores', async () => {
    const doubles = createCacheStorage({});
    const installer = await loadWorker(doubles.storage, { lazy: [lazyChunk] });
    await installer.dispatch('install', {});
    vi.unstubAllGlobals();
    let releaseLazy: (response: Response) => void = () => undefined;
    const network = recordingFetch(async (url) =>
      // The batch's fetch of the lazy chunk waits for the row; a fetch of it again answers at once.
      url.endsWith(lazyChunk) && !network.fetched.slice(0, -1).some((fetched) => fetched.endsWith(lazyChunk))
        ? new Promise<Response>((resolve) => {
            releaseLazy = resolve;
          })
        : new Response('file'),
    );
    // Once armed, the next read of the precache's keys takes its list, then waits until the row lets it go on.
    let release: () => void = () => undefined;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const held = { armed: false };
    const holding = {
      ...doubles.storage,
      open: async (name: string) => {
        const cache = await doubles.storage.open(name);
        return name.startsWith('tau-precache-')
          ? {
              ...cache,
              keys: async () => {
                const keys = await cache.keys();
                if (held.armed) {
                  held.armed = false;
                  await released;
                }
                return keys;
              },
            }
          : cache;
      },
    };
    const started = await loadWorker(holding, { lazy: [lazyChunk], state: 'activated', fetch: network.fetch });
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
    // A page sweep with no stop deletes both caches; the next navigation's check rebuilds them.
    await Promise.all(Array.from(doubles.stores.keys(), async (name) => doubles.storage.delete(name)));
    await started.navigate();

    const first = started.requestFill();
    await vi.waitFor(() => {
      expect(network.fetched.filter((url) => url.endsWith(lazyChunk))).toHaveLength(1);
    });
    // A second request joins the batch; an index load it started would read the precache before the batch stores.
    held.armed = true;
    const second = started.requestFill();
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
    releaseLazy(new Response('file'));
    await vi.waitFor(() => {
      expect(precacheOf(doubles)?.has(`${origin}${lazyChunk}`)).toBe(true);
    });
    release();
    await Promise.all([first, second]);
    // An index that dropped the key sends the next batch for it again.
    expect(network.fetched.filter((url) => url.endsWith(lazyChunk))).toHaveLength(1);

    const answered: unknown[] = [];
    await started.dispatch('fetch', {
      request: new Request(`${origin}${lazyChunk}`),
      respondWith: (response: unknown) => {
        answered.push(response);
      },
    });
    expect(answered).toHaveLength(1);
  });

  it('should top up at the next online start when the precache vanished after a recorded top-up and the rebuild ran offline', async () => {
    const doubles = await installedWithoutBootChunk();
    const missing = recordingFetch(async () => new Response('missing', { status: 404 }));
    const recorded = await loadWorker(doubles.storage, { state: 'activated', fetch: missing.fetch });
    await recorded.navigate();
    await expect(fillRecordOf(doubles)).resolves.toHaveProperty('bootTopUp');

    vi.unstubAllGlobals();
    const offline = recordingFetch(async () => {
      throw new TypeError('Failed to fetch');
    });
    const rebuilt = await loadWorker(doubles.storage, { state: 'activated', fetch: offline.fetch });
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
    const precacheName = [...doubles.stores.keys()].find((name) => name.startsWith('tau-precache-')) ?? '';
    await doubles.storage.delete(precacheName);
    await rebuilt.navigate();
    expect(precacheOf(doubles)?.has(bootChunk)).toBe(false);

    vi.unstubAllGlobals();
    const online = recordingFetch();
    const nextStart = await loadWorker(doubles.storage, { state: 'activated', fetch: online.fetch });
    await nextStart.navigate();
    expect(online.fetched).toContain(bootChunk);
    expect(precacheOf(doubles)?.has(bootChunk)).toBe(true);
  });

  it('should fetch nothing for the top-up while an update waits', async () => {
    const doubles = await installedWithoutBootChunk();
    const network = recordingFetch();
    const started = await loadWorker(doubles.storage, { state: 'activated', waiting: true, fetch: network.fetch });
    await started.navigate();
    expect(network.fetched).toStrictEqual([]);
  });
});

describe('the diff batch and the quota stop on the real worker (OW8)', () => {
  const { origin } = globalThis.location;

  it('should store only what fits the headroom in an update’s diff batch', async () => {
    const doubles = createCacheStorage({});
    const versions = await doubles.storage.open(versionStateCacheName);
    await versions.put(recordKey(origin, activeVersionPath), new Response('1'));
    await versions.put(versionRecordKeys.whole(origin, 1), Response.json({ superseded: [] }));
    doubles.puts.length = 0;
    const lazy = ['/assets/lazy-aaa111.js', '/assets/lazy-bbb222.js', '/assets/lazy-ccc333.js'];
    const quota = 4 * headroomMinimumBytes;
    const worker = await loadWorker(doubles.storage, {
      lazy,
      // Fifteen bytes of room above the headroom; every entry is ten.
      estimate: async () => ({ quota, usage: quota - headroomMinimumBytes - 15 }),
    });

    await worker.dispatch('install', {});

    const precached = doubles.puts.filter((put) => put.startsWith('tau-precache-')).map((put) => put.split(' ')[1]);
    expect(precached.filter((url) => lazy.some((path) => url === `${origin}${path}`))).toHaveLength(1);
  });

  it('should name quota after a restart from the fill record’s quota stop', async () => {
    const doubles = createCacheStorage({});
    const versions = await doubles.storage.open(versionStateCacheName);
    await versions.put(
      `${origin}/__tau/fill/2`,
      Response.json({ quota: { usage: 5, at: Date.now() }, slow: [], bodyFailures: [] }),
    );
    const worker = await loadWorker(doubles.storage, { lazy: ['/assets/lazy-def456.js'], state: 'activated' });
    const answer = await new Promise<Record<string, unknown>>((resolve) => {
      // async-iife: bootstrap -- the worker answers on the port.
      void worker.dispatch('message', {
        data: { type: versionStateMessageType },
        ports: [
          {
            postMessage: (value: Record<string, unknown>) => {
              resolve(value);
            },
          },
        ],
      });
    });
    expect(answer).toMatchObject({ whole: false, cause: 'quota' });
  });

  it('should name no cause at a new start once the estimate shows the next batch’s bytes freed since the quota stop', async () => {
    const doubles = createCacheStorage({});
    const versions = await doubles.storage.open(versionStateCacheName);
    const hour = 60 * 60 * 1000;
    // Stopped an hour ago at a usage of 1 MB; 1 kB is used now, and the next batch is 30 bytes.
    await versions.put(
      `${origin}/__tau/fill/2`,
      Response.json({ quota: { usage: 1_000_000, at: Date.now() - hour }, slow: [], bodyFailures: [] }),
    );
    const worker = await loadWorker(doubles.storage, {
      lazy: ['/assets/lazy-def456.js'],
      state: 'activated',
      estimate: async () => ({ quota: 100 * headroomMinimumBytes, usage: 1000 }),
    });
    const answer = await new Promise<Record<string, unknown>>((resolve) => {
      // async-iife: bootstrap -- the worker answers on the port.
      void worker.dispatch('message', {
        data: { type: versionStateMessageType },
        ports: [
          {
            postMessage: (value: Record<string, unknown>) => {
              resolve(value);
            },
          },
        ],
      });
    });
    expect(answer).toMatchObject({ whole: false });
    expect(answer).not.toHaveProperty('cause');
  });

  it('should name no cause when the freed bytes fit the next batch but not a slow entry the fill skips', async () => {
    const doubles = createCacheStorage({});
    const versions = await doubles.storage.open(versionStateCacheName);
    const hour = 60 * 60 * 1000;
    const big = '/assets/lazy-big999.js';
    const small = '/assets/lazy-def456.js';
    // Stopped an hour ago at a usage of 1 MB; 35 bytes are freed since. The big entry, first in fill order, is `slow`
    // and skipped for a day: the fill's next batch is the boot tier and the small entry, 30 bytes.
    await versions.put(
      `${origin}/__tau/fill/2`,
      Response.json({
        quota: { usage: 1_000_000, at: Date.now() - hour },
        slow: [{ url: big, at: Date.now() - hour }],
        bodyFailures: [],
      }),
    );
    const worker = await loadWorker(doubles.storage, {
      lazy: [big, small],
      bytes: { [big]: 1000 },
      state: 'activated',
      estimate: async () => ({ quota: 100 * headroomMinimumBytes, usage: 1_000_000 - 35 }),
    });
    const answer = await new Promise<Record<string, unknown>>((resolve) => {
      // async-iife: bootstrap -- the worker answers on the port.
      void worker.dispatch('message', {
        data: { type: versionStateMessageType },
        ports: [
          {
            postMessage: (value: Record<string, unknown>) => {
              resolve(value);
            },
          },
        ],
      });
    });
    expect(answer).toMatchObject({ whole: false });
    expect(answer).not.toHaveProperty('cause');
  });

  it('should name quota in the same start when the quota stop’s record cannot be written', async () => {
    const { origin: workerOrigin } = globalThis.location;
    const doubles = createCacheStorage({});
    const lazy = ['/assets/lazy-def456.js'];
    const installer = await loadWorker(doubles.storage, { lazy });
    await installer.dispatch('install', {});
    vi.unstubAllGlobals();
    // Storage is full: every put throws a quota error, so the batch, the purge and the fill record all fail.
    const full = {
      ...doubles.storage,
      open: async (name: string) => {
        const cache = await doubles.storage.open(name);
        return {
          ...cache,
          put: async () => {
            throw new DOMException('full', 'QuotaExceededError');
          },
        };
      },
    };
    const worker = await loadWorker(full, { lazy, state: 'activated' });
    await worker.requestFill();
    const versions = await doubles.storage.open(versionStateCacheName);
    await expect(readFillRecord(versions, workerOrigin, 2)).resolves.not.toHaveProperty('quota');
    const answer = await new Promise<Record<string, unknown>>((resolve) => {
      // async-iife: bootstrap -- the worker answers on the port.
      void worker.dispatch('message', {
        data: { type: versionStateMessageType },
        ports: [
          {
            postMessage: (value: Record<string, unknown>) => {
              resolve(value);
            },
          },
        ],
      });
    });
    expect(answer).toMatchObject({ whole: false, cause: 'quota' });
  });
});
