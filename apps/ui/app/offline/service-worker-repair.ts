/**
 * Integrity self-repair (offline PWA blueprint revision 7, OW11; invariant I5; failure mode PK6): the worker replaces a
 * stored wasm that fails the integrity a page's request carries.
 *
 * The wasm loader (`@taucad/runtime`'s `wasm-loader.ts`) fetches every wasm with its registered integrity, so the
 * browser refuses damaged bytes, and then asks once more with `cache: 'reload'`. Online the worker gives that request no
 * answer (`wasmStepAside` in `service-worker-routing.ts`), so the network's copy loads, and hands the copy it would have
 * answered with to {@link createRepair}'s `check`. The cache mode is no evidence of damage (a context with the cache
 * disabled over DevTools sends every request as `reload`), so:
 *
 * - The copy is first checked against the request's own integrity (`event.request.integrity`). A request with none
 *   starts nothing. A copy that passes is left as it is, nothing is downloaded, and that URL is not checked again in
 *   this worker start.
 * - Only a copy that fails is replaced: the worker fetches the file itself (`no-store`, no credentials), checks the bytes
 *   against the same integrity and the store's own check (a non-hashed precache entry's revision; a pack file's listed
 *   length and digest; for a hashed entry a 200 that is not HTML), and overwrites its copy.
 *
 * **Bounds and guards.** One check or replacement per URL at a time. Only an activated worker with no stop starts one.
 * A precache write goes through a gated write on the existing precache (`openPrecacheWriter`, itself opened only under
 * the caching gate while the worker may write), never `caches.open`; a blob is written by its digest key
 * ({@link blobKey}) under the store lock held shared, inside the caching gate, so this module edits neither the store
 * nor the route module. No fetch starts once the worker's stop has fired. The fetch ends at {@link repairAbortAfter} (the fill's abort
 * bound) and on the worker's stop signal. A replacement that ended with an HTTP answer, or was aborted at the bound, is
 * recorded with its time at {@link repairRecordPath} in the version records (at most {@link repairRecordLimit} URLs,
 * the oldest dropped), and the URL starts none again within {@link repairRetryAfter}: stored bytes that keep failing
 * cost one download a day, not one per load. The cooldown is kept in memory before the record is written, so a record
 * the browser refuses still holds it for the rest of the worker start. A 200 whose body fails before the bound is an
 * HTTP answer. One whose fetch rejected (offline, refused to the worker) is not recorded.
 *
 * Takes its I/O as arguments, as `service-worker-store.ts` does, so it runs without a worker in its tests.
 */
import { uint8ArrayToBase64 } from 'uint8array-extras';
import { contentRevision, fillAbortAfter, revisionOfCacheKey } from '#offline/service-worker-store.js';
import type { FillClock, GatedWrite } from '#offline/service-worker-store.js';
import { blobKey, kernelBlobCacheName, kernelPackStoreLockName } from '#offline/kernel-pack-store.js';
import type { KernelRoute } from '#offline/kernel-pack-route.js';
import type { OfflineReportEvent, OfflineReportProps } from '#offline/offline-report.js';

/** Where the version records (`tau-versions-v3`) keep the replacements of the last day: a path no deploy serves. */
export const repairRecordPath = '/__tau/repairs';

/** The most URLs the record keeps; the oldest are dropped. */
export const repairRecordLimit = 50;

/** Milliseconds after a recorded replacement before the same URL may start another. */
export const repairRetryAfter = 24 * 60 * 60 * 1000;

/** Milliseconds a replacement's fetch may run: the fill's abort bound. */
export const repairAbortAfter = fillAbortAfter;

/** The record: each URL whose replacement ended with an HTTP answer or at the bound, and when (epoch milliseconds). */
export type RepairRecord = Readonly<{ repairs: ReadonlyArray<Readonly<{ url: string; at: number }>> }>;

/** The copy a check reads and a replacement overwrites. */
export type RepairCopy =
  /** A precache entry, by its cache key (a non-hashed one carries its revision). */
  | Readonly<{ kind: 'precache'; key: string }>
  /** A kernel pack blob, by the route that lists it. */
  | Readonly<{ kind: 'blob'; route: KernelRoute }>;

/** One request's facts: the URL, its integrity (`event.request.integrity`, empty when none) and the copy. */
export type RepairTarget = Readonly<{ url: string; integrity: string; copy: RepairCopy }>;

/**
 * How a check ended. `skipped`: the worker may not start one. `no-integrity`: the request carried none. `checked`: the
 * URL passed earlier in this start. `busy`: one runs for it. `recent`: one was recorded within the day. `not-held`:
 * the copy is gone. `intact`: it passed. `replaced`, `refused` (not a 200, HTML, a body that failed before the bound, or
 * the write was refused), `mismatch`
 * (the fetched bytes failed a check), `aborted` (at the bound): recorded. `rejected`: the fetch rejected, not recorded.
 * `stopped`: the worker stopped or the cache went, nothing written or recorded.
 */
export type RepairOutcome =
  | 'skipped'
  | 'no-integrity'
  | 'checked'
  | 'busy'
  | 'recent'
  | 'not-held'
  | 'intact'
  | 'replaced'
  | 'refused'
  | 'mismatch'
  | 'aborted'
  | 'rejected'
  | 'stopped';

/** What the repair takes from its worker. */
export type RepairDeps = Readonly<{
  /** The worker's origin. */
  origin: string;
  /** The precache's name, which the copy of a precache entry is read from. */
  precacheName: string;
  /** Cache Storage: the copy's read, and the blob cache's, which is opened only when it exists. */
  caches: Pick<CacheStorage, 'has' | 'open' | 'match'>;
  /** Web Locks: a blob's write holds the store lock shared. */
  locks: Pick<LockManager, 'request'>;
  /** Whether this worker may start a check: activated, with no stop and its storage not cleared. */
  mayStart: () => boolean;
  /** Whether this worker may still write: read again inside the gate. */
  mayWrite: () => boolean;
  /** The caching stop's gate, which a stop waits for. */
  gate: (write: () => Promise<void>) => Promise<void>;
  /** A gated write on the existing precache, or `undefined` when it is gone or writes are stopped. */
  openPrecacheWriter: () => Promise<GatedWrite | undefined>;
  /** The network. */
  fetchFile: (url: string, init: RequestInit) => Promise<Response>;
  /** The stored record (empty when none). */
  readRecord: () => Promise<RepairRecord>;
  /** Write the record. */
  writeRecord: (record: RepairRecord) => Promise<'stored' | 'stopped'>;
  /** Write a report record (`offline-report.ts`, through the worker's helper). */
  report: (event: OfflineReportEvent, props: OfflineReportProps) => Promise<void>;
  /** The clock and its timer. */
  clock: FillClock;
  /** The worker's stop (safe mode's): ends a running fetch. */
  stop: AbortSignal;
}>;

const subtleAlgorithms: Readonly<Record<string, string>> = { sha256: 'SHA-256', sha384: 'SHA-384', sha512: 'SHA-512' };
const algorithmRank: Readonly<Record<string, number>> = { sha256: 1, sha384: 2, sha512: 3 };

/**
 * Whether bytes pass a Subresource Integrity value, as the browser reads one: only the tokens of the strongest algorithm
 * it names count, and any of them matching passes.
 *
 * @param bytes - The bytes.
 * @param integrity - The value (`sha384-…`, tokens separated by white space; options after `?` are ignored).
 * @returns Whether they pass, or `undefined` when the value names no supported digest.
 */
export const matchesIntegrity = async (bytes: ArrayBuffer, integrity: string): Promise<boolean | undefined> => {
  const tokens = integrity.split(/\s+/u).flatMap((token) => {
    const [, algorithm, base64] = /^(sha256|sha384|sha512)-([\w+/=-]+)(?:\?.*)?$/u.exec(token) ?? [];
    return algorithm === undefined || base64 === undefined ? [] : [{ algorithm, base64 }];
  });
  if (tokens.length === 0) {
    return undefined;
  }
  const strongest = Math.max(...tokens.map((token) => algorithmRank[token.algorithm] ?? 0));
  const kept = tokens.filter((token) => algorithmRank[token.algorithm] === strongest);
  const algorithm = kept[0]?.algorithm ?? 'sha384';
  const digest = uint8ArrayToBase64(
    new Uint8Array(await crypto.subtle.digest(subtleAlgorithms[algorithm] ?? 'SHA-384', bytes)),
  );
  // The base64url alphabet is accepted as the browser accepts it.
  const normal = (value: string): string => value.replaceAll('-', '+').replaceAll('_', '/');
  return kept.some((token) => normal(token.base64) === digest);
};

/**
 * The stored record, or the empty one for a value that is not one.
 *
 * @param value - The record's parsed JSON.
 * @returns The record.
 */
export const parseRepairRecord = (value: unknown): RepairRecord => {
  const repairs = typeof value === 'object' && value !== null ? (value as { repairs?: unknown }).repairs : undefined;
  if (!Array.isArray(repairs)) {
    return { repairs: [] };
  }
  return {
    repairs: repairs.flatMap((item: unknown) => {
      const { url, at } = (typeof item === 'object' && item !== null ? item : {}) as { url?: unknown; at?: unknown };
      return typeof url === 'string' && typeof at === 'number' ? [{ url, at }] : [];
    }),
  };
};

/** Write the report of a recorded replacement; a failed report is lost, as every report whose record fails is. */
const settleReport = async (deps: RepairDeps, outcome: RepairOutcome, url: string): Promise<void> => {
  try {
    await deps.report('repair', { outcome, path: new URL(url).pathname });
  } catch {
    // Lost, as a report whose record cannot be written is.
  }
};

/** Whether a response is HTML, by its `Content-Type`. */
const isHtml = (response: Response): boolean =>
  (response.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() === 'text/html';

/**
 * The repair: one `check` per request the worker stepped aside from.
 *
 * @param deps - The worker's I/O, guards and clock.
 * @returns The check. It never rejects.
 */
export const createRepair = (
  deps: RepairDeps,
): Readonly<{ check: (target: RepairTarget) => Promise<RepairOutcome> }> => {
  /** URLs whose copy passed in this worker start. */
  const intact = new Set<string>();
  /** URLs a check or replacement runs for. */
  const running = new Set<string>();
  /**
   * When each URL's recorded replacement ended in this worker start, kept before the record is written, so a refused
   * or failed write of the record never clears the cooldown for the rest of this start.
   */
  const cooldowns = new Map<string, number>();
  /** The record's writes, one after another, each reading it again. */
  let lastWrite: Promise<unknown> = Promise.resolve();

  const record = async (url: string): Promise<void> => {
    const at = deps.clock.now();
    cooldowns.set(url, at);
    const previous = lastWrite;
    const turn = (async (): Promise<void> => {
      try {
        await previous;
        const current = await deps.readRecord();
        const repairs = [...current.repairs.filter((item) => item.url !== url), { url, at }]
          .toSorted((left, right) => left.at - right.at)
          .slice(-repairRecordLimit);
        await deps.writeRecord({ repairs });
      } catch {
        // A refused or failed write ends its own turn only; the next one runs.
      }
    })();
    lastWrite = turn;
    await turn;
  };

  const readCopy = async (copy: RepairCopy): Promise<Response | undefined> =>
    copy.kind === 'precache'
      ? deps.caches.match(copy.key, { cacheName: deps.precacheName })
      : deps.caches.match(blobKey(copy.route.integrity, deps.origin), { cacheName: kernelBlobCacheName });

  /** The store's own check of fetched bytes, beside the request's integrity. */
  const passesStoreCheck = async (copy: RepairCopy, bytes: ArrayBuffer): Promise<boolean> => {
    if (copy.kind === 'blob') {
      return (
        bytes.byteLength === copy.route.byteLength && (await matchesIntegrity(bytes, copy.route.integrity)) === true
      );
    }
    const revision = revisionOfCacheKey(copy.key);
    return revision === undefined || (await contentRevision(bytes, revision.length)) === revision;
  };

  const write = async (copy: RepairCopy, bytes: ArrayBuffer, response: Response): Promise<'stored' | 'stopped'> => {
    if (copy.kind === 'precache') {
      // Opened only under the caching gate and while this worker may write: a stop waits for the gate, so no open can
      // land between safe mode's stop and its sweep and recreate the precache it deleted.
      const opened: { writer?: GatedWrite } = {};
      await deps.gate(async () => {
        if (deps.mayWrite()) {
          opened.writer = await deps.openPrecacheWriter();
        }
      });
      if (opened.writer === undefined) {
        return 'stopped';
      }
      return opened.writer(
        copy.key,
        new Response(bytes, { status: response.status, statusText: response.statusText, headers: response.headers }),
      );
    }
    const { route } = copy;
    const written = { done: false };
    await deps.gate(async () => {
      if (!deps.mayWrite() || !(await deps.caches.has(kernelBlobCacheName))) {
        return;
      }
      const blobs = await deps.caches.open(kernelBlobCacheName);
      const headers = { 'content-type': route.contentType, 'content-length': String(route.byteLength) };
      await deps.locks.request(kernelPackStoreLockName, { mode: 'shared' }, async () => {
        await blobs.put(blobKey(route.integrity, deps.origin), new Response(bytes, { headers }));
      });
      written.done = true;
    });
    return written.done ? 'stored' : 'stopped';
  };

  /** Fetch, check and write a replacement; never rejects. */
  const replace = async (target: RepairTarget): Promise<RepairOutcome> => {
    // A stop that came while the check read its copy fires no `abort` for the listener below: start no fetch.
    if (deps.stop.aborted || !deps.mayWrite()) {
      return 'stopped';
    }
    const controller = new AbortController();
    const atBound = { hit: false };
    const cancelTimer = deps.clock.setTimer(repairAbortAfter, () => {
      atBound.hit = true;
      controller.abort();
    });
    const onStop = (): void => {
      controller.abort();
    };
    deps.stop.addEventListener('abort', onStop, { once: true });
    const ended = (): RepairOutcome | undefined => {
      if (deps.stop.aborted) {
        return 'stopped';
      }
      return atBound.hit ? 'aborted' : undefined;
    };
    try {
      let response: Response;
      try {
        response = await deps.fetchFile(target.url, {
          cache: 'no-store',
          credentials: 'omit',
          mode: 'same-origin',
          signal: controller.signal,
        });
      } catch {
        return ended() ?? 'rejected';
      }
      if (response.status !== 200 || response.redirected || isHtml(response)) {
        return 'refused';
      }
      let bytes: ArrayBuffer;
      try {
        bytes = await response.arrayBuffer();
      } catch {
        // The server answered: a body cut before the bound counts as an HTTP answer, so it waits out the day.
        return ended() ?? 'refused';
      }
      if ((await matchesIntegrity(bytes, target.integrity)) !== true || !(await passesStoreCheck(target.copy, bytes))) {
        return 'mismatch';
      }
      if (ended() !== undefined) {
        return ended() ?? 'stopped';
      }
      if (!deps.mayWrite()) {
        return 'stopped';
      }
      try {
        return (await write(target.copy, bytes, response)) === 'stored' ? 'replaced' : 'stopped';
      } catch {
        // The quota, or a write the browser refused: the copy stays, and the attempt counts.
        return 'refused';
      }
    } finally {
      cancelTimer();
      deps.stop.removeEventListener('abort', onStop);
    }
  };

  const recorded: ReadonlySet<RepairOutcome> = new Set<RepairOutcome>(['replaced', 'refused', 'mismatch', 'aborted']);

  const check = async (target: RepairTarget): Promise<RepairOutcome> => {
    const { url } = target;
    if (deps.stop.aborted || !deps.mayStart()) {
      return 'skipped';
    }
    if (target.integrity.trim() === '') {
      return 'no-integrity';
    }
    if (intact.has(url)) {
      return 'checked';
    }
    if (running.has(url)) {
      return 'busy';
    }
    running.add(url);
    try {
      const kept = cooldowns.get(url);
      if (kept !== undefined && deps.clock.now() - kept < repairRetryAfter) {
        return 'recent';
      }
      const stored = await deps.readRecord();
      const last = stored.repairs.find((item) => item.url === url);
      if (last !== undefined && deps.clock.now() - last.at < repairRetryAfter) {
        return 'recent';
      }
      const copy = await readCopy(target.copy);
      if (copy === undefined) {
        return 'not-held';
      }
      const passes = await matchesIntegrity(await copy.arrayBuffer(), target.integrity);
      if (passes === undefined) {
        return 'no-integrity';
      }
      if (passes) {
        intact.add(url);
        return 'intact';
      }
      const outcome = await replace(target);
      if (recorded.has(outcome)) {
        await record(url);
        await settleReport(deps, outcome, url);
      }
      return outcome;
    } catch {
      // A read that failed (storage gone): the next such request tries again.
      return 'stopped';
    } finally {
      running.delete(url);
    }
  };

  return { check };
};
