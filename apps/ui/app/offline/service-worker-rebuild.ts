/**
 * The worker's once-per-start check of its precache and version records (offline PWA blueprint revision 7, OW8, item 1;
 * Two phases, Rebuild; FL7): the caches can vanish under a live registration (Tau's own sweeps reach that state in
 * Chromium with a second tab open), and only an install creates them otherwise. `service-worker.ts` binds the check to
 * the worker global and runs it at the first navigation or fill request of each worker start; here it takes its I/O as
 * arguments, so it is unit-tested without a worker. Its own module so `service-worker-store.ts` stays within its
 * length.
 */
import type { OfflineReportProps } from '#offline/offline-report.js';
import { activeVersionPath } from '#offline/pwa-messages.js';
import {
  createGatedWriter,
  fillSkipTtl,
  installPrecache,
  quotaStopHolds,
  versionListPath,
  versionRecordKeys,
} from '#offline/service-worker-store.js';
import type {
  FillEntry,
  FillRecordUpdate,
  GatedWrite,
  InstallReport,
  StoreCache,
} from '#offline/service-worker-store.js';
import {
  readBootTierStored,
  readFillRecord,
  readVersionSettled,
  readVersionWhole,
  recordKey,
} from '#offline/version-records.js';

/** Cache Storage as the check uses it: `has`, and `open`, which creates a cache that does not exist. */
export type CheckStorage = Readonly<{
  has: (cacheName: string) => Promise<boolean>;
  open: (cacheName: string) => Promise<StoreCache>;
}>;

/** What the once-per-start check needs from its worker. */
export type StoreCheckDeps = Readonly<{
  origin: string;
  buildId: number;
  precacheName: string;
  versionsName: string;
  /** The boot tier's entries. */
  boot: readonly FillEntry[];
  /** The cache key of every entry of this build's list. */
  cacheKeys: readonly string[];
  /** Cache Storage: `open` is called only inside the gate, after the checks, to recreate an absent cache. */
  caches: CheckStorage;
  /** Whether this worker is `activated` now. */
  isActivated: () => boolean;
  /** Whether this worker may write now (no stop, no deleted cache, still `activated`); read before each write. */
  mayWrite: () => boolean;
  /** The caching stop's gate (`caching.write`): the check and every step run inside it. */
  gate: (run: () => Promise<void>) => Promise<void>;
  /** A gated writer's first refusal: the worker writes no more. */
  onStopped: () => void;
  /** The batch stop signal: a stop that arrives mid-rebuild ends it. */
  stop: AbortSignal;
  /** Whether an update waits: the top-up fetches nothing then. */
  isUpdateWaiting: () => boolean;
  fetchEntry: (entry: FillEntry, signal: AbortSignal) => Promise<Response>;
  now: () => number;
  newNonce: () => string;
  /**
   * Change this build's fill record in the worker's one queue of fill-record writes, which the fill shares: the top-up
   * sets its `bootTopUp` only, over the record as stored when its write runs.
   */
  updateFillRecord: FillRecordUpdate;
  /** The keys the check stored, for the worker's index. */
  onStored?: (cacheKeys: readonly string[]) => void;
  /** Write a `rebuild` report (Observability). Never rejects. */
  report?: (props: OfflineReportProps) => Promise<void>;
  digest?: (bytes: ArrayBuffer, length: number) => Promise<string>;
}>;

/**
 * What the check did: `skipped` (not activated, or writes stopped), `present` (both caches and the record, nothing to
 * top up), `rebuilt` (a cache was absent), `resumed` (both caches, no "boot tier stored" record), `topped-up` (a missing
 * boot-tier entry was fetched).
 */
export type StoreCheckOutcome = 'skipped' | 'present' | 'rebuilt' | 'resumed' | 'topped-up';

/**
 * The once-per-start check of the worker's precache and version records (OW8, item 1; Two phases, Rebuild). If either
 * cache is absent, this build's whole, settled and "boot tier stored" records are deleted, and its fill record's top-up
 * time cleared, in a version records cache that survived, before any cache is created; both caches are opened; the list
 * and the `active` pointer are written (none for build `0`); the boot tier is stored; and the "boot tier stored" record
 * is written with a nonce of its own. A start that finds both caches but not that record takes the rebuild up from the
 * list. A start that finds both and the record tops up the boot tier: with no update waiting, no quota stop recorded
 * and no top-up recorded in the last 24 hours, it fetches the boot-tier entries the precache lacks (those a digest
 * mismatch superseded aside), on handles it opens without creating them, and records the pass's time in the fill record
 * unless a fetch rejected.
 *
 * Every step runs inside the caching stop's gate and only while the worker is `activated`, and the batch stop ends it,
 * so a stop or a newer worker's activation that arrives mid-rebuild leaves nothing created or written after it.
 *
 * The top-up runs after the rest, in a gate call of its own, so a caller can wait for the caches without waiting for
 * it: a fill takes up a missing boot-tier entry itself, and a top-up fetch that never settles must not hold its answer.
 *
 * @param deps - The worker's caches, gate, lifecycle, network and records.
 * @returns The check: it runs once; a call while it was skipped for a worker not yet `activated` runs it again.
 */
export const createStoreCheck = (deps: StoreCheckDeps): StoreCheck => {
  let done: Promise<Readonly<{ outcome: StoreCheckOutcome; topUp?: Promise<boolean> }>> | undefined;
  const { origin, buildId } = deps;
  const live = (): boolean => !deps.stop.aborted && deps.isActivated() && deps.mayWrite();
  const writerFor = (cacheName: string, cache: Pick<StoreCache, 'put'>): GatedWrite =>
    createGatedWriter({
      cacheName,
      cache,
      caches: deps.caches,
      mayWrite: () => !deps.stop.aborted && deps.isActivated() && deps.mayWrite(),
      gate: deps.gate,
      onStopped: deps.onStopped,
    });
  const passBoot = async (
    precache: StoreCache,
    write: GatedWrite,
    entries: readonly FillEntry[],
  ): Promise<InstallReport> => {
    const keys = await precache.keys();
    const stored = new Set(keys.map((request) => request.url));
    const report = await installPrecache({
      items: entries.map((entry) => ({
        url: entry.url,
        cacheKey: entry.cacheKey,
        revisioned: entry.revision !== undefined,
      })),
      stored,
      fetchFile: async () => Response.error(),
      fetchEntry: deps.fetchEntry,
      cache: precache,
      origin,
      write,
      stop: deps.stop,
      ...(deps.digest === undefined ? {} : { digest: deps.digest }),
    });
    deps.onStored?.(report.stored);
    return report;
  };
  /** The list, the pointer, the boot tier and its record: the rebuild from its second step. */
  const rebuildFrom = async (versions: StoreCache, precache: StoreCache): Promise<number | undefined> => {
    const writeRecord = writerFor(deps.versionsName, versions);
    if (buildId !== 0) {
      if (
        (await writeRecord(
          recordKey(origin, `${versionListPath}${String(buildId)}`),
          Response.json([...deps.cacheKeys]),
        )) === 'stopped'
      ) {
        return undefined;
      }
      if ((await writeRecord(recordKey(origin, activeVersionPath), new Response(String(buildId)))) === 'stopped') {
        return undefined;
      }
    }
    if (!live()) {
      return undefined;
    }
    const report = await passBoot(precache, writerFor(deps.precacheName, precache), deps.boot);
    if (!live()) {
      return undefined;
    }
    const nonce = deps.newNonce();
    const written = await writeRecord(versionRecordKeys.bootTierStored(origin, buildId), Response.json({ nonce }));
    return written === 'stored' ? report.stored.length : undefined;
  };
  const topUp = async (versions: StoreCache): Promise<boolean> => {
    if (deps.isUpdateWaiting()) {
      return false;
    }
    const fill = await readFillRecord(versions, origin, buildId);
    if (quotaStopHolds(fill.quota, deps.now())) {
      return false;
    }
    if (fill.bootTopUp !== undefined && deps.now() - fill.bootTopUp < fillSkipTtl) {
      return false;
    }
    const precache = await openExistingIn(deps.caches, deps.precacheName);
    if (precache === undefined) {
      return false;
    }
    const [wholeRecord, settled] = await Promise.all([
      readVersionWhole(versions, origin, buildId),
      readVersionSettled(versions, origin, buildId),
    ]);
    const record = wholeRecord ?? settled;
    const unserved = new Set(record?.unserved ?? []);
    const mismatched = new Set((record?.superseded ?? []).filter((url) => !unserved.has(url)));
    const keys = await precache.keys();
    const held = new Set(keys.map((request) => request.url));
    const missing = deps.boot.filter((entry) => !held.has(entry.cacheKey) && !mismatched.has(entry.url));
    if (missing.length === 0 || !live()) {
      return false;
    }
    const report = await passBoot(precache, writerFor(deps.precacheName, precache), missing);
    if (!report.rejected && live()) {
      const bootTopUp = deps.now();
      try {
        await deps.updateFillRecord((current) => ({ ...current, bootTopUp }));
      } catch {
        // Refused by the quota: the next start tries the top-up again, at the cost of one small answer.
      }
    }
    return true;
  };
  /** Every step but the top-up; `present` with `topUp` set when the caches and the record exist. */
  const check = async (): Promise<Readonly<{ outcome: StoreCheckOutcome; topUp?: true }>> => {
    let outcome: StoreCheckOutcome = 'skipped';
    // A holder, not a `let`: the gate's callback sets it, which a narrowed `let` would hide from the return.
    const due = { topUp: false };
    await deps.gate(async () => {
      if (!live()) {
        return;
      }
      const [hasPrecache, hasVersions] = await Promise.all([
        deps.caches.has(deps.precacheName),
        deps.caches.has(deps.versionsName),
      ]);
      if (!live()) {
        return;
      }
      if (hasPrecache && hasVersions) {
        const versions = await deps.caches.open(deps.versionsName);
        if ((await readBootTierStored(versions, origin, buildId)) === undefined) {
          const precache = await deps.caches.open(deps.precacheName);
          const stored = await rebuildFrom(versions, precache);
          outcome = 'resumed';
          if (stored !== undefined) {
            await deps.report?.({ resumed: true, precache: true, versions: true, stored });
          }
          return;
        }
        outcome = 'present';
        due.topUp = true;
        return;
      }
      if (hasVersions) {
        // The install's records go first: no record may say more than the caches hold.
        const survived = await deps.caches.open(deps.versionsName);
        await Promise.all([
          survived.delete(versionRecordKeys.whole(origin, buildId)),
          survived.delete(versionRecordKeys.settled(origin, buildId)),
          survived.delete(versionRecordKeys.bootTierStored(origin, buildId)),
        ]);
        // A top-up recorded before the precache vanished says nothing of the new one: a boot tier this rebuild could
        // not fetch is topped up at the next start, not a day later.
        try {
          await deps.updateFillRecord(({ bootTopUp: _cleared, ...current }) => current);
        } catch {
          // Refused by the quota: the record keeps its time, and the top-up waits out its 24 hours.
        }
      }
      if (!live()) {
        return;
      }
      const [versions, precache] = await Promise.all([
        deps.caches.open(deps.versionsName),
        deps.caches.open(deps.precacheName),
      ]);
      outcome = 'rebuilt';
      const stored = await rebuildFrom(versions, precache);
      if (stored !== undefined) {
        await deps.report?.({ resumed: false, precache: hasPrecache, versions: hasVersions, stored });
      }
    });
    return due.topUp ? { outcome, topUp: true } : { outcome };
  };
  /** The top-up, in a gate call of its own; whether it fetched. Never rejects: a caller of `stores` does not await it. */
  const runTopUp = async (): Promise<boolean> => {
    let fetched = false;
    try {
      await deps.gate(async () => {
        // Opened without creating it: a sweep since the check leaves the top-up nothing to do.
        const versions = live() ? await openExistingIn(deps.caches, deps.versionsName) : undefined;
        if (versions !== undefined && live()) {
          fetched = await topUp(versions);
        }
      });
    } catch {
      // A failed read or write: the next start tops up again, as after a rejected fetch.
    }
    return fetched;
  };
  const once = async (): Promise<Readonly<{ outcome: StoreCheckOutcome; topUp?: Promise<boolean> }>> => {
    done ??= (async () => {
      const checked = await check();
      if (checked.outcome === 'skipped' && !deps.isActivated() && !deps.stop.aborted) {
        // Not activated yet (a page claimed during activation): the next navigation or fill request checks again.
        done = undefined;
      }
      return checked.topUp === true ? { outcome: checked.outcome, topUp: runTopUp() } : { outcome: checked.outcome };
    })();
    return done;
  };
  return {
    run: async () => {
      const { outcome, topUp: toppedUp } = await once();
      return toppedUp !== undefined && (await toppedUp) ? 'topped-up' : outcome;
    },
    stores: async () => {
      const { outcome } = await once();
      return outcome;
    },
  };
};

/**
 * The once-per-start check (OW8, item 1): `run` waits for every step, the top-up included; `stores` waits for the
 * caches and the rebuild only, and answers `present` while a top-up is still under way.
 */
export type StoreCheck = Readonly<{
  run: () => Promise<StoreCheckOutcome>;
  stores: () => Promise<StoreCheckOutcome>;
}>;

/** A cache that exists, opened; never creates one. */
const openExistingIn = async (caches: CheckStorage, cacheName: string): Promise<StoreCache | undefined> =>
  (await caches.has(cacheName)) ? caches.open(cacheName) : undefined;
