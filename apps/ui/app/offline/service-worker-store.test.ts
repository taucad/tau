import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import {
  buildFloorKey,
  completeDocuments,
  createBuildFloorWriter,
  fillFromHttpCache,
  installPrecache,
  readStoredBuildFloor,
  readStoredUrls,
  readVersionState,
  storeBuildFloor,
  subresourceKey,
} from '#offline/service-worker-store.js';
import type { FloorStorage, PrecacheItem, StoreCache } from '#offline/service-worker-store.js';
import { versionStateMessageType } from '#offline/pwa-messages.js';

const origin = 'https://tau.new';
const shell = `${origin}/w/__shell/__shell/index.html`;
const shellKey = `${shell}?__WB_REVISION__=abc`;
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
  const precacheHolding = (urls: readonly string[]): StoreCache => {
    const stored = mock<StoreCache>();
    stored.keys.mockResolvedValue(urls.map((url) => new Request(url)));
    return stored;
  };

  it('should answer whole, with its build, when the precache holds every entry of the list', async () => {
    await expect(
      readVersionState(precacheHolding([...keys, `${origin}/assets/older-0.js`]), keys, build),
    ).resolves.toStrictEqual({ type: versionStateMessageType, whole: true, buildId: build });
  });

  it('should answer not whole when an entry was deleted from the precache, or the precache is gone', async () => {
    await expect(readVersionState(precacheHolding([shellKey, root]), keys, build)).resolves.toStrictEqual({
      type: versionStateMessageType,
      whole: false,
      buildId: build,
    });
    await expect(readVersionState(undefined, keys, build)).resolves.toStrictEqual({
      type: versionStateMessageType,
      whole: false,
      buildId: build,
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
    });
    expect(put.mock.calls.map(([key]) => key)).toStrictEqual([shellKey, root]);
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
