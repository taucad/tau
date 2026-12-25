/**
 * The messages between the web app's service worker (`service-worker.ts`) and its pages
 * (`pwa-registration.ts`, `use-pwa.ts`), and the cache-name prefix the worker and its kill switch
 * (`service-worker-retire.ts`) share: a module of its own, importing nothing, so the page's
 * interactive tier carries only these names and the kill switch's worker bundles nothing else.
 */

/**
 * Whether the web app runs the kernel pack store (kernel asset delivery blueprint KA5): the worker's kernel route, its
 * first-use copies and wants, and collection (`kernel-pack-route.ts`), the page's store and the update rule
 * (`kernel-pack-page.ts`). On since offline PWA blueprint KA-ON, with M7's read order (KM7, 2026-12-25: V8 kept its
 * compiled code for a wasm the worker answered from the HTTP cache on 15 of 15 warm visits and for one built from the
 * stored blob on 0 of 15), so the kernel route reads a wasm from the HTTP cache first and the pack store second
 * (`readKernelBlob`). Turning it off again is this one line until OW6a lands: first use returns to `tau-assets-v3`, and
 * what the pack store holds stays there unanswered.
 */
export const kernelPacksOnWeb = true as boolean;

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
 * (offline-first course review R7), and of the worker's answer on that port: whether the worker's catalogue is stored
 * (every entry stored or superseded; offline PWA blueprint revision 6, OW3), and which build it belongs to. The worker
 * may be another build than the page's. Instrumentation only: nothing acts on the answer.
 */
export const versionStateMessageType = 'tau-version-state';

/**
 * The worker's answer to {@link versionStateMessageType}: `whole` when every entry of its catalogue is stored or
 * superseded, `buildId`, the build it belongs to (the worker's own, which the page compares with its own), and the
 * catalogue's bytes left and total, which give Settings' offline row its progress (OW4).
 */
export type VersionStateAnswer = Readonly<{
  type: typeof versionStateMessageType;
  whole: boolean;
  buildId: number;
  /** The bytes of the catalogue's entries neither stored nor superseded (OW4: the offline row's progress). */
  bytesLeft?: number;
  /** The bytes of the whole catalogue. */
  bytesTotal?: number;
  /**
   * Set when the worker's version is settled (OW7, Settled versions): how many entries this browser will not give it,
   * up to {@link settledPathsShown} of their paths, and whether every answered class's closure is stored (`shells`).
   */
  settled?: VersionSettledSummary;
  /**
   * What keeps the fill from going on, when it is not whole (OW7): `quota`, the fill record holds a quota stop (OW8);
   * `no-headroom`, the next entry the fill would take does not fit the headroom now.
   */
  cause?: FillStopCause;
}>;

/** What keeps a version's fill from going on (OW7): the storage quota refused a write, or the headroom is too small. */
export type FillStopCause = 'quota' | 'no-headroom';

/** The most missing paths a settled answer carries (OW7). */
export const settledPathsShown = 10;

/** A settled version as a page is told it (OW7): the missing count, up to ten of their paths, and `shells`. */
export type VersionSettledSummary = Readonly<{
  /** How many entries are missing: every one `blocked` or `refused`. */
  count: number;
  /** Up to {@link settledPathsShown} missing paths (Tau's own asset names), in fill order. */
  paths: readonly string[];
  /** Whether every answered class's closure (each shell and the files it needs to boot) is stored. */
  shells: boolean;
}>;

/**
 * Whether the registration has a waiting worker. A page then sends the active worker nothing: Chrome activated a waiting
 * worker whose `skipWaiting()` came while the active one had an event in flight only if no event followed (OW3, K1 and
 * D6: a message sent after it, even one answered at once, left the update waiting past 200 s). The fill driver
 * (`pwa-registration.ts`) and Settings' offline row (`offline-availability.ts`) both ask this before they post.
 *
 * @param registration - The page's registration, or none.
 * @returns Whether a worker waits.
 */
export const isUpdateWaiting = (registration: Pick<ServiceWorkerRegistration, 'waiting'> | undefined): boolean =>
  (registration?.waiting ?? null) !== null;

/** `type` of every message the worker posts to its pages. */
export const serviceWorkerMessageType = 'tau-service-worker';

/** How an install ended, as the worker reports it to its pages. */
export type ServiceWorkerInstallStatus = 'ready' | 'failed' | 'quota-exceeded';

/**
 * An install that stored its boot tier (offline PWA blueprint revision 6, Two phases; H3): its build and the nonce its
 * "install started" record carries, so a page's fleet rule never counts it as a failed install.
 */
export type BootTierStored = Readonly<{ nonce: string; buildId: number }>;

/** What the worker posts to its pages after an install, and as soon as an install has stored its boot tier. */
export type ServiceWorkerMessage = Readonly<{
  type: typeof serviceWorkerMessageType;
  status: ServiceWorkerInstallStatus;
  detail?: string;
  /** Set on the message an install posts once its boot tier is stored, before any diff batch. */
  bootTierStored?: BootTierStored;
}>;

/**
 * `type` of a page's request for the next fill batch, sent on a message port to the active worker, and of the worker's
 * answer on that port (offline PWA blueprint revision 6, Fill; Q3 B). The request carries no list and no build: the
 * worker fills its own list. The worker also posts `{ type, result: 'whole' }` to its pages once its version is whole.
 */
export const fillMessageType = 'tau-fill';

/**
 * Why the worker answered a fill request as it did, and what the page does next (Triggered):
 *
 * - `stored`: the batch stored `stored` entries (0 or more); ask again at idle.
 * - `held`: another page's open holds the fill; ask again at `until`.
 * - `network`: the batch stored nothing and its failures were network errors; ask on `online` or after a backoff.
 * - `no-headroom`: storing the next batch would leave too little free; ask on the next page load or a new worker.
 * - `stopped`: safe mode, a kill switch or a quota error; ask again only for a new worker or the next page load.
 * - `nothing-storable`: every remaining entry is skipped for this worker start; as `stopped`.
 * - `whole`: every entry is stored or superseded; as `stopped`.
 * - `settled`: every remaining entry is `blocked` or `refused`, and the settled record is written (OW7); as `stopped`.
 *   The next worker start tries each missing entry once more.
 */
export type FillResult =
  | 'stored'
  | 'held'
  | 'network'
  | 'no-headroom'
  | 'stopped'
  | 'nothing-storable'
  | 'whole'
  | 'settled';

/** The worker's answer to a fill request. */
export type FillAnswer = Readonly<{
  type: typeof fillMessageType;
  result: FillResult;
  /** With `stored`: how many entries the batch stored. */
  stored?: number;
  /** With `held`: when the lease that holds the fill ends (epoch milliseconds). */
  until?: number;
  /** The answering worker's build. */
  buildId?: number;
}>;

/**
 * `type` of the message the worker posts its pages after it recorded a want (offline PWA blueprint KA5a): a pack file a
 * page loaded that the HTTP cache did not keep. A page's fill driver clears its halt and asks at idle, so the fill takes
 * the want once it is two minutes old, even on a page whose requests `whole` had ended.
 */
export const fillWantedMessageType = 'fill-wanted';

/** The worker's message after it recorded a want (KA5a). It carries nothing else. */
export type FillWantedMessage = Readonly<{ type: typeof fillWantedMessageType }>;

/**
 * Whether a message from the worker is {@link fillWantedMessageType}.
 *
 * @param data - The message's data.
 * @returns `true` for the want message.
 */
export const isFillWantedMessage = (data: unknown): data is FillWantedMessage =>
  typeof data === 'object' && data !== null && (data as { type?: unknown }).type === fillWantedMessageType;

/**
 * `type` of a page's hold on the fill while its project open runs (H1): `{ type, nonce, until }`, with `nonce` the
 * page's own draw, which lets it renew or release only its own hold, and `until` the lease's end in epoch milliseconds
 * (at most {@link fillHoldLease} ahead), or `0` to release it. Kept in the version records, so an installing worker's
 * diff batch sees it too.
 */
export const fillHoldMessageType = 'tau-fill-hold';

/** The longest a hold lasts: until the open's useful mark, or this long, whichever is first. Milliseconds. */
export const fillHoldLease = 60_000;

/** The useful mark of a project open, which ends its hold: its main viewer's canvas's first presented frame (`use-project-open-mark.ts`). */
export const usefulMarkName = 'tau.load.canvas.presented';

/** Where the version records keep the newest "install started" record (H3): a path no deploy serves. */
export const installStartedPath = '/__tau/install-started';

/** Where the version records keep each build's "boot tier stored" record, by build id (H3). */
export const bootTierStoredPath = '/__tau/boot-tier-stored/';

/** Where the state cache keeps the build id of the worker that activated last (H2). */
export const activeVersionPath = '/__tau/active';

/** Where the version records keep each build's whole record, by build id (Fill, Whole). */
export const versionWholePath = '/__tau/whole/';

/**
 * Where the version records keep each build's settled record, by build id (OW7, Settled versions): the entries this
 * browser will not give the worker, each with its reason, the superseded entries, and `shells`.
 */
export const versionSettledPath = '/__tau/settled/';

/**
 * Where the version records keep each build's fill record, by build id (OW8, Skips that last): the quota stop, the
 * entries skipped as `slow` with their times, the count of bodies that failed after a 200 per entry, and the time of
 * the last recorded boot-tier top-up.
 */
export const fillRecordPath = '/__tau/fill/';

/** Where the version records keep live holds, by hold id (H1). */
export const fillHoldPath = '/__tau/holds/';
