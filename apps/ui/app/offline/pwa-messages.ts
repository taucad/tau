/**
 * The messages between the web app's service worker (`service-worker.ts`) and its pages
 * (`pwa-registration.ts`, `use-pwa.ts`), and the cache-name prefix the worker and its kill switch
 * (`service-worker-retire.ts`) share: a module of its own, importing nothing, so the page's
 * interactive tier carries only these names and the kill switch's worker bundles nothing else.
 */

/**
 * Whether the web app runs the kernel pack store (kernel asset delivery blueprint KA5): the worker's kernel route and
 * collection on activation (`kernel-pack-route.ts`), the page's store and the update rule (`kernel-pack-page.ts`).
 * Off until the blueprint's M7 (whether a compiled-WASM code cache hit survives a response served from Cache Storage)
 * is measured and the read order chosen; the blueprint does not enable the route before. Measured on 2026-12-11 in
 * Playwright Chromium 158 (headless and headed under Xvfb), no wasm code-cache event appeared for any source, the
 * plain HTTP cache included, so the comparison stays open.
 */
export const kernelPacksOnWeb = false as boolean;

/** The cache-name prefix of every cache the worker owns (`setCacheNameDetails`). */
export const cachePrefix = 'tau';

/**
 * The version in the names of the caches a worker from FP3 on owns (Brain
 * `research/pl7-service-worker-staging-defects-blueprint.md`). A worker from before it (PL7 as first shipped, whose
 * cache-on-first-use route and all-or-nothing install could stall a page) used Workbox's default `precache-v2` and an
 * unversioned asset cache: a fixed worker that finds those caches knows it replaces a pre-fix worker
 * ({@link isPreFixWorkerCache}).
 */
export const cacheVersion = 'v3';

/** Workbox's precache name part (`setCacheNameDetails`): the precache is `tau-precache-v3-<scope>`. */
export const precacheNamePart = `precache-${cacheVersion}`;

/** The runtime cache the worker fills with immutable files on first use (`service-worker-routing.ts`). */
export const assetCacheName = `${cachePrefix}-assets-${cacheVersion}`;

/** The worker's own small state: the last build floor (`minBuildId`) a page handed it from the server (FP2). */
export const stateCacheName = `${cachePrefix}-state-${cacheVersion}`;

/**
 * The worker's version records (offline PWA blueprint revision 6, OW2; H2): each version's precache list by build id,
 * and the `active` and `previous` pointers activation reads and writes, so cleanup keeps the current and the previous
 * activated version's files. A cache of its own, never the precache, and not {@link stateCacheName}: a page that hands
 * on no build floor deletes that whole cache, which must not take these records with it.
 */
export const versionStateCacheName = `${cachePrefix}-versions-${cacheVersion}`;

/** The pre-fix worker's asset cache, which it filled on first use with a fetch of its own. */
export const preFixAssetCacheName = `${cachePrefix}-assets`;

/**
 * The caches of the retired `/usage` worker (B5, `offline-shell-worker.js`, shipped up to PL7): one per shell version,
 * `tau-offline-shell-<version>`. Deleted when the web app's worker activates and by the kill switch.
 */
export const retiredCachePrefix = `${cachePrefix}-offline-shell-`;

/** Where the retired `/usage` worker was served (scope `/`); every PL7 build ships the retiring worker there. */
export const retiredServiceWorkerUrl = '/offline-shell-worker.js';

/** `type` of the message the page sends a waiting worker to activate it (workbox-window's `messageSkipWaiting`). */
export const skipWaitingMessageType = 'SKIP_WAITING';

/**
 * `type` of the message a page sends a waiting worker to activate it only when the worker is of the page's own build
 * (`buildId`): a page already on the waiting worker's build loses nothing by its activation, so it never waits (FP3).
 */
export const activateIfBuildMessageType = 'tau-activate-if-build';

/**
 * `type` of the message a page sends its active worker with the build floor (`minBuildId`, absent for none) its own
 * `/health/build` check found (FP2): the worker keeps it and serves the cached shells of a build below it only offline.
 */
export const buildFloorMessageType = 'tau-build-floor';

/**
 * `type` of the message a page in safe mode sends the worker that controls it (FP5): stop writing caches for the rest
 * of its life. The worker answers on the message's port once no write of its own can follow.
 */
export const stopCachingMessageType = 'tau-stop-caching';

/**
 * `type` of the question a page asks the worker that controls it, on a message port, when it reports a failed code load
 * (offline-first course review R7), and of the worker's answer on that port: whether the worker's precache list is
 * fully stored, and which build that list belongs to. The list is the precached tier (today the T1 closure), not every
 * file of the version, and the worker may be another build than the page's. Instrumentation only: nothing acts on the
 * answer.
 */
export const versionStateMessageType = 'tau-version-state';

/**
 * The worker's answer to {@link versionStateMessageType}: `whole` when every entry of its precache list is stored, and
 * `buildId`, the build that list belongs to (the worker's own, which the page compares with its own).
 */
export type VersionStateAnswer = Readonly<{ type: typeof versionStateMessageType; whole: boolean; buildId: number }>;

/** `type` of every message the worker posts to its pages. */
export const serviceWorkerMessageType = 'tau-service-worker';

/** How an install ended, as the worker reports it to its pages. */
export type ServiceWorkerInstallStatus = 'ready' | 'failed' | 'quota-exceeded';

/** What the worker posts to its pages after an install. */
export type ServiceWorkerMessage = Readonly<{
  type: typeof serviceWorkerMessageType;
  status: ServiceWorkerInstallStatus;
  detail?: string;
}>;
