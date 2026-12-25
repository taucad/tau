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
 *   the previous activated version's list names ({@link activateVersion}). The records a page reads too (the `active`
 *   and `previous` pointers, "install started", "boot tier stored" and whole) are read through `version-records.ts`.
 */
import type { OfflineReportEvent, OfflineReportProps } from '#offline/offline-report.js';
import {
  activeVersionPath,
  bootTierStoredPath,
  fillHoldPath,
  fillRecordPath,
  installStartedPath,
  settledPathsShown,
  versionSettledPath,
  versionStateMessageType,
  versionWholePath,
} from '#offline/pwa-messages.js';
import { isQuotaError } from '#offline/quota-error.js';
import {
  createWantRun,
  fitWantsBeside,
  roomBeside,
  wantsOfAge,
  writeThroughWants,
} from '#offline/service-worker-wants.js';
import type { FillWants } from '#offline/service-worker-wants.js';
import {
  previousVersionPath,
  readBootTierStored,
  readInstallStarted,
  readJsonRecord,
  readVersionPointers,
  recordKey,
} from '#offline/version-records.js';
import type { FillStopCause, VersionStateAnswer } from '#offline/pwa-messages.js';
import type {
  FillRecord,
  MissingEntry,
  MissingReason,
  VersionSettled,
  VersionWhole,
} from '#offline/version-records.js';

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
  /**
   * Whether a fetch rejected or was aborted, so the pass cannot tell a missing file from a missing network (OW8, the
   * boot-tier top-up records only a pass with none).
   */
  rejected: boolean;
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
 * While the version is not whole, the answer also carries its settled record, when one is stored (OW7: the count, up to
 * ten missing paths and `shells`), and what keeps the fill from going on: `quota` when this worker start's fill was
 * refused by the quota, otherwise `no-headroom` when the next entry the fill would take does not fit the headroom now,
 * otherwise `quota` when the recorded quota stop still holds for the next batch, decided by the function the fill
 * decides it with ({@link planFillBatch}, wants included), so a stop the fill would lift is not named and one it holds
 * is.
 * `no-headroom` is worked out at each question, never remembered: the browser stops an idle worker after about 30 s,
 * and the row's question then starts one that has run no batch.
 *
 * @param precache - The worker's precache, or `undefined` when it does not exist (deleted, or never created).
 * @param entries - The URL, cache key and, optionally, size in bytes of every entry of the worker's catalogue.
 * @param version - The worker's own build, the URLs of the entries found superseded (Checked bytes), which do not keep
 *   the version not whole, its settled record, whether its fill stopped for the quota, and what the headroom check
 *   reads (the catalogue in fill order, the entries skipped this worker start and the storage estimate).
 * @returns The answer to post on the asking page's port.
 */
export const readVersionState = async (
  precache: StoreCache | undefined,
  entries: Iterable<readonly [url: string, cacheKey: string, bytes?: number]>,
  version: Readonly<{
    buildId: number;
    superseded?: ReadonlySet<string>;
    settled?: VersionSettled;
    /** Whether this worker start's own fill was refused by the quota: no batch runs again in this start. */
    quota?: boolean;
    /** The fill record's quota stop, and the time to judge it at. */
    quotaStop?: Readonly<{ stop: FillRecord['quota']; now: number }>;
    headroom?: Readonly<{
      order: readonly FillEntry[];
      isSkipped: (url: string) => boolean;
      estimate: () => Promise<Readonly<{ usage?: number; quota?: number }> | undefined>;
      /** The entry the fill takes alone first, if any. */
      soloCandidate?: () => string | undefined;
      /** The wants of age, as entries, that the fill's next batch takes beside the catalogue part (KA5a). */
      wanted?: () => Promise<readonly FillEntry[]>;
      /** The batch's size in entries; {@link fillBatchEntries} by default, as the fill's. */
      size?: number;
    }>;
  }>,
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
  const answer: VersionStateAnswer = {
    type: versionStateMessageType,
    whole,
    buildId,
    ...(sized ? { bytesLeft, bytesTotal } : {}),
  };
  if (whole) {
    return answer;
  }
  const settled =
    version.settled === undefined
      ? undefined
      : {
          count: version.settled.missing.length,
          paths: version.settled.missing.slice(0, settledPathsShown).map((entry) => entry.url),
          shells: version.settled.shells,
        };
  const cause = await readStopCause(stored, superseded, version);
  return { ...answer, ...(settled === undefined ? {} : { settled }), ...(cause === undefined ? {} : { cause }) };
};

/**
 * What keeps the fill from going on (OW7, OW8), in the order the fill's batch decides it: this start's quota stop, the
 * next batch fitting nothing in the headroom now, then the recorded quota stop still holding for the next batch. The
 * last two are {@link planFillBatch}'s, the fill's own decision.
 */
const readStopCause = async (
  stored: ReadonlySet<string>,
  superseded: ReadonlySet<string>,
  version: Parameters<typeof readVersionState>[2],
): Promise<FillStopCause | undefined> => {
  if (version.quota === true) {
    return 'quota';
  }
  const { headroom, quotaStop } = version;
  if (headroom === undefined) {
    return quotaStop !== undefined && quotaStopHolds(quotaStop.stop, quotaStop.now) ? 'quota' : undefined;
  }
  const eligible = headroom.order.filter(
    (entry) => !stored.has(entry.cacheKey) && !superseded.has(entry.url) && !headroom.isSkipped(entry.url),
  );
  const wanted = (await headroom.wanted?.()) ?? [];
  if (eligible.length === 0 && wanted.length === 0) {
    return undefined;
  }
  const plan = planFillBatch({
    eligible,
    soloUrl: headroom.soloCandidate?.(),
    wanted,
    estimate: await headroom.estimate(),
    ...(headroom.size === undefined ? {} : { size: headroom.size }),
    ...(quotaStop === undefined ? {} : { quotaStop }),
  });
  if (plan.fitting.length === 0) {
    return eligible.length === 0 ? undefined : 'no-headroom';
  }
  return plan.quotaHolds ? 'quota' : undefined;
};

/**
 * The fill's next batch before the headroom (F6): the solo candidate first, when it is eligible, then the wanted pack
 * files (KA5a, at the head of the batch), then the other eligible entries in fill order. The batch holds at most `size`
 * entries (Bounded), so each want takes its slot from the end of the catalogue part.
 *
 * @param eligible - The entries left, in fill order, that no skip holds back.
 * @param soloUrl - The URL of the entry the fill takes alone first, if any.
 * @param options - The batch's size in entries, and the wants of age as entries (KA5a; none by default).
 * @returns The solo entry, if it is eligible, the wants the batch takes, and the batch's entries in the order they are
 *   fetched.
 */
export const nextFillBatch = (
  eligible: readonly FillEntry[],
  soloUrl: string | undefined,
  options: Readonly<{ size?: number; wanted?: readonly FillEntry[] }> = {},
): Readonly<{ solo?: FillEntry; wanted: readonly FillEntry[]; entries: readonly FillEntry[] }> => {
  const { size = fillBatchEntries, wanted = [] } = options;
  const solo = eligible.find((entry) => entry.url === soloUrl);
  const room = size - (solo === undefined ? 0 : 1);
  const wants = wanted.slice(0, room);
  const rest = eligible.filter((entry) => entry !== solo).slice(0, room - wants.length);
  return solo === undefined
    ? { wanted: wants, entries: [...wants, ...rest] }
    : { solo, wanted: wants, entries: [solo, ...wants, ...rest] };
};

/**
 * The fill's next batch and whether a recorded quota stop holds it (OW8, KA5a): the one decision both the fill and the
 * version-state answer make, so Settings names a stop exactly when the fill holds it. The batch is
 * {@link nextFillBatch}'s; its catalogue part is fitted to the headroom by {@link fitHeadroom}, and the wants in the
 * room it leaves, so a want that does not fit never cuts the batch. The stop is judged ({@link quotaStopHolds}) on the
 * catalogue part that fits, or on the wants that fit when that part is empty, so a large want never holds the
 * catalogue back.
 *
 * @param input - The eligible catalogue entries in fill order, the solo candidate's URL, the wants of age as entries,
 *   the batch's size, the storage estimate, and the recorded quota stop with the time to judge it at.
 * @returns The solo entry, if eligible; the wants that fit; the entries that fit, in the order they are fetched; and
 *   whether the recorded stop holds for them.
 */
export const planFillBatch = (
  input: Readonly<{
    eligible: readonly FillEntry[];
    soloUrl: string | undefined;
    wanted?: readonly FillEntry[];
    size?: number;
    estimate: Readonly<{ usage?: number; quota?: number }> | undefined;
    quotaStop?: Readonly<{ stop: FillRecord['quota']; now: number }>;
  }>,
): Readonly<{ solo?: FillEntry; wanted: readonly FillEntry[]; fitting: readonly FillEntry[]; quotaHolds: boolean }> => {
  const { estimate, quotaStop } = input;
  const { solo, wanted, entries } = nextFillBatch(input.eligible, input.soloUrl, input);
  const catalogue = fitHeadroom(
    entries.filter((entry) => !wanted.includes(entry)),
    estimate,
  );
  const wantsFitting = fitWantsBeside(wanted, roomBeside(estimate, catalogue, headroomFloor));
  const fits: ReadonlySet<FillEntry> = new Set([...catalogue, ...wantsFitting]);
  const bytes = (catalogue.length > 0 ? catalogue : wantsFitting).reduce((sum, entry) => sum + entry.bytes, 0);
  return {
    ...(solo === undefined ? {} : { solo }),
    wanted: wantsFitting,
    fitting: entries.filter((entry) => fits.has(entry)),
    quotaHolds: quotaStop !== undefined && quotaStopHolds(quotaStop.stop, quotaStop.now, { ...estimate, bytes }),
  };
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
    /** Ends the pass at once (safe mode's stop, FP5; OW8's rebuild passes the worker's batch stop). */
    stop?: AbortSignal;
    digest?: (bytes: ArrayBuffer, length: number) => Promise<string>;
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
    ...(input.stop === undefined ? {} : { stop: input.stop }),
    ...(input.digest === undefined ? {} : { digest: input.digest }),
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
      case 'network':
      case 'strike': {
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
    rejected: report.outcomes.some(
      (outcome) => outcome.kind === 'network' || outcome.kind === 'aborted' || outcome.kind === 'strike',
    ),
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

const listKey = (origin: string, buildId: number): string => recordKey(origin, `${versionListPath}${String(buildId)}`);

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
  const activeKey = recordKey(origin, activeVersionPath);
  const previousKey = recordKey(origin, previousVersionPath);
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
  const listPrefix = recordKey(origin, versionListPath);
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
/** The headroom kept free under a quota: the larger of {@link headroomFraction} of it and {@link headroomMinimumBytes}. */
const headroomFloor = (quota: number): number => Math.max(quota * headroomFraction, headroomMinimumBytes);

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
  /**
   * A network error: taken again by a later batch. `request` when the fetch rejected before any response, `body` when
   * the body or the write failed after a 200; only the first can become a strike (OW7, Failure classes).
   */
  | Readonly<{ kind: 'network'; entry: FillEntry; reason: string; stage: 'request' | 'body' }>
  /**
   * A selective failure (OW7, Failure classes): the fetch rejected before any response, and again on its retry, while
   * the witness answered both times. Two strikes in one worker start make the entry `blocked`.
   */
  | Readonly<{ kind: 'strike'; entry: FillEntry; reason: string }>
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
 * whole or settled (OW7: a file this browser refuses does not keep every later update from its diff), this is not a
 * retry of a cut install of the same build (its "boot tier stored" record is already written), and `Save-Data` is off
 * or the person's request is stored (`offline-request.ts`).
 *
 * @param input - The retry, whether the active version's whole or settled record is stored, and the `Save-Data` check,
 *   read last.
 * @returns `true` when the diff batch runs.
 */
export const runsDiffBatch = async (
  input: Readonly<{ retry: boolean; activeHeld: boolean; saveDataBlocks: () => Promise<boolean> }>,
): Promise<boolean> => !input.retry && input.activeHeld && !(await input.saveDataBlocks());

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

/** How long the witness may take before it counts as no answer (OW7, Failure classes). Milliseconds. */
export const witnessTimeout = 5000;

/** The most rejected entries one batch retries after its witness answers (OW7, Failure classes). */
export const strikeRetryLimit = 20;

/**
 * The witness (OW7, Failure classes): a request that tells whether the link is up, so a rejected fetch can be told from
 * being offline. True for any HTTP answer. It is aborted by `signal` after {@link witnessTimeout} or at the batch's
 * abort bound.
 */
export type Witness = (signal: AbortSignal) => Promise<boolean>;

/** Whether a response is HTML, by its `Content-Type`. */
const isHtmlAnswer = (response: Response): boolean =>
  (response.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() === 'text/html';

/** Whether a catalogue entry is a document: its path ends in `.html`, as every shell and offline document's does. */
const isDocumentUrl = (url: string): boolean => {
  try {
    return new URL(url, 'https://tau.invalid').pathname.endsWith('.html');
  } catch {
    return false;
  }
};

/** What a gated write answered: stored, or refused for good (`stopped`). */
export type GatedWrite = (cacheKey: string, response: Response) => Promise<'stored' | 'stopped'>;

/**
 * A batch's write: a gated write, or the fill's write of a wanted pack file (KA5a), which also answers `mismatch` when the
 * bytes fail the listed digest.
 */
export type BatchWrite = (cacheKey: string, response: Response) => Promise<'stored' | 'stopped' | 'mismatch'>;

/**
 * Run one bounded batch over an ordered pool (Bounded, Checked bytes): at most {@link fillConcurrency} fetches at once,
 * in order; no fetch starts once `maxEntries` have started, `noNewFetchAfter` has passed, a hold is live or a write was
 * refused; every fetch still running at `abortAfter` is aborted. The clock is absolute from the batch's start: a hold
 * never pauses it. A non-hashed entry is stored only when its bytes' revision equals the one its list gives it. Shared
 * by the install (its boot tier), an update's diff batch and the fill. A `stop` signal (safe mode's stop, FP5) ends the
 * batch at once: no fetch starts after it, and every fetch still running is aborted, so a held fetch never keeps the
 * worker's event, and with it an install that blocks the page's unregistration, alive.
 *
 * **Strikes** (OW7, Failure classes). With a `witness` (the fill passes one; the install's boot tier and the diff batch
 * do not), a pool that ends with fetches that rejected before any response asks the witness once, while the no-new-fetch
 * bound has not passed, no hold is live and the batch is not stopped. If it answers, each such entry (at most
 * {@link strikeRetryLimit}) is fetched once more at once, under the same bounds and the batch's abort signal; one that
 * rejects again before any response while a second witness answers is a `strike`. A batch cut before its retries gives
 * no strike, and a body that fails after a 200 never does.
 *
 * @param input - The entries in order, the bounds, the clock, the hold, the stop, the fetch, the gated write and the
 *   witness.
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
    write: BatchWrite;
    digest?: (bytes: ArrayBuffer, length: number) => Promise<string>;
    witness?: Witness;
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
    let response: Response;
    try {
      response = await input.fetchEntry(entry, controller.signal);
    } catch (error) {
      if (controller.signal.aborted) {
        return { kind: 'aborted', entry };
      }
      // A rejected fetch, before any response, is a network error unless the witness proves the link up.
      return error instanceof TypeError
        ? { kind: 'network', entry, reason: describe(error), stage: 'request' }
        : { kind: 'refused', entry, reason: describe(error) };
    }
    try {
      if (response.status !== 200 || response.redirected) {
        return { kind: 'refused', entry, reason: `answered ${String(response.status)}` };
      }
      if (isHtmlAnswer(response) && !isDocumentUrl(entry.url)) {
        // An HTML fallback (a host's 200 for a missing file) under an asset name: never stored (OW8, FL8).
        return { kind: 'refused', entry, reason: 'answered text/html' };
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
      return written === 'mismatch' ? { kind: 'mismatch', entry } : { kind: 'stored', entry };
    } catch (error) {
      if (isQuotaError(error)) {
        quota = true;
        return { kind: 'quota', entry };
      }
      if (controller.signal.aborted) {
        return { kind: 'aborted', entry };
      }
      // A body or a write that failed after a 200 is a network error, never a strike; anything else is refused.
      return error instanceof TypeError
        ? { kind: 'network', entry, reason: describe(error), stage: 'body' }
        : { kind: 'refused', entry, reason: describe(error) };
    }
  };
  /** Whether a witness or a retry may start now: inside the no-new-fetch bound, with no hold, stop or quota error. */
  const mayProbe = (): boolean =>
    !stopped &&
    !quota &&
    !controller.signal.aborted &&
    input.clock.now() - started < noNewFetchAfter &&
    input.isHeld?.() !== true;
  /** Ask the witness, when one may start: true only for an answer within {@link witnessTimeout}. */
  const witnessAnswers = async (): Promise<boolean> => {
    const { witness } = input;
    if (witness === undefined || !mayProbe()) {
      return false;
    }
    const probe = new AbortController();
    const abortProbe = (): void => {
      probe.abort();
    };
    controller.signal.addEventListener('abort', abortProbe, { once: true });
    let cancel: () => void = () => undefined;
    try {
      return await new Promise<boolean>((resolve) => {
        cancel = input.clock.setTimer(witnessTimeout, () => {
          probe.abort();
          resolve(false);
        });
        // async-iife: bootstrap -- the witness settles the promise above; a rejection counts as no answer.
        void (async () => {
          try {
            const answered = await witness(probe.signal);
            resolve(answered && !probe.signal.aborted);
          } catch {
            resolve(false);
          }
        })();
      });
    } finally {
      cancel();
      controller.signal.removeEventListener('abort', abortProbe);
    }
  };
  const rejectedBeforeResponse = (indices: readonly number[]): number[] =>
    indices.filter((index) => {
      const outcome = outcomes[index];
      return outcome?.kind === 'network' && outcome.stage === 'request';
    });
  /** The strike rule (OW7): one witness, one retry of each rejected entry, and a second witness for the strikes. */
  const strike = async (): Promise<void> => {
    const rejected = rejectedBeforeResponse(outcomes.map((_, index) => index)).slice(0, strikeRetryLimit);
    if (rejected.length === 0 || !(await witnessAnswers())) {
      return;
    }
    const retried: number[] = [];
    let cursor = 0;
    const retryLane = async (): Promise<void> => {
      while (cursor < rejected.length && mayProbe()) {
        const index = rejected[cursor];
        cursor += 1;
        const outcome = index === undefined ? undefined : outcomes[index];
        if (index !== undefined && outcome !== undefined) {
          // oxlint-disable-next-line no-await-in-loop -- A lane runs one retry at a time, in order.
          outcomes[index] = await runOne(outcome.entry);
          retried.push(index);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, concurrency) }, async () => retryLane()));
    const again = rejectedBeforeResponse(retried);
    if (again.length === 0 || !(await witnessAnswers())) {
      return;
    }
    for (const index of again) {
      const outcome = outcomes[index];
      if (outcome?.kind === 'network') {
        outcomes[index] = { kind: 'strike', entry: outcome.entry, reason: outcome.reason };
      }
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
    await strike();
  } finally {
    cancelAbort();
    input.stop?.removeEventListener('abort', onStop);
  }
  return { outcomes, stopped, ended: ended ?? 'done' };
};

/**
 * Why an entry is skipped (OW7, Failure classes): `blocked`, two strikes; `refused`, an HTTP error or a refused write
 * twice; `slow`, its solo fetch was aborted at the bound, or its body failed after a 200 for the
 * {@link bodyFailureLimit}th time (OW8). `blocked` and `refused` last a worker start; `slow` is recorded in the fill
 * record and lasts 24 hours (OW8, Skips that last).
 */
export type SkipReason = MissingReason | 'slow';

/** The failed bodies after a 200 that make an entry `slow` (OW8, Skips that last). */
export const bodyFailureLimit = 5;

/** How long a `slow` entry and a quota stop are kept (OW8, Skips that last). Milliseconds. */
export const fillSkipTtl = 24 * 60 * 60 * 1000;

/**
 * What one worker start remembers about the catalogue's failures (Retry, Bounded, OW7's Failure classes): a file that
 * failed with a non-network error is tried at most once more, then skipped as `refused` (a hashed file) or superseded (a
 * non-hashed one the server no longer serves, which is also counted `unserved`: OW8, item 4); an entry with two strikes
 * is skipped as `blocked`; an entry aborted twice is fetched alone at the start of the next batch, and skipped as
 * `slow` if that solo fetch is aborted too; an entry whose body fails after a 200 is counted, and skipped as `slow` at
 * the {@link bodyFailureLimit}th failure. Any other network error only waits for a later batch. Kept in memory: a worker
 * restart forgets it, except what the whole, settled and fill records seed.
 */
export type FillTracker = Readonly<{
  /** Record a batch's outcomes; `solo` is the entry the batch fetched alone, if any. */
  record: (outcomes: readonly EntryOutcome[], solo?: string) => void;
  /**
   * Seed this worker start from the whole or the settled record (OW7, How it heals; OW8, item 4): each missing entry is
   * one failure away from its recorded reason (a `blocked` entry one strike, a `refused` one an HTTP error); a
   * superseded entry stays so, except an `unserved` one, which is fetched once more and is one such answer away from
   * superseded again.
   */
  seed: (
    record: Readonly<{
      superseded: readonly string[];
      unserved?: readonly string[];
      missing?: readonly MissingEntry[];
    }>,
  ) => void;
  /** Seed the `slow` entries still skipped and the failed-body counts from the fill record (OW8). */
  seedSkips: (skips: Readonly<{ slow: readonly string[]; bodyFailures: ReadonlyMap<string, number> }>) => void;
  /** Whether an entry is skipped until the worker restarts. */
  isSkipped: (url: string) => boolean;
  /** Why an entry is skipped, or `undefined` when it is not. */
  skipReason: (url: string) => SkipReason | undefined;
  /** The entries found superseded this worker start. */
  superseded: () => ReadonlySet<string>;
  /** The superseded entries that were twice answered other than a plain 200, not found to mismatch (OW8, item 4). */
  unserved: () => ReadonlySet<string>;
  /** The entries skipped as `slow`. */
  slow: () => readonly string[];
  /** The failed-body count of each entry that has one. */
  bodyFailures: () => ReadonlyMap<string, number>;
  /** The entry the next batch fetches alone, if one was aborted twice. */
  soloCandidate: () => string | undefined;
}>;

export const createFillTracker = (initialSuperseded: Iterable<string> = []): FillTracker => {
  const refusals = new Map<string, number>();
  const strikes = new Map<string, number>();
  const aborts = new Map<string, number>();
  const bodies = new Map<string, number>();
  const skipped = new Map<string, SkipReason>();
  const superseded = new Set<string>(initialSuperseded);
  const unserved = new Set<string>();
  let solo: string | undefined;
  /** An HTTP error or a refused write: the second skips a hashed entry as `refused`, supersedes a non-hashed one. */
  const refuse = (entry: FillEntry): void => {
    const count = (refusals.get(entry.url) ?? 0) + 1;
    refusals.set(entry.url, count);
    if (count < 2) {
      return;
    }
    if (entry.revision === undefined) {
      skipped.set(entry.url, 'refused');
    } else {
      superseded.add(entry.url);
      unserved.add(entry.url);
    }
  };
  /** A body that failed after a 200 (OW8): the {@link bodyFailureLimit}th makes the entry `slow`. */
  const countBody = (url: string): void => {
    const count = (bodies.get(url) ?? 0) + 1;
    if (count >= bodyFailureLimit) {
      bodies.delete(url);
      skipped.set(url, 'slow');
    } else {
      bodies.set(url, count);
    }
  };
  return {
    record: (outcomes, soloUrl) => {
      for (const outcome of outcomes) {
        const { url } = outcome.entry;
        switch (outcome.kind) {
          case 'mismatch': {
            superseded.add(url);
            unserved.delete(url);
            break;
          }
          case 'refused': {
            refuse(outcome.entry);
            break;
          }
          case 'strike': {
            const count = (strikes.get(url) ?? 0) + 1;
            strikes.set(url, count);
            if (count >= 2) {
              skipped.set(url, 'blocked');
            }
            break;
          }
          case 'network': {
            if (outcome.stage === 'body') {
              countBody(url);
            }
            break;
          }
          case 'aborted': {
            if (url === soloUrl) {
              skipped.set(url, 'slow');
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
            bodies.delete(url);
            refusals.delete(url);
            superseded.delete(url);
            unserved.delete(url);
            break;
          }
          default: {
            break;
          }
        }
      }
    },
    seed: (record) => {
      for (const url of record.superseded) {
        superseded.add(url);
      }
      for (const url of record.unserved ?? []) {
        // Fetched once more in this worker start: one more answer other than a plain 200 supersedes it again.
        superseded.delete(url);
        refusals.set(url, Math.max(refusals.get(url) ?? 0, 1));
      }
      for (const { url, reason } of record.missing ?? []) {
        const counts = reason === 'blocked' ? strikes : refusals;
        counts.set(url, Math.max(counts.get(url) ?? 0, 1));
      }
    },
    seedSkips: (skips) => {
      for (const url of skips.slow) {
        skipped.set(url, 'slow');
      }
      for (const [url, count] of skips.bodyFailures) {
        bodies.set(url, Math.max(bodies.get(url) ?? 0, count));
      }
    },
    isSkipped: (url) => skipped.has(url),
    skipReason: (url) => skipped.get(url),
    superseded: () => superseded,
    unserved: () => unserved,
    slow: () => [...skipped].flatMap(([url, reason]) => (reason === 'slow' ? [url] : [])),
    bodyFailures: () => bodies,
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
  let room = estimate.quota - (estimate.usage ?? 0) - headroomFloor(estimate.quota);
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
  settled: (origin: string, buildId: number): string => recordKey(origin, `${versionSettledPath}${String(buildId)}`),
  fill: (origin: string, buildId: number): string => recordKey(origin, `${fillRecordPath}${String(buildId)}`),
  hold: (origin: string, nonce: string): string => recordKey(origin, `${fillHoldPath}${encodeURIComponent(nonce)}`),
} as const;

/**
 * Activation's bookkeeping of the install records (H2, H3): the "boot tier stored" records of builds that never
 * activated are deleted with their lists, except the record that carries the newest "install started" record's nonce
 * (the install still under way); whole, settled and fill records are kept only for the current and the previous version, and
 * holds whose lease has ended are deleted.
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
  const settledPrefix = recordKey(origin, versionSettledPath);
  const fillPrefix = recordKey(origin, fillRecordPath);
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
    } else if (key.startsWith(settledPrefix) && !activated.has(key.slice(settledPrefix.length))) {
      deletions.push(key);
    } else if (key.startsWith(fillPrefix) && !activated.has(key.slice(fillPrefix.length))) {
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
  /**
   * Whether this worker's registration has a waiting worker: an update that waits to activate (Update rule). No batch
   * starts then, and a batch in hand starts no further fetch (OW8, item 7).
   */
  isUpdateWaiting?: () => boolean;
  /** Stop for the life of this worker: a quota error. */
  stopForQuota: () => void;
  /** On a quota error, purge the entries only the previous version names. */
  purgePreviousOnly: () => Promise<void>;
  /** Delete one stored entry from the precache and the index (OW8: room for the quota stop's record). */
  removeStored?: (cacheKey: string) => Promise<void>;
  /**
   * Write the whole record (gated) and tell the pages; resolves with whether it was written (OW8, item 6: a refused
   * write is tried again at the next request).
   */
  recordWhole: (superseded: readonly string[], unserved: readonly string[]) => Promise<boolean>;
  /** This build's whole record, read once, at the first request of the worker start (OW8, item 4). */
  readWhole?: () => Promise<VersionWhole | undefined>;
  /**
   * This build's settled record, read once, at the first request of the worker start (OW7, How it heals): its missing
   * entries are tried once more in this start.
   */
  readSettled?: () => Promise<VersionSettled | undefined>;
  /** Write this build's settled record (gated); the worker adds `shells`. Resolves once written or refused. */
  recordSettled?: (settled: Pick<VersionSettled, 'missing' | 'superseded' | 'unserved'>) => Promise<void>;
  /** Delete this build's settled record, after the whole record is written. */
  clearSettled?: () => Promise<void>;
  /** This build's fill record, read once, at the first request of the worker start (OW8, Skips that last). */
  readFillRecord?: () => Promise<FillRecord>;
  /**
   * Change this build's fill record in the worker's one queue of fill-record writes ({@link createFillRecordUpdates}):
   * the fill changes its own fields only (`quota`, `slow`, `bodyFailures`), so the top-up's `bootTopUp` survives.
   * Rejects with the quota error when storage refuses it.
   */
  updateFillRecord?: FillRecordUpdate;
  /** Write a report record (Observability: `quota-stop`, `slow-skip`). Never rejects. */
  report?: (event: OfflineReportEvent, props: OfflineReportProps) => Promise<void>;
  /** The witness each batch passes to {@link runBatch} (OW7, Failure classes). */
  witness?: Witness;
  /**
   * The wanted pack files (KA5a, `service-worker-wants.ts`): taken at the head of a batch once two minutes old, fitted to the headroom
   * apart from the catalogue, and never counted toward whole or settled.
   */
  wants?: FillWants;
  digest?: (bytes: ArrayBuffer, length: number) => Promise<string>;
  batchEntries?: number;
}>;

/** The fill's answer without its message envelope. */
export type FillOutcome = Readonly<{
  result: 'stored' | 'held' | 'network' | 'no-headroom' | 'stopped' | 'nothing-storable' | 'whole' | 'settled';
  stored?: number;
  until?: number;
}>;

/**
 * Whether a fill record's quota stop still holds (OW8, Skips that last): it is lifted after {@link fillSkipTtl}, or
 * once the estimate shows the bytes of the batch that would run next freed since the stop. Without a usage figure only
 * the time lifts it.
 *
 * @param stop - The record's quota stop, or `undefined`.
 * @param now - The time, in epoch milliseconds.
 * @param freed - The storage usage now and the bytes of the next batch, when known.
 * @returns `true` while the stop holds.
 */
export const quotaStopHolds = (
  stop: FillRecord['quota'],
  now: number,
  freed?: Readonly<{ usage?: number; bytes: number }>,
): boolean => {
  if (stop === undefined || now - stop.at >= fillSkipTtl) {
    return false;
  }
  return freed?.usage === undefined || freed.usage > stop.usage - freed.bytes;
};

/**
 * A change to one build's fill record (OW8, Skips that last): `change` gets the record as stored when the write runs and
 * returns the record to write, changing only its caller's own fields. Resolves `stored` or `stopped` (writes stopped,
 * the records gone); rejects with the quota error when storage refuses it, or when the record cannot be read.
 */
export type FillRecordUpdate = (change: (current: FillRecord) => FillRecord) => Promise<'stored' | 'stopped'>;

/**
 * The worker's one queue of writes to its build's fill record (OW8, review round 3): the fill and the boot-tier top-up
 * run side by side and each writes the record, so each write is a read-modify-write that runs after the one before it
 * settles and reads the record again inside it. A write that rejects ends only its own turn.
 *
 * @param io - Read this build's stored fill record; write it.
 * @returns The update.
 */
export const createFillRecordUpdates = (
  io: Readonly<{ read: () => Promise<FillRecord>; write: (record: FillRecord) => Promise<'stored' | 'stopped'> }>,
): FillRecordUpdate => {
  let last: Promise<unknown> = Promise.resolve();
  return async (change) => {
    const turn = (async () => {
      await last;
      return io.write(change(await io.read()));
    })();
    last = (async () => {
      try {
        await turn;
      } catch {
        // A refused or failed write ends its own turn only; the next one runs.
      }
    })();
    return turn;
  };
};

/**
 * The skips a fill record seeds into a worker start's tracker (OW8, Skips that last): its `slow` entries recorded less
 * than {@link fillSkipTtl} ago, and its failed-body counts. The fill and the version-state answer seed from it alike.
 *
 * @param record - The fill record.
 * @param now - The time, in epoch milliseconds.
 * @returns The skips, as {@link FillTracker.seedSkips} takes them.
 */
export const fillRecordSkips = (
  record: FillRecord,
  now: number,
): Readonly<{ slow: readonly string[]; bodyFailures: ReadonlyMap<string, number> }> => ({
  slow: record.slow.filter((item) => now - item.at < fillSkipTtl).map((item) => item.url),
  bodyFailures: new Map(record.bodyFailures.map((item) => [item.url, item.count])),
});

/**
 * Write a quota stop's record, making room for it from the batch's own entries (OW8, Skips that last; SQ3): when the
 * write is refused by the quota, the entries this batch stored are deleted, newest first, until it is written.
 *
 * @param input - The record's write, the batch's stored keys in the order they were stored, and the deletion.
 * @returns Whether the record was written, and the keys deleted to make room.
 */
export const writeQuotaStop = async (
  input: Readonly<{
    write: () => Promise<'stored' | 'stopped'>;
    stored: readonly string[];
    remove: (cacheKey: string) => Promise<void>;
  }>,
): Promise<Readonly<{ written: boolean; removed: readonly string[] }>> => {
  const removed: string[] = [];
  const left = [...input.stored];
  for (;;) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- each attempt follows the deletion that made room for it.
      return { written: (await input.write()) === 'stored', removed };
    } catch (error) {
      const newest = left.pop();
      if (!isQuotaError(error) || newest === undefined) {
        return { written: false, removed };
      }
      // oxlint-disable-next-line no-await-in-loop -- one entry at a time, newest first, until the record fits.
      await input.remove(newest);
      removed.push(newest);
    }
  }
};

/**
 * The fill (Fill): one batch at a time per worker, on a page's request. A request that arrives during a batch joins it
 * and gets that batch's answer. Each batch takes the next entries the precache does not hold, in fill order, so a cut
 * batch loses only its unfinished entries. The worker answers each request with a reason ({@link FillOutcome}).
 *
 * **Settled** (OW7): when every remaining entry is skipped as `blocked` or `refused`, the fill writes the settled record
 * and answers `settled`. A batch that gave a strike and did not settle answers `stored`, never `network`, whatever it
 * stored: the page then asks again at idle, so the second strike falls in the same worker start. At the first request
 * of a worker start the settled record seeds the tracker, so each missing entry is tried once more; once none is left,
 * the whole record is written and the settled record deleted after it.
 *
 * **Recorded skips** (OW8). At the first request of a worker start the whole record seeds the superseded entries (an
 * `unserved` one is fetched once more) and the fill record seeds the `slow` entries younger than 24 hours, the
 * failed-body counts and a quota stop. A quota stop is recorded after the purge, with room made from the batch's own
 * entries; while it holds, the fill answers `stopped`. A batch in hand starts no further fetch once an update waits.
 *
 * **Wants** (KA5a, Packs, step 4). A want this worker's list does not name is deleted before the batch, with no fetch.
 * One at least two minutes old goes at the head of the batch (after a solo entry), fitted to the headroom apart
 * from the catalogue's entries, fetched as a hashed catalogue file is and stored through the first-use write. Stored, it
 * is deleted; failing its check, or classed `refused`, `blocked` or `slow` by its own tracker (the strike rule included;
 * aborted twice counts as `slow`, since a want is never fetched alone), it is rewritten as dropped and reported. Wants
 * never count toward whole or settled. A batch that tried a want is answered as any batch; with nothing else to do, a
 * fill whose only wants are too young answers `held` until the first comes of age.
 *
 * @param deps - The worker's catalogue, index, clock, holds, storage estimate, network and gated writes.
 * @returns The request handler.
 */
export const createFill = (deps: FillDeps): (() => Promise<FillOutcome>) => {
  const order = fillOrder(deps.entries);
  let running: Promise<FillOutcome> | undefined;
  /** The whole record last written or read this worker start, as JSON: an unchanged one is not written again. */
  let wholeWritten: string | undefined;
  let seeded = false;
  /** The settled record last written this worker start, as JSON: an unchanged one is not written again. */
  let settledWritten: string | undefined;
  /** This build's fill record as this worker start holds it (OW8). */
  let fillRecord: FillRecord = { slow: [], bodyFailures: [] };
  /** The wants' reading and ends (KA5a), with their own tracker: apart from the catalogue's, so no record lists one. */
  const wantRun =
    deps.wants === undefined
      ? undefined
      : createWantRun<EntryOutcome>({
          wants: deps.wants,
          tracker: createFillTracker(),
          ...(deps.report === undefined ? {} : { report: deps.report }),
        });
  const remaining = (): FillEntry[] => {
    const superseded = deps.tracker.superseded();
    return order.filter((entry) => !deps.isStored(entry.cacheKey) && !superseded.has(entry.url));
  };
  const whole = async (): Promise<FillOutcome> => {
    const superseded = [...deps.tracker.superseded()];
    const unserved = superseded.filter((url) => deps.tracker.unserved().has(url));
    const json = JSON.stringify({ superseded, unserved });
    if (json !== wholeWritten && (await deps.recordWhole(superseded, unserved))) {
      wholeWritten = json;
      // Whole first, then the settled record goes: a reader that finds both takes whole.
      await deps.clearSettled?.();
    }
    return { result: 'whole' };
  };
  /** The missing entries when every remaining one is `blocked` or `refused`, otherwise `undefined`. */
  const settledMissing = (left: readonly FillEntry[]): MissingEntry[] | undefined => {
    const missing: MissingEntry[] = [];
    for (const entry of left) {
      const reason = deps.tracker.skipReason(entry.url);
      if (reason !== 'blocked' && reason !== 'refused') {
        return undefined;
      }
      missing.push({ url: entry.url, reason });
    }
    return missing.length === 0 ? undefined : missing;
  };
  const settle = async (missing: readonly MissingEntry[]): Promise<FillOutcome> => {
    const superseded = [...deps.tracker.superseded()];
    const record = {
      missing,
      superseded,
      unserved: superseded.filter((url) => deps.tracker.unserved().has(url)),
    };
    const json = JSON.stringify(record);
    if (json !== settledWritten) {
      await deps.recordSettled?.(record);
      settledWritten = json;
    }
    return { result: 'settled' };
  };
  /**
   * The stored record with the fill's own fields as it holds them in memory: the top-up's `bootTopUp` is kept as stored.
   */
  const withOwnFields = (current: FillRecord): FillRecord => ({
    ...(fillRecord.quota === undefined ? {} : { quota: fillRecord.quota }),
    slow: fillRecord.slow,
    bodyFailures: fillRecord.bodyFailures,
    ...(current.bootTopUp === undefined ? {} : { bootTopUp: current.bootTopUp }),
  });
  /** Write the fill record when it changed; a refusal keeps it in memory, to be written with the next change. */
  const persistFillRecord = async (next: FillRecord): Promise<void> => {
    const changed = JSON.stringify(next) !== JSON.stringify(fillRecord);
    fillRecord = next;
    if (changed) {
      try {
        await deps.updateFillRecord?.(withOwnFields);
      } catch {
        // Refused (the quota): the skips still hold in this worker start.
      }
    }
  };
  const seed = async (): Promise<void> => {
    if (seeded) {
      return;
    }
    seeded = true;
    const [wholeRecord, settled, stored] = await Promise.all([
      deps.readWhole?.(),
      deps.readSettled?.(),
      deps.readFillRecord?.(),
    ]);
    if (wholeRecord !== undefined) {
      deps.tracker.seed(wholeRecord);
      wholeWritten = JSON.stringify({ superseded: wholeRecord.superseded, unserved: wholeRecord.unserved });
    } else if (settled !== undefined) {
      deps.tracker.seed(settled);
    }
    if (stored !== undefined) {
      fillRecord = stored;
      deps.tracker.seedSkips(fillRecordSkips(stored, deps.clock.now()));
    }
  };
  /** The fill record after a batch: the tracker's `slow` entries and failed-body counts, each with its time. */
  const recordSkips = async (): Promise<void> => {
    const now = deps.clock.now();
    const slowAt = new Map(fillRecord.slow.map((item) => [item.url, item.at]));
    const slow = deps.tracker.slow().map((url) => ({ url, at: slowAt.get(url) ?? now }));
    const countedAt = new Map(fillRecord.bodyFailures.map((item) => [item.url, item]));
    const bodyFailures = [...deps.tracker.bodyFailures()].map(([url, count]) => {
      const before = countedAt.get(url);
      return { url, count, at: before?.count === count ? before.at : now };
    });
    const newlySlow = slow.filter((item) => !slowAt.has(item.url));
    await persistFillRecord({ ...fillRecord, slow, bodyFailures });
    for (const item of newlySlow) {
      // oxlint-disable-next-line no-await-in-loop -- one report per newly skipped entry, rarely more than one.
      await deps.report?.('slow-skip', { path: item.url });
    }
  };
  /** Record the quota stop (SQ3): after the purge, with room made from this batch's own entries if storage refuses it. */
  const recordQuotaStop = async (stored: readonly string[]): Promise<void> => {
    const estimate = await deps.estimate();
    const next: FillRecord = { ...fillRecord, quota: { usage: estimate?.usage ?? 0, at: deps.clock.now() } };
    const { updateFillRecord } = deps;
    fillRecord = next;
    if (updateFillRecord === undefined) {
      return;
    }
    const { written, removed } = await writeQuotaStop({
      write: async () => updateFillRecord(withOwnFields),
      stored,
      remove: async (cacheKey) => {
        await deps.removeStored?.(cacheKey);
      },
    });
    await deps.report?.('quota-stop', {
      usage: estimate?.usage ?? 0,
      quota: estimate?.quota ?? 0,
      recorded: written,
      removed: removed.length,
    });
  };
  /**
   * The answer to a batch that ran: whole, settled, stored, or `network` when it stored nothing for that reason. A batch
   * that tried a want (KA5a) is answered as any batch, the catalogue's settled record written all the same.
   */
  const answerAfter = async (
    outcomes: readonly EntryOutcome[],
    stored: number,
    triedWants: boolean,
  ): Promise<FillOutcome> => {
    const after = remaining();
    let settled: FillOutcome | undefined;
    if (after.length === 0) {
      await whole();
    } else {
      const missing = settledMissing(after);
      if (missing !== undefined) {
        settled = await settle(missing);
        if (!triedWants) {
          return settled;
        }
      }
    }
    // A strike answers `stored` whatever the batch stored: `network` would start the page's backoff, the idle worker
    // would be stopped meanwhile, and its strikes forgotten before the second one could fall (OW7).
    if (stored > 0 || outcomes.some(({ kind }) => kind === 'strike')) {
      return { result: 'stored', stored };
    }
    const failures = outcomes.filter(({ kind }) => kind !== 'stored');
    const onlyNetwork = failures.length > 0 && failures.every(({ kind }) => kind === 'network');
    if (settled !== undefined) {
      return onlyNetwork ? { result: 'network' } : settled;
    }
    // Every remaining entry skipped (a body that kept failing is now `slow`): asking again would fetch nothing (OW8).
    if (!(triedWants && onlyNetwork) && after.length > 0 && after.every((entry) => deps.tracker.isSkipped(entry.url))) {
      return { result: 'nothing-storable' };
    }
    if (onlyNetwork) {
      return { result: 'network' };
    }
    return { result: 'stored', stored: 0 };
  };
  /** Run a batch's fitting entries: the solo entry alone first, then the rest under the batch's remaining bounds. */
  const runFitting = async (
    fitting: readonly FillEntry[],
    solo: FillEntry | undefined,
    write: BatchWrite,
  ): Promise<Readonly<{ outcomes: EntryOutcome[]; report: BatchReport | undefined }>> => {
    const started = deps.clock.now();
    const outcomes: EntryOutcome[] = [];
    let report: BatchReport | undefined;
    const common = {
      clock: deps.clock,
      // A batch in hand starts no further fetch once an update waits (OW8, item 7; H5).
      isHeld: () => deps.isHeld() || deps.isUpdateWaiting?.() === true,
      ...(deps.stop === undefined ? {} : { stop: deps.stop }),
      fetchEntry: deps.fetchEntry,
      write,
      ...(deps.digest === undefined ? {} : { digest: deps.digest }),
      ...(deps.witness === undefined ? {} : { witness: deps.witness }),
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
    return { outcomes, report };
  };
  /** The pending wants of age, as entries, and when each younger one comes of age (KA5a). */
  const wantsInHand = async () => wantsOfAge((await wantRun?.read()) ?? [], deps.clock.now());
  /** The next batch and whether a recorded quota stop holds it ({@link planFillBatch}: the version-state answer's too). */
  const composeBatch = async (eligible: readonly FillEntry[], ofAge: readonly FillEntry[]) => {
    const plan = planFillBatch({
      eligible,
      soloUrl: deps.tracker.soloCandidate(),
      wanted: ofAge,
      size: deps.batchEntries ?? fillBatchEntries,
      estimate: await deps.estimate(),
      ...(fillRecord.quota === undefined ? {} : { quotaStop: { stop: fillRecord.quota, now: deps.clock.now() } }),
    });
    return { ...plan, wantKeys: new Set(plan.wanted.map((entry) => entry.cacheKey)) };
  };
  /**
   * Whether a recorded quota stop still holds for this batch (OW8, Skips that last); one that is lifted (the estimate
   * shows the batch's bytes freed, or a day has passed) leaves the fill record.
   */
  const quotaStopped = async (quotaHolds: boolean): Promise<boolean> => {
    if (fillRecord.quota !== undefined && !quotaHolds) {
      await persistFillRecord({
        slow: fillRecord.slow,
        bodyFailures: fillRecord.bodyFailures,
        ...(fillRecord.bootTopUp === undefined ? {} : { bootTopUp: fillRecord.bootTopUp }),
      });
    }
    return quotaHolds;
  };
  /** The catalogue's own answer when the batch has nothing to fetch; `held` while a want is still too young (KA5a). */
  const asCatalogueStands = async (left: readonly FillEntry[], comesOfAge: readonly number[]): Promise<FillOutcome> => {
    let answer: FillOutcome;
    if (left.length === 0) {
      answer = await whole();
    } else {
      const missing = settledMissing(left);
      answer = missing === undefined ? { result: 'nothing-storable' } : await settle(missing);
    }
    return comesOfAge.length === 0 ? answer : { result: 'held', until: Math.min(...comesOfAge) };
  };
  const batch = async (): Promise<FillOutcome> => {
    /* No batch starts while an update waits: the version it would fill is being replaced, and Chrome activates the
     * waiting worker only in a gap with no event in flight on the active one, which batches asked for back to back
     * never leave. `stopped` ends the pages' requests until the new worker activates, and its own fill goes on. */
    if (deps.isStopped() || deps.isUpdateWaiting?.() === true) {
      return { result: 'stopped' };
    }
    await seed();
    const { ofAge, comesOfAge } = await wantsInHand();
    const left = remaining();
    const eligible = left.filter((entry) => !deps.tracker.isSkipped(entry.url));
    if (eligible.length === 0 && ofAge.length === 0) {
      return asCatalogueStands(left, comesOfAge);
    }
    await deps.refreshHolds?.();
    if (deps.isHeld()) {
      return { result: 'held', until: deps.heldUntil() };
    }
    const { solo, wantKeys, fitting, quotaHolds } = await composeBatch(eligible, ofAge);
    if (fitting.length === 0) {
      return eligible.length === 0 ? asCatalogueStands(left, comesOfAge) : { result: 'no-headroom' };
    }
    if (await quotaStopped(quotaHolds)) {
      return { result: 'stopped' };
    }
    const write = await deps.openWriter();
    if (write === undefined) {
      return { result: 'stopped' };
    }
    const batchWrite = writeThroughWants(write, wantKeys, deps.wants?.store);
    const { outcomes, report } = await runFitting(fitting, solo, batchWrite);
    const isWant = (outcome: EntryOutcome): boolean => wantKeys.has(outcome.entry.cacheKey);
    const catalogueOutcomes = outcomes.filter((outcome) => !isWant(outcome));
    const wantOutcomes = outcomes.filter((outcome) => isWant(outcome));
    deps.tracker.record(catalogueOutcomes, solo?.url);
    const wantsStored = (await wantRun?.end(wantOutcomes)) ?? 0;
    const stored = catalogueOutcomes.flatMap((outcome) => (outcome.kind === 'stored' ? [outcome.entry.cacheKey] : []));
    deps.markStored(stored);
    if (outcomes.some(({ kind }) => kind === 'quota')) {
      deps.stopForQuota();
      await deps.purgePreviousOnly();
      await recordQuotaStop(stored);
      return { result: 'stopped' };
    }
    await recordSkips();
    if (report?.stopped === true || deps.isStopped()) {
      return { result: 'stopped' };
    }
    return answerAfter(outcomes, stored.length + wantsStored, wantOutcomes.length > 0);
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
