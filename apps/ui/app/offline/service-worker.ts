/**
 * The web app's one service worker (progressive loading PL7, Brain `research/progressive-loading-architecture.md`,
 * "Progressive web app and the single service worker"; ruling OD3; FP1 of Brain
 * `research/pl7-service-worker-staging-defects-blueprint.md`).
 *
 * Built by `scripts/build-service-worker.ts` into `build/client/service-worker.js`: bundled with Google Workbox's
 * precache bookkeeping, its precache list injected at `self.__WB_MANIFEST` by `workbox-build`'s `injectManifest`, and
 * each answered class's closure at `self.__TAU_PRECACHE_CLASSES`. The list is generated from the route-class registry:
 * each answered class's document and the interactive tier (T1) its document loads, never a deferred-tier, wasm, kernel
 * or worker asset. Registered by `pwa-registration.ts` in web builds only; the desktop and `tau serve` builds never
 * register it.
 *
 * **The rule.** The worker answers only from what it holds and never re-issues a request: a request the worker makes
 * is not the page's (it has no destination, and a content blocker or a policy keyed on request type may refuse it where
 * the page's own would pass), so a worker fetch on the page's behalf can fail a page no worker would fail.
 *
 * | Request | Answer |
 * | --- | --- |
 * | A navigation a class answers (`service-worker-routing.ts`), the class wholly stored | Its precached document, cache-first (shells) or network-first within 3 s (`/usage`) |
 * | The same, on a reload, while a newer worker installs or waits, or while this worker's build is below the last `minBuildId` a page handed it (FP2) | Network-first within 3 s, the precached document as the fallback |
 * | Any other GET navigation, or a class not wholly stored | The browser's own navigation: the navigation preload response |
 * | A safe-mode navigation (`?safe=1`) | None: the browser handles it (FP5) |
 * | A file the worker holds (precache, or cached on first use) | The cache |
 * | Any other request | None: the browser handles it. An `/assets/*` or `/csharp-language/*` file is then copied from the HTTP cache for offline use |
 *
 * Lifecycle: no `skipWaiting` on install, so an open page keeps the worker and precache it loaded with; a page activates
 * a waiting worker (`skipWaitingMessageType`) once its build-skew verdict is `replaced`, so the next document load gets
 * the new deploy, and a page already on the waiting worker's build activates it at once (`activateIfBuildMessageType`,
 * FP3). Over a pre-fix worker (its caches are unversioned or `precache-v2`) it skips waiting on install, since the
 * pages that worker stalls never run the code that would activate a successor (D16). Install never fails on an entry: it stores what it can fetch and reports the rest to its pages.
 * Activation turns navigation preload on, claims pages no worker controlled yet (a first visit), and deletes the
 * previous version's precache entries and the retired `/usage` worker's caches. Every stored response is replayed whole,
 * so `Cross-Origin-Opener-Policy`, `Cross-Origin-Embedder-Policy`, `Cross-Origin-Resource-Policy` and the CSP come
 * back as the origin served them; no document is ever synthesised.
 */
import { setCacheNameDetails } from 'workbox-core';
import { CacheExpiration } from 'workbox-expiration';
import { PrecacheController } from 'workbox-precaching';
import type { PrecacheEntry } from 'workbox-precaching';
import {
  activatesWorker,
  answerNavigation,
  installMessage,
  isCachedOnFirstUse,
  isSafeModeNavigation,
  isShellInBounds,
  navigationCandidate,
  navigationNetworkTimeout,
  readBuildFloorMessage,
} from '#offline/service-worker-routing.js';
import {
  completeDocuments,
  fillFromHttpCache,
  installPrecache,
  readStoredBuildFloor,
  createBuildFloorWriter,
  readStoredUrls,
  subresourceKey,
} from '#offline/service-worker-store.js';
import {
  assetCacheName,
  cachePrefix,
  precacheNamePart,
  stateCacheName,
  stopCachingMessageType,
} from '#offline/pwa-messages.js';
import { createCachingStop } from '#offline/service-worker-stop.js';
import { isPreFixWorkerCache, isRetiredWorkerCache } from '#offline/pwa-caches.js';
import type { ServiceWorkerMessage } from '#offline/pwa-messages.js';

/** A `FetchEvent`, which the DOM library does not declare. */
type FetchEventLike = LifecycleEvent & {
  readonly request: Request;
  readonly preloadResponse: Promise<Response | undefined>;
  respondWith(response: Promise<Response> | Response): void;
};
/** The worker global, as far as this file uses it (the DOM library has no `ServiceWorkerGlobalScope`). */
type WorkerScope = {
  readonly location: { readonly origin: string };
  readonly navigator: { readonly onLine: boolean };
  readonly registration: {
    readonly installing: unknown;
    readonly waiting: unknown;
    readonly navigationPreload?: { enable(): Promise<void> };
  };
  readonly clients: {
    matchAll(options: { includeUncontrolled: boolean }): Promise<readonly ClientLike[]>;
    claim(): Promise<void>;
  };
  readonly caches: CacheStorage;
  readonly indexedDB?: IDBFactory;
  // oxlint-disable-next-line typescript/no-restricted-types -- The Cookie Store API answers a missing cookie with `null`.
  readonly cookieStore?: { get(name: string): Promise<{ readonly value: string } | null> };
  skipWaiting(): Promise<void>;
  fetch(input: Request | string, init?: RequestInit): Promise<Response>;
  addEventListener(type: 'install' | 'activate', listener: (event: LifecycleEvent) => void): void;
  addEventListener(type: 'fetch', listener: (event: FetchEventLike) => void): void;
  addEventListener(
    type: 'message',
    listener: (event: { readonly data: unknown; readonly ports?: readonly MessagePort[] } & LifecycleEvent) => void,
  ): void;
};
/** The globals the build writes into the worker (`scripts/build-service-worker.ts`'s injection points). */
type InjectedGlobal = {
  // oxlint-disable-next-line @typescript-eslint/naming-convention -- Workbox's injection point, not a normal identifier.
  readonly __WB_MANIFEST: Array<PrecacheEntry | string>;
  /** Each answered class's document and the files its closure holds, by URL. */
  // oxlint-disable-next-line @typescript-eslint/naming-convention -- An injection point, beside Workbox's.
  readonly __TAU_PRECACHE_CLASSES: Readonly<Record<string, readonly string[]>>;
  /** The build id of the deploy this worker belongs to, as its documents publish it (`TAU_BUILD_ID`), or `0`. */
  // oxlint-disable-next-line @typescript-eslint/naming-convention -- An injection point, beside Workbox's.
  readonly __TAU_BUILD_ID: number;
  /**
   * SPIKE (offline-first course review R3), written only by `scripts/spike/build-spike-worker.mts`; main's build never
   * replaces it, so it reads `undefined` there and the worker behaves as on main.
   */
  // oxlint-disable-next-line @typescript-eslint/naming-convention -- An injection point, beside Workbox's.
  readonly __TAU_SPIKE?: SpikeConfig;
};
/** SPIKE: the whole-catalogue install's shape. */
type SpikeConfig = Readonly<{
  /** `whole`: the install event holds every entry. `fallback`: it holds the boot closure; fill batches hold the rest. */
  mode: 'whole' | 'fallback';
  /** Fetches at once; `0` means every entry at once (main's `Promise.all`). */
  concurrency: number;
  /** The list's groups, in list order: each a contiguous run of entries. */
  groups: ReadonlyArray<Readonly<{ name: string; count: number; bytes: number }>>;
}>;
type ClientLike = { postMessage(message: ServiceWorkerMessage): void };
/** An `ExtendableEvent` (install, activate, fetch), which the DOM library does not declare. */
type LifecycleEvent = { waitUntil(promise: Promise<unknown>): void };
/** Workbox's own view of the same event. */
type WorkboxEvent = Parameters<PrecacheController['activate']>[0];
const asWorkboxEvent = (event: LifecycleEvent): WorkboxEvent => event as unknown as WorkboxEvent;

const scope = globalThis as unknown as WorkerScope;

// `tau-precache-v3-<scope>`: the version tells a fixed worker's caches from a pre-fix worker's (FP3).
setCacheNameDetails({ prefix: cachePrefix, precache: precacheNamePart });

/** The precache's bookkeeping: each entry's cache key, and the cleanup of a previous version's entries on activation. */
const precache = new PrecacheController();
// Read as `globalThis.<name>`, which the build replaces textually.
precache.addToCacheList((globalThis as unknown as InjectedGlobal).__WB_MANIFEST);
const precacheName = precache.strategy.cacheName;
const classes = (globalThis as unknown as InjectedGlobal).__TAU_PRECACHE_CLASSES;
const workerBuildId = (globalThis as unknown as InjectedGlobal).__TAU_BUILD_ID;
// SPIKE: read as `globalThis.<name>`, which the spike build replaces textually; `undefined` on main's build.
const spike: SpikeConfig | undefined = (globalThis as unknown as InjectedGlobal).__TAU_SPIKE;
/** SPIKE: progress of the current install or fill, posted to every page. */
type SpikeProgress = {
  phase: 'install' | 'fill';
  startedAt: number;
  total: number;
  settled: number;
  stored: number;
  failed: number;
  /** Milliseconds from the start to the moment each group had no entry left to settle. */
  groupsDone: Record<string, number>;
};
let lastProgressPost = 0;
const postSpikeProgress = async (progress: SpikeProgress, force = false): Promise<void> => {
  const now = Date.now();
  if (!force && now - lastProgressPost < 500) {
    return;
  }
  lastProgressPost = now;
  for (const client of await scope.clients.matchAll({ includeUncontrolled: true })) {
    (client as unknown as { postMessage(message: unknown): void }).postMessage({
      type: 'tau-spike-progress',
      ...progress,
      groupsDone: { ...progress.groupsDone },
      elapsed: now - progress.startedAt,
      at: now,
    });
  }
};
/** SPIKE: the precache items in list order, each with its group. */
const spikeItems = (): Array<{ url: string; cacheKey: string; revisioned: boolean; group: string }> => {
  const groupOf: string[] = [];
  for (const group of spike?.groups ?? []) {
    for (let index = 0; index < group.count; index += 1) {
      groupOf.push(group.name);
    }
  }
  return [...precache.getURLsToCacheKeys()].map(([url, cacheKey], index) => ({
    url,
    cacheKey,
    revisioned: cacheKey !== url,
    group: groupOf[index] ?? 'unknown',
  }));
};
/** SPIKE: run entries through `installPrecache` with progress, group completion times and an optional stop. */
const spikeInstall = async (
  phase: 'install' | 'fill',
  items: ReturnType<typeof spikeItems>,
  cache: Cache,
  shouldStop?: () => boolean,
): Promise<{ report: Awaited<ReturnType<typeof installPrecache>>; progress: SpikeProgress }> => {
  const progress: SpikeProgress = {
    phase,
    startedAt: Date.now(),
    total: items.length,
    settled: 0,
    stored: 0,
    failed: 0,
    groupsDone: {},
  };
  const remaining = new Map<string, number>();
  for (const item of items) {
    remaining.set(item.group, (remaining.get(item.group) ?? 0) + 1);
  }
  void postSpikeProgress(progress, true);
  const report = await installPrecache({
    items,
    stored: precached,
    fetchFile: async (request) => scope.fetch(request),
    cache,
    origin: scope.location.origin,
    concurrency: spike === undefined || spike.concurrency === 0 ? undefined : spike.concurrency,
    shouldStop,
    onSettled: (index, stored) => {
      progress.settled += 1;
      if (stored) {
        progress.stored += 1;
        const key = items[index]?.cacheKey;
        if (key !== undefined) {
          precached.add(key);
        }
      } else {
        progress.failed += 1;
      }
      const group = items[index]?.group ?? 'unknown';
      const left = (remaining.get(group) ?? 1) - 1;
      remaining.set(group, left);
      if (left === 0) {
        progress.groupsDone[group] = Date.now() - progress.startedAt;
        void postSpikeProgress(progress, true);
      } else {
        void postSpikeProgress(progress);
      }
    },
  });
  await postSpikeProgress(progress, true);
  return { report, progress };
};
const assetExpiration = new CacheExpiration(assetCacheName, {
  maxAgeSeconds: 30 * 24 * 60 * 60,
  maxEntries: 2000,
});

const cacheKeyFor = (url: string): string | undefined => {
  try {
    return precache.getCacheKeyForURL(new URL(url, scope.location.origin).href);
  } catch {
    return undefined;
  }
};

/**
 * The index: the key of every response the precache holds and the URL of every file cached on first use. Loaded when
 * the worker starts; every navigation awaits it, and a subresource asked for before it is loaded gets no answer.
 */
let precached = new Set<string>();
let assets = new Set<string>();
/** The documents whose whole class is stored. */
let complete = new Set<string>();
let indexLoaded = false;

/**
 * Set once a cache the index counted on is gone: the page deleted it (safe mode, the watchdog's Reload, the orphan
 * cleanup) or the kill switch did. From then on this worker writes no cache, so a deleted cache stays deleted while the
 * pages it still controls finish loading (FP5).
 */
let storageCleared = false;
/** FP5: a page in safe mode stops this worker's cache writes for the rest of its life. */
const caching = createCachingStop(scope.indexedDB);

/** A cache that exists, opened; never creates one. */
const openExisting = async (cacheName: string): Promise<Cache | undefined> =>
  (await scope.caches.has(cacheName)) ? scope.caches.open(cacheName) : undefined;

/** A stored response, read without creating its cache. */
const matchStored = async (cacheName: string, key: string): Promise<Response | undefined> =>
  scope.caches.match(key, { cacheName });

const loadIndex = async (): Promise<void> => {
  const [precacheCache, assetCache] = await Promise.all([openExisting(precacheName), openExisting(assetCacheName)]);
  [precached, assets] = await Promise.all([
    readStoredUrls(precacheCache === undefined ? [] : [precacheCache]),
    readStoredUrls(assetCache === undefined ? [] : [assetCache]),
  ]);
  complete = completeDocuments(classes, cacheKeyFor, precached);
  indexLoaded = true;
};
/** Settles with the promise's value, or `undefined` when it rejects: never rejects. */
const settle = async <T>(promise: Promise<T>): Promise<T | undefined> => {
  try {
    return await promise;
  } catch {
    return undefined;
  }
};
let indexReady = settle(loadIndex());
const reloadIndex = (): void => {
  indexReady = settle(loadIndex());
};

const postToPages = async (message: ServiceWorkerMessage): Promise<void> => {
  for (const client of await scope.clients.matchAll({ includeUncontrolled: true })) {
    client.postMessage(message);
  }
};

/** Whether this origin holds a pre-fix worker's caches, so this worker replaces one (FP3). */
const replacesPreFixWorker = async (): Promise<boolean> => {
  const names = await scope.caches.keys();
  return names.some((name) => isPreFixWorkerCache(name));
};

/**
 * The last build floor (`minBuildId`) a page handed this worker from its own `/health/build` check (FP2), kept in the
 * state cache so a worker started later knows it without the network. `undefined` while the server reported none. The
 * worker asks no server for it: the page's check is the one request, and the worker never sends one in its stead.
 */
let buildFloor: number | undefined;
/** Whether a page handed this worker a floor since it started: then the stored one is older. */
let floorHandedOn = false;
/** The stored floor, read once per worker start by the first navigation; every later one awaits the same read. */
let floorRead: Promise<undefined | void> | undefined;
const readFloorOnce = async (): Promise<undefined | void> => {
  floorRead ??= settle(
    (async () => {
      const stored = await readStoredBuildFloor(scope.caches, stateCacheName);
      if (!floorHandedOn) {
        buildFloor = stored;
      }
    })(),
  );
  return floorRead;
};

/** Writes the floors in the order pages handed them on; a worker whose caches were deleted under it writes none (FP5). */
const writeBuildFloor = createBuildFloorWriter(
  scope.caches,
  stateCacheName,
  () => !storageCleared && !caching.isStopped(),
);

/** Keep the floor a page handed on: at once in memory, and stored after every earlier one. */
const keepBuildFloor = async (floor: number | undefined): Promise<void> => {
  floorHandedOn = true;
  buildFloor = floor;
  await caching.write(async () => {
    await writeBuildFloor(floor);
  });
};

scope.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      // A pre-fix worker can stall the pages it controls, which then never run the page code that would activate a
      // successor (D16): over one, this worker activates as soon as it is installed. With FP1 a page of another build
      // loses nothing under it online, since every miss is the browser's own request.
      const overPreFix = await replacesPreFixWorker();
      // A new worker writes again, whatever stop an earlier worker of this origin stored (FP5).
      await caching.clear();
      await indexReady;
      const cache = await scope.caches.open(precacheName);
      const report =
        spike === undefined
          ? await installPrecache({
              items: [...precache.getURLsToCacheKeys()].map(([url, cacheKey]) => ({
                url,
                cacheKey,
                revisioned: cacheKey !== url,
              })),
              stored: precached,
              fetchFile: async (request) => scope.fetch(request),
              cache,
              origin: scope.location.origin,
            })
          : // SPIKE: the whole list in order (or, in `fallback`, only the boot closure), with a bound.
            (
              await spikeInstall(
                'install',
                spikeItems().filter((item) => spike.mode === 'whole' || item.group === 'boot'),
                cache,
              )
            ).report;
      for (const key of report.stored) {
        precached.add(key);
      }
      complete = completeDocuments(classes, cacheKeyFor, precached);
      // The install completes either way: a class with a missing file is never served from the cache, and the page
      // shows the outcome (`offline-shell.tsx`).
      const failure =
        report.failed.length === 0
          ? undefined
          : {
              name: report.quotaExceeded ? 'QuotaExceededError' : 'Error',
              message: `${String(report.failed.length)} of ${String(report.failed.length + report.stored.length)} files not stored: ${report.failed[0]?.url ?? ''} ${report.failed[0]?.reason ?? ''}`,
            };
      await postToPages(installMessage(failure));
      if (overPreFix) {
        await scope.skipWaiting();
      }
    })(),
  );
});

scope.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      // Every network answer to a navigation is then the browser's own request (`event.preloadResponse`).
      await scope.registration.navigationPreload?.enable();
      await precache.activate(asWorkboxEvent(event));
      const names = await scope.caches.keys();
      // The retired `/usage` worker's caches and a pre-fix worker's, whose precache Workbox's cleanup cannot see.
      const retired = names.filter((name) => isRetiredWorkerCache(name) || isPreFixWorkerCache(name));
      await Promise.all(retired.map(async (name) => scope.caches.delete(name)));
      reloadIndex();
      await indexReady;
      await scope.clients.claim();
    })(),
  );
});

/** Whether a page sent the safe-mode stop (FP5). */
const isStopCachingMessage = (data: unknown): boolean =>
  typeof data === 'object' && data !== null && 'type' in data && data.type === stopCachingMessageType;

/** SPIKE: a page asks the active worker to fetch the next batch of missing entries (`fallback`), or for its status. */
const spikeMessage = (data: unknown): { type: string; maxFiles?: number; maxMs?: number } | undefined =>
  typeof data === 'object' &&
  data !== null &&
  'type' in data &&
  typeof data.type === 'string' &&
  data.type.startsWith('tau-spike-')
    ? (data as { type: string; maxFiles?: number; maxMs?: number })
    : undefined;
let spikeFilling = false;
const spikeStatus = async (): Promise<Record<string, unknown>> => {
  await indexReady;
  const items = spikeItems();
  const byGroup: Record<string, { total: number; stored: number }> = {};
  for (const item of items) {
    const group = (byGroup[item.group] ??= { total: 0, stored: 0 });
    group.total += 1;
    if (precached.has(item.cacheKey)) {
      group.stored += 1;
    }
  }
  return {
    type: 'tau-spike-status',
    spike: spike ?? null,
    buildId: workerBuildId,
    total: items.length,
    stored: items.filter((item) => precached.has(item.cacheKey)).length,
    byGroup,
    complete: [...complete],
  };
};

scope.addEventListener('message', (event) => {
  const spikeRequest = spikeMessage(event.data);
  if (spikeRequest !== undefined) {
    event.waitUntil(
      (async () => {
        if (spikeRequest.type === 'tau-spike-fill' && !spikeFilling && !caching.isStopped() && !storageCleared) {
          spikeFilling = true;
          try {
            await indexReady;
            const missing = spikeItems()
              .filter((item) => !precached.has(item.cacheKey))
              .slice(0, spikeRequest.maxFiles ?? 200);
            const deadline = Date.now() + (spikeRequest.maxMs ?? 60_000);
            const cache = await scope.caches.open(precacheName);
            let result: Awaited<ReturnType<typeof spikeInstall>> | undefined;
            await caching.write(async () => {
              result = await spikeInstall('fill', missing, cache, () => Date.now() > deadline);
            });
            if (result === undefined) {
              event.ports?.[0]?.postMessage({ type: 'tau-spike-fill', stopped: true });
              return;
            }
            const { report, progress } = result;
            complete = completeDocuments(classes, cacheKeyFor, precached);
            event.ports?.[0]?.postMessage({
              type: 'tau-spike-fill',
              asked: missing.length,
              stored: report.stored.length,
              failed: report.failed.length,
              firstFailure: report.failed[0],
              ms: Date.now() - progress.startedAt,
              after: await spikeStatus(),
            });
          } finally {
            spikeFilling = false;
          }
          return;
        }
        event.ports?.[0]?.postMessage({ ...(await spikeStatus()), busy: spikeFilling });
      })(),
    );
    return;
  }
  if (isStopCachingMessage(event.data)) {
    event.waitUntil(
      (async () => {
        await caching.stop();
        // Answered once no write of this worker can follow, so the page's sweep is the last word (FP5).
        event.ports?.[0]?.postMessage({ type: stopCachingMessageType });
      })(),
    );
    return;
  }
  if (activatesWorker(event.data, workerBuildId)) {
    // async-iife: bootstrap -- a message listener cannot await; activation proceeds on its own.
    void scope.skipWaiting();
    return;
  }
  const floor = readBuildFloorMessage(event.data);
  if (floor !== undefined) {
    event.waitUntil(settle(keepBuildFloor(floor.minBuildId)));
  }
});

/** Adds `Server-Timing: sw;desc=cache` to a document the precache answered, so field data can tell the two paths apart. */
const markServedFromCache = (response: Response): Response => {
  const headers = new Headers(response.headers);
  headers.append('Server-Timing', 'sw;desc=cache');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
};

/** The precached document for a class, under its revisioned key. */
const readPrecachedDocument = async (document: string): Promise<Response | undefined> => {
  const key = cacheKeyFor(document);
  const response = key === undefined ? undefined : await matchStored(precacheName, key);
  return response === undefined ? undefined : markServedFromCache(response);
};

/**
 * The browser's own answer to a navigation: the navigation preload response. Only a browser that sent none (preload
 * unsupported) has the request passed to `fetch`.
 */
const readNavigation = async (event: FetchEventLike): Promise<Response> =>
  (await event.preloadResponse) ?? scope.fetch(event.request);

/**
 * Network-first against a precached document: the browser's own response when it arrives within the bound, else the
 * precached document; a failed network answer falls back to it at once.
 */
const networkFirst = async (event: FetchEventLike, document: string): Promise<Response> => {
  const network = settle(readNavigation(event));
  const timedOut = new Promise<undefined>((resolve) => {
    setTimeout(resolve, navigationNetworkTimeout);
  });
  const first = await Promise.race([network, timedOut]);
  if (first !== undefined) {
    return first;
  }
  // Late or failed: the precached document; with none, the network's answer or its failure.
  return (await readPrecachedDocument(document)) ?? (await network) ?? readNavigation(event);
};

/**
 * Ask the shell's own URL again in the background after the precache answered it: the CDN's response to it expires the
 * skew protection cookie (`static-shell.ts`, `marketing.ts`), which a worker's response cannot, so the page's later
 * `.data` and file requests are not pinned to a deploy older than this shell. Offline or refused it fails quietly: it
 * answers no request.
 */
const refreshSkewCookie = async (url: string): Promise<void> => {
  try {
    await scope.fetch(url, { method: 'HEAD', cache: 'no-store', redirect: 'manual', credentials: 'same-origin' });
  } catch {
    // Offline or refused: the cookie is only a pin, and the next online open refreshes it.
  }
};

const readTauEntry = async (): Promise<string | undefined> => {
  try {
    const cookie = await scope.cookieStore?.get('tau-entry');
    return cookie?.value;
  } catch {
    return undefined;
  }
};

const answerNavigationEvent = async (event: FetchEventLike): Promise<Response> => {
  const { request } = event;
  await indexReady;
  const candidate = navigationCandidate(request, scope.location.origin, (document) => complete.has(document));
  if (candidate === undefined) {
    return readNavigation(event);
  }
  await readFloorOnce();
  const answer = answerNavigation({
    candidate,
    request,
    tauEntry: candidate.workerClass.routeClass.id === 'home' ? await readTauEntry() : undefined,
    updatePending: scope.registration.installing !== null || scope.registration.waiting !== null,
    shellInBounds: isShellInBounds({ buildId: workerBuildId, floor: buildFloor }),
  });
  if (answer.kind === 'network') {
    return readNavigation(event);
  }
  if (answer.kind === 'network-first') {
    return networkFirst(event, answer.document);
  }
  const cached = await readPrecachedDocument(answer.document);
  if (cached === undefined) {
    return readNavigation(event);
  }
  // The browser sent its own navigation alongside; letting it settle keeps it from being reported as cancelled.
  event.waitUntil(settle(event.preloadResponse));
  event.waitUntil(refreshSkewCookie(request.url));
  return cached;
};

/** A response the index says the worker holds. */
const answerFromCache = async (event: FetchEventLike, cacheName: string, key: string): Promise<Response> => {
  const response = await matchStored(cacheName, key);
  if (response !== undefined) {
    return response;
  }
  // Only when storage was cleared under the worker: the index is wrong. It is read again, and this one request goes to
  // the network as the browser would have sent it.
  storageCleared = true;
  reloadIndex();
  return scope.fetch(event.request);
};

/** Where the worker holds a subresource, by the index. */
const locateStored = (url: string): ReturnType<typeof subresourceKey> =>
  subresourceKey({ url, cacheKeyFor, precached, assets, precacheName, assetCacheName });

/**
 * Offline, before the index is loaded: wait for it, then answer from the cache, or with a network error for a file the
 * worker does not hold (the network the browser would ask is offline).
 */
const answerOfflineAfterIndex = async (event: FetchEventLike): Promise<Response> => {
  await indexReady;
  const location = locateStored(event.request.url);
  if (location === undefined) {
    return Response.error();
  }
  return (await matchStored(location.cacheName, location.key)) ?? Response.error();
};

/** URLs a copy is already waiting on, so repeated misses start one copy each. */
const filling = new Set<string>();

/** Copy one file from the HTTP cache into the asset cache; run only through {@link caching}. */
const fillForOffline = async (url: string): Promise<void> => {
  if (!storageCleared && assets.size > 0 && !(await scope.caches.has(assetCacheName))) {
    storageCleared = true;
  }
  if (storageCleared) {
    return;
  }
  const cache = await scope.caches.open(assetCacheName);
  await fillFromHttpCache({
    url,
    fetchFile: async (input, init) => scope.fetch(input, init),
    cache,
    wait: async (milliseconds) =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, milliseconds);
      }),
    onStored: async (storedUrl) => {
      assets.add(storedUrl);
      await assetExpiration.updateTimestamp(storedUrl);
      await assetExpiration.expireEntries();
      assets = await readStoredUrls([cache]);
    },
    onQuotaExceeded: async () => {
      await scope.caches.delete(assetCacheName);
      reloadIndex();
    },
  });
};

/** After the page's own request for a file, copy it from the HTTP cache into the asset cache, for offline use. */
const keepForOffline = (event: FetchEventLike, url: string): void => {
  filling.add(url);
  const copy = async (): Promise<void> => {
    try {
      await caching.write(async () => fillForOffline(url));
    } catch {
      // The copy is only for offline use: the next miss tries again.
    } finally {
      filling.delete(url);
    }
  };
  event.waitUntil(copy());
};

scope.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') {
    return;
  }
  if (request.mode === 'navigate') {
    if (isSafeModeNavigation(request.url)) {
      // Safe mode is the way out of a page the worker cannot boot: never the worker's answer (FP5).
      return;
    }
    event.respondWith(answerNavigationEvent(event));
    return;
  }
  // Decided now, from the index: before it is loaded the worker answers nothing online, so the request stays the
  // browser's own. Offline the network cannot answer it anyway, so a worker restarted by this very request waits for
  // its index and answers from the cache, or with a network error for a file it does not hold.
  if (!indexLoaded) {
    if (!scope.navigator.onLine) {
      event.respondWith(answerOfflineAfterIndex(event));
    }
    return;
  }
  const location = locateStored(request.url);
  if (location !== undefined) {
    event.respondWith(answerFromCache(event, location.cacheName, location.key));
    return;
  }
  // A miss: no answer, so the request stays the browser's own.
  if (isCachedOnFirstUse(request, scope.location.origin) && !filling.has(request.url) && !caching.isStopped()) {
    keepForOffline(event, request.url);
  }
});
