/**
 * The service worker's kernel route (kernel asset delivery blueprint KA5, Brain
 * `research/kernel-asset-delivery-blueprint.md`, Read path, Garbage collection): the read side of the kernel pack store
 * (`kernel-pack-store.ts`), bound by `service-worker.ts` behind `kernelPacksOnWeb` (`pwa-messages.ts`).
 *
 * - **Serve.** A same-origin GET for a URL that any index copy the store keeps (`tau-kernel-state-v1`, keyed by build)
 *   or a first-use entry lists is answered from `tau-kernel-blobs-v1` by its digest, whenever that blob is stored, with
 *   the recorded `Content-Type` (so `WebAssembly.compileStreaming` keeps streaming) and the isolation headers the origin
 *   serves (`netlify.toml`), so `crossOriginIsolated` holds for a worker script served from here. The seal decides
 *   status and the pins' guarantee, never whether a stored blob is served: every blob was verified against its digest
 *   when written (F2). A blob that is not stored, a range request and a cross-origin URL get no answer: the browser's
 *   own request goes on, as with no worker.
 * - **First use.** After the page's own request for such a URL, its bytes are copied from the HTTP cache
 *   (`only-if-cached`, so no request of the worker's reaches the network), checked against the listed digest and
 *   length, stored by digest and recorded as a first-use entry, which collection keeps within its budget. Both writes
 *   hold the store lock shared, so a collection never deletes the blob before the entry that keeps it is written.
 * - **Routes.** The worker decides synchronously in its `fetch` listener, so it keeps a map of every listed URL and the
 *   set of stored blob keys ({@link loadKernelRoutes}), loaded with its other indexes and again after an install
 *   settles or a first use stores a file.
 * - **Activation.** {@link collectKernelPacks} runs the store's collection, which never queues behind an install.
 */
import { uint8ArrayToBase64 } from 'uint8array-extras';
import { fillDelays } from '#offline/service-worker-store.js';
import {
  blobKey,
  kernelBlobCacheName,
  kernelPackStateKey,
  kernelPackStoreLockName,
  kernelStateCacheName,
  openKernelPackStore,
} from '#offline/kernel-pack-store.js';
import type { FirstUseEntry, KernelPackIndex } from '#offline/kernel-pack-store.js';

/** One URL the route may answer: the blob its digest keys and how to replay it. */
export type KernelRoute = Readonly<{ key: string; integrity: string; byteLength: number; contentType: string }>;

/** Every URL the store's index copies and first-use entries list, and the blob keys it holds. */
export type KernelRoutes = Readonly<{
  urls: ReadonlyMap<string, KernelRoute>;
  stored: ReadonlySet<string>;
  /** The URLs a first-use entry lists, whose last use the route records. */
  firstUse: ReadonlySet<string>;
}>;

/** No route: before the store is read, or with nothing in it. */
export const noKernelRoutes: KernelRoutes = { urls: new Map(), stored: new Set(), firstUse: new Set() };

/** The headers the origin serves every same-origin file with, replayed on a stored blob (`netlify.toml`, `/*`). */
export const kernelBlobHeaders: Readonly<Record<string, string>> = {
  'cross-origin-embedder-policy': 'require-corp',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'x-content-type-options': 'nosniff',
  'cache-control': 'public, max-age=31536000, immutable',
};

/** How long a first-use entry's last use may lag before a serve records it again. */
const touchInterval = 60 * 60 * 1000;

const subtleAlgorithms: Readonly<Record<string, string>> = { sha256: 'SHA-256', sha384: 'SHA-384', sha512: 'SHA-512' };

const prefixOf = (kind: 'indexes' | 'first-use', origin: string): string => kernelPackStateKey(kind, '', origin);

const readJson = async <Value>(cache: Cache, request: Request | string): Promise<Value | undefined> => {
  try {
    const response = await cache.match(request);
    return response === undefined ? undefined : ((await response.json()) as Value);
  } catch {
    return undefined;
  }
};

/**
 * Read every URL the store's index copies and first-use entries list, and which blobs it holds. Copies are immutable by
 * build, so a `memo` the caller keeps spares parsing one twice.
 *
 * @param input - Cache Storage, the app origin and the copies parsed so far.
 * @returns The routes; {@link noKernelRoutes} when the store holds nothing.
 */
export const loadKernelRoutes = async (
  input: Readonly<{ caches: CacheStorage; origin: string; memo?: Map<string, KernelPackIndex> }>,
): Promise<KernelRoutes> => {
  const { caches, origin } = input;
  if (!(await caches.has(kernelStateCacheName))) {
    return noKernelRoutes;
  }
  const state = await caches.open(kernelStateCacheName);
  const memo = input.memo ?? new Map<string, KernelPackIndex>();
  const requests = await state.keys();
  const indexPrefix = prefixOf('indexes', origin);
  const firstUsePrefix = prefixOf('first-use', origin);
  const urls = new Map<string, KernelRoute>();
  const add = (url: string, file: Omit<KernelRoute, 'key'>): void => {
    const { href } = new URL(url, origin);
    // A URL names one byte sequence for ever, so every copy that lists it lists the same digest.
    if (new URL(href).origin === origin && !urls.has(href)) {
      try {
        urls.set(href, { ...file, key: blobKey(file.integrity, origin) });
      } catch {
        // A malformed integrity lists nothing the route could verify.
      }
    }
  };
  const indexes = await Promise.all(
    requests
      .filter((request) => request.url.startsWith(indexPrefix))
      .map(async (request) => {
        const build = decodeURIComponent(request.url.slice(indexPrefix.length));
        const known = memo.get(build);
        if (known !== undefined) {
          return known;
        }
        const copy = await readJson<KernelPackIndex>(state, request);
        if (copy !== undefined) {
          memo.set(build, copy);
        }
        return copy;
      }),
  );
  for (const index of indexes) {
    for (const pack of Object.values(index?.packs ?? {})) {
      for (const variant of pack.variants) {
        for (const file of variant.files) {
          add(file.url, file);
        }
      }
    }
  }
  const entries = await Promise.all(
    requests
      .filter((request) => request.url.startsWith(firstUsePrefix))
      .map(async (request) => readJson<FirstUseEntry>(state, request)),
  );
  const firstUse = new Set<string>();
  for (const entry of entries) {
    if (entry !== undefined) {
      add(entry.url, entry);
      firstUse.add(new URL(entry.url, origin).href);
    }
  }
  const blobs = (await caches.has(kernelBlobCacheName)) ? await caches.open(kernelBlobCacheName) : undefined;
  const keys = await blobs?.keys();
  const stored = new Set(keys?.map((request) => request.url) ?? []);
  return { urls, stored, firstUse };
};

/**
 * The route for a request, decided synchronously from the loaded routes: a same-origin GET with no `Range` header for
 * a listed URL whose blob is stored.
 *
 * @param routes - The loaded routes.
 * @param request - The intercepted request.
 * @returns The route to answer from, or `undefined` to leave the request to the browser.
 */
export const kernelRouteFor = (
  routes: KernelRoutes,
  request: Pick<Request, 'url' | 'method' | 'headers'>,
): KernelRoute | undefined => {
  if (request.method !== 'GET' || request.headers.has('range')) {
    return undefined;
  }
  const route = routes.urls.get(request.url);
  return route !== undefined && routes.stored.has(route.key) ? route : undefined;
};

/**
 * The listed route for a URL whose blob is not stored yet: the read path's first-use candidate.
 *
 * @param routes - The loaded routes.
 * @param request - The intercepted request.
 * @returns The route to store on first use, or `undefined`.
 */
export const firstUseRouteFor = (
  routes: KernelRoutes,
  request: Pick<Request, 'url' | 'method' | 'headers'>,
): KernelRoute | undefined => {
  if (request.method !== 'GET' || request.headers.has('range')) {
    return undefined;
  }
  const route = routes.urls.get(request.url);
  return route !== undefined && !routes.stored.has(route.key) ? route : undefined;
};

/**
 * Read a stored blob as the response to its URL: its bytes, its recorded `Content-Type` and the origin's isolation
 * headers.
 *
 * @param caches - Cache Storage.
 * @param route - The route.
 * @returns The response, or `undefined` when the blob is gone (evicted, or collected since the routes loaded).
 */
export const readKernelBlob = async (caches: CacheStorage, route: KernelRoute): Promise<Response | undefined> => {
  const stored = await caches.match(route.key, { cacheName: kernelBlobCacheName });
  if (stored === undefined) {
    return undefined;
  }
  const headers = new Headers(kernelBlobHeaders);
  headers.set('content-type', route.contentType);
  headers.set('content-length', String(route.byteLength));
  return new Response(stored.body, { status: 200, statusText: 'OK', headers });
};

/**
 * Record that a first-use entry was served, at most once per {@link touchInterval}, so collection drops the least
 * recently used first.
 *
 * @param input - Cache Storage, the URL, the app origin and the clock.
 */
export const touchFirstUse = async (
  input: Readonly<{ caches: CacheStorage; url: string; origin: string; now?: () => Date }>,
): Promise<void> => {
  const state = await input.caches.open(kernelStateCacheName);
  const key = kernelPackStateKey('first-use', input.url, input.origin);
  const entry = await readJson<FirstUseEntry>(state, key);
  const now = (input.now ?? (() => new Date()))();
  if (entry === undefined || now.getTime() - Date.parse(entry.usedAt) < touchInterval) {
    return;
  }
  await state.put(key, Response.json({ ...entry, usedAt: now.toISOString() }));
};

/**
 * Copy a listed file the page loaded from the HTTP cache into the pack store, for offline use: no download, since
 * `only-if-cached` never reaches the network. Waits for the page's own request first, trying again at each of
 * {@link fillDelays}. Bytes that do not match the listed length and digest are never stored (F2). The blob and its entry
 * are written under the store lock held shared, as an install's are.
 *
 * @param input - Cache Storage, Web Locks, the URL and its route, the network (`fetch`), a timer, the app origin and the
 *   clock.
 * @returns Whether the file was stored. Never rejects.
 */
export const keepKernelBlobOnFirstUse = async (
  input: Readonly<{
    caches: CacheStorage;
    locks: Pick<LockManager, 'request'>;
    url: string;
    route: KernelRoute;
    origin: string;
    fetchFile: (url: string, init: RequestInit) => Promise<Response>;
    wait: (milliseconds: number) => Promise<void>;
    delays?: readonly number[];
    now?: () => Date;
  }>,
): Promise<boolean> => {
  const { route } = input;
  const [, algorithm, base64] = /^(sha256|sha384|sha512)-(.+)$/u.exec(route.integrity) ?? [];
  if (algorithm === undefined || base64 === undefined) {
    return false;
  }
  let waited = 0;
  for (const attemptDelay of input.delays ?? fillDelays) {
    // oxlint-disable-next-line no-await-in-loop -- Each attempt waits for the page's own load, in turn.
    await input.wait(attemptDelay - waited);
    waited = attemptDelay;
    try {
      // oxlint-disable-next-line no-await-in-loop -- Each attempt waits for the page's own load, in turn.
      const response = await input.fetchFile(input.url, {
        cache: 'only-if-cached',
        mode: 'same-origin',
        credentials: 'same-origin',
      });
      if (response.status === 200) {
        // oxlint-disable-next-line no-await-in-loop -- Stops at the first readable copy.
        const bytes = await response.arrayBuffer();
        // oxlint-disable-next-line no-await-in-loop -- As above.
        const digest = await crypto.subtle.digest(subtleAlgorithms[algorithm] ?? 'SHA-384', bytes);
        if (bytes.byteLength !== route.byteLength || uint8ArrayToBase64(new Uint8Array(digest)) !== base64) {
          // Not the bytes the index lists: never stored.
          return false;
        }
        // oxlint-disable-next-line no-await-in-loop -- As above.
        const [blobs, state] = await Promise.all([
          input.caches.open(kernelBlobCacheName),
          input.caches.open(kernelStateCacheName),
        ]);
        const headers = { 'content-type': route.contentType, 'content-length': String(route.byteLength) };
        const entry: FirstUseEntry = {
          url: input.url,
          integrity: route.integrity,
          byteLength: route.byteLength,
          contentType: route.contentType,
          usedAt: (input.now ?? (() => new Date()))().toISOString(),
        };
        // oxlint-disable-next-line no-await-in-loop -- As above.
        await input.locks.request(kernelPackStoreLockName, { mode: 'shared' }, async () => {
          await blobs.put(route.key, new Response(bytes, { headers }));
          await state.put(kernelPackStateKey('first-use', input.url, input.origin), Response.json(entry));
        });
        return true;
      }
    } catch {
      // Not in the HTTP cache yet, refused or over quota: the next attempt, or the next miss, tries again.
    }
  }
  return false;
};

/**
 * The worker's collection on activation: the store opened from the copy `current-index` names (the worker never
 * fetches the index, so it never moves the pointer, and holds no build lock), its recorded releases and the collection
 * run if the store lock is free, else recorded for the next activation, remove or settled install.
 *
 * @param input - Cache Storage, Web Locks, the app origin and the worker's execution mode.
 * @returns The files deleted (0 when skipped or the store holds nothing).
 */
export const collectKernelPacks = async (
  input: Readonly<{ caches: CacheStorage; locks: LockManager; origin: string; threads: boolean }>,
): Promise<number> => {
  if (!(await input.caches.has(kernelStateCacheName))) {
    return 0;
  }
  const store = openKernelPackStore({
    index: Promise.reject(new Error('The worker reads the stored index only.')),
    threads: input.threads,
    caches: input.caches,
    locks: input.locks,
    origin: input.origin,
    holdBuild: false,
    storage: { estimate: async () => ({}), persist: async () => false },
    fetchFile: async () => Response.error(),
  });
  try {
    return await store.collectGarbage();
  } finally {
    store.close();
  }
};
