/**
 * What the web app's service worker holds, and how it fills its caches (progressive loading PL7; FP1 of Brain
 * `research/pl7-service-worker-staging-defects-blueprint.md`). `service-worker.ts` binds these to the worker global;
 * here they take their I/O as arguments, so they are unit-tested without a worker.
 *
 * The rule: the worker answers a request only from a cache entry it knows it holds, and never re-issues a request on the
 * page's behalf. A request the worker makes is not the page's: it has no destination, and a content blocker or a policy
 * keyed on request type may refuse it where the page's own would pass (Finding 2). So:
 *
 * - **An in-memory index** of every stored response, loaded when the worker starts, decides synchronously whether a
 *   subresource is answered at all ({@link subresourceKey}). A miss gets no answer: the browser keeps the request its
 *   own.
 * - **Install never fails on an entry** ({@link installPrecache}): it stores what it can fetch and reports the rest, so a
 *   successor always installs (D2, D16). A class's document is served from the cache only while its whole closure is
 *   stored ({@link completeDocuments}).
 * - **Cache on first use is a copy from the HTTP cache** ({@link fillFromHttpCache}): after the page's own request,
 *   `cache: 'only-if-cached'`, so it adds no download and no request a blocker could see. Its failure is ignored.
 * - **The build floor** a page handed the worker is kept in a cache of its own ({@link storeBuildFloor}), so a worker
 *   started later knows it without the network (FP2).
 * - **Two versions are kept** (offline PWA blueprint revision 6, OW2; H2): each worker stores its precache list in the
 *   version records' cache ({@link storeVersionList}), and activation deletes only the entries that neither its own nor
 *   the previous activated version's list names ({@link activateVersion}).
 */
import {
  bootTierStoredPath,
  fillHoldPath,
  installStartedPath,
  versionStateMessageType,
  versionWholePath,
} from '#offline/pwa-messages.js';
import { isQuotaError } from '#offline/quota-error.js';
import type { VersionStateAnswer } from '#offline/pwa-messages.js';

/** A cache as the store uses it. */
export type StoreCache = Pick<Cache, 'keys' | 'match' | 'put' | 'delete'>;

/** One precache entry: its URL, the key it is stored under, and whether it carries a revision (a document). */
export type PrecacheItem = Readonly<{ url: string; cacheKey: string; revisioned: boolean }>;

/** How an install ended: entries stored now or already, and those that could not be fetched or stored. */
export type InstallReport = Readonly<{
  stored: readonly string[];
  failed: ReadonlyArray<Readonly<{ url: string; reason: string }>>;
  /** Whether a write hit the storage quota. */
  quotaExceeded: boolean;
}>;

const describe = (error: unknown): string => {
  const message = typeof error === 'object' && error !== null ? (error as { message?: unknown }).message : error;
  return typeof message === 'string' ? message : 'unknown error';
};

/**
 * The URLs of every response the given caches hold.
 *
 * @param caches - The caches.
 * @returns Each stored request's URL.
 */
export const readStoredUrls = async (caches: readonly StoreCache[]): Promise<Set<string>> => {
  const lists = await Promise.all(caches.map(async (cache) => cache.keys()));
  return new Set(lists.flat().map((request) => request.url));
};

/**
 * The worker's answer to the version-state question (R7), read from its precache as it is now: whether every entry of
 * its catalogue is stored or superseded (offline PWA blueprint revision 6, OW3). A file deleted since the in-memory
 * index loaded counts as missing, and the index is not consulted, so the answer never waits for it. When the entries
 * carry their sizes, the answer also gives the bytes not yet stored and the catalogue's total (OW4: the progress of
 * Settings' "Make Tau available offline" row, which reads whole from the worker's whole record, not from this).
 *
 * @param precache - The worker's precache, or `undefined` when it does not exist (deleted, or never created).
 * @param entries - The URL, cache key and, optionally, size in bytes of every entry of the worker's catalogue.
 * @param version - The worker's own build, and the URLs of the entries found superseded (Checked bytes), which do not
 *   keep the version not whole.
 * @returns The answer to post on the asking page's port.
 */
export const readVersionState = async (
  precache: StoreCache | undefined,
  entries: Iterable<readonly [url: string, cacheKey: string, bytes?: number]>,
  version: Readonly<{ buildId: number; superseded?: ReadonlySet<string> }>,
): Promise<VersionStateAnswer> => {
  const { buildId, superseded = new Set<string>() } = version;
  const stored = await readStoredUrls(precache === undefined ? [] : [precache]);
  let whole = true;
  let sized = false;
  let bytesLeft = 0;
  let bytesTotal = 0;
  for (const [url, cacheKey, bytes] of entries) {
    const held = stored.has(cacheKey) || superseded.has(url);
    whole &&= held;
    if (bytes !== undefined) {
      sized = true;
      bytesTotal += bytes;
      bytesLeft += held ? 0 : bytes;
    }
  }
  return { type: versionStateMessageType, whole, buildId, ...(sized ? { bytesLeft, bytesTotal } : {}) };
};

/** A clock for an unbounded run: the install's boot tier has no time bound of its own (the event's limit is the bound). */
const unboundedClock: FillClock = { now: () => 0, setTimer: () => () => undefined };

/**
 * Install the boot tier: fetch and store every entry not already stored under its key, through the ordered pool
 * ({@link runBatch}, {@link fillConcurrency} at a time), without ever failing on one.
 *
 * The worker never writes the HTTP cache, so it never holds an entry the page waits on: Chromium lets one request write
 * an entry, and a page request for the same URL waits up to 20 s for the writer's headers (Brain
 * `research/first-visit-precache-open-stall.md`, R1). A hashed file is read from the HTTP cache only
 * (`only-if-cached`), so one the page already loaded costs no download, and a miss is fetched with `no-store`
 * ({@link fetchCatalogueFile}). A document (revisioned) is always fetched with `no-store`, and stored only when its
 * bytes match its revision (offline PWA blueprint revision 6, OW3: an install that straddles a deploy never stores the
 * newer document under the older revision; the deploy's own worker stores it). No credentials.
 *
 * @param input - The entries, what is already stored, the network, the precache (or a gated write) and the origin.
 * @returns What was stored and what failed. Never rejects.
 */
export const installPrecache = async (
  input: Readonly<{
    items: readonly PrecacheItem[];
    stored: ReadonlySet<string>;
    fetchFile: (request: Request) => Promise<Response>;
    cache: Pick<StoreCache, 'put'>;
    origin: string;
    /** The gated write (Gated writes); without one, entries go straight to `cache`. */
    write?: GatedWrite;
    /** Overrides the fetch of one entry (the cache-lock harness's variant). */
    fetchEntry?: (entry: FillEntry, signal: AbortSignal) => Promise<Response>;
  }>,
): Promise<InstallReport> => {
  const pending = input.items.filter((item) => !input.stored.has(item.cacheKey));
  const entries: FillEntry[] = pending.map((item) => {
    const revision = item.revisioned ? revisionOfCacheKey(item.cacheKey) : undefined;
    return {
      url: item.url,
      cacheKey: item.cacheKey,
      group: 'boot',
      bytes: 0,
      ...(revision === undefined ? {} : { revision }),
    };
  });
  const write: GatedWrite =
    input.write ??
    (async (cacheKey, response) => {
      await input.cache.put(cacheKey, response);
      return 'stored';
    });
  const report = await runBatch({
    entries,
    clock: unboundedClock,
    noNewFetchAfter: Number.POSITIVE_INFINITY,
    abortAfter: Number.POSITIVE_INFINITY,
    fetchEntry:
      input.fetchEntry ??
      (async (entry, signal) => fetchCatalogueFile(input.fetchFile, { origin: input.origin, entry }, signal)),
    write,
  });
  const reasonOf = (outcome: EntryOutcome): string | undefined => {
    switch (outcome.kind) {
      case 'stored': {
        return undefined;
      }
      case 'mismatch': {
        return 'superseded: its bytes do not match its revision';
      }
      case 'refused':
      case 'network': {
        return outcome.reason;
      }
      default: {
        return outcome.kind === 'quota' ? 'QuotaExceededError' : outcome.kind;
      }
    }
  };
  const started = new Set(report.outcomes.map((outcome) => outcome.entry.url));
  const storedNow = new Set(
    report.outcomes.flatMap((outcome) => (outcome.kind === 'stored' ? [outcome.entry.cacheKey] : [])),
  );
  return {
    stored: input.items
      .filter((item) => input.stored.has(item.cacheKey) || storedNow.has(item.cacheKey))
      .map((item) => item.cacheKey),
    failed: [
      ...report.outcomes.flatMap((outcome) => {
        const reason = reasonOf(outcome);
        return reason === undefined ? [] : [{ url: outcome.entry.url, reason }];
      }),
      ...entries
        .filter((entry) => !started.has(entry.url))
        .map((entry) => ({ url: entry.url, reason: 'writes stopped' })),
    ],
    quotaExceeded: report.outcomes.some((outcome) => outcome.kind === 'quota'),
  };
};

/**
 * The documents the worker may serve from its cache: those whose whole closure (the document and every file its class
 * needs to boot, `scripts/build-service-worker.ts`) is stored.
 *
 * @param classes - Each document's closure, by URL.
 * @param cacheKeyFor - A precache URL's cache key, or `undefined` when not in this worker's list.
 * @param stored - The index.
 * @returns The complete documents.
 */
export const completeDocuments = (
  classes: Readonly<Record<string, readonly string[]>>,
  cacheKeyFor: (url: string) => string | undefined,
  stored: ReadonlySet<string>,
): Set<string> =>
  new Set(
    Object.entries(classes)
      .filter(([document, closure]) =>
        [document, ...closure].every((url) => {
          const key = cacheKeyFor(url);
          return key !== undefined && stored.has(key);
        }),
      )
      .map(([document]) => document),
  );

/**
 * The precache key of a hashed file asked for with a query string, which the catalogue lists without one: a font a
 * stylesheet names as `codicon-<hash>.ttf?<digest>` is the catalogue's `codicon-<hash>.ttf`. Only a hashed file (its
 * key is its URL) is matched this way, since its name fixes its bytes whatever the query; a revisioned file is not.
 */
const hashedKeyWithoutQuery = (url: string, cacheKeyFor: (url: string) => string | undefined): string | undefined => {
  if (!URL.canParse(url)) {
    return undefined;
  }
  const bare = new URL(url);
  if (bare.search === '') {
    return undefined;
  }
  bare.search = '';
  const key = cacheKeyFor(bare.href);
  return key === bare.href ? key : undefined;
};

/** Where a stored response for a subresource is: the cache name and the key it is stored under. */
export type StoredLocation = Readonly<{ cacheName: string; key: string }>;

/**
 * Where the worker holds a response for a subresource, decided synchronously from the index. A miss is `undefined`, and
 * the worker then leaves the request to the browser.
 *
 * A hashed file stored in the precache by another version of the worker (the precache is shared, and activation keeps
 * the previous activated version's entries, {@link activateVersion}) is answered from there too: its URL names its bytes.
 * So is a hashed file asked for with a query string ({@link hashedKeyWithoutQuery}).
 *
 * @param input - The request's URL, the precache key lookup, what each cache holds, and the two cache names.
 * @returns The stored location, or `undefined`.
 */
export const subresourceKey = (
  input: Readonly<{
    url: string;
    cacheKeyFor: (url: string) => string | undefined;
    precached: ReadonlySet<string>;
    assets: ReadonlySet<string>;
    precacheName: string;
    assetCacheName: string;
  }>,
): StoredLocation | undefined => {
  const key = input.cacheKeyFor(input.url) ?? hashedKeyWithoutQuery(input.url, input.cacheKeyFor) ?? input.url;
  if (input.precached.has(key)) {
    return { cacheName: input.precacheName, key };
  }
  if (input.assets.has(input.url)) {
    return { cacheName: input.assetCacheName, key: input.url };
  }
  return undefined;
};

/** Milliseconds after a miss at which the fill looks in the HTTP cache: once the page's own load has likely finished. */
export const fillDelays: readonly number[] = [2000, 10_000, 30_000];

/**
 * Copy a file the page loaded from the HTTP cache into the worker's asset cache, for offline use: no download, and no
 * request a content blocker could refuse, since `only-if-cached` never reaches the network. Waits for the page's own
 * request first, trying again at each of {@link fillDelays}. Any failure leaves the file uncached until its next miss.
 *
 * @param input - The URL, the network (`fetch`), the asset cache, a timer, and what to do once stored or on a quota
 *   error.
 * @returns Whether the file was stored. Never rejects.
 */
export const fillFromHttpCache = async (
  input: Readonly<{
    url: string;
    fetchFile: (url: string, init: RequestInit) => Promise<Response>;
    cache: Pick<StoreCache, 'put'>;
    wait: (milliseconds: number) => Promise<void>;
    onStored: (url: string) => Promise<void>;
    /** The origin's storage quota refused the write: the asset cache is purged, as Workbox's `purgeOnQuotaError` did. */
    onQuotaExceeded: () => Promise<void>;
    delays?: readonly number[];
  }>,
): Promise<boolean> => {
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
        // oxlint-disable-next-line no-await-in-loop -- Stops at the first stored copy.
        await input.cache.put(input.url, response);
        // oxlint-disable-next-line no-await-in-loop -- Stops at the first stored copy.
        await input.onStored(input.url);
        return true;
      }
    } catch (error) {
      if (isQuotaError(error)) {
        // oxlint-disable-next-line no-await-in-loop -- The last step before giving up.
        await input.onQuotaExceeded();
        return false;
      }
      // Not in the HTTP cache yet, or refused: the next attempt, or the next miss, tries again.
    }
  }
  return false;
};

/** Cache Storage as the build floor uses it. */
export type FloorStorage = Pick<CacheStorage, 'has' | 'open' | 'delete'>;

/** The key the build floor is stored under in the worker's state cache: a path no deploy serves. */
export const buildFloorKey = '/__tau/build-floor';

/**
 * The build floor a worker stored, read without creating its cache (FP2).
 *
 * @param caches - The worker's Cache Storage.
 * @param cacheName - The state cache (`stateCacheName`).
 * @returns The floor, or `undefined` when none is stored or the stored value is no build id.
 */
export const readStoredBuildFloor = async (caches: FloorStorage, cacheName: string): Promise<number | undefined> => {
  if (!(await caches.has(cacheName))) {
    return undefined;
  }
  const cache = await caches.open(cacheName);
  const stored = await cache.match(buildFloorKey);
  const text = stored === undefined ? '' : await stored.text();
  const floor = /^\d+$/u.test(text) ? Number(text) : Number.NaN;
  return Number.isSafeInteger(floor) && floor > 0 ? floor : undefined;
};

/**
 * Keep the build floor for a worker started later; with none, delete the state cache, which holds nothing else (FP2).
 *
 * @param caches - The worker's Cache Storage.
 * @param cacheName - The state cache (`stateCacheName`).
 * @param floor - The floor the server reported, or `undefined` for none.
 */
export const storeBuildFloor = async (
  caches: FloorStorage,
  cacheName: string,
  floor: number | undefined,
): Promise<void> => {
  if (floor === undefined) {
    await caches.delete(cacheName);
    return;
  }
  const cache = await caches.open(cacheName);
  await cache.put(buildFloorKey, new Response(String(floor)));
};

/**
 * A writer of the build floor that lands floors in the order they were handed on (FP2): each write waits for the one
 * before, so a slower earlier write never overwrites a later floor, and a failed write is dropped without blocking the
 * next. Never rejects.
 *
 * @param caches - The worker's Cache Storage.
 * @param cacheName - The state cache (`stateCacheName`).
 * @param canWrite - Whether the worker may still write its caches, asked when each write's turn comes.
 * @returns Writes one floor (`undefined` for none) after every earlier one has settled.
 */
export const createBuildFloorWriter = (
  caches: FloorStorage,
  cacheName: string,
  canWrite: () => boolean,
): ((floor: number | undefined) => Promise<void>) => {
  let last: Promise<void> = Promise.resolve();
  return async (floor) => {
    const write = async (): Promise<void> => {
      try {
        if (canWrite()) {
          await storeBuildFloor(caches, cacheName, floor);
        }
      } catch {
        // Storage refused this one: the next floor is still written.
      }
    };
    const previous = last;
    last = (async () => {
      await previous;
      await write();
    })();
    return last;
  };
};

/**
 * Where the state cache (`versionStateCacheName`, `tau-versions-v3`) keeps each version's precache list, by build id:
 * a path no deploy serves (offline PWA blueprint revision 6, H2).
 */
export const versionListPath = '/__tau/precache-list/';

/** Where the state cache keeps the build id of the worker that activated last (H2). */
export const activeVersionPath = '/__tau/active';

/** Where the state cache keeps the build id of the version that worker replaced (H2). */
export const previousVersionPath = '/__tau/previous';

const versionKey = (origin: string, path: string): string => new URL(path, origin).href;

const listKey = (origin: string, buildId: number): string => versionKey(origin, `${versionListPath}${String(buildId)}`);

const readBuildIdAt = async (state: Pick<StoreCache, 'match'>, key: string): Promise<number | undefined> => {
  const stored = await state.match(key);
  const text = stored === undefined ? '' : await stored.text();
  const buildId = /^\d+$/u.test(text) ? Number(text) : Number.NaN;
  return Number.isSafeInteger(buildId) && buildId > 0 ? buildId : undefined;
};

/**
 * Store this worker's precache list in the state cache under its build id, when it installs (H2, step 1). An unstamped
 * build (build id `0`) stores nothing: every such build would share the key.
 *
 * @param input - The state cache, the origin, the worker's build id and the cache key of every entry of its list.
 */
export const storeVersionList = async (
  input: Readonly<{ state: Pick<StoreCache, 'put'>; origin: string; buildId: number; cacheKeys: Iterable<string> }>,
): Promise<void> => {
  if (input.buildId === 0) {
    return;
  }
  await input.state.put(listKey(input.origin, input.buildId), Response.json([...input.cacheKeys]));
};

/**
 * A version's precache list as its worker stored it, or `undefined` when none is stored or it does not parse.
 *
 * @param state - The state cache.
 * @param origin - The worker's origin.
 * @param buildId - The version's build id.
 * @returns Its cache keys.
 */
export const readVersionList = async (
  state: Pick<StoreCache, 'match'>,
  origin: string,
  buildId: number,
): Promise<readonly string[] | undefined> => {
  const stored = await state.match(listKey(origin, buildId));
  if (stored === undefined) {
    return undefined;
  }
  try {
    const parsed: unknown = await stored.json();
    return Array.isArray(parsed) && parsed.every((key): key is string => typeof key === 'string') ? parsed : undefined;
  } catch {
    return undefined;
  }
};

/** The `active` and `previous` pointers of the state cache: build ids, each absent when not stored. */
export type VersionPointers = Readonly<{ active?: number; previous?: number }>;

/**
 * The state cache's `active` and `previous` pointers.
 *
 * @param state - The state cache.
 * @param origin - The worker's origin.
 * @returns Both pointers.
 */
export const readVersionPointers = async (
  state: Pick<StoreCache, 'match'>,
  origin: string,
): Promise<VersionPointers> => {
  const [active, previous] = await Promise.all([
    readBuildIdAt(state, versionKey(origin, activeVersionPath)),
    readBuildIdAt(state, versionKey(origin, previousVersionPath)),
  ]);
  return { ...(active === undefined ? {} : { active }), ...(previous === undefined ? {} : { previous }) };
};

/**
 * What activation's cleanup did (H2): deleted the precache entries neither the current nor the previous version's list
 * names, or kept every entry and says why.
 */
export type VersionCleanup =
  | Readonly<{ status: 'cleaned'; previous: number; deleted: readonly string[] }>
  | Readonly<{
      status: 'kept';
      /**
       * `unstamped-build`: this worker's build id is `0`, so its list could collide with another build's.
       * `no-active-pointer`: no worker recorded an activation (it predates the state cache, or the cache was cleared).
       * `no-previous-list`: the version the pointer names left no list.
       */
      reason: 'unstamped-build' | 'no-active-pointer' | 'no-previous-list';
      previous?: number;
    }>;

/**
 * Activation's bookkeeping and cleanup (offline PWA blueprint revision 6, H2), in place of Workbox's, which deleted
 * every precache entry the new list did not name, so an open page of the previous version lost its lazy chunks.
 *
 * The previous version is the version of the worker that was active when this one activates. `registration.active`
 * already names this worker during `activate`, so it is read from the `active` pointer the last activation wrote: its
 * list becomes `previous`, and this worker's build becomes `active`. Every other list (a waiting worker replaced before
 * it activated, a version two activations old) is deleted. Then only precache entries that neither this worker's list
 * nor the previous list names are deleted. It fails closed: with build id `0`, no `active` pointer, or no list for the
 * version it names, it deletes no precache entry and reports why; the next activation has a pointer.
 *
 * @param input - The state cache, the precache (`undefined` when it does not exist), the origin, this worker's build id
 *   and the cache key of every entry of its list.
 * @returns What it deleted, or why it kept everything.
 */
export const activateVersion = async (
  input: Readonly<{
    state: StoreCache;
    precache: StoreCache | undefined;
    origin: string;
    buildId: number;
    cacheKeys: readonly string[];
  }>,
): Promise<VersionCleanup> => {
  const { state, origin, buildId } = input;
  const activeKey = versionKey(origin, activeVersionPath);
  const previousKey = versionKey(origin, previousVersionPath);
  if (buildId === 0) {
    // The next stamped worker must not take an older pointer for the version this one replaces.
    await Promise.all([state.delete(activeKey), state.delete(previousKey)]);
    return { status: 'kept', reason: 'unstamped-build' };
  }
  const pointers = await readVersionPointers(state, origin);
  // The same build activating again (registered anew over its own records) keeps the previous version it recorded.
  const previous = pointers.active === buildId ? pointers.previous : pointers.active;
  const previousList = previous === undefined ? undefined : await readVersionList(state, origin, previous);
  await storeVersionList({ state, origin, buildId, cacheKeys: input.cacheKeys });
  await (previous === undefined ? state.delete(previousKey) : state.put(previousKey, new Response(String(previous))));
  await state.put(activeKey, new Response(String(buildId)));
  const keptLists = new Set([listKey(origin, buildId), ...(previous === undefined ? [] : [listKey(origin, previous)])]);
  const listPrefix = versionKey(origin, versionListPath);
  const stateKeys = await state.keys();
  const unusedLists = stateKeys
    .map((request) => request.url)
    .filter((url) => url.startsWith(listPrefix) && !keptLists.has(url));
  await Promise.all(unusedLists.map(async (url) => state.delete(url)));
  if (previous === undefined) {
    return { status: 'kept', reason: 'no-active-pointer' };
  }
  if (previousList === undefined) {
    return { status: 'kept', reason: 'no-previous-list', previous };
  }
  const kept = new Set([...input.cacheKeys, ...previousList]);
  const stored = input.precache === undefined ? [] : await input.precache.keys();
  const deleted = stored.map((request) => request.url).filter((url) => !kept.has(url));
  await Promise.all(deleted.map(async (url) => input.precache?.delete(url)));
  return { status: 'cleaned', previous, deleted };
};

// ---------------------------------------------------------------------------------------------------------------------
// The catalogue's fill (offline PWA blueprint revision 6, OW3: Two phases, Fill, H1, H3, H4)
// ---------------------------------------------------------------------------------------------------------------------

/** The catalogue's groups, in fill order (`scripts/precache-list.ts` `catalogueGroups`). */
export type CatalogueGroup = 'boot' | 'S1' | 'S4' | 'S2' | 'S3';

/** The fill's order after the non-hashed entries: the rest of the code, tool wasm, static files, example models. */
export const fillGroupOrder: readonly CatalogueGroup[] = ['S1', 'S4', 'S2', 'S3'];

/**
 * One catalogue entry as the worker fills it: its URL, the key it is stored under, its group, its size in bytes on the
 * device (the headroom rule's measure) and, for a non-hashed entry, the content revision its list gives it (the digest
 * check's expected value).
 */
export type FillEntry = Readonly<{
  url: string;
  cacheKey: string;
  group: CatalogueGroup;
  bytes: number;
  revision?: string;
}>;

/** A batch stops at this many entries (Bounded). */
export const fillBatchEntries = 400;
/** No fetch of a batch starts after this many milliseconds from its start (Bounded). */
export const fillNoNewFetchAfter = 120_000;
/** A fetch still running this many milliseconds after its batch started is aborted (Bounded). */
export const fillAbortAfter = 150_000;
/** Fetches a batch runs at once: fairness to the page (Finding 12), not speed. */
export const fillConcurrency = 6;
/** The headroom kept free for projects: the larger of this fraction of the quota and {@link headroomMinimumBytes}. */
export const headroomFraction = 0.1;
/** The smallest headroom kept free, in bytes. */
export const headroomMinimumBytes = 200 * 1024 * 1024;

/** The revision Workbox keys a non-hashed precache entry under (`?__WB_REVISION__=<hex>`), or `undefined`. */
export const revisionOfCacheKey = (cacheKey: string): string | undefined => {
  try {
    return new URL(cacheKey).searchParams.get('__WB_REVISION__') ?? undefined;
  } catch {
    return undefined;
  }
};

/**
 * A file's content revision as the build writes it (`scripts/precache-list.ts` `precacheEntries`): the first 32 hex
 * digits of its SHA-256, or as many as the expected revision has.
 *
 * @param bytes - The file's bytes.
 * @param length - The revision's length in hex digits.
 * @returns The revision.
 */
export const contentRevision = async (bytes: ArrayBuffer, length = 32): Promise<string> => {
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes));
  return [...digest]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, length);
};

/** A clock the fill runs on: the time, and a timer that can be cancelled. Injected so the bounds run on a fake clock. */
export type FillClock = Readonly<{
  now: () => number;
  setTimer: (milliseconds: number, run: () => void) => () => void;
}>;

/**
 * Fetch one catalogue file as the install and the fill do (#3267's rule, H1): a hashed file is read from the HTTP cache
 * only (`only-if-cached`), and a miss is fetched with `no-store`, so the worker never writes an HTTP cache entry a page
 * waits on; a non-hashed one always with `no-store`. No credentials.
 *
 * @param fetchFile - The network.
 * @param target - The worker's origin and the entry.
 * @param signal - Aborts the fetch.
 * @returns The response.
 */
export const fetchCatalogueFile = async (
  fetchFile: (request: Request) => Promise<Response>,
  target: Readonly<{ origin: string; entry: Pick<FillEntry, 'url' | 'revision'> }>,
  signal?: AbortSignal,
): Promise<Response> => {
  const { origin, entry } = target;
  const url = new URL(entry.url, origin);
  if (entry.revision === undefined) {
    try {
      const cached = await fetchFile(
        new Request(url, { credentials: 'omit', mode: 'same-origin', cache: 'only-if-cached', signal }),
      );
      if (cached.status === 200) {
        return cached;
      }
    } catch (error) {
      if (signal?.aborted === true) {
        throw error;
      }
      // A miss is a network error: fetched past the HTTP cache instead.
    }
  }
  return fetchFile(new Request(url, { credentials: 'omit', cache: 'no-store', signal }));
};

/** How one entry of a batch ended. */
export type EntryOutcome =
  | Readonly<{ kind: 'stored'; entry: FillEntry }>
  /** A non-hashed entry whose bytes did not match its revision: not stored. */
  | Readonly<{ kind: 'mismatch'; entry: FillEntry }>
  /** A network error: taken again by a later batch. */
  | Readonly<{ kind: 'network'; entry: FillEntry; reason: string }>
  /** An HTTP answer other than 200 (a 404 after retention), or a refused write other than the quota. */
  | Readonly<{ kind: 'refused'; entry: FillEntry; reason: string }>
  /** Aborted at the batch's abort bound. */
  | Readonly<{ kind: 'aborted'; entry: FillEntry }>
  /** The storage quota refused the write. */
  | Readonly<{ kind: 'quota'; entry: FillEntry }>;

/** How a batch ended. */
export type BatchReport = Readonly<{
  outcomes: readonly EntryOutcome[];
  /** The gated write refused (safe mode's stop, a deleted cache, a worker no longer active): this worker writes no more. */
  stopped: boolean;
  /** Why no more fetches started. */
  ended: 'done' | 'count' | 'time' | 'held' | 'stopped' | 'quota';
}>;

/**
 * Whether an install runs the update's diff batch after its boot tier (I4, Two phases): only when the active version is
 * whole, this is not a retry of a cut install of the same build (its "boot tier stored" record is already written), and
 * `Save-Data` is off or the person's request is stored (`offline-request.ts`).
 *
 * @param input - The retry, the active version's whole record, and the `Save-Data` check, read last.
 * @returns `true` when the diff batch runs.
 */
export const runsDiffBatch = async (
  input: Readonly<{ retry: boolean; activeWhole: boolean; saveDataBlocks: () => Promise<boolean> }>,
): Promise<boolean> => !input.retry && input.activeWhole && !(await input.saveDataBlocks());

/** A worker as {@link whenActivated} reads it: its lifecycle state and its `statechange` events. */
export type LifecycleWorker = Readonly<{
  state: string;
  addEventListener: (type: 'statechange', listener: () => void) => void;
  removeEventListener: (type: 'statechange', listener: () => void) => void;
}>;

/**
 * Whether the worker is, or becomes, `activated` (Fill). `clients.claim()` runs inside the activate event, so a page can
 * see this worker as its controller, and ask it for a batch, while it is still `activating`: such a request waits for
 * the activation to end rather than being answered `stopped`, which would end the page's requests until a new worker.
 *
 * @param worker - This worker (`ServiceWorkerGlobalScope.serviceWorker`), or `undefined` where the realm has none.
 * @returns `true` once `activated` (at once without a worker object); `false` in any other state, or when an
 *   activation ends `redundant`.
 */
export const whenActivated = async (worker: LifecycleWorker | undefined): Promise<boolean> => {
  if (worker === undefined || worker.state === 'activated') {
    return true;
  }
  if (worker.state !== 'activating') {
    return false;
  }
  return new Promise<boolean>((resolve) => {
    const onChange = (): void => {
      if (worker.state === 'activating') {
        return;
      }
      worker.removeEventListener('statechange', onChange);
      resolve(worker.state === 'activated');
    };
    worker.addEventListener('statechange', onChange);
  });
};

/** What a gated write answered: stored, or refused for good (`stopped`). */
export type GatedWrite = (cacheKey: string, response: Response) => Promise<'stored' | 'stopped'>;

/**
 * Run one bounded batch over an ordered pool (Bounded, Checked bytes): at most {@link fillConcurrency} fetches at once,
 * in order; no fetch starts once `maxEntries` have started, `noNewFetchAfter` has passed, a hold is live or a write was
 * refused; every fetch still running at `abortAfter` is aborted. The clock is absolute from the batch's start: a hold
 * never pauses it. A non-hashed entry is stored only when its bytes' revision equals the one its list gives it. Shared
 * by the install (its boot tier), an update's diff batch and the fill. A `stop` signal (safe mode's stop, FP5) ends the
 * batch at once: no fetch starts after it, and every fetch still running is aborted, so a held fetch never keeps the
 * worker's event, and with it an install that blocks the page's unregistration, alive.
 *
 * @param input - The entries in order, the bounds, the clock, the hold, the stop, the fetch, and the gated write.
 * @returns Each started entry's outcome. Never rejects.
 */
export const runBatch = async (
  input: Readonly<{
    entries: readonly FillEntry[];
    maxEntries?: number;
    concurrency?: number;
    noNewFetchAfter?: number;
    abortAfter?: number;
    clock: FillClock;
    isHeld?: () => boolean;
    stop?: AbortSignal;
    fetchEntry: (entry: FillEntry, signal: AbortSignal) => Promise<Response>;
    write: GatedWrite;
    digest?: (bytes: ArrayBuffer, length: number) => Promise<string>;
  }>,
): Promise<BatchReport> => {
  const maxEntries = input.maxEntries ?? Number.POSITIVE_INFINITY;
  const concurrency = input.concurrency ?? fillConcurrency;
  const noNewFetchAfter = input.noNewFetchAfter ?? fillNoNewFetchAfter;
  const abortAfter = input.abortAfter ?? fillAbortAfter;
  const digest = input.digest ?? contentRevision;
  const started = input.clock.now();
  const controller = new AbortController();
  const cancelAbort = input.clock.setTimer(abortAfter, () => {
    controller.abort();
  });
  let stopped = input.stop?.aborted === true;
  const onStop = (): void => {
    stopped = true;
    controller.abort();
  };
  input.stop?.addEventListener('abort', onStop, { once: true });
  const outcomes: EntryOutcome[] = [];
  let next = 0;
  let quota = false;
  let ended: BatchReport['ended'] | undefined;
  const mayStart = (): boolean => {
    if (stopped) {
      ended ??= 'stopped';
      return false;
    }
    if (quota) {
      ended ??= 'quota';
      return false;
    }
    if (next >= input.entries.length) {
      ended ??= 'done';
      return false;
    }
    if (next >= maxEntries) {
      ended ??= 'count';
      return false;
    }
    if (controller.signal.aborted || input.clock.now() - started >= noNewFetchAfter) {
      ended ??= 'time';
      return false;
    }
    if (input.isHeld?.() === true) {
      ended ??= 'held';
      return false;
    }
    return true;
  };
  const runOne = async (entry: FillEntry): Promise<EntryOutcome> => {
    try {
      const response = await input.fetchEntry(entry, controller.signal);
      if (response.status !== 200 || response.redirected) {
        return { kind: 'refused', entry, reason: `answered ${String(response.status)}` };
      }
      let stored = response;
      if (entry.revision !== undefined) {
        const bytes = await response.arrayBuffer();
        if ((await digest(bytes, entry.revision.length)) !== entry.revision) {
          return { kind: 'mismatch', entry };
        }
        stored = new Response(bytes, {
          status: response.status,
          statusText: response.statusText,
          headers: response.headers,
        });
      }
      if (controller.signal.aborted) {
        return { kind: 'aborted', entry };
      }
      const written = await input.write(entry.cacheKey, stored);
      if (written === 'stopped') {
        stopped = true;
        return { kind: 'refused', entry, reason: 'writes stopped' };
      }
      return { kind: 'stored', entry };
    } catch (error) {
      if (isQuotaError(error)) {
        quota = true;
        return { kind: 'quota', entry };
      }
      if (controller.signal.aborted) {
        return { kind: 'aborted', entry };
      }
      // A rejected fetch is a network error; anything else (a body that failed to read) is refused.
      return error instanceof TypeError
        ? { kind: 'network', entry, reason: describe(error) }
        : { kind: 'refused', entry, reason: describe(error) };
    }
  };
  const lane = async (): Promise<void> => {
    while (mayStart()) {
      const entry = input.entries[next];
      next += 1;
      if (entry !== undefined) {
        // oxlint-disable-next-line no-await-in-loop -- A lane runs one fetch at a time, in order.
        outcomes.push(await runOne(entry));
      }
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.max(1, concurrency) }, async () => lane()));
  } finally {
    cancelAbort();
    input.stop?.removeEventListener('abort', onStop);
  }
  return { outcomes, stopped, ended: ended ?? 'done' };
};

/**
 * What one worker start remembers about the catalogue's failures (Retry, Bounded): a file that failed with a
 * non-network error is tried at most once more, then skipped (a hashed file) or superseded (a non-hashed one the server
 * no longer serves); an entry aborted twice is fetched alone at the start of the next batch, and skipped if that solo
 * fetch is aborted too. A network error only waits for a later batch. Kept in memory: a worker restart forgets it.
 */
export type FillTracker = Readonly<{
  /** Record a batch's outcomes; `solo` is the entry the batch fetched alone, if any. */
  record: (outcomes: readonly EntryOutcome[], solo?: string) => void;
  /** Whether an entry is skipped until the worker restarts. */
  isSkipped: (url: string) => boolean;
  /** The entries found superseded this worker start. */
  superseded: () => ReadonlySet<string>;
  /** The entry the next batch fetches alone, if one was aborted twice. */
  soloCandidate: () => string | undefined;
}>;

export const createFillTracker = (initialSuperseded: Iterable<string> = []): FillTracker => {
  const refusals = new Map<string, number>();
  const aborts = new Map<string, number>();
  const skipped = new Set<string>();
  const superseded = new Set<string>(initialSuperseded);
  let solo: string | undefined;
  return {
    record: (outcomes, soloUrl) => {
      for (const outcome of outcomes) {
        const { url } = outcome.entry;
        switch (outcome.kind) {
          case 'mismatch': {
            superseded.add(url);
            break;
          }
          case 'refused': {
            const count = (refusals.get(url) ?? 0) + 1;
            refusals.set(url, count);
            if (count >= 2) {
              (outcome.entry.revision === undefined ? skipped : superseded).add(url);
            }
            break;
          }
          case 'aborted': {
            if (url === soloUrl) {
              skipped.add(url);
              solo = undefined;
            } else {
              const count = (aborts.get(url) ?? 0) + 1;
              aborts.set(url, count);
              if (count >= 2) {
                solo ??= url;
              }
            }
            break;
          }
          case 'stored': {
            if (url === solo) {
              solo = undefined;
            }
            break;
          }
          default: {
            break;
          }
        }
      }
    },
    isSkipped: (url) => skipped.has(url),
    superseded: () => superseded,
    soloCandidate: () => solo,
  };
};

/**
 * The fill's order (Ordered): the non-hashed entries outside the boot tier first, because a deploy changes them under a
 * fill that has not reached them, then any boot-tier entry the install did not store, then S1, S4, S2 and S3, each in
 * the catalogue's listed order.
 *
 * @param entries - The catalogue, in its listed order.
 * @returns The entries in the order the fill takes them.
 */
export const fillOrder = (entries: readonly FillEntry[]): FillEntry[] => {
  const rank = (entry: FillEntry): number => {
    if (entry.group === 'boot') {
      return 1;
    }
    return entry.revision === undefined ? 2 + fillGroupOrder.indexOf(entry.group) : 0;
  };
  return entries
    .map((entry, index) => ({ entry, index }))
    .toSorted((left, right) => rank(left.entry) - rank(right.entry) || left.index - right.index)
    .map(({ entry }) => entry);
};

/**
 * The entries of a batch that fit the headroom (Headroom and quota): those, in order, whose summed sizes leave at least
 * the larger of {@link headroomFraction} of the quota and {@link headroomMinimumBytes} free, since projects (OPFS,
 * IndexedDB) share the origin's quota.
 *
 * @param entries - The batch's entries, in order.
 * @param estimate - `navigator.storage.estimate()`'s answer; without a quota no cut is made.
 * @returns The entries that fit.
 */
export const fitHeadroom = (
  entries: readonly FillEntry[],
  estimate: Readonly<{ usage?: number; quota?: number }> | undefined,
): FillEntry[] => {
  if (estimate?.quota === undefined) {
    return [...entries];
  }
  const floor = Math.max(estimate.quota * headroomFraction, headroomMinimumBytes);
  let room = estimate.quota - (estimate.usage ?? 0) - floor;
  const fitting: FillEntry[] = [];
  for (const entry of entries) {
    if (entry.bytes > room) {
      break;
    }
    room -= entry.bytes;
    fitting.push(entry);
  }
  return fitting;
};

/**
 * A live hold on the fill (H1): the nonce its page drew, which lets that page renew or release only its own hold, and
 * the end of its lease, in epoch milliseconds.
 */
export type FillHold = Readonly<{ nonce: string; until: number }>;

/** The "install started" record (H3): the install's nonce, its build and when it started. */
export type InstallStarted = Readonly<{ nonce: string; buildId: number; time: number }>;

const recordKey = (origin: string, path: string): string => new URL(path, origin).href;

const readJsonRecord = async (state: Pick<StoreCache, 'match'>, key: string): Promise<unknown> => {
  const stored = await state.match(key);
  if (stored === undefined) {
    return undefined;
  }
  try {
    return (await stored.json()) as unknown;
  } catch {
    return undefined;
  }
};

/**
 * The newest "install started" record, or `undefined`.
 *
 * @param state - The version records' cache.
 * @param origin - The origin.
 * @returns The record.
 */
export const readInstallStarted = async (
  state: Pick<StoreCache, 'match'>,
  origin: string,
): Promise<InstallStarted | undefined> => {
  const parsed = await readJsonRecord(state, recordKey(origin, installStartedPath));
  const record = parsed as Partial<InstallStarted> | undefined;
  return typeof record?.nonce === 'string' && typeof record.buildId === 'number' && typeof record.time === 'number'
    ? { nonce: record.nonce, buildId: record.buildId, time: record.time }
    : undefined;
};

/**
 * The nonce of a build's "boot tier stored" record, or `undefined` when none is stored.
 *
 * @param state - The version records' cache.
 * @param origin - The origin.
 * @param buildId - The build.
 * @returns The nonce.
 */
export const readBootTierStored = async (
  state: Pick<StoreCache, 'match'>,
  origin: string,
  buildId: number,
): Promise<string | undefined> => {
  const parsed = (await readJsonRecord(state, recordKey(origin, `${bootTierStoredPath}${String(buildId)}`))) as
    | { nonce?: unknown }
    | undefined;
  return typeof parsed?.nonce === 'string' ? parsed.nonce : undefined;
};

/** The whole record of a build (Whole): the superseded entries it was made whole with. */
export type VersionWhole = Readonly<{ superseded: readonly string[] }>;

/**
 * A build's whole record, or `undefined` when its version is not whole.
 *
 * @param state - The version records' cache.
 * @param origin - The origin.
 * @param buildId - The build.
 * @returns The record.
 */
export const readVersionWhole = async (
  state: Pick<StoreCache, 'match'>,
  origin: string,
  buildId: number,
): Promise<VersionWhole | undefined> => {
  const parsed = (await readJsonRecord(state, recordKey(origin, `${versionWholePath}${String(buildId)}`))) as
    | { superseded?: unknown }
    | undefined;
  return Array.isArray(parsed?.superseded)
    ? { superseded: parsed.superseded.filter((url): url is string => typeof url === 'string') }
    : undefined;
};

/**
 * Every live hold the version records keep.
 *
 * @param state - The version records' cache.
 * @param origin - The origin.
 * @param now - The time, in epoch milliseconds.
 * @returns The holds whose lease has not ended.
 */
export const readHolds = async (state: StoreCache, origin: string, now: number): Promise<FillHold[]> => {
  const prefix = recordKey(origin, fillHoldPath);
  const requests = await state.keys();
  const keys = requests.map((request) => request.url).filter((url) => url.startsWith(prefix));
  const holds = await Promise.all(
    keys.map(async (key) => {
      const parsed = (await readJsonRecord(state, key)) as { until?: unknown } | undefined;
      return typeof parsed?.until === 'number' ? { nonce: key.slice(prefix.length), until: parsed.until } : undefined;
    }),
  );
  return holds.filter((hold): hold is FillHold => hold !== undefined && hold.until > now);
};

/** The record paths the store writes, for the worker to write through its gated handle. */
export const versionRecordKeys = {
  installStarted: (origin: string): string => recordKey(origin, installStartedPath),
  bootTierStored: (origin: string, buildId: number): string =>
    recordKey(origin, `${bootTierStoredPath}${String(buildId)}`),
  whole: (origin: string, buildId: number): string => recordKey(origin, `${versionWholePath}${String(buildId)}`),
  hold: (origin: string, nonce: string): string => recordKey(origin, `${fillHoldPath}${encodeURIComponent(nonce)}`),
} as const;

/**
 * Activation's bookkeeping of the install records (H2, H3): the "boot tier stored" records of builds that never
 * activated are deleted with their lists, except the record that carries the newest "install started" record's nonce
 * (the install still under way); whole records are kept only for the current and the previous version, and holds whose
 * lease has ended are deleted.
 *
 * @param input - The version records, the origin, the builds that activated (current and previous) and the time.
 */
export const pruneInstallRecords = async (
  input: Readonly<{ state: StoreCache; origin: string; activated: readonly number[]; now: number }>,
): Promise<void> => {
  const { state, origin } = input;
  const started = await readInstallStarted(state, origin);
  const requests = await state.keys();
  const keys = requests.map((request) => request.url);
  const bootPrefix = recordKey(origin, bootTierStoredPath);
  const wholePrefix = recordKey(origin, versionWholePath);
  const holdPrefix = recordKey(origin, fillHoldPath);
  const activated = new Set(input.activated.map(String));
  const deletions: string[] = [];
  for (const key of keys) {
    if (key.startsWith(bootPrefix)) {
      const build = key.slice(bootPrefix.length);
      if (!activated.has(build)) {
        // oxlint-disable-next-line no-await-in-loop -- A handful of records, read in turn.
        const nonce = await readBootTierStored(state, origin, Number(build));
        if (started === undefined || nonce !== started.nonce) {
          deletions.push(key);
        }
      }
    } else if (key.startsWith(wholePrefix) && !activated.has(key.slice(wholePrefix.length))) {
      deletions.push(key);
    } else if (key.startsWith(holdPrefix)) {
      // oxlint-disable-next-line no-await-in-loop -- A handful of records, read in turn.
      const parsed = (await readJsonRecord(state, key)) as { until?: unknown } | undefined;
      if (typeof parsed?.until !== 'number' || parsed.until <= input.now) {
        deletions.push(key);
      }
    }
  }
  await Promise.all(deletions.map(async (key) => state.delete(key)));
};

/** Cache Storage as the gated writes use it. */
export type GatedStorage = Pick<CacheStorage, 'has'>;

/**
 * A gated writer over one cache handle (Gated writes, H4): opened once at the start of a batch, the diff batch or the
 * install, and never through `caches.open`, which recreates a deleted cache. Before each write it checks that the cache
 * still exists, that this worker may still write (safe mode's stop, its lifecycle state) and runs the write through the
 * caching stop; the first refusal stops this writer, and the caller stops the worker's writes for its life.
 *
 * @param input - The cache's name, its handle, Cache Storage, whether the worker may write, and the caching stop's
 *   gate.
 * @returns The gated write.
 */
export const createGatedWriter = (
  input: Readonly<{
    cacheName: string;
    cache: Pick<StoreCache, 'put'>;
    caches: GatedStorage;
    mayWrite: () => boolean;
    gate: (write: () => Promise<void>) => Promise<void>;
    onStopped: () => void;
  }>,
): GatedWrite => {
  let stopped = false;
  return async (cacheKey, response) => {
    if (stopped || !input.mayWrite() || !(await input.caches.has(input.cacheName))) {
      if (!stopped) {
        stopped = true;
        input.onStopped();
      }
      return 'stopped';
    }
    const write = { done: false };
    await input.gate(async () => {
      if (!input.mayWrite()) {
        return;
      }
      await input.cache.put(cacheKey, response);
      write.done = true;
    });
    if (!write.done) {
      stopped = true;
      input.onStopped();
      return 'stopped';
    }
    return 'stored';
  };
};

/** What the fill needs from its worker. */
export type FillDeps = Readonly<{
  /** The catalogue, in its listed order. */
  entries: readonly FillEntry[];
  /** Whether the precache holds a key now (the index). */
  isStored: (cacheKey: string) => boolean;
  /** Mark keys stored in the index. */
  markStored: (cacheKeys: readonly string[]) => void;
  clock: FillClock;
  tracker: FillTracker;
  /** Whether a hold is live now; read before the batch and before each fetch. */
  isHeld: () => boolean;
  /** When the live holds' leases end (the latest), or `undefined` with none. */
  heldUntil: () => number | undefined;
  /** Refresh the holds from the version records, at a batch's start. */
  refreshHolds?: () => Promise<void>;
  /** `navigator.storage.estimate()`, or `undefined` where unavailable. */
  estimate: () => Promise<Readonly<{ usage?: number; quota?: number }> | undefined>;
  fetchEntry: (entry: FillEntry, signal: AbortSignal) => Promise<Response>;
  /** A gated writer for this batch (opened once at its start), or `undefined` when writes are stopped. */
  openWriter: () => Promise<GatedWrite | undefined>;
  /** Whether this worker writes no more (safe mode, a kill switch, a deleted cache, a quota error). */
  isStopped: () => boolean;
  /** Safe mode's stop (FP5): ends a running batch at once ({@link runBatch}). */
  stop?: AbortSignal;
  /** Whether this worker's registration has a waiting worker: an update that waits to activate (Update rule). */
  isUpdateWaiting?: () => boolean;
  /** Stop for the life of this worker: a quota error. */
  stopForQuota: () => void;
  /** On a quota error, purge the entries only the previous version names. */
  purgePreviousOnly: () => Promise<void>;
  /** Record the whole record (gated) and tell the pages; resolves once written. */
  recordWhole: (superseded: readonly string[]) => Promise<void>;
  digest?: (bytes: ArrayBuffer, length: number) => Promise<string>;
  batchEntries?: number;
}>;

/** The fill's answer without its message envelope. */
export type FillOutcome = Readonly<{
  result: 'stored' | 'held' | 'network' | 'no-headroom' | 'stopped' | 'nothing-storable' | 'whole';
  stored?: number;
  until?: number;
}>;

/**
 * The fill (Fill): one batch at a time per worker, on a page's request. A request that arrives during a batch joins it
 * and gets that batch's answer. Each batch takes the next entries the precache does not hold, in fill order, so a cut
 * batch loses only its unfinished entries. The worker answers each request with a reason ({@link FillOutcome}).
 *
 * @param deps - The worker's catalogue, index, clock, holds, storage estimate, network and gated writes.
 * @returns The request handler.
 */
export const createFill = (deps: FillDeps): (() => Promise<FillOutcome>) => {
  const order = fillOrder(deps.entries);
  let running: Promise<FillOutcome> | undefined;
  let wholeRecorded = false;
  const remaining = (): FillEntry[] => {
    const superseded = deps.tracker.superseded();
    return order.filter((entry) => !deps.isStored(entry.cacheKey) && !superseded.has(entry.url));
  };
  const whole = async (): Promise<FillOutcome> => {
    if (!wholeRecorded) {
      await deps.recordWhole([...deps.tracker.superseded()]);
      wholeRecorded = true;
    }
    return { result: 'whole' };
  };
  const batch = async (): Promise<FillOutcome> => {
    /* No batch starts while an update waits: the version it would fill is being replaced, and Chrome activates the
     * waiting worker only in a gap with no event in flight on the active one, which batches asked for back to back
     * never leave. `stopped` ends the pages' requests until the new worker activates, and its own fill goes on. */
    if (deps.isStopped() || deps.isUpdateWaiting?.() === true) {
      return { result: 'stopped' };
    }
    const left = remaining();
    if (left.length === 0) {
      return whole();
    }
    const eligible = left.filter((entry) => !deps.tracker.isSkipped(entry.url));
    if (eligible.length === 0) {
      return { result: 'nothing-storable' };
    }
    await deps.refreshHolds?.();
    if (deps.isHeld()) {
      return { result: 'held', until: deps.heldUntil() };
    }
    const soloUrl = deps.tracker.soloCandidate();
    const solo = eligible.find((entry) => entry.url === soloUrl);
    const rest = eligible
      .filter((entry) => entry !== solo)
      .slice(0, (deps.batchEntries ?? fillBatchEntries) - (solo === undefined ? 0 : 1));
    const fitting = fitHeadroom(solo === undefined ? rest : [solo, ...rest], await deps.estimate());
    if (fitting.length === 0) {
      return { result: 'no-headroom' };
    }
    const write = await deps.openWriter();
    if (write === undefined) {
      return { result: 'stopped' };
    }
    const started = deps.clock.now();
    const outcomes: EntryOutcome[] = [];
    let report: BatchReport | undefined;
    const common = {
      clock: deps.clock,
      isHeld: deps.isHeld,
      ...(deps.stop === undefined ? {} : { stop: deps.stop }),
      fetchEntry: deps.fetchEntry,
      write,
      ...(deps.digest === undefined ? {} : { digest: deps.digest }),
    };
    if (solo !== undefined && fitting[0] === solo) {
      report = await runBatch({ ...common, entries: [solo], concurrency: 1 });
      outcomes.push(...report.outcomes);
    }
    const others = fitting.filter((entry) => entry !== solo);
    if (others.length > 0 && report?.stopped !== true && !outcomes.some(({ kind }) => kind === 'quota')) {
      const elapsed = deps.clock.now() - started;
      const second = await runBatch({
        ...common,
        entries: others,
        noNewFetchAfter: Math.max(0, fillNoNewFetchAfter - elapsed),
        abortAfter: Math.max(0, fillAbortAfter - elapsed),
      });
      report = second;
      outcomes.push(...second.outcomes);
    }
    deps.tracker.record(outcomes, solo?.url);
    const stored = outcomes.flatMap((outcome) => (outcome.kind === 'stored' ? [outcome.entry.cacheKey] : []));
    deps.markStored(stored);
    if (outcomes.some(({ kind }) => kind === 'quota')) {
      deps.stopForQuota();
      await deps.purgePreviousOnly();
      return { result: 'stopped' };
    }
    if (report?.stopped === true || deps.isStopped()) {
      return { result: 'stopped' };
    }
    if (remaining().length === 0) {
      await whole();
    }
    if (stored.length > 0) {
      return { result: 'stored', stored: stored.length };
    }
    const failures = outcomes.filter(({ kind }) => kind !== 'stored');
    if (failures.length > 0 && failures.every(({ kind }) => kind === 'network')) {
      return { result: 'network' };
    }
    return { result: 'stored', stored: 0 };
  };
  return async () => {
    running ??= (async () => {
      try {
        return await batch();
      } finally {
        running = undefined;
      }
    })();
    return running;
  };
};
