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
 * - **Want** (offline PWA blueprint KA5a). When every read misses, for a request made online, a want is recorded
 *   ({@link firstUseWantKey}); the catalogue's fill fetches it once two minutes old and stores it through the same
 *   first-use write ({@link storeFirstUseBlob}, {@link createFillWants}). A want always ends: stored, deleted when this
 *   worker's list does not name it, or dropped, which keeps a new want for that URL away for 24 hours.
 * - **Routes.** The worker decides synchronously in its `fetch` listener, so it keeps a map of every listed URL and the
 *   set of stored blob keys ({@link loadKernelRoutes}): the pack list the build embeds in the worker (KA5a), every
 *   index copy and every first-use entry, loaded with its other indexes and again after an install settles or the
 *   worker stores a file.
 * - **Activation.** {@link collectKernelPacks} runs the store's collection, which never queues behind an install.
 */
import { uint8ArrayToBase64 } from 'uint8array-extras';
import { fillDelays } from '#offline/service-worker-store.js';
import type { FillWant, FillWants, WantDropReason } from '#offline/service-worker-wants.js';
import {
  blobKey,
  firstUseBudgetBytes,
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

/**
 * One pack file of the list the build embeds in the worker (`globalThis.__TAU_PACK_FILES`, offline PWA blueprint KA5a):
 * its root-relative URL, its integrity (sha384), its size and the content type a stored copy is replayed with.
 */
export type KernelPackFileTuple = readonly [url: string, integrity: string, bytes: number, contentType: string];

/** A want (KA5a): a listed file whose first use the HTTP cache did not keep, and when; `dropped` once it ended unstored. */
export type FirstUseWant = Readonly<{ url: string; at: number; dropped?: WantDropReason }>;

/** How long a dropped want keeps a new want for its URL away (KA5a). Milliseconds. */
export const droppedWantTtl = 24 * 60 * 60 * 1000;

/** Where `tau-kernel-state-v1` keeps the wants (KA5a), apart from the store's own kinds. */
const wantPath = '/__tau/kernel-packs/first-use-want/';

/**
 * Where `tau-kernel-state-v1` keeps the want for a URL (KA5a).
 *
 * @param url - The file's absolute URL.
 * @param origin - The app origin.
 * @returns The key.
 */
export const firstUseWantKey = (url: string, origin: string): string =>
  new URL(`${wantPath}${encodeURIComponent(url)}`, origin).href;

/** What a first use came to (KA5a). */
export type FirstUseOutcome =
  /** Copied from the HTTP cache, checked and stored. */
  | 'stored'
  /** Every read missed, online: a want was recorded. */
  | 'wanted'
  /** Every read missed, and a want for the URL is already pending: left as written. */
  | 'pending'
  /** Every read missed, offline or within a day of a dropped want: nothing recorded. */
  | 'missed'
  /** The bytes failed the listed length or digest: nothing stored, no want. */
  | 'mismatch'
  /** The write was refused (the quota): nothing stored, no want. */
  | 'refused';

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

/** The state cache, opened only when it exists. */
const openExistingState = async (caches: CacheStorage): Promise<Cache | undefined> =>
  (await caches.has(kernelStateCacheName)) ? caches.open(kernelStateCacheName) : undefined;

/** Every first-use entry the state cache keeps. */
const readFirstUseEntries = async (
  state: Cache | undefined,
  requests: readonly Request[],
  prefix: string,
): Promise<Array<FirstUseEntry | undefined>> =>
  state === undefined
    ? []
    : Promise.all(
        requests
          .filter((request) => request.url.startsWith(prefix))
          .map(async (request) => readJson<FirstUseEntry>(state, request)),
      );

/** Every index copy the state cache keeps, parsed once per build through `memo` (a copy never changes). */
const readIndexCopies = async (
  input: Readonly<{
    state: Cache | undefined;
    requests: readonly Request[];
    prefix: string;
    memo: Map<string, KernelPackIndex>;
  }>,
): Promise<Array<KernelPackIndex | undefined>> => {
  const { state } = input;
  if (state === undefined) {
    return [];
  }
  return Promise.all(
    input.requests
      .filter((request) => request.url.startsWith(input.prefix))
      .map(async (request) => {
        const build = decodeURIComponent(request.url.slice(input.prefix.length));
        const known = input.memo.get(build);
        if (known !== undefined) {
          return known;
        }
        const copy = await readJson<KernelPackIndex>(state, request);
        if (copy !== undefined) {
          input.memo.set(build, copy);
        }
        return copy;
      }),
  );
};

/**
 * Read every URL the worker's pack list (KA5a), the store's index copies and its first-use entries list, and which blobs
 * it holds. With a pack list the routes need no state cache: a device that never stored an index copy still knows its
 * packs. Copies are immutable by build, so a `memo` the caller keeps spares parsing one twice.
 *
 * @param input - Cache Storage, the app origin, the copies parsed so far and the embedded pack list.
 * @returns The routes; {@link noKernelRoutes} when the store and the list hold nothing.
 */
export const loadKernelRoutes = async (
  input: Readonly<{
    caches: CacheStorage;
    origin: string;
    memo?: Map<string, KernelPackIndex>;
    /** The pack list the build embedded in the worker (KA5a), read first, so its content type wins. */
    packFiles?: readonly KernelPackFileTuple[];
  }>,
): Promise<KernelRoutes> => {
  const { caches, origin, packFiles = [] } = input;
  const state = await openExistingState(caches);
  if (state === undefined && packFiles.length === 0) {
    return noKernelRoutes;
  }
  const memo = input.memo ?? new Map<string, KernelPackIndex>();
  const requests = state === undefined ? [] : await state.keys();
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
  for (const [url, integrity, byteLength, contentType] of packFiles) {
    add(url, { integrity, byteLength, contentType });
  }
  const indexes = await readIndexCopies({ state, requests, prefix: indexPrefix, memo });
  for (const index of indexes) {
    for (const pack of Object.values(index?.packs ?? {})) {
      for (const variant of pack.variants) {
        for (const file of variant.files) {
          add(file.url, file);
        }
      }
    }
  }
  const entries = await readFirstUseEntries(state, requests, firstUsePrefix);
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

/** The worker's read of the HTTP cache for a request the kernel route answers (KM7). */
export type KernelHttpCacheRead = Readonly<{
  /** The page's request, as the worker received it. */
  request: Request;
  /** The worker's `fetch`. */
  fetchFile: (request: Request, init: RequestInit) => Promise<Response>;
}>;

/** Whether a response is HTML, by its `Content-Type`: never a wasm's answer. */
const isHtmlResponse = (response: Response): boolean =>
  (response.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() === 'text/html';

/**
 * The HTTP cache's copy of a wasm, or `undefined` when it holds none: `fetch(request, { cache: 'only-if-cached' })`,
 * which never reaches the network. Only a 200 that is not HTML answers.
 */
const readHttpCacheWasm = async (read: KernelHttpCacheRead): Promise<Response | undefined> => {
  try {
    const response = await read.fetchFile(read.request, { cache: 'only-if-cached', mode: 'same-origin' });
    if (response.status === 200 && !response.redirected && !isHtmlResponse(response)) {
      return response;
    }
    await response.body?.cancel();
  } catch {
    // Not in the HTTP cache (`only-if-cached` rejects a miss): the stored blob answers.
  }
  return undefined;
};

/**
 * Read a stored file as the response to its URL. A wasm is answered from the HTTP cache first, when `httpCache` is
 * given and it holds the file, and from its blob second (offline PWA blueprint KM7: V8 reuses its compiled code for a
 * wasm the worker answers from the HTTP cache, 15 of 15 warm visits, and never for one built from the stored blob, 0 of
 * 15). Any other file, and a wasm the HTTP cache does not hold, is answered from its blob: its bytes, its recorded
 * `Content-Type` and the origin's isolation headers. The worker's own `only-if-cached` read is not a request its fetch
 * listener sees, so OW11's step-aside rule never applies to it.
 *
 * @param caches - Cache Storage.
 * @param route - The route.
 * @param httpCache - The page's request and the worker's `fetch`, to read the HTTP cache first for a wasm.
 * @returns The response, or `undefined` when the blob is gone (evicted, or collected since the routes loaded) and the
 *   HTTP cache did not answer.
 */
export const readKernelBlob = async (
  caches: CacheStorage,
  route: KernelRoute,
  httpCache?: KernelHttpCacheRead,
): Promise<Response | undefined> => {
  if (httpCache !== undefined && route.contentType === 'application/wasm') {
    const cached = await readHttpCacheWasm(httpCache);
    if (cached !== undefined) {
      return cached;
    }
  }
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

/** Every first-use entry's bytes, summed: what collection's budget measures. Never rejects (`0` when unreadable). */
const firstUseBytes = async (caches: CacheStorage, origin: string): Promise<number> => {
  try {
    const state = await caches.open(kernelStateCacheName);
    const prefix = prefixOf('first-use', origin);
    const keys = await state.keys();
    const requests = keys.filter((request) => request.url.startsWith(prefix));
    const entries = await Promise.all(requests.map(async (request) => readJson<FirstUseEntry>(state, request)));
    return entries.reduce((sum, entry) => sum + (entry?.byteLength ?? 0), 0);
  } catch {
    return 0;
  }
};

/**
 * The first-use write (KA5a): bytes that match the listed length and digest are stored by digest and recorded as a
 * first-use entry, both under the store lock held shared, so a collection never deletes the blob before the entry that
 * keeps it is written (F2). The first use and the fill's want both store through it. After a store that takes the
 * first-use total over the budget it runs `collect`, so the budget is applied before the next activation.
 *
 * @param input - Cache Storage, Web Locks, the URL, its route, the app origin, the bytes, the clock, and the budget and
 *   collection.
 * @returns `stored`, `mismatch` (nothing written) or `refused` (a write was refused, the quota's included). Never rejects.
 */
export const storeFirstUseBlob = async (
  input: Readonly<{
    caches: CacheStorage;
    locks: Pick<LockManager, 'request'>;
    url: string;
    route: KernelRoute;
    origin: string;
    bytes: ArrayBuffer;
    now?: () => Date;
    budgetBytes?: number;
    collect?: () => Promise<unknown>;
  }>,
): Promise<'stored' | 'mismatch' | 'refused'> => {
  const { route, bytes } = input;
  const [, algorithm, base64] = /^(sha256|sha384|sha512)-(.+)$/u.exec(route.integrity) ?? [];
  if (algorithm === undefined || base64 === undefined || bytes.byteLength !== route.byteLength) {
    return 'mismatch';
  }
  const digest = await crypto.subtle.digest(subtleAlgorithms[algorithm] ?? 'SHA-384', bytes);
  if (uint8ArrayToBase64(new Uint8Array(digest)) !== base64) {
    // Not the bytes the list names: never stored.
    return 'mismatch';
  }
  try {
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
    await input.locks.request(kernelPackStoreLockName, { mode: 'shared' }, async () => {
      await blobs.put(route.key, new Response(bytes, { headers }));
      await state.put(kernelPackStateKey('first-use', input.url, input.origin), Response.json(entry));
    });
  } catch {
    // Refused, the quota's error included: nothing is recorded, and the caller reports it.
    return 'refused';
  }
  if (
    input.collect !== undefined &&
    (await firstUseBytes(input.caches, input.origin)) > (input.budgetBytes ?? firstUseBudgetBytes)
  ) {
    try {
      await input.collect();
    } catch {
      // The next activation collects.
    }
  }
  return 'stored';
};

/**
 * Record a want for a URL whose first-use reads all missed (KA5a), unless one is pending (left as written, so its age
 * counts from the first miss) or one was dropped less than {@link droppedWantTtl} ago.
 *
 * @returns `wanted`, `pending` or `missed`. Never rejects: a refused write records nothing.
 */
const recordWant = async (
  input: Readonly<{ caches: CacheStorage; url: string; origin: string; at: number }>,
): Promise<'wanted' | 'pending' | 'missed'> => {
  const { caches, url, origin, at } = input;
  try {
    const state = await caches.open(kernelStateCacheName);
    const key = firstUseWantKey(url, origin);
    const existing = await readJson<FirstUseWant>(state, key);
    if (existing !== undefined && existing.dropped === undefined) {
      return 'pending';
    }
    if (existing?.dropped !== undefined && at - existing.at < droppedWantTtl) {
      return 'missed';
    }
    await state.put(key, Response.json({ url, at } satisfies FirstUseWant));
    return 'wanted';
  } catch {
    return 'missed';
  }
};

/**
 * Copy a listed file the page loaded from the HTTP cache into the pack store, for offline use: no download, since
 * `only-if-cached` never reaches the network. Waits for the page's own request first, trying again at each of
 * {@link fillDelays}, and stores through {@link storeFirstUseBlob}. When every read misses, for a request made online,
 * a want is recorded (KA5a) for the catalogue's fill; a copy that fails its check, or whose write is refused, records
 * none.
 *
 * @param input - Cache Storage, Web Locks, the URL and its route, the network (`fetch`), a timer, the app origin, whether
 *   the page's request was made online, the clock, and the budget and collection after a store.
 * @returns What the first use came to. Never rejects.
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
    /** Whether `navigator.onLine` was true when the page's request was made: only then is a want recorded. */
    requestedOnline: boolean;
    delays?: readonly number[];
    now?: () => Date;
    budgetBytes?: number;
    collect?: () => Promise<unknown>;
  }>,
): Promise<FirstUseOutcome> => {
  if (!/^(sha256|sha384|sha512)-(.+)$/u.test(input.route.integrity)) {
    return 'mismatch';
  }
  const now = input.now ?? (() => new Date());
  let waited = 0;
  for (const attemptDelay of input.delays ?? fillDelays) {
    // oxlint-disable-next-line no-await-in-loop -- Each attempt waits for the page's own load, in turn.
    await input.wait(attemptDelay - waited);
    waited = attemptDelay;
    let bytes: ArrayBuffer | undefined;
    try {
      // oxlint-disable-next-line no-await-in-loop -- Each attempt waits for the page's own load, in turn.
      const response = await input.fetchFile(input.url, {
        cache: 'only-if-cached',
        mode: 'same-origin',
        credentials: 'same-origin',
      });
      // oxlint-disable-next-line no-await-in-loop -- Stops at the first readable copy.
      bytes = response.status === 200 ? await response.arrayBuffer() : undefined;
    } catch {
      // Not in the HTTP cache yet: the next attempt tries again.
    }
    if (bytes !== undefined) {
      // oxlint-disable-next-line no-await-in-loop -- Stops at the first readable copy.
      return storeFirstUseBlob({
        caches: input.caches,
        locks: input.locks,
        url: input.url,
        route: input.route,
        origin: input.origin,
        bytes,
        now,
        ...(input.budgetBytes === undefined ? {} : { budgetBytes: input.budgetBytes }),
        ...(input.collect === undefined ? {} : { collect: input.collect }),
      });
    }
  }
  return input.requestedOnline
    ? recordWant({ caches: input.caches, url: input.url, origin: input.origin, at: now().getTime() })
    : 'missed';
};

/**
 * The pack store's wants as the catalogue's fill reads and ends them (KA5a, `createFill`'s `wants`), over Cache
 * Storage: the pending wants, each URL's size by this worker's pack list, their deletion and drop, and the first-use
 * write ({@link storeFirstUseBlob}).
 *
 * @param input - Cache Storage, Web Locks, the app origin, the embedded pack list, the clock, the caching gate every
 *   write runs through, the budget and collection, and what runs after a store (the worker reloads its routes).
 * @returns The fill's wants.
 */
export const createFillWants = (
  input: Readonly<{
    caches: CacheStorage;
    locks: Pick<LockManager, 'request'>;
    origin: string;
    packFiles: readonly KernelPackFileTuple[];
    now?: () => number;
    gate?: (write: () => Promise<void>) => Promise<void>;
    budgetBytes?: number;
    collect?: () => Promise<unknown>;
    onStored?: () => Promise<void>;
  }>,
): FillWants => {
  const { caches, origin } = input;
  const now = input.now ?? (() => Date.now());
  const gate = input.gate ?? (async (write: () => Promise<void>) => write());
  const listed = new Map(
    input.packFiles.map(([url, integrity, byteLength, contentType]) => {
      const { href } = new URL(url, origin);
      return [href, { integrity, byteLength, contentType }] as const;
    }),
  );
  const openState = async (): Promise<Cache | undefined> => openExistingState(caches);
  return {
    read: async () => {
      const state = await openState();
      if (state === undefined) {
        return [];
      }
      const prefix = new URL(wantPath, origin).href;
      const keys = await state.keys();
      const requests = keys.filter((request) => request.url.startsWith(prefix));
      const wants = await Promise.all(requests.map(async (request) => readJson<FirstUseWant>(state, request)));
      return wants.flatMap((want): FillWant[] =>
        want === undefined || want.dropped !== undefined || typeof want.url !== 'string' || typeof want.at !== 'number'
          ? []
          : [{ url: want.url, at: want.at }],
      );
    },
    listedBytes: (url) => listed.get(url)?.byteLength,
    remove: async (url) => {
      const state = await openState();
      await gate(async () => {
        await state?.delete(firstUseWantKey(url, origin));
      });
    },
    drop: async (url, reason) => {
      const state = await openState();
      await gate(async () => {
        await state?.put(
          firstUseWantKey(url, origin),
          Response.json({ url, at: now(), dropped: reason } satisfies FirstUseWant),
        );
      });
    },
    store: async (url, bytes) => {
      const file = listed.get(url);
      if (file === undefined) {
        return 'refused';
      }
      let route: KernelRoute;
      try {
        route = { ...file, key: blobKey(file.integrity, origin) };
      } catch {
        return 'mismatch';
      }
      const outcome: { stored: 'stored' | 'mismatch' | 'refused' } = { stored: 'refused' };
      try {
        await gate(async () => {
          outcome.stored = await storeFirstUseBlob({
            caches,
            locks: input.locks,
            url,
            route,
            origin,
            bytes,
            now: () => new Date(now()),
            ...(input.budgetBytes === undefined ? {} : { budgetBytes: input.budgetBytes }),
            ...(input.collect === undefined ? {} : { collect: input.collect }),
          });
        });
      } catch {
        return 'refused';
      }
      if (outcome.stored === 'stored') {
        await input.onStored?.();
      }
      return outcome.stored;
    },
  };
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
