import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import {
  activateVersion,
  buildFloorKey,
  completeDocuments,
  createBuildFloorWriter,
  createFillTracker,
  fillAbortAfter,
  fillFromHttpCache,
  fillNoNewFetchAfter,
  installPrecache,
  readStoredBuildFloor,
  readStoredUrls,
  readVersionList,
  readVersionState,
  runBatch,
  storeBuildFloor,
  storeVersionList,
  subresourceKey,
  versionListPath,
  witnessTimeout,
} from '#offline/service-worker-store.js';
import type {
  FillClock,
  FillEntry,
  FloorStorage,
  GatedWrite,
  PrecacheItem,
  StoreCache,
  VersionCleanup,
} from '#offline/service-worker-store.js';
import { readVersionPointers } from '#offline/version-records.js';
import type { VersionPointers } from '#offline/version-records.js';
import { stateCacheName, versionStateCacheName, versionStateMessageType } from '#offline/pwa-messages.js';

const origin = 'https://tau.new';
const shell = `${origin}/w/__shell/__shell/index.html`;
/** The shell's revision: the content revision of the body the tests answer with (`'file'`), as the build writes it. */
const fileRevision = '3b9c358f36f0a31b6ad3e14f309c7cf1';
const shellKey = `${shell}?__WB_REVISION__=${fileRevision}`;
const root = `${origin}/assets/root-aaaaaaaa.js`;
const consent = `${origin}/assets/use-cookie-consent-bbbbbbbb.js`;
const items: readonly PrecacheItem[] = [
  { url: shell, cacheKey: shellKey, revisioned: true },
  { url: root, cacheKey: root, revisioned: false },
  { url: consent, cacheKey: consent, revisioned: false },
];
const cacheKeyFor = (url: string): string | undefined => items.find((item) => item.url === url)?.cacheKey;

describe('readStoredUrls', () => {
  it('should read every stored request’s URL from every cache', async () => {
    const cache = (urls: readonly string[]): StoreCache => {
      const stored = mock<StoreCache>();
      stored.keys.mockResolvedValue(urls.map((url) => new Request(url)));
      return stored;
    };
    await expect(readStoredUrls([cache([shellKey]), cache([root])])).resolves.toStrictEqual(new Set([shellKey, root]));
  });
});

describe('readVersionState (R7)', () => {
  const build = 1_792_730_113_029;
  const keys = items.map((item) => item.cacheKey);
  const entries = items.map((item) => [item.url, item.cacheKey] as const);
  const precacheHolding = (urls: readonly string[]): StoreCache => {
    const stored = mock<StoreCache>();
    stored.keys.mockResolvedValue(urls.map((url) => new Request(url)));
    return stored;
  };

  it('should answer whole, with its build, when the precache holds every entry of the list', async () => {
    await expect(
      readVersionState(precacheHolding([...keys, `${origin}/assets/older-0.js`]), entries, { buildId: build }),
    ).resolves.toStrictEqual({ type: versionStateMessageType, whole: true, buildId: build });
  });

  it('should answer not whole when an entry was deleted from the precache, or the precache is gone', async () => {
    await expect(
      readVersionState(precacheHolding([shellKey, root]), entries, { buildId: build }),
    ).resolves.toStrictEqual({
      type: versionStateMessageType,
      whole: false,
      buildId: build,
    });
    await expect(readVersionState(undefined, entries, { buildId: build })).resolves.toStrictEqual({
      type: versionStateMessageType,
      whole: false,
      buildId: build,
    });
  });
});

describe('readVersionState’s bytes (OW4: the offline row’s progress)', () => {
  const build = 1_792_730_113_029;
  const sized = items.map((item, index) => [item.url, item.cacheKey, (index + 1) * 100] as const);
  const precacheHolding = (urls: readonly string[]): StoreCache => {
    const stored = mock<StoreCache>();
    stored.keys.mockResolvedValue(urls.map((url) => new Request(url)));
    return stored;
  };

  it('should sum the sizes of the entries neither stored nor superseded, beside the catalogue’s total', async () => {
    await expect(readVersionState(precacheHolding([shellKey]), sized, { buildId: build })).resolves.toStrictEqual({
      type: versionStateMessageType,
      whole: false,
      buildId: build,
      bytesLeft: 500,
      bytesTotal: 600,
    });
    await expect(
      readVersionState(precacheHolding([shellKey, root]), sized, { buildId: build, superseded: new Set([consent]) }),
    ).resolves.toStrictEqual({
      type: versionStateMessageType,
      whole: true,
      buildId: build,
      bytesLeft: 0,
      bytesTotal: 600,
    });
    await expect(readVersionState(undefined, sized, { buildId: build })).resolves.toMatchObject({
      bytesLeft: 600,
      bytesTotal: 600,
    });
  });
});

describe('installPrecache', () => {
  it('should store what it can fetch, report the rest and never reject (D2)', async () => {
    const put = vi.fn<(key: string, response: Response) => Promise<void>>().mockResolvedValue();
    const fetchFile = vi.fn<(request: Request) => Promise<Response>>(async (request) => {
      if (request.url === consent) {
        throw new TypeError('Failed to fetch');
      }
      return new Response('file', { status: 200 });
    });

    const report = await installPrecache({ items, stored: new Set(), fetchFile, cache: { put }, origin });

    expect(report).toStrictEqual({
      stored: [shellKey, root],
      failed: [{ url: consent, reason: 'Failed to fetch' }],
      quotaExceeded: false,
      rejected: true,
    });
    // The pool writes in the order fetches settle: the set of writes is the contract, not their order.
    expect(put.mock.calls.map(([key]) => key).toSorted()).toStrictEqual([shellKey, root].toSorted());
  });

  it('should read a hashed file from the HTTP cache only, fetch a miss past it, and never take an HTTP cache entry (R1, A1)', async () => {
    const fetchFile = vi.fn<(request: Request) => Promise<Response>>(async (request) => {
      if (request.cache === 'only-if-cached') {
        throw new TypeError('Failed to fetch');
      }
      return new Response('file');
    });
    const report = await installPrecache({
      items,
      stored: new Set(),
      fetchFile,
      cache: { put: async () => undefined },
      origin,
    });
    expect(
      fetchFile.mock.calls.map(([request]) => [request.url, request.cache, request.mode, request.credentials]),
    ).toStrictEqual([
      [shell, 'no-store', 'cors', 'omit'],
      [root, 'only-if-cached', 'same-origin', 'omit'],
      [consent, 'only-if-cached', 'same-origin', 'omit'],
      [root, 'no-store', 'cors', 'omit'],
      [consent, 'no-store', 'cors', 'omit'],
    ]);
    expect(fetchFile.mock.calls.map(([request]) => request.cache)).not.toContain('default');
    expect(report.stored).toStrictEqual([shellKey, root, consent]);
  });

  it('should store a hashed file the page already loaded from the HTTP cache, with no second request', async () => {
    const put = vi.fn<(key: string, response: Response) => Promise<void>>().mockResolvedValue();
    const fetchFile = vi.fn<(request: Request) => Promise<Response>>().mockResolvedValue(new Response('file'));
    const report = await installPrecache({
      items: [{ url: root, cacheKey: root, revisioned: false }],
      stored: new Set(),
      fetchFile,
      cache: { put },
      origin,
    });
    expect(fetchFile.mock.calls.map(([request]) => request.cache)).toStrictEqual(['only-if-cached']);
    expect(put.mock.calls.map(([key]) => key)).toStrictEqual([root]);
    expect(report.failed).toStrictEqual([]);
  });

  it('should fetch a hashed file past the HTTP cache when the cached copy is not a 200', async () => {
    const fetchFile = vi.fn<(request: Request) => Promise<Response>>(async (request) =>
      request.cache === 'only-if-cached' ? new Response('gateway', { status: 504 }) : new Response('file'),
    );
    const report = await installPrecache({
      items: [{ url: root, cacheKey: root, revisioned: false }],
      stored: new Set(),
      fetchFile,
      cache: { put: async () => undefined },
      origin,
    });
    expect(fetchFile.mock.calls.map(([request]) => request.cache)).toStrictEqual(['only-if-cached', 'no-store']);
    expect(report.stored).toStrictEqual([root]);
  });

  it('should not fetch an entry already stored under its key', async () => {
    const fetchFile = vi.fn<(request: Request) => Promise<Response>>().mockResolvedValue(new Response('file'));
    const report = await installPrecache({
      items,
      stored: new Set([root, consent]),
      fetchFile,
      cache: { put: async () => undefined },
      origin,
    });
    expect(fetchFile).toHaveBeenCalledOnce();
    expect(report.stored).toStrictEqual([shellKey, root, consent]);
  });

  it('should not store an answer other than 200, and should report a quota error', async () => {
    const put = vi.fn<(key: string, response: Response) => Promise<void>>(async (key) => {
      if (key === root) {
        throw new DOMException('full', 'QuotaExceededError');
      }
    });
    const fetchFile = vi.fn<(request: Request) => Promise<Response>>(async (request) =>
      request.url === shell ? new Response('gone', { status: 404 }) : new Response('file'),
    );
    const report = await installPrecache({ items, stored: new Set(), fetchFile, cache: { put }, origin });
    expect(report.stored).toStrictEqual([consent]);
    expect(report.failed.map(({ url }) => url)).toStrictEqual([shell, root]);
    expect(report.quotaExceeded).toBe(true);
  });
});

describe('completeDocuments', () => {
  it('should serve a document only while its whole closure is stored', () => {
    const classes = { [shell]: [root, consent] };
    expect(completeDocuments(classes, cacheKeyFor, new Set([shellKey, root, consent]))).toStrictEqual(new Set([shell]));
    expect(completeDocuments(classes, cacheKeyFor, new Set([shellKey, root]))).toStrictEqual(new Set());
    expect(
      completeDocuments({ [shell]: [`${origin}/assets/unlisted-cccccccc.js`] }, cacheKeyFor, new Set([shellKey])),
    ).toStrictEqual(new Set());
  });
});

describe('subresourceKey', () => {
  const locate = (url: string, precached: readonly string[], assets: readonly string[] = []): unknown =>
    subresourceKey({
      url,
      cacheKeyFor,
      precached: new Set(precached),
      assets: new Set(assets),
      precacheName: 'tau-precache',
      assetCacheName: 'tau-assets',
    });

  it('should answer a file only from a cache that holds it', () => {
    expect(locate(root, [root])).toStrictEqual({ cacheName: 'tau-precache', key: root });
    expect(locate(shell, [shellKey])).toStrictEqual({ cacheName: 'tau-precache', key: shellKey });
    const lazy = `${origin}/assets/kernel-dddddddd.js`;
    expect(locate(lazy, [], [lazy])).toStrictEqual({ cacheName: 'tau-assets', key: lazy });
  });

  it('should answer a hashed file asked for with a query string from its catalogued key', () => {
    expect(locate(`${root}?9aab6318a6710999273bab9c78a9fd71`, [root])).toStrictEqual({
      cacheName: 'tau-precache',
      key: root,
    });
    expect(locate(`${root}?v=1`, [])).toBeUndefined();
    expect(locate(`${shell}?v=1`, [shellKey])).toBeUndefined();
  });

  it('should give a miss no answer, so the request stays the browser’s own (D1, D3)', () => {
    expect(locate(consent, [root])).toBeUndefined();
    expect(locate(shell, [`${shell}?__WB_REVISION__=old`])).toBeUndefined();
    expect(locate(`${origin}/assets/kernel-dddddddd.js`, [root], [])).toBeUndefined();
  });

  it('should answer a hashed file another version of the worker stored in the precache', () => {
    const renamed = `${origin}/assets/root-eeeeeeee.js`;
    expect(locate(renamed, [renamed])).toStrictEqual({ cacheName: 'tau-precache', key: renamed });
  });
});

describe('fillFromHttpCache', () => {
  const wait = async (): Promise<void> => undefined;
  const onQuotaExceeded = async (): Promise<void> => undefined;

  it('should copy the page’s file from the HTTP cache only, never from the network', async () => {
    const put = vi.fn<(key: string, response: Response) => Promise<void>>().mockResolvedValue();
    const onStored = vi.fn<(url: string) => Promise<void>>().mockResolvedValue();
    const fetchFile = vi
      .fn<(url: string, init: RequestInit) => Promise<Response>>()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(new Response('file', { status: 200 }));

    await expect(
      fillFromHttpCache({ url: root, fetchFile, cache: { put }, wait, onStored, onQuotaExceeded, delays: [1, 2] }),
    ).resolves.toBe(true);

    expect(fetchFile.mock.calls.map(([, init]) => init)).toStrictEqual([
      { cache: 'only-if-cached', mode: 'same-origin', credentials: 'same-origin' },
      { cache: 'only-if-cached', mode: 'same-origin', credentials: 'same-origin' },
    ]);
    expect(put).toHaveBeenCalledOnce();
    expect(onStored).toHaveBeenCalledExactlyOnceWith(root);
  });

  it('should leave no unhandled rejection when every attempt fails', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const fetchFile = vi
        .fn<(url: string, init: RequestInit) => Promise<Response>>()
        .mockRejectedValue(new TypeError('net::ERR_BLOCKED_BY_CLIENT'));
      await expect(
        fillFromHttpCache({
          url: consent,
          fetchFile,
          cache: { put: async () => undefined },
          wait,
          onStored: async () => undefined,
          onQuotaExceeded,
          delays: [1, 2, 3],
        }),
      ).resolves.toBe(false);
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
      expect(fetchFile).toHaveBeenCalledTimes(3);
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('should not store an answer other than 200, and purge on a quota error', async () => {
    const quota = vi.fn<() => Promise<void>>().mockResolvedValue();
    const fetchFile = vi
      .fn<(url: string, init: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(new Response('', { status: 504 }))
      .mockResolvedValueOnce(new Response('file', { status: 200 }));
    const put = vi
      .fn<(key: string, response: Response) => Promise<void>>()
      .mockRejectedValue(new DOMException('full', 'QuotaExceededError'));
    await expect(
      fillFromHttpCache({
        url: root,
        fetchFile,
        cache: { put },
        wait,
        onStored: async () => undefined,
        onQuotaExceeded: quota,
        delays: [1, 2, 3],
      }),
    ).resolves.toBe(false);
    expect(put).toHaveBeenCalledOnce();
    expect(quota).toHaveBeenCalledOnce();
  });
});

describe('the stored build floor (FP2)', () => {
  const stateCache = 'tau-state-v3';

  /**
   * Cache Storage as far as the floor uses it, in memory: what a worker restarted later reads back. `beforePut` runs
   * before each write lands, so a test can hold or fail one.
   */
  const createStorage = (
    beforePut: (value: string) => Promise<void> = async () => undefined,
  ): FloorStorage & { readonly names: () => readonly string[] } => {
    const caches = new Map<string, Map<string, Response>>();
    return {
      names: () => [...caches.keys()],
      has: async (name) => caches.has(name),
      delete: async (name) => caches.delete(name),
      open: async (name) => {
        const entries = caches.get(name) ?? new Map<string, Response>();
        caches.set(name, entries);
        const cache = mock<Cache>();
        cache.match.mockImplementation(async (key) => entries.get(key as string)?.clone());
        cache.put.mockImplementation(async (key, response) => {
          await beforePut(await response.clone().text());
          entries.set(key as string, response);
        });
        return cache;
      },
    };
  };

  it('should read back the floor a worker stored, as a worker started later does', async () => {
    const storage = createStorage();
    await storeBuildFloor(storage, stateCache, 1_795_000_000_000);

    await expect(readStoredBuildFloor(storage, stateCache)).resolves.toBe(1_795_000_000_000);
    expect(storage.names()).toStrictEqual([stateCache]);
  });

  it('should read no floor when none was stored, without creating the cache', async () => {
    const storage = createStorage();

    await expect(readStoredBuildFloor(storage, stateCache)).resolves.toBeUndefined();
    expect(storage.names()).toStrictEqual([]);
  });

  it('should forget the floor when the server reports none', async () => {
    const storage = createStorage();
    await storeBuildFloor(storage, stateCache, 1_795_000_000_000);
    await storeBuildFloor(storage, stateCache, undefined);

    await expect(readStoredBuildFloor(storage, stateCache)).resolves.toBeUndefined();
    expect(storage.names()).toStrictEqual([]);
  });

  it('should read a stored value that is no build id as no floor', async () => {
    const storage = createStorage();
    const cache = await storage.open(stateCache);
    await cache.put(buildFloorKey, new Response('not-a-build'));

    await expect(readStoredBuildFloor(storage, stateCache)).resolves.toBeUndefined();
  });

  describe('createBuildFloorWriter', () => {
    it('should store floors in the order they were handed on, though an earlier write is slower', async () => {
      let releaseFirst: () => void = () => undefined;
      const firstHeld = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      const storage = createStorage(async (value) => {
        if (value === '1795000000001') {
          await firstHeld;
        }
      });
      const write = createBuildFloorWriter(storage, stateCache, () => true);

      const first = write(1_795_000_000_001);
      const second = write(1_795_000_000_002);
      releaseFirst();
      await Promise.all([first, second]);

      await expect(readStoredBuildFloor(storage, stateCache)).resolves.toBe(1_795_000_000_002);
    });

    it('should store a later floor when an earlier write fails, and never reject', async () => {
      const storage = createStorage(async (value) => {
        if (value === '1795000000001') {
          throw new DOMException('full', 'QuotaExceededError');
        }
      });
      const write = createBuildFloorWriter(storage, stateCache, () => true);

      await expect(write(1_795_000_000_001)).resolves.toBeUndefined();
      await expect(write(1_795_000_000_002)).resolves.toBeUndefined();

      await expect(readStoredBuildFloor(storage, stateCache)).resolves.toBe(1_795_000_000_002);
    });

    it('should write nothing once the worker may no longer write its caches', async () => {
      const storage = createStorage();
      const write = createBuildFloorWriter(storage, stateCache, () => false);

      await write(1_795_000_000_001);

      expect(storage.names()).toStrictEqual([]);
    });
  });
});

describe('the version records and activation’s cleanup (offline PWA blueprint OW2, H2)', () => {
  const precacheName = 'tau-precache-v3-https://tau.new/';

  /** Cache Storage in memory, keyed by absolute URL as the Cache API keeps requests: what a later worker reads back. */
  const createStorage = (): {
    readonly open: (name: string) => Promise<StoreCache>;
    readonly storage: FloorStorage;
    readonly names: () => readonly string[];
    readonly keysOf: (name: string) => readonly string[];
  } => {
    const caches = new Map<string, Map<string, Response>>();
    const absolute = (key: RequestInfo | URL): string =>
      new URL(typeof key === 'string' || key instanceof URL ? key : key.url, origin).href;
    const open = async (name: string): Promise<Cache> => {
      const entries = caches.get(name) ?? new Map<string, Response>();
      caches.set(name, entries);
      const cache = mock<Cache>();
      cache.keys.mockImplementation(async () => [...entries.keys()].map((url) => new Request(url)));
      cache.match.mockImplementation(async (key) => entries.get(absolute(key))?.clone());
      cache.put.mockImplementation(async (key, response) => {
        entries.set(absolute(key), response);
      });
      cache.delete.mockImplementation(async (key) => entries.delete(absolute(key)));
      return cache;
    };
    return {
      open,
      storage: {
        has: async (name) => caches.has(name),
        open,
        delete: async (name) => caches.delete(name),
      },
      names: () => [...caches.keys()],
      keysOf: (name) => [...(caches.get(name)?.keys() ?? [])].toSorted(),
    };
  };

  /** One version of the worker: its build id and its list, each entry a hashed file named for it. */
  const version = (buildId: number, files: readonly string[]): Readonly<{ buildId: number; cacheKeys: string[] }> => ({
    buildId,
    cacheKeys: files.map((file) => `${origin}/assets/${file}.js`),
  });
  const shared = 'shared-00000000';
  const n2 = version(1_795_000_000_000, [shared, 'only-n2-aaaaaaaa', 'n2-n1-bbbbbbbb']);
  const n1 = version(1_795_000_060_000, [shared, 'n2-n1-bbbbbbbb', 'n1-n-cccccccc', 'only-n1-dddddddd']);
  const n = version(1_795_000_120_000, [shared, 'n1-n-cccccccc', 'only-n-eeeeeeee']);

  /** A worker of `of` installs: it stores its list in the state cache and its entries in the shared precache. */
  const install = async (
    storage: ReturnType<typeof createStorage>,
    of: Readonly<{ buildId: number; cacheKeys: readonly string[] }>,
  ): Promise<void> => {
    const precache = await storage.open(precacheName);
    await storeVersionList({
      state: await storage.open(versionStateCacheName),
      origin,
      buildId: of.buildId,
      cacheKeys: of.cacheKeys,
    });
    await Promise.all(of.cacheKeys.map(async (key) => precache.put(key, new Response(key))));
  };

  /** A worker of `of` activates. */
  const activate = async (
    storage: ReturnType<typeof createStorage>,
    of: Readonly<{ buildId: number; cacheKeys: readonly string[] }>,
  ): Promise<VersionCleanup> =>
    activateVersion({
      state: await storage.open(versionStateCacheName),
      precache: await storage.open(precacheName),
      origin,
      buildId: of.buildId,
      cacheKeys: of.cacheKeys,
    });

  const pointers = async (storage: ReturnType<typeof createStorage>): Promise<VersionPointers> =>
    readVersionPointers(await storage.open(versionStateCacheName), origin);

  const listsOf = (storage: ReturnType<typeof createStorage>): readonly string[] =>
    storage
      .keysOf(versionStateCacheName)
      .filter((url) => new URL(url).pathname.startsWith(versionListPath))
      .map((url) => new URL(url).pathname.slice(versionListPath.length));

  it('should delete only the entries unique to N−2 when N activates after N−2 and N−1', async () => {
    const storage = createStorage();
    for (const of of [n2, n1]) {
      // oxlint-disable-next-line no-await-in-loop -- versions install and activate one after another.
      await install(storage, of);
      // oxlint-disable-next-line no-await-in-loop -- versions install and activate one after another.
      await activate(storage, of);
    }
    expect(storage.keysOf(precacheName)).toStrictEqual([...new Set([...n2.cacheKeys, ...n1.cacheKeys])].toSorted());

    await install(storage, n);
    const cleanup = await activate(storage, n);

    expect(cleanup).toStrictEqual({
      status: 'cleaned',
      previous: n1.buildId,
      deleted: [`${origin}/assets/only-n2-aaaaaaaa.js`],
    });
    expect(storage.keysOf(precacheName)).toStrictEqual([...new Set([...n1.cacheKeys, ...n.cacheKeys])].toSorted());
    await expect(pointers(storage)).resolves.toStrictEqual({ active: n.buildId, previous: n1.buildId });
    expect(listsOf(storage)).toStrictEqual([String(n1.buildId), String(n.buildId)].toSorted());
  });

  it('should take as previous the last activated version when one in between never installed here', async () => {
    const storage = createStorage();
    await install(storage, n2);
    await activate(storage, n2);

    await install(storage, n);
    const cleanup = await activate(storage, n);

    expect(cleanup).toMatchObject({ status: 'cleaned', previous: n2.buildId, deleted: [] });
    await expect(pointers(storage)).resolves.toStrictEqual({ active: n.buildId, previous: n2.buildId });
    expect(storage.keysOf(precacheName)).toStrictEqual([...new Set([...n2.cacheKeys, ...n.cacheKeys])].toSorted());
  });

  it('should delete a replaced waiting worker’s list and keep the version the active pointer names', async () => {
    const storage = createStorage();
    await install(storage, n2);
    await activate(storage, n2);
    // N−1 installs and waits; N replaces it before it activates. `registration.active` would name N by now, so only the
    // pointer says which version N replaced.
    await install(storage, n1);
    await install(storage, n);

    const cleanup = await activate(storage, n);

    expect(cleanup).toMatchObject({ status: 'cleaned', previous: n2.buildId });
    expect(listsOf(storage)).toStrictEqual([String(n2.buildId), String(n.buildId)].toSorted());
    expect(storage.keysOf(precacheName)).toStrictEqual([...new Set([...n2.cacheKeys, ...n.cacheKeys])].toSorted());
  });

  it('should delete nothing without an active pointer, and point at itself for the next activation', async () => {
    const storage = createStorage();
    // A worker from before the state cache left its entries; no activation was recorded.
    const precache = await storage.open(precacheName);
    await precache.put(`${origin}/assets/pre-state-ffffffff.js`, new Response(''));
    await install(storage, n);

    const cleanup = await activate(storage, n);

    expect(cleanup).toStrictEqual({ status: 'kept', reason: 'no-active-pointer' });
    expect(storage.keysOf(precacheName)).toContain(`${origin}/assets/pre-state-ffffffff.js`);
    await expect(pointers(storage)).resolves.toStrictEqual({ active: n.buildId });
  });

  it('should delete nothing when the version the pointer names left no list', async () => {
    const storage = createStorage();
    await install(storage, n1);
    await activate(storage, n1);
    const state = await storage.open(versionStateCacheName);
    await state.delete(`${origin}${versionListPath}${String(n1.buildId)}`);
    await install(storage, n);

    const cleanup = await activate(storage, n);

    expect(cleanup).toStrictEqual({ status: 'kept', reason: 'no-previous-list', previous: n1.buildId });
    expect(storage.keysOf(precacheName)).toStrictEqual([...new Set([...n1.cacheKeys, ...n.cacheKeys])].toSorted());
  });

  it('should delete nothing for build id 0, store no list for it, and leave no pointer behind', async () => {
    const storage = createStorage();
    await install(storage, n1);
    await activate(storage, n1);
    const unstamped = version(0, [shared, 'unstamped-99999999']);
    await install(storage, unstamped);

    const cleanup = await activate(storage, unstamped);

    expect(cleanup).toStrictEqual({ status: 'kept', reason: 'unstamped-build' });
    expect(storage.keysOf(precacheName)).toStrictEqual(
      [...new Set([...n1.cacheKeys, ...unstamped.cacheKeys])].toSorted(),
    );
    expect(listsOf(storage)).toStrictEqual([String(n1.buildId)]);
    await expect(pointers(storage)).resolves.toStrictEqual({});
  });

  it('should leave the state cache and its records in place when the build floor is forgotten', async () => {
    const storage = createStorage();
    await install(storage, n);
    await activate(storage, n);
    await storeBuildFloor(storage.storage, stateCacheName, 1_795_000_000_000);

    await storeBuildFloor(storage.storage, stateCacheName, undefined);

    expect(storage.names()).not.toContain(stateCacheName);
    expect(storage.names()).toContain(versionStateCacheName);
    await expect(pointers(storage)).resolves.toStrictEqual({ active: n.buildId });
    await expect(readVersionList(await storage.open(versionStateCacheName), origin, n.buildId)).resolves.toStrictEqual(
      n.cacheKeys,
    );
  });
});

describe('failure classes: the witness and strikes (OW7, FL4)', () => {
  const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 20; turn += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- each turn lets one more microtask settle.
      await Promise.resolve();
    }
  };

  /** A fake clock whose timers run on `advance`, in time order. */
  const createClock = (): FillClock & { advance: (milliseconds: number) => Promise<void> } => {
    let now = 0;
    let timers: Array<{ at: number; run: () => void }> = [];
    return {
      now: () => now,
      setTimer: (milliseconds, run) => {
        const timer = { at: now + milliseconds, run };
        timers.push(timer);
        return () => {
          timers = timers.filter((other) => other !== timer);
        };
      },
      advance: async (milliseconds) => {
        const end = now + milliseconds;
        for (;;) {
          const due = timers.filter((timer) => timer.at <= end).toSorted((left, right) => left.at - right.at)[0];
          if (due === undefined) {
            break;
          }
          timers = timers.filter((timer) => timer !== due);
          now = due.at;
          due.run();
          // oxlint-disable-next-line eslint/no-await-in-loop -- each timer's effects settle before the next runs.
          await settle();
        }
        now = end;
        await settle();
      },
    };
  };

  const blocked: FillEntry = {
    url: '/assets/use-cookie-consent-cccccccc.js',
    cacheKey: `${origin}/assets/use-cookie-consent-cccccccc.js`,
    group: 'S1',
    bytes: 10,
  };
  const write: GatedWrite = async () => 'stored';
  /** A fetch the network refuses before any response, as a content blocker's refusal reaches the worker. */
  const refuse = async (): Promise<Response> => {
    throw new TypeError('Failed to fetch');
  };
  /** A fetch that never answers and rejects only when aborted. */
  const hang = async (_entry: FillEntry, signal: AbortSignal): Promise<Response> =>
    new Promise<Response>((_resolve, reject) => {
      signal.addEventListener('abort', () => {
        reject(new DOMException('aborted', 'AbortError'));
      });
    });

  it('should class a fetch that rejects twice while the witness answers as a strike, and two batches as blocked', async () => {
    const clock = createClock();
    const fetchEntry = vi.fn(refuse);
    const witness = vi.fn(async () => true);
    const tracker = createFillTracker();
    for (let batch = 0; batch < 2; batch += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- two batches, one after the other, as one worker start runs them.
      const report = await runBatch({ entries: [blocked], clock, fetchEntry, write, witness });
      expect(report.outcomes.map(({ kind }) => kind)).toStrictEqual(['strike']);
      tracker.record(report.outcomes);
    }
    expect(fetchEntry).toHaveBeenCalledTimes(4);
    expect(witness).toHaveBeenCalledTimes(4);
    expect(tracker.skipReason(blocked.url)).toBe('blocked');
  });

  it('should leave every rejection network and count nothing when the witness fails (the device is offline)', async () => {
    const clock = createClock();
    const fetchEntry = vi.fn(refuse);
    const tracker = createFillTracker();
    for (let batch = 0; batch < 2; batch += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- two batches, one after the other.
      const report = await runBatch({ entries: [blocked], clock, fetchEntry, write, witness: async () => false });
      expect(report.outcomes.map(({ kind }) => kind)).toStrictEqual(['network']);
      tracker.record(report.outcomes);
    }
    expect(fetchEntry).toHaveBeenCalledTimes(2);
    expect(tracker.skipReason(blocked.url)).toBeUndefined();
  });

  it(`should count a witness with no answer in ${String(witnessTimeout / 1000)} s as none, and retry nothing`, async () => {
    const clock = createClock();
    const fetchEntry = vi.fn(refuse);
    // A witness that never answers: only the 5 s bound ends it.
    const silent = async (signal: AbortSignal): Promise<boolean> => {
      await hang(blocked, signal);
      return true;
    };
    const report = runBatch({ entries: [blocked], clock, fetchEntry, write, witness: silent });
    await settle();
    await clock.advance(witnessTimeout - 1);
    expect(fetchEntry).toHaveBeenCalledOnce();
    await clock.advance(1);
    const { outcomes } = await report;
    expect(outcomes.map(({ kind }) => kind)).toStrictEqual(['network']);
    expect(fetchEntry).toHaveBeenCalledOnce();
  });

  it('should start no witness or retry after the no-new-fetch bound, nor under a hold', async () => {
    const clock = createClock();
    const witness = vi.fn(async () => true);
    // The rejection lands just after the no-new-fetch bound.
    const late = vi.fn(
      async () =>
        new Promise<Response>((_resolve, reject) => {
          clock.setTimer(fillNoNewFetchAfter + 1, () => {
            reject(new TypeError('Failed to fetch'));
          });
        }),
    );
    const report = runBatch({ entries: [blocked], clock, fetchEntry: late, write, witness });
    await settle();
    await clock.advance(fillNoNewFetchAfter + 1);
    const { outcomes } = await report;
    expect(outcomes.map(({ kind }) => kind)).toStrictEqual(['network']);
    expect(witness).not.toHaveBeenCalled();

    const fetchEntry = vi.fn(refuse);
    // The hold arrives while the fetch is in flight: the pool ends under it.
    const held = await runBatch({
      entries: [blocked],
      clock: createClock(),
      isHeld: () => fetchEntry.mock.calls.length > 0,
      fetchEntry,
      write,
      witness,
    });
    expect(held.outcomes.map(({ kind }) => kind)).toStrictEqual(['network']);
    expect(witness).not.toHaveBeenCalled();
  });

  it('should abort a retry still running at the abort bound, which gives no strike', async () => {
    const clock = createClock();
    let calls = 0;
    const fetchEntry = vi.fn(async (entry: FillEntry, signal: AbortSignal) => {
      calls += 1;
      return calls === 1 ? refuse() : hang(entry, signal);
    });
    const report = runBatch({ entries: [blocked], clock, fetchEntry, write, witness: async () => true });
    await settle();
    expect(fetchEntry).toHaveBeenCalledTimes(2);
    await clock.advance(fillAbortAfter);
    const { outcomes } = await report;
    expect(outcomes.map(({ kind }) => kind)).toStrictEqual(['aborted']);
  });

  it('should call no witness and retry nothing in the install’s boot tier', async () => {
    const requests: string[] = [];
    const report = await installPrecache({
      items: [{ url: root, cacheKey: root, revisioned: false }],
      stored: new Set(),
      fetchFile: async (request) => {
        requests.push(`${request.method} ${request.cache}`);
        throw new TypeError('Failed to fetch');
      },
      cache: { put: async () => undefined },
      origin,
    });
    // One read of the HTTP cache, one fetch past it; no `HEAD`, no second pass.
    expect(requests).toStrictEqual(['GET only-if-cached', 'GET no-store']);
    expect(report.failed).toStrictEqual([{ url: root, reason: 'Failed to fetch' }]);
  });

  it('should keep a body that fails after a 200 network, with no strike, whatever the witness answers', async () => {
    const clock = createClock();
    const witness = vi.fn(async () => true);
    const tracker = createFillTracker();
    const failingWrite: GatedWrite = async () => {
      throw new TypeError('network error');
    };
    for (let batch = 0; batch < 2; batch += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- two batches, one after the other.
      const report = await runBatch({
        entries: [blocked],
        clock,
        fetchEntry: async () => new Response('file'),
        write: failingWrite,
        witness,
      });
      expect(report.outcomes.map(({ kind }) => kind)).toStrictEqual(['network']);
      tracker.record(report.outcomes);
    }
    expect(witness).not.toHaveBeenCalled();
    expect(tracker.skipReason(blocked.url)).toBeUndefined();
  });
});

describe('an HTML answer under an asset name (OW8, FL8)', () => {
  const clock: FillClock = { now: () => 0, setTimer: () => () => undefined };
  const htmlAnswer = async (): Promise<Response> =>
    new Response('<!doctype html><title>Not found</title>', {
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });

  it('should refuse a 200 text/html answer for /assets/x.js and store nothing', async () => {
    const write = vi.fn<GatedWrite>(async () => 'stored');
    const asset: FillEntry = { url: '/assets/x.js', cacheKey: `${origin}/assets/x.js`, group: 'S1', bytes: 10 };
    const report = await runBatch({ entries: [asset], clock, fetchEntry: htmlAnswer, write });
    expect(report.outcomes.map(({ kind }) => kind)).toStrictEqual(['refused']);
    expect(write).not.toHaveBeenCalled();
  });

  it('should store a text/html answer for a document', async () => {
    const write = vi.fn<GatedWrite>(async () => 'stored');
    const document: FillEntry = { url: '/offline.html', cacheKey: `${origin}/offline.html`, group: 'boot', bytes: 10 };
    const report = await runBatch({ entries: [document], clock, fetchEntry: htmlAnswer, write });
    expect(report.outcomes.map(({ kind }) => kind)).toStrictEqual(['stored']);
  });
});
