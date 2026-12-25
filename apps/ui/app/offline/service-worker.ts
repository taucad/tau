/**
 * The web app's one service worker (progressive loading PL7, Brain `research/progressive-loading-architecture.md`,
 * "Progressive web app and the single service worker"; ruling OD3; FP1 of Brain
 * `research/pl7-service-worker-staging-defects-blueprint.md`).
 *
 * Built by `scripts/build-service-worker.ts` into `build/client/service-worker.js`: bundled with Google Workbox's
 * precache bookkeeping, its list injected at `self.__WB_MANIFEST` by `workbox-build`'s `injectManifest`, each answered
 * class's closure at `self.__TAU_PRECACHE_CLASSES`, and each catalogue entry's group and size at
 * `self.__TAU_CATALOGUE`. The list is the whole catalogue (offline PWA blueprint revision 6, OW3): every file of the
 * client output less maps, `.data`, metadata, the worker scripts, twins and packs (kernel wasm, the C# bundle). Its boot
 * tier (each answered class's document and the interactive tier (T1) its document loads, `workerHeldRoots` and the file
 * service's two workers, `bootWorkers`) is installed; the rest is filled after activation, one bounded batch per page
 * request (`createFill`), held while any page's project open runs, and an update to a device that holds a whole version
 * stores its diff in its install event, after the boot tier (I4). Every write goes through one handle per batch and
 * the `caching.write` gate (H4). Registered by `pwa-registration.ts` in web builds only; the desktop and `tau serve`
 * builds never register it.
 *
 * **The rule.** The worker answers only from what it holds and never re-issues a request: a request the worker makes
 * is not the page's (it has no destination, and a content blocker or a policy keyed on request type may refuse it where
 * the page's own would pass), so a worker fetch on the page's behalf can fail a page no worker would fail.
 *
 * | Request | Answer |
 * | --- | --- |
 * | A navigation a class answers (`service-worker-routing.ts`), the class wholly stored | Its precached document, cache-first (shells) |
 * | The same, on a reload, while a newer worker installs or waits, or while this worker's build is below the last `minBuildId` a page handed it (FP2) | Network-first within 3 s, the precached document as the fallback |
 * | A loader-less app page's navigation (`/usage`, `/projects`, the project preview's sentinel shell, …), its document wholly stored | The browser's own navigation; the precached document only when it fails with a network error (`offline-only`) |
 * | Any other GET navigation (marketing at `/` included), or one whose class is not wholly stored (the next class that claims it answers) | The browser's own navigation; Tau's offline notice only when it fails with a network error (`offline-only`) |
 * | The same, while the notice is not wholly stored | The browser's own navigation: the navigation preload response |
 * | A safe-mode navigation (`?safe=1`) | None: the browser handles it (FP5), so, once the notice is wholly held, it is the one offline navigation that shows the browser's error page |
 * | Online, a same-origin `.wasm` asked for past every cache (`reload` or `no-store`: the wasm loader's retry, OW11) | None: the browser handles it. A copy the precache or the pack store holds is checked against the request's integrity and replaced if it fails (`service-worker-repair.ts`); a listed pack file not stored is still copied on first use |
 * | A file the worker holds (the precache, the file service's workers included, or cached on first use) | The cache |
 * | With `kernelPacksOnWeb`: a URL the worker's pack list (`self.__TAU_PACK_FILES`, KA5a), a kernel asset index copy or a first-use entry lists, its blob stored (KA5) | The pack store, by digest (`kernel-pack-route.ts`) |
 * | The same, its blob not stored | None: the browser handles it, and the file is then copied from the HTTP cache into the pack store, verified; when the HTTP cache kept none, a want, which the fill fetches (KA5a) |
 * | Any other request | None: the browser handles it. An `/assets/*` or `/csharp-language/*` file is then copied from the HTTP cache for offline use |
 *
 * Lifecycle: no `skipWaiting` on install, so an open page keeps the worker and precache it loaded with; a page activates
 * a waiting worker (`skipWaitingMessageType`) once its build-skew verdict is `replaced`, so the next document load gets
 * the new deploy, and a page already on the waiting worker's build activates it at once (`activateIfBuildMessageType`,
 * FP3). Over a pre-fix worker (its caches are unversioned or `precache-v2`) it skips waiting on install, since the
 * pages that worker stalls never run the code that would activate a successor (D16). Install never fails on an entry: it stores what it can fetch and reports the rest to its pages.
 * Activation turns navigation preload on, claims pages no worker controlled yet (a first visit), and deletes the
 * retired `/usage` worker's caches and the precache entries that neither this version's list nor the previous activated
 * version's names (offline PWA blueprint revision 6, OW2; H2): each worker stores its list in the version records
 * (`versionStateCacheName`) when it installs, and activation reads the `active` pointer the last activation wrote, so an
 * open page of the version it replaces keeps its lazy chunks offline. With build id `0`, no pointer or no list for it,
 * nothing is deleted. Every stored response is replayed whole, so `Cross-Origin-Opener-Policy`,
 * `Cross-Origin-Embedder-Policy`, `Cross-Origin-Resource-Policy` and the CSP come back as the origin served them; no
 * document is ever synthesised.
 */
import { randomUuid } from '@taucad/ids';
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
  isVersionStateQuery,
  navigationCandidate,
  heldNotice,
  navigationNetworkTimeout,
  readBuildFloorMessage,
  wasmStepAside,
} from '#offline/service-worker-routing.js';
import {
  activateVersion,
  completeDocuments,
  createFill,
  createFillRecordUpdates,
  createFillTracker,
  createGatedWriter,
  fetchCatalogueFile,
  fillFromHttpCache,
  fillOrder,
  fillRecordSkips,
  fitHeadroom,
  installPrecache,
  pruneInstallRecords,
  readHolds,
  readStoredBuildFloor,
  createBuildFloorWriter,
  readStoredUrls,
  readVersionList,
  readVersionState,
  revisionOfCacheKey,
  runBatch,
  runsDiffBatch,
  storeVersionList,
  subresourceKey,
  versionRecordKeys,
  whenActivated,
} from '#offline/service-worker-store.js';
import { readListedWants, wantsOfAge } from '#offline/service-worker-wants.js';
import {
  readBootTierStored,
  readFillRecord,
  readVersionPointers,
  readVersionSettled,
  readVersionWhole,
} from '#offline/version-records.js';
import type { FillRecord } from '#offline/version-records.js';
import { writeOfflineReport } from '#offline/offline-report.js';
import type { OfflineReportEvent, OfflineReportProps } from '#offline/offline-report.js';
import type {
  CatalogueGroup,
  FillClock,
  FillEntry,
  FillOutcome,
  GatedWrite,
  LifecycleWorker,
} from '#offline/service-worker-store.js';
import {
  assetCacheName,
  cachePrefix,
  fillHoldLease,
  fillHoldMessageType,
  fillMessageType,
  fillWantedMessageType,
  kernelPacksOnWeb,
  precacheNamePart,
  stateCacheName,
  stopCachingMessageType,
  versionStateCacheName,
} from '#offline/pwa-messages.js';
import { saveDataBlocksFill } from '#offline/offline-request.js';
import { createStoreCheck } from '#offline/service-worker-rebuild.js';
import { createCachingStop } from '#offline/service-worker-stop.js';
import { createRepair, parseRepairRecord, repairRecordPath } from '#offline/service-worker-repair.js';
import {
  collectKernelPacks,
  createFillWants,
  firstUseRouteFor,
  keepKernelBlobOnFirstUse,
  kernelRouteFor,
  loadKernelRoutes,
  noKernelRoutes,
  readKernelBlob,
  touchFirstUse,
} from '#offline/kernel-pack-route.js';
import type {
  FirstUseOutcome,
  KernelHttpCacheRead,
  KernelPackFileTuple,
  KernelRoute,
  KernelRoutes,
} from '#offline/kernel-pack-route.js';
import { kernelPackChannelName } from '#offline/kernel-pack-store.js';
import type { KernelPackEvent, KernelPackIndex } from '#offline/kernel-pack-store.js';
import { isPreFixWorkerCache, isRetiredWorkerCache } from '#offline/pwa-caches.js';
import type { FillAnswer, FillWantedMessage, ServiceWorkerMessage } from '#offline/pwa-messages.js';

/** A `FetchEvent`, which the DOM library does not declare. */
type FetchEventLike = LifecycleEvent & {
  readonly request: Request;
  readonly preloadResponse: Promise<Response | undefined>;
  respondWith(response: Promise<Response> | Response): void;
};
/** The worker global, as far as this file uses it (the DOM library has no `ServiceWorkerGlobalScope`). */
type WorkerScope = {
  readonly location: { readonly origin: string; readonly href: string };
  readonly navigator: {
    readonly onLine: boolean;
    readonly locks: LockManager;
    readonly storage?: { estimate(): Promise<{ usage?: number; quota?: number }> };
  };
  /** This worker (`ServiceWorkerGlobalScope.serviceWorker`): its lifecycle state gates every write (H4). */
  readonly serviceWorker?: LifecycleWorker;
  readonly crossOriginIsolated: boolean;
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
  /** The catalogue in fill order: each entry's URL, group and size in bytes on the device (OW3). */
  // oxlint-disable-next-line @typescript-eslint/naming-convention -- An injection point, beside Workbox's.
  readonly __TAU_CATALOGUE: ReadonlyArray<readonly [url: string, group: CatalogueGroup, bytes: number]>;
  /** The pack list (KA5a): each asset receipt entry `isPackUrl` names, with its integrity, size and content type. */
  // oxlint-disable-next-line @typescript-eslint/naming-convention -- An injection point, beside Workbox's.
  readonly __TAU_PACK_FILES: readonly KernelPackFileTuple[];
};
/** A window client: the worker posts it its messages (`ServiceWorkerMessage`, `FillAnswer`, the report message). */
type ClientLike = { postMessage(message: unknown): void };
/** An `ExtendableEvent` (install, activate, fetch), which the DOM library does not declare. */
type LifecycleEvent = { waitUntil(promise: Promise<unknown>): void };

const scope = globalThis as unknown as WorkerScope;

// `tau-precache-v3-<scope>`: the version tells a fixed worker's caches from a pre-fix worker's (FP3).
setCacheNameDetails({ prefix: cachePrefix, precache: precacheNamePart });

/** The precache's bookkeeping: each entry's cache key. Activation's cleanup is Tau's own (`activateVersion`). */
const precache = new PrecacheController();
// Read as `globalThis.<name>`, which the build replaces textually.
precache.addToCacheList((globalThis as unknown as InjectedGlobal).__WB_MANIFEST);
const precacheName = precache.strategy.cacheName;
const classes = (globalThis as unknown as InjectedGlobal).__TAU_PRECACHE_CLASSES;
const workerBuildId = (globalThis as unknown as InjectedGlobal).__TAU_BUILD_ID;
const catalogueMeta = (globalThis as unknown as InjectedGlobal).__TAU_CATALOGUE;
/** The pack list (KA5a): the kernel route and first use know every pack file with no page, pin or index copy. */
const packFiles = (globalThis as unknown as InjectedGlobal).__TAU_PACK_FILES;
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
 * The catalogue as the worker fills it (offline PWA blueprint revision 6, OW3): each entry's URL, cache key, group, size
 * and, for a non-hashed entry, its revision. The install holds the boot tier; the diff batch and the fill the rest.
 */
const catalogue: readonly FillEntry[] = catalogueMeta.flatMap(([url, group, bytes]) => {
  const cacheKey = cacheKeyFor(url);
  if (cacheKey === undefined) {
    return [];
  }
  const revision = cacheKey === new URL(url, scope.location.origin).href ? undefined : revisionOfCacheKey(cacheKey);
  return [{ url, cacheKey, group, bytes, ...(revision === undefined ? {} : { revision }) }];
});
/** Every catalogue entry's URL, cache key and size, for the version-state answer (R7; OW4's bytes). */
const catalogueKeys: ReadonlyArray<readonly [string, string, number]> = catalogue.map((entry) => [
  entry.url,
  entry.cacheKey,
  entry.bytes,
]);

/** The fill's clock: wall time, and a timer, so a hold's lease (epoch milliseconds) and the bounds share one clock. */
const fillClock: FillClock = {
  now: () => Date.now(),
  setTimer: (milliseconds, run) => {
    const timer = setTimeout(run, milliseconds);
    return () => {
      clearTimeout(timer);
    };
  },
};

/** Whether this worker is in the state its writes need: installing for its install event's, activated for the rest. */
const isInState = (state: 'installing' | 'activated'): boolean =>
  scope.serviceWorker === undefined || scope.serviceWorker.state === state;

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
/** Aborted by safe mode's stop (FP5): ends this worker's running batch, the diff batch's or the fill's, at once. */
const batchStop = new AbortController();

/** A cache that exists, opened; never creates one. */
const openExisting = async (cacheName: string): Promise<Cache | undefined> =>
  (await scope.caches.has(cacheName)) ? scope.caches.open(cacheName) : undefined;

/** A stored response, read without creating its cache. */
const matchStored = async (cacheName: string, key: string): Promise<Response | undefined> =>
  scope.caches.match(key, { cacheName });

/** The kernel pack store's routes (KA5): every URL its index copies and first-use entries list, and its blobs. */
let kernelRoutes: KernelRoutes = noKernelRoutes;
/** Index copies parsed so far, by build: a copy never changes. */
const kernelIndexMemo = new Map<string, KernelPackIndex>();
const loadKernelPackRoutes = async (): Promise<void> => {
  if (!kernelPacksOnWeb) {
    return;
  }
  try {
    kernelRoutes = await loadKernelRoutes({
      caches: scope.caches,
      origin: scope.location.origin,
      memo: kernelIndexMemo,
      packFiles,
    });
  } catch {
    kernelRoutes = noKernelRoutes;
  }
};

const loadIndex = async (): Promise<void> => {
  await loadKernelPackRoutes();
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

if (kernelPacksOnWeb && typeof BroadcastChannel !== 'undefined') {
  // An install that settled ready stored blobs and an index copy the routes do not list yet.
  new BroadcastChannel(kernelPackChannelName).addEventListener('message', (message: MessageEvent<KernelPackEvent>) => {
    if (message.data.type === 'settled' && message.data.outcome.status === 'ready') {
      // async-iife: bootstrap -- a channel listener cannot await; the next request reads the new routes.
      void loadKernelPackRoutes();
    }
  });
}

const postToPages = async (message: ServiceWorkerMessage | FillAnswer | FillWantedMessage): Promise<void> => {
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

/** Live holds on the fill (H1): each page's lease end, by hold id, in epoch milliseconds. */
const holds = new Map<string, number>();
const isHeld = (): boolean => {
  const now = fillClock.now();
  return [...holds.values()].some((until) => until > now);
};
const heldUntil = (): number | undefined => {
  const now = fillClock.now();
  const live = [...holds.values()].filter((until) => until > now);
  return live.length === 0 ? undefined : Math.max(...live);
};
/** Read the holds the version records keep, which pages sent to the active worker (an installing worker sees them too). */
const refreshHolds = async (): Promise<void> => {
  const state = await openExisting(versionStateCacheName);
  if (state === undefined) {
    return;
  }
  for (const hold of await readHolds(state, scope.location.origin, fillClock.now())) {
    holds.set(hold.nonce, Math.max(holds.get(hold.nonce) ?? 0, hold.until));
  }
};

/** A gated writer over one cache handle, in the state its writes need; its first refusal stops this worker's writes. */
const gatedWriter = (cacheName: string, cache: Cache, state: 'installing' | 'activated'): GatedWrite =>
  createGatedWriter({
    cacheName,
    cache,
    caches: scope.caches,
    mayWrite: () => !storageCleared && !caching.isStopped() && isInState(state),
    gate: async (write) => caching.write(write),
    onStopped: () => {
      storageCleared = true;
    },
  });

/** Every entry of the catalogue stored or superseded. */
const isCatalogueStored = (superseded: ReadonlySet<string>): boolean =>
  catalogue.every((entry) => precached.has(entry.cacheKey) || superseded.has(entry.url));

/**
 * Write this version's whole record through a gated writer, and tell the pages. `unserved` lists the superseded entries
 * the next worker start fetches once more (OW8, item 4).
 *
 * @returns Whether the record was written (OW8, item 6: a refused write is tried again at the next request).
 */
const recordWhole = async (
  write: GatedWrite,
  superseded: readonly string[],
  unserved: readonly string[],
): Promise<boolean> => {
  const written = await settle(
    write(versionRecordKeys.whole(scope.location.origin, workerBuildId), Response.json({ superseded, unserved })),
  );
  if (written !== 'stored') {
    return false;
  }
  await settle(postToPages({ type: fillMessageType, result: 'whole', buildId: workerBuildId }));
  return true;
};

/** The storage estimate, or `undefined` where the browser gives none or refuses. */
const estimateStorage = async (): Promise<Readonly<{ usage?: number; quota?: number }> | undefined> =>
  settle(scope.navigator.storage?.estimate() ?? Promise.resolve(undefined));

/**
 * Set when this worker start ran its own install event (OW8, item 1): that install created the caches, so the start
 * makes no rebuild check.
 */
let installRanThisStart = false;

scope.addEventListener('install', (event) => {
  installRanThisStart = true;
  event.waitUntil(
    (async () => {
      // A pre-fix worker can stall the pages it controls, which then never run the page code that would activate a
      // successor (D16): over one, this worker activates as soon as it is installed. With FP1 a page of another build
      // loses nothing under it online, since every miss is the browser's own request.
      const overPreFix = await replacesPreFixWorker();
      // A new worker writes again, whatever stop an earlier worker of this origin stored (FP5).
      await caching.clear();
      await indexReady;
      // A page in safe mode stopped this worker during those waits (FP5): its sweep may have run already, so this
      // install opens no cache, which would create one again.
      if (caching.isStopped() || batchStop.signal.aborted) {
        return;
      }
      const { origin } = scope.location;
      // The version records and the precache are each opened once, here, together, and written only through these
      // handles (H4).
      const [versions, cache] = await Promise.all([
        scope.caches.open(versionStateCacheName),
        scope.caches.open(precacheName),
      ]);
      const writeRecord = gatedWriter(versionStateCacheName, versions, 'installing');
      // H3: "install started", with this install's nonce, before any fetch.
      const nonce = randomUuid();
      await settle(
        writeRecord(
          versionRecordKeys.installStarted(origin),
          Response.json({ nonce, buildId: workerBuildId, time: Date.now() }),
        ),
      );
      // A "boot tier stored" record of this build already written: an earlier install of this build was cut, so this
      // retry runs no diff batch (Two phases).
      const retry = (await settle(readBootTierStored(versions, origin, workerBuildId))) !== undefined;
      // This version's list, for the activation after this one to keep as the previous version's (H2). Never fails the
      // install: without it that activation deletes nothing.
      await settle(
        storeVersionList({
          state: {
            put: async (key: RequestInfo | URL, response: Response) => {
              await writeRecord(String(key instanceof Request ? key.url : key), response);
            },
          },
          origin,
          buildId: workerBuildId,
          cacheKeys: precache.getURLsToCacheKeys().values(),
        }),
      );
      const write = gatedWriter(precacheName, cache, 'installing');
      const report = await installPrecache({
        items: catalogue
          .filter((entry) => entry.group === 'boot')
          .map((entry) => ({ url: entry.url, cacheKey: entry.cacheKey, revisioned: entry.revision !== undefined })),
        stored: precached,
        fetchFile: async (request) => scope.fetch(request),
        cache,
        origin,
        write,
      });
      for (const key of report.stored) {
        precached.add(key);
      }
      complete = completeDocuments(classes, cacheKeyFor, precached);
      // H3: the boot tier is stored, whatever follows; the page's fleet rule never counts this install as failed.
      const bootTierStored = { nonce, buildId: workerBuildId };
      if (
        (await settle(
          writeRecord(versionRecordKeys.bootTierStored(origin, workerBuildId), Response.json({ nonce })),
        )) === 'stored'
      ) {
        await postToPages({ ...installMessage(), bootTierStored });
      }
      // I4: an update to a device that holds a whole or settled version (OW7) stores its diff here, after the boot tier,
      // unless this is a retry of a cut install of this build or `Save-Data` is on without the person's request.
      const pointers = await settle(readVersionPointers(versions, origin));
      const active = pointers?.active;
      const activeHeld =
        active !== undefined &&
        active !== workerBuildId &&
        ((await settle(readVersionWhole(versions, origin, active))) !== undefined ||
          (await settle(readVersionSettled(versions, origin, active))) !== undefined);
      if (
        await runsDiffBatch({
          retry,
          activeHeld,
          saveDataBlocks: async () => saveDataBlocksFill(scope.navigator, scope.indexedDB),
        })
      ) {
        const tracker = createFillTracker();
        await settle(refreshHolds());
        const refresh = setInterval(() => {
          // async-iife: bootstrap -- a timer cannot await; the next tick reads the holds again.
          void settle(refreshHolds());
        }, 1000);
        try {
          // The diff batch keeps the headroom free for projects too (OW8, item 2; SQ2): it is cut to what fits.
          const diff = await runBatch({
            entries: fitHeadroom(
              fillOrder(catalogue).filter((entry) => !precached.has(entry.cacheKey)),
              await estimateStorage(),
            ),
            clock: fillClock,
            isHeld,
            stop: batchStop.signal,
            fetchEntry: async (entry, signal) =>
              fetchCatalogueFile(async (request) => scope.fetch(request), { origin, entry }, signal),
            write,
          });
          tracker.record(diff.outcomes);
          for (const outcome of diff.outcomes) {
            if (outcome.kind === 'stored') {
              precached.add(outcome.entry.cacheKey);
            }
          }
          if (isCatalogueStored(tracker.superseded())) {
            const superseded = [...tracker.superseded()];
            await recordWhole(
              writeRecord,
              superseded,
              superseded.filter((url) => tracker.unserved().has(url)),
            );
          }
        } finally {
          clearInterval(refresh);
        }
      }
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
      // Tau's cleanup in place of Workbox's, which deleted every entry this list does not name: the previous activated
      // version's files stay for its open pages (H2). A failure deletes nothing more.
      await settle(
        caching.write(async () => {
          const cleanup = await activateVersion({
            state: await scope.caches.open(versionStateCacheName),
            precache: await openExisting(precacheName),
            origin: scope.location.origin,
            buildId: workerBuildId,
            cacheKeys: [...precache.getURLsToCacheKeys().values()],
          });
          if (cleanup.status === 'kept') {
            console.warn(`Service worker kept every precache entry on activation: ${cleanup.reason}`);
          }
          // H3: the install records of builds that never activated go with their lists, except the install under way.
          const versions = await openExisting(versionStateCacheName);
          if (versions !== undefined) {
            await pruneInstallRecords({
              state: versions,
              origin: scope.location.origin,
              activated: [workerBuildId, ...(cleanup.previous === undefined ? [] : [cleanup.previous])],
              now: Date.now(),
            });
          }
        }),
      );
      const names = await scope.caches.keys();
      // The retired `/usage` worker's caches and a pre-fix worker's, whose precache Workbox's cleanup cannot see.
      const retired = names.filter((name) => isRetiredWorkerCache(name) || isPreFixWorkerCache(name));
      await Promise.all(retired.map(async (name) => scope.caches.delete(name)));
      reloadIndex();
      await indexReady;
      await scope.clients.claim();
      if (kernelPacksOnWeb) {
        // Never queued behind an install: skipped and recorded while one holds the store lock (KA5).
        await settle(
          caching.write(async () => {
            await collectKernelPacks({
              caches: scope.caches,
              locks: scope.navigator.locks,
              origin: scope.location.origin,
              threads: scope.crossOriginIsolated,
            });
          }),
        );
        await loadKernelPackRoutes();
      }
    })(),
  );
});

/** Set by a quota error: the fill stops for the life of this worker (Headroom and quota). */
let fillStoppedForQuota = false;

/**
 * Write a report record (Observability; OW9's helper): through a gated write on the version records' handle, with the
 * window clients told. Lost when storage is stopped, full or gone. Never rejects.
 */
const reportOffline = async (event: OfflineReportEvent, props: OfflineReportProps): Promise<void> => {
  const versions = await settle(openExisting(versionStateCacheName));
  if (versions === undefined) {
    return;
  }
  await writeOfflineReport(
    {
      origin: scope.location.origin,
      write: gatedWriter(versionStateCacheName, versions, 'activated'),
      records: versions,
      clients: {
        matchAll: async (options) => scope.clients.matchAll(options),
      },
    },
    { event, props },
  );
};

/**
 * The store's collection after a first-use or want store took the first-use total over the budget (KA5a), so the budget
 * is applied before the next activation. Run inside the caching gate its store holds.
 */
const collectAfterFirstUse = async (): Promise<void> => {
  await collectKernelPacks({
    caches: scope.caches,
    locks: scope.navigator.locks,
    origin: scope.location.origin,
    threads: scope.crossOriginIsolated,
  });
  await loadKernelPackRoutes();
};

/** This build's fill record, or the empty one when the version records are gone (OW8, Skips that last). */
const readOwnFillRecord = async (): Promise<FillRecord> => {
  const versions = await openExisting(versionStateCacheName);
  return versions === undefined
    ? { slow: [], bodyFailures: [] }
    : readFillRecord(versions, scope.location.origin, workerBuildId);
};
/**
 * Every write of this build's fill record, the fill's and the top-up's, in one queue: each reads the record again and
 * changes only its own fields, so neither writes back a stale copy over the other's (OW8, review round 3).
 */
const updateFillRecord = createFillRecordUpdates({
  read: readOwnFillRecord,
  write: async (record) => {
    const versions = await openExisting(versionStateCacheName);
    if (versions === undefined) {
      return 'stopped';
    }
    // Not through a writer that stops this worker on its first refusal: a refused fill record is not a deleted cache.
    const written = { done: false };
    await caching.write(async () => {
      if (storageCleared || !isInState('activated') || !(await scope.caches.has(versionStateCacheName))) {
        return;
      }
      await versions.put(versionRecordKeys.fill(scope.location.origin, workerBuildId), Response.json(record));
      written.done = true;
    });
    return written.done ? 'stored' : 'stopped';
  },
});
/** What this worker start remembers of the catalogue's failures (Retry). */
const fillTracker = createFillTracker();
/** The catalogue in the order the fill takes it: the version-state answer's headroom check reads its next entry. */
const fillCatalogueOrder = fillOrder(catalogue);
/**
 * The witness (OW7, Failure classes): a `HEAD` of this worker's own script past every cache. Any HTTP answer proves the
 * link up, so a fetch that the network rejected while it answers was refused to the worker alone (a content blocker, a
 * proxy rule). The batch aborts it after `witnessTimeout` (5 s) or at its abort bound.
 */
const witness = async (signal: AbortSignal): Promise<boolean> => {
  try {
    await scope.fetch(scope.location.href, { method: 'HEAD', cache: 'no-store', credentials: 'omit', signal });
    return true;
  } catch {
    return false;
  }
};

/** Whether every answered class's closure is stored: a settled record's `shells`. */
const shellsStored = (): boolean =>
  completeDocuments(classes, cacheKeyFor, precached).size === Object.keys(classes).length;

/** The fill (offline PWA blueprint revision 6, OW3): one batch per page request, in the active worker only. */
// KA5a: the pack files a page loaded that the HTTP cache did not keep, fetched at the head of a batch. The
// version-state answer reads them too, so it judges the batch the fill would run (review D1).
const fillWants = kernelPacksOnWeb
  ? createFillWants({
      caches: scope.caches,
      locks: scope.navigator.locks,
      origin: scope.location.origin,
      packFiles,
      gate: async (write) => caching.write(write),
      collect: collectAfterFirstUse,
      onStored: loadKernelPackRoutes,
    })
  : undefined;

const requestFill = createFill({
  entries: catalogue,
  isStored: (cacheKey) => precached.has(cacheKey),
  markStored: (cacheKeys) => {
    for (const key of cacheKeys) {
      precached.add(key);
    }
    complete = completeDocuments(classes, cacheKeyFor, precached);
  },
  clock: fillClock,
  tracker: fillTracker,
  isHeld,
  heldUntil,
  refreshHolds,
  estimate: estimateStorage,
  fetchEntry: async (entry, signal) =>
    fetchCatalogueFile(async (request) => scope.fetch(request), { origin: scope.location.origin, entry }, signal),
  openWriter: async () => {
    await indexReady;
    if (storageCleared || caching.isStopped() || fillStoppedForQuota) {
      return undefined;
    }
    const cache = await openExisting(precacheName);
    if (cache === undefined) {
      storageCleared = true;
      return undefined;
    }
    return gatedWriter(precacheName, cache, 'activated');
  },
  isStopped: () => storageCleared || caching.isStopped() || fillStoppedForQuota,
  stop: batchStop.signal,
  isUpdateWaiting: () => scope.registration.waiting !== null,
  stopForQuota: () => {
    fillStoppedForQuota = true;
  },
  purgePreviousOnly: async () => {
    // The only purge a quota error permits: entries only the previous version names (never first-use kernels).
    const [versions, cache] = await Promise.all([openExisting(versionStateCacheName), openExisting(precacheName)]);
    if (versions === undefined || cache === undefined) {
      return;
    }
    const { previous } = await readVersionPointers(versions, scope.location.origin);
    const previousList =
      previous === undefined ? undefined : await readVersionList(versions, scope.location.origin, previous);
    const current = new Set(precache.getURLsToCacheKeys().values());
    const purged = (previousList ?? []).filter((key) => !current.has(key));
    await Promise.all(purged.map(async (key) => cache.delete(key)));
    for (const key of purged) {
      precached.delete(key);
    }
  },
  removeStored: async (cacheKey) => {
    // Room for the quota stop's record (SQ3): one entry this batch stored, newest first.
    const cache = await openExisting(precacheName);
    if (cache !== undefined && !caching.isStopped()) {
      await caching.write(async () => {
        await cache.delete(cacheKey);
      });
    }
    precached.delete(cacheKey);
    complete = completeDocuments(classes, cacheKeyFor, precached);
  },
  recordWhole: async (superseded, unserved) => {
    const versions = await openExisting(versionStateCacheName);
    return versions === undefined
      ? false
      : recordWhole(gatedWriter(versionStateCacheName, versions, 'activated'), superseded, unserved);
  },
  readWhole: async () => {
    const versions = await openExisting(versionStateCacheName);
    return versions === undefined
      ? undefined
      : settle(readVersionWhole(versions, scope.location.origin, workerBuildId));
  },
  readFillRecord: async () => (await settle(readOwnFillRecord())) ?? { slow: [], bodyFailures: [] },
  updateFillRecord,
  report: reportOffline,
  witness,
  // KA5a: the pack files a page loaded that the HTTP cache did not keep, fetched at the head of a batch.
  ...(fillWants === undefined ? {} : { wants: fillWants }),
  readSettled: async () => {
    const versions = await openExisting(versionStateCacheName);
    return versions === undefined
      ? undefined
      : settle(readVersionSettled(versions, scope.location.origin, workerBuildId));
  },
  recordSettled: async (settled) => {
    const versions = await openExisting(versionStateCacheName);
    if (versions !== undefined) {
      await settle(
        gatedWriter(
          versionStateCacheName,
          versions,
          'activated',
        )(
          versionRecordKeys.settled(scope.location.origin, workerBuildId),
          Response.json({ ...settled, shells: shellsStored() }),
        ),
      );
    }
  },
  clearSettled: async () => {
    const versions = await openExisting(versionStateCacheName);
    if (versions !== undefined && !storageCleared && !caching.isStopped()) {
      await settle(
        caching.write(async () => {
          await versions.delete(versionRecordKeys.settled(scope.location.origin, workerBuildId));
        }),
      );
    }
  },
});

/**
 * The once-per-start check of the precache and the version records (OW8, item 1; FL7): rebuilt when either is absent,
 * resumed when the rebuild's "boot tier stored" record is missing, and the boot tier topped up otherwise. Run at the
 * first navigation or fill request of a worker start, never in a start that ran this worker's install event.
 */
const checkStores = createStoreCheck({
  origin: scope.location.origin,
  buildId: workerBuildId,
  precacheName,
  versionsName: versionStateCacheName,
  boot: catalogue.filter((entry) => entry.group === 'boot'),
  cacheKeys: [...precache.getURLsToCacheKeys().values()],
  caches: scope.caches,
  isActivated: () => isInState('activated'),
  mayWrite: () => !storageCleared && !caching.isStopped(),
  gate: async (run) => caching.write(run),
  onStopped: () => {
    storageCleared = true;
  },
  stop: batchStop.signal,
  isUpdateWaiting: () => scope.registration.waiting !== null,
  fetchEntry: async (entry, signal) =>
    fetchCatalogueFile(async (request) => scope.fetch(request), { origin: scope.location.origin, entry }, signal),
  now: () => Date.now(),
  newNonce: randomUuid,
  updateFillRecord,
  onStored: (cacheKeys) => {
    for (const key of cacheKeys) {
      precached.add(key);
    }
    complete = completeDocuments(classes, cacheKeyFor, precached);
  },
  report: async (props) => reportOffline('rebuild', props),
});

/**
 * The check, after the index; none in a start that ran this worker's install event. Never rejects. Resolves once the
 * caches are checked (and rebuilt or resumed), with the top-up still under way as `toppedUp`: a fill waits for the
 * caches, never for the top-up, whose fetches have no bound of their own.
 */
let indexAfterCheck: Promise<unknown> | undefined;
const checkStoresOnce = async (): Promise<Readonly<{ toppedUp: Promise<unknown> }>> => {
  if (installRanThisStart) {
    return { toppedUp: Promise.resolve() };
  }
  await indexReady;
  const outcome = await settle(checkStores.stores());
  if (outcome === 'rebuilt' || outcome === 'resumed') {
    // `onStored` only adds keys: an index loaded before the caches vanished still lists what they held, so it is read
    // again from the new precache before a fill trusts it. Once per start: `stores` keeps its outcome for the start,
    // and a later load that overlapped a batch or a purge would drop a key just stored or bring back one just deleted.
    indexAfterCheck ??= (async () => {
      reloadIndex();
      await indexReady;
    })();
    await indexAfterCheck;
  }
  return { toppedUp: settle(checkStores.run()) };
};

/** Whether a page asks for the next fill batch. */
const isFillRequest = (data: unknown): boolean =>
  typeof data === 'object' && data !== null && (data as { type?: unknown }).type === fillMessageType;

/** A page's hold on the fill (H1), or `undefined` for another message. */
const readHoldMessage = (data: unknown): Readonly<{ nonce: string; until: number }> | undefined => {
  if (typeof data !== 'object' || data === null || (data as { type?: unknown }).type !== fillHoldMessageType) {
    return undefined;
  }
  const { nonce, until } = data as { nonce?: unknown; until?: unknown };
  return typeof nonce === 'string' && typeof until === 'number' ? { nonce, until } : undefined;
};

/** Keep a hold, capped at its lease, in memory and in the version records (an installing worker reads them there). */
const keepHold = async (hold: Readonly<{ nonce: string; until: number }>): Promise<void> => {
  const until = Math.min(hold.until, fillClock.now() + fillHoldLease);
  const key = versionRecordKeys.hold(scope.location.origin, hold.nonce);
  const versions = await openExisting(versionStateCacheName);
  if (until <= fillClock.now()) {
    holds.delete(hold.nonce);
    await versions?.delete(key);
    return;
  }
  holds.set(hold.nonce, until);
  if (versions !== undefined) {
    await caching.write(async () => {
      if (await scope.caches.has(versionStateCacheName)) {
        await versions.put(key, Response.json({ until }));
      }
    });
  }
};

/** Whether a page sent the safe-mode stop (FP5). */
const isStopCachingMessage = (data: unknown): boolean =>
  typeof data === 'object' && data !== null && 'type' in data && data.type === stopCachingMessageType;

scope.addEventListener('message', (event) => {
  if (isStopCachingMessage(event.data)) {
    event.waitUntil(
      (async () => {
        batchStop.abort();
        await caching.stop();
        // Answered once no write of this worker can follow, so the page's sweep is the last word (FP5).
        event.ports?.[0]?.postMessage({ type: stopCachingMessageType });
      })(),
    );
    return;
  }
  if (isVersionStateQuery(event.data)) {
    // R7: tells the page reporting a failed code load whether this worker's catalogue is stored (every entry stored or
    // superseded), and which build it is, since the page may be another build's. Read from the precache as it is now,
    // not the index, so it never waits for an index load (the page's wait for it is short).
    event.waitUntil(
      settle(
        (async () => {
          const versions = await openExisting(versionStateCacheName);
          const { origin } = scope.location;
          const [whole, settled, fillRecord] =
            versions === undefined
              ? [undefined, undefined, undefined]
              : await Promise.all([
                  readVersionWhole(versions, origin, workerBuildId),
                  readVersionSettled(versions, origin, workerBuildId),
                  readFillRecord(versions, origin, workerBuildId),
                ]);
          // The skips the fill seeds from its record at its first batch, seeded alike, so the answer's next batch is the
          // fill's.
          const recordSkips = createFillTracker();
          if (fillRecord !== undefined) {
            recordSkips.seedSkips(fillRecordSkips(fillRecord, Date.now()));
          }
          // OW7: the settled record and what keeps the fill from going on. `no-headroom` is worked out now, from the
          // estimate and the next entry the fill would take, since a worker started for this question ran no batch.
          const answer = await readVersionState(await openExisting(precacheName), catalogueKeys, {
            buildId: workerBuildId,
            superseded: new Set([
              ...(whole?.superseded ?? []),
              ...(settled?.superseded ?? []),
              ...fillTracker.superseded(),
            ]),
            ...(settled === undefined ? {} : { settled }),
            // OW8: the quota stop is read from the fill record, so a worker start that ran no batch still names it,
            // and judged by the rule the fill applies at its start, so a stop the estimate shows lifted is not named.
            // This start's own stop names it too, when the record could not be written (storage full).
            quota: fillStoppedForQuota,
            ...(fillRecord === undefined ? {} : { quotaStop: { stop: fillRecord.quota, now: Date.now() } }),
            headroom: {
              order: fillCatalogueOrder,
              // OW8: what the fill skips, its record's `slow` entries included in a start that ran no batch yet.
              isSkipped: (url) => fillTracker.isSkipped(url) || recordSkips.isSkipped(url),
              estimate: estimateStorage,
              soloCandidate: fillTracker.soloCandidate,
              // KA5a: the wants of age the fill's next batch takes beside the catalogue part.
              ...(fillWants === undefined
                ? {}
                : { wanted: async () => wantsOfAge(await readListedWants(fillWants), Date.now()).ofAge }),
            },
          });
          event.ports?.[0]?.postMessage(answer);
        })(),
      ),
    );
    return;
  }
  if (isFillRequest(event.data)) {
    // Fill: one batch per request, under this event's own `waitUntil`; a request during a batch joins it. A page this
    // worker claimed can ask while its activation is still running: the request waits for it.
    event.waitUntil(
      (async () => {
        let outcome: FillOutcome = { result: 'stopped' };
        if (await whenActivated(scope.serviceWorker)) {
          // OW8: the once-per-start check first, so a fill to a worker whose caches vanished runs over rebuilt ones. The
          // top-up goes on under this event's `waitUntil` without holding the answer.
          const { toppedUp } = await checkStoresOnce();
          event.waitUntil(toppedUp);
          outcome = await requestFill();
        }
        const answer: FillAnswer = { type: fillMessageType, ...outcome, buildId: workerBuildId };
        event.ports?.[0]?.postMessage(answer);
      })(),
    );
    return;
  }
  const hold = readHoldMessage(event.data);
  if (hold !== undefined) {
    event.waitUntil(settle(keepHold(hold)));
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
 * The browser's own navigation, and the precached document only when that navigation fails with a network error;
 * never on a timer, so a link that hangs is waited for (offline-first course review Q4 A).
 */
const offlineOnly = async (event: FetchEventLike, document: string): Promise<Response> => {
  try {
    return await readNavigation(event);
  } catch (error) {
    const cached = await readPrecachedDocument(document);
    if (cached === undefined) {
      throw error;
    }
    return cached;
  }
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
    notice: heldNotice((document) => complete.has(document)),
  });
  if (answer.kind === 'network') {
    return readNavigation(event);
  }
  if (answer.kind === 'network-first') {
    return networkFirst(event, answer.document);
  }
  if (answer.kind === 'offline-only') {
    return offlineOnly(event, answer.document);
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
    const route = kernelPacksOnWeb ? kernelRouteFor(kernelRoutes, event.request) : undefined;
    return (
      (route === undefined ? undefined : await readKernelBlob(scope.caches, route, httpCacheRead(event))) ??
      Response.error()
    );
  }
  return (await matchStored(location.cacheName, location.key)) ?? Response.error();
};

/** The HTTP cache read a kernel route makes first for a wasm (KM7): the page's request, by the worker's `fetch`. */
const httpCacheRead = (event: FetchEventLike): KernelHttpCacheRead => ({
  request: event.request,
  fetchFile: async (request, init) => scope.fetch(request, init),
});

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

/**
 * A stored blob the routes list, by digest, a wasm from the HTTP cache first (KM7, `readKernelBlob`); a blob gone since
 * they loaded sends this one request to the network.
 */
const answerFromKernelStore = async (event: FetchEventLike, route: KernelRoute): Promise<Response> => {
  const response = await readKernelBlob(scope.caches, route, httpCacheRead(event));
  if (response !== undefined) {
    if (kernelRoutes.firstUse.has(event.request.url)) {
      event.waitUntil(
        settle(
          caching.write(async () =>
            touchFirstUse({ caches: scope.caches, url: event.request.url, origin: scope.location.origin }),
          ),
        ),
      );
    }
    return response;
  }
  // async-iife: bootstrap -- the routes are read again for later requests; this one is the browser's own.
  void loadKernelPackRoutes();
  return scope.fetch(event.request);
};

/** After the page's own request for a listed file, copy it from the HTTP cache into the pack store, verified. */
const keepKernelOnFirstUse = (event: FetchEventLike, route: KernelRoute): void => {
  const { url } = event.request;
  // KA5a: a want is recorded only for a request made online.
  const requestedOnline = scope.navigator.onLine;
  filling.add(url);
  const copy = async (): Promise<void> => {
    try {
      let outcome: FirstUseOutcome | undefined;
      await caching.write(async () => {
        outcome = await keepKernelBlobOnFirstUse({
          caches: scope.caches,
          locks: scope.navigator.locks,
          url,
          route,
          origin: scope.location.origin,
          fetchFile: async (input, init) => scope.fetch(input, init),
          wait: async (milliseconds) =>
            new Promise<void>((resolve) => {
              setTimeout(resolve, milliseconds);
            }),
          requestedOnline,
          collect: collectAfterFirstUse,
        });
        if (outcome === 'stored') {
          await loadKernelPackRoutes();
        }
      });
      if (outcome === 'wanted' || outcome === 'pending') {
        // The page's fill driver clears its halt and asks at idle: the fill takes the want once it is of age.
        await settle(postToPages({ type: fillWantedMessageType }));
      }
      const { pathname } = new URL(url);
      if (outcome === 'stored' || outcome === 'wanted') {
        await reportOffline('first-use', { outcome, path: pathname });
      } else if (outcome === 'mismatch' || outcome === 'refused') {
        await reportOffline('first-use', { outcome: 'dropped', path: pathname, reason: outcome });
      }
    } catch {
      // The copy is only for offline use: the next miss tries again.
    } finally {
      filling.delete(url);
    }
  };
  event.waitUntil(copy());
};

/**
 * Integrity self-repair (OW11, I5): a stored wasm that fails the integrity a page's request carries is replaced from the
 * network, bounded and gated (`service-worker-repair.ts`).
 */
const repairRecordKey = new URL(repairRecordPath, scope.location.origin).href;
const mayRepair = (): boolean => isInState('activated') && !storageCleared && !caching.isStopped();
const repair = createRepair({
  origin: scope.location.origin,
  precacheName,
  caches: scope.caches,
  locks: scope.navigator.locks,
  mayStart: mayRepair,
  mayWrite: mayRepair,
  gate: async (write) => caching.write(write),
  // Called by the repair only under the caching gate (`gate`), after it checked `mayWrite`.
  openPrecacheWriter: async () => {
    if (!mayRepair()) {
      return undefined;
    }
    const cache = await openExisting(precacheName);
    return cache === undefined ? undefined : gatedWriter(precacheName, cache, 'activated');
  },
  fetchFile: async (input, init) => scope.fetch(input, init),
  // Read without opening the cache, which would recreate one safe mode deleted.
  readRecord: async () => {
    const stored = await settle(matchStored(versionStateCacheName, repairRecordKey));
    return parseRepairRecord(stored === undefined ? undefined : await settle(stored.json() as Promise<unknown>));
  },
  writeRecord: async (record) => {
    // Not through a writer that stops this worker on its first refusal: a refused record is not a deleted cache. The
    // cache is opened only under the caching gate, which a stop waits for, so no open lands after safe mode's sweep.
    const written = { done: false };
    await caching.write(async () => {
      if (!mayRepair()) {
        return;
      }
      const versions = await openExisting(versionStateCacheName);
      if (versions === undefined) {
        return;
      }
      await versions.put(repairRecordKey, Response.json(record));
      written.done = true;
    });
    return written.done ? 'stored' : 'stopped';
  },
  report: reportOffline,
  clock: fillClock,
  stop: batchStop.signal,
});

/**
 * Online, a `.wasm` asked for past every cache (the wasm loader's retry) gets no answer, so the network's copy loads; the
 * copy the worker would have answered with is checked against the request's integrity and replaced if it fails (OW11,
 * `wasmStepAside`). A listed pack file the worker does not hold is still copied on first use.
 *
 * @returns Whether the worker stepped aside.
 */
const stepAsideForRepair = (event: FetchEventLike, location: ReturnType<typeof locateStored>): boolean => {
  const { request } = event;
  const route = kernelPacksOnWeb ? kernelRouteFor(kernelRoutes, request) : undefined;
  const firstUse = kernelPacksOnWeb ? firstUseRouteFor(kernelRoutes, request) : undefined;
  const step = wasmStepAside({
    request,
    origin: scope.location.origin,
    online: scope.navigator.onLine,
    stored: location === undefined ? undefined : location.cacheName === precacheName ? 'precache' : 'assets',
    kernelRoute: route !== undefined,
    firstUseRoute: firstUse !== undefined,
  });
  if (step === undefined) {
    return false;
  }
  const { integrity } = request;
  if (step.check === 'precache' && location !== undefined) {
    event.waitUntil(repair.check({ url: request.url, integrity, copy: { kind: 'precache', key: location.key } }));
  } else if (step.check === 'blob' && route !== undefined) {
    event.waitUntil(repair.check({ url: request.url, integrity, copy: { kind: 'blob', route } }));
  }
  if (step.firstUse && firstUse !== undefined && !filling.has(request.url) && !caching.isStopped() && !storageCleared) {
    keepKernelOnFirstUse(event, firstUse);
  }
  return true;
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
    // OW8: the once-per-start check, under this event's `waitUntil`; it never delays the navigation's answer. A device
    // whose download is off asks for no fill, so the navigation is what brings its boot tier back.
    event.waitUntil(
      (async () => {
        const { toppedUp } = await checkStoresOnce();
        await toppedUp;
      })(),
    );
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
  if (stepAsideForRepair(event, location)) {
    return;
  }
  if (location !== undefined) {
    event.respondWith(answerFromCache(event, location.cacheName, location.key));
    return;
  }
  if (kernelPacksOnWeb) {
    const route = kernelRouteFor(kernelRoutes, request);
    if (route !== undefined) {
      event.respondWith(answerFromKernelStore(event, route));
      return;
    }
    const firstUse = firstUseRouteFor(kernelRoutes, request);
    if (firstUse !== undefined) {
      // A pack's file goes to the pack store on first use, never to the asset cache.
      if (!filling.has(request.url) && !caching.isStopped() && !storageCleared) {
        keepKernelOnFirstUse(event, firstUse);
      }
      return;
    }
  }
  // A miss: no answer, so the request stays the browser's own.
  if (isCachedOnFirstUse(request, scope.location.origin) && !filling.has(request.url) && !caching.isStopped()) {
    keepForOffline(event, request.url);
  }
});
