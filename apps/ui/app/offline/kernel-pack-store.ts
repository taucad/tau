/**
 * The browser kernel pack store and installer (kernel asset delivery blueprint KA4 and KA5's amendments, Brain
 * `research/kernel-asset-delivery-blueprint.md`, Stores, Install steps 1 to 5, garbage collection). Opened by the page
 * (`kernel-pack-page.ts`) and read by the service worker's kernel route (`kernel-pack-route.ts`), both behind
 * `kernelPacksOnWeb` (`pwa-messages.ts`).
 *
 * - **Stores.** Verified files in Cache Storage `tau-kernel-blobs-v1`, keyed `/__tau/blobs/<algorithm>/<hex>` by their
 *   digest; pins, receipts and a copy of each kernel asset index the store is opened with, keyed by its `build`, as
 *   small JSON entries in `tau-kernel-state-v1`. Neither is a worker cache (`isWorkerCache`), so safe mode's sweep, the
 *   kill switch, `retire` and the boot watchdog leave both.
 * - **Index.** `/tau-kernel-assets.json` is build metadata the worker never caches, so the store keeps it. The caller
 *   passes the index it fetched, or the fetch still in flight. An open with a fetched index keeps a copy and points
 *   `current-index` at its build, both under the store lock: the pointer names the index of the last open that fetched
 *   online (a rollback can move it back). Only such an open moves it. When the fetch fails (offline), the store opens
 *   from the copy `current-index` names; with no copy, a status read reports `OFFLINE` and a prepare fails with it, and
 *   when an online open's copy or pointer write is refused for quota, both report `INSUFFICIENT_STORAGE` (KA5b). An
 *   install writes its own index's copy again under the store lock, never the pointer, and its pin names that build,
 *   so a tab of an older deploy installing never takes the pointer back. Collection keeps the copy the pointer names
 *   and every copy a pin's or receipt's build refers to, and drops the rest. It resolves each pin's closure in the
 *   copy of the pin's build (its own index only when that copy is missing), so a tab of any deploy keeps the files of
 *   a pack another build pinned and has not sealed.
 * - **Superseded.** A store keeps the index it opened with, but a seal is judged against the pointer's build. An
 *   install whose index is not the pointer's, over a pin or receipt of the pointer's build, is refused before it writes
 *   anything (`blocked`, reason `superseded`), so a tab of another deploy never rewrites the pin or overwrites the
 *   receipt its successor sealed; the caller reloads to the pointer's build. Only the refused tab hears that outcome:
 *   it says nothing of another tab's install, so it is not broadcast. With neither of the pointer's build present, it
 *   installs as before. A status read in such a tab compares the receipt with the kernel's closure in the pointer's
 *   index copy, not its own: the pointer's seal reads as sealed there, and its own seal of another build reads
 *   `other-build`. Such a tab starts no restore, which is the pointer's tab's to run. When the pointer's copy has no
 *   such kernel, the tab judges the seal against its own index, as a tab of the pointer's build does, and restores its
 *   own seal. Every tab checks the same precache, whatever its build: the scope's one precache
 *   (`precacheCacheName(scope)`), which the caller passes.
 * - **Admit.** A file of the closure (the kernel's pack for the host's execution mode, and the packs it requires) is
 *   present when the pack store holds its digest, or when a per-file `match` of its URL finds it in the scope's
 *   precache. Nothing else counts it present: a file the catalogue lists may not be stored.
 *   Every other file is acquired into the pack store; the precache is never written. The remainder is refused before
 *   the first byte when it exceeds `quota - usage` less {@link admissionMarginBytes}.
 * - **Lock.** One installer per pack across tabs (`navigator.locks`, `tau-kernel-pack:<id>`), each install holding
 *   the store lock shared so garbage collection, which holds it exclusively, never deletes a file an install counts.
 * - **Acquire.** At most {@link installConcurrency} files at once, each checked for length and digest before `put`:
 *   a mismatch is `INTEGRITY_MISMATCH` and is never stored. Verified files stay, so a retry fetches only the rest.
 * - **Seal.** The receipt is written last, only when every file of the closure is present, and lists the files it
 *   counted from the precache. A status read re-checks every file with one `match`: a pinned, sealed pack with a
 *   precache file missing reads `on-device` and starts the installer (Install step 4, as the `restore` callback allows),
 *   which stores the file here and seals again; one with a pack store file missing reads `not-downloaded` with reason
 *   `evicted`. Each pinned `on-device` row says why: `missing-precache-file` for that sealed pack, whose restore reads
 *   `downloading` with reason `restore` while it runs and `error` if it fails; `other-build` for a pinned pack sealed
 *   only for another build, whose prepare (the update rule's download) reads `downloading` with reason `update`; or
 *   `never-sealed` for a pinned pack with no seal of any build (cancelled, failed or interrupted). Neither of the last
 *   two starts anything. `other-build` and the update are judged against the pointer's build. A restore, once it
 *   holds the pack lock, goes on only while the pin and a receipt of the closure's identity still exist: a kernel
 *   removed while it waited stays removed, and it settles writing nothing. The update rule's prepare (`update`) goes
 *   on only while the pin exists, so it never pins a kernel removed since the rule listed the pins.
 * - **Release.** A write refused for quota (F3) deletes the files that attempt wrote, under the store lock held
 *   exclusively, sparing every file a receipt names or another pinned pack's closure holds. The attempt records them
 *   before it lets go of its locks, so the kernel's next install, which drops the record when it starts, never counts
 *   a file a late record releases. When the record's own write is refused too, nothing is released: the attempt's pin
 *   keeps the files until the kernel's next install counts them or a remove collects them.
 * - **Store lock (KA5).** An install holds `tau-kernel-packs` shared for its whole download, and an open writes its
 *   index copy and the pointer under it shared (an offline open reads them under it), taking its build lock before it
 *   lets go (KA5b, so no collection runs between the two), as the service worker writes a
 *   first use's blob and entry (`kernel-pack-route.ts`); status reads take none.
 *   Collection and the release request it exclusively with `ifAvailable`, so neither ever queues behind a download (a
 *   queued exclusive request would hold every later shared one, an open's included, behind it): one that finds the
 *   lock taken is skipped and recorded in `tau-kernel-state-v1` (a release with its kernel and the files its attempt
 *   wrote), and runs again at the next activation, remove or settled install, the release still leaving that kernel's
 *   pin out, until it runs or the kernel's next install starts. A skipped collection tries once more after writing its
 *   record, so an install that settled while it was written, and found no record, never leaves it waiting.
 * - **Open builds (KA5).** An open store holds `tau-kernel-build:<build>` shared until it closes, so collection keeps
 *   the index copy of every build a tab still runs and, for a build that is not the pointer's, the files its packs
 *   name, which that tab's read path still serves. A pin records its execution mode, so collection in a tab of the
 *   other mode keeps the files it pinned. First-use entries the read path recorded stay within
 *   {@link firstUseBudgetBytes}, the least recently used dropped first.
 * - **Sealed (KA5).** A pin needs an index its deploy sealed (`sealed`, KA1's last deploy step): until then a compiled
 *   chunk's listed digest is the pre-injection one, so no closure could be proved whole. A prepare from an unsealed
 *   index is `blocked` and writes nothing. Serving needs no such gate: a stored blob was verified against the digest
 *   it is keyed by, so it is the bytes that digest names.
 * - **Report.** Monotonic byte progress and each outcome, a blocked one included, on a `BroadcastChannel`, so every tab
 *   sees every install; a `superseded` refusal only in the tab refused. A tab reports `downloading` only while the pack's lock is held, so an install whose tab closed
 *   before it settled stops reading as running.
 */
import { Topic } from '@taucad/events';
import { base64ToUint8Array, uint8ArrayToBase64, uint8ArrayToHex } from 'uint8array-extras';
import { cachePrefix, precacheNamePart } from '#offline/pwa-messages.js';
import { isQuotaError } from '#offline/quota-error.js';

/** The pack store's verified files, keyed by digest. */
export const kernelBlobCacheName = 'tau-kernel-blobs-v1';

/** The pack store's pins and receipts. */
export const kernelStateCacheName = 'tau-kernel-state-v1';

/** The channel installs report on, to every tab. */
export const kernelPackChannelName = 'tau-kernel-packs';

/** The lock every install holds shared and garbage collection holds exclusively. */
export const kernelPackStoreLockName = 'tau-kernel-packs';

/** The bytes of first-use entries collection keeps, least recently used dropped first (blueprint, Garbage collection). */
export const firstUseBudgetBytes = 512 * 1024 * 1024;

/**
 * The lock an open store holds shared while it is open, so collection keeps its build's index copy and files.
 *
 * @param build - The build of the index the store runs on.
 * @returns The lock name.
 */
export const kernelBuildLockName = (build: string): string => `tau-kernel-build:${build}`;

/** The kinds of small entries `tau-kernel-state-v1` keeps, each under its own prefix. */
export type KernelPackStateKind = 'pins' | 'receipts' | 'indexes' | 'declined' | 'releases' | 'first-use';

/**
 * Where `tau-kernel-state-v1` keeps one entry.
 *
 * @param kind - The kind of entry.
 * @param name - Its name: a kernel, a build or, for a first-use entry, a URL.
 * @param origin - The app origin.
 * @returns The absolute key.
 */
export const kernelPackStateKey = (kind: KernelPackStateKind, name: string, origin: string): string =>
  new URL(`/__tau/kernel-packs/${kind}/${encodeURIComponent(name)}`, origin).href;

/** A file the read path stored on its first use, by the digest an index copy listed for its URL. */
export type FirstUseEntry = Readonly<{
  url: string;
  integrity: string;
  byteLength: number;
  contentType: string;
  /** When it was stored or last served (ISO 8601): collection drops the least recently used first. */
  usedAt: string;
}>;

/** Files fetched at once by one install (a starting point; not measured, blueprint M6). */
export const installConcurrency = 4;

/** Space left free beside an admitted install, so a pack never fills the origin's quota to the byte. */
export const admissionMarginBytes = 64 * 1024 * 1024;

/**
 * The lock that makes one installer per pack.
 *
 * @param pack - The pack id.
 * @returns The lock name.
 */
export const kernelPackLockName = (pack: string): string => `tau-kernel-pack:${pack}`;

/** One file of a pack, as `tau-kernel-assets.json` lists it (`apps/ui/scripts/kernel-asset-index.ts`). */
export type KernelPackFile = Readonly<{
  url: string;
  integrity: string;
  byteLength: number;
  contentType: string;
  kind: 'module' | 'wasm' | 'worker' | 'data';
}>;

/** The kernel asset index, as far as the store reads it. */
export type KernelPackIndex = Readonly<{
  schema: 'tau-kernel-assets-v1';
  build: string;
  sealed: boolean;
  packs: Readonly<
    Record<
      string,
      Readonly<{
        packIntegrity: string;
        requires: readonly string[];
        variants: ReadonlyArray<
          Readonly<{
            target: Readonly<{ runtime: 'browser'; threads?: boolean }>;
            byteLength: number;
            files: readonly KernelPackFile[];
          }>
        >;
      }>
    >
  >;
}>;

/** Why an install failed. */
export type KernelPackErrorCode =
  | 'DOWNLOAD_FAILED'
  | 'INTEGRITY_MISMATCH'
  | 'INSUFFICIENT_STORAGE'
  | 'STORAGE_EVICTED'
  | 'OFFLINE'
  | 'CANCELLED';

/** How a prepare ended. */
export type PrepareOutcome =
  | Readonly<{ status: 'ready'; kernel: string }>
  | Readonly<{
      status: 'blocked';
      kernel: string;
      /**
       * `superseded`: the kernel is pinned or sealed for the pointer's build, which is not this store's; reported only
       * to the tab refused.
       */
      reason: 'insufficient-storage' | 'unsupported-target' | 'superseded';
      message: string;
    }>
  | Readonly<{ status: 'failed'; kernel: string; code: KernelPackErrorCode; message: string }>;

/**
 * What a status read finds, computed from the stores, never remembered, but for the last failure of an install this tab
 * ran, which a success in any tab clears.
 */
export type KernelPackStatus =
  | Readonly<{
      state: 'not-downloaded';
      reason?: 'evicted';
      /**
       * The bytes of the kernel's own pack already stored when some are but the closure is incomplete (offline PWA
       * blueprint KA5b); absent when none are.
       */
      presentBytes?: number;
    }>
  | Readonly<{
      state: 'on-device';
      presentBytes: number;
      /**
       * Whether every file of the closure for this execution mode is present, in the pack store or the precache (KA5b).
       * Always `true` for an unpinned kernel, which reads `not-downloaded` until it is; a pinned row can read `false`.
       * Offline readiness is `available-offline`, or `on-device` with `complete`.
       */
      complete: boolean;
      /**
       * A pinned pack's only: its seal lost a file it counted from the precache, which a restore stores here
       * (`missing-precache-file`); it is sealed only for another build, which waits for the update rule's download
       * (`other-build`); or no seal of any build exists (cancelled, failed or interrupted), which waits for a retry
       * (`never-sealed`).
       */
      reason?: 'missing-precache-file' | 'other-build' | 'never-sealed';
    }>
  | Readonly<{
      state: 'downloading';
      done: number;
      total: number;
      /**
       * Set when the install is a status read's restore of a pinned pack's missing files (`restore`), or a prepare of a
       * pinned pack sealed for another build (`update`).
       */
      reason?: DownloadReason;
    }>
  | Readonly<{ state: 'available-offline'; sealedAt: string }>
  | Readonly<{ state: 'unsupported'; reason: 'unsupported-target' }>
  | Readonly<{ state: 'error'; code: KernelPackErrorCode; message: string; retryable: boolean }>;

/** Why a download runs, when it is not a first install. */
export type DownloadReason = 'restore' | 'update';

/** A kernel's row. */
export type KernelPackState = Readonly<{
  kernel: string;
  pinned: boolean;
  /**
   * This store's index is not the pointer's, and the pointer's copy has the kernel (Stores, Index): the row describes
   * the pointer's build, a restore is the pointer's tab's to run, and an install over its pin or seal is refused.
   */
  superseded: boolean;
  status: KernelPackStatus;
}>;

/** How a status read was made: from the Kernels section (`interactive`), or by any other reader. */
export type KernelPackRead = Readonly<{ interactive: boolean }>;

/** What an install reports, in this tab and every other. */
export type KernelPackEvent =
  | Readonly<{ type: 'progress'; kernel: string; done: number; total: number; reason?: DownloadReason }>
  | Readonly<{ type: 'settled'; kernel: string; outcome: PrepareOutcome }>;

/** The precache as the store reads it: one `match` per file. */
export type PrecacheReader = Pick<Cache, 'match'>;

/** What the store runs on; every field but the index and the execution mode defaults to the page's own. */
export type KernelPackStoreOptions = Readonly<{
  /**
   * The index fetched from `/tau-kernel-assets.json`, or that fetch: when it rejects (offline), the store opens from
   * its copy of the running deploy's index.
   */
  index: KernelPackIndex | Promise<KernelPackIndex>;
  /** Whether the host runs threaded variants (`crossOriginIsolated`). */
  threads: boolean;
  /**
   * The scope's one precache (`precacheCacheName(scope)`), which every tab on the scope checks whatever its build, or
   * `undefined` when there is none.
   */
  precache?: () => Promise<PrecacheReader | undefined>;
  /**
   * Whether a status read may restore a pinned pack's missing files now; by default not under `Save-Data`, where the
   * Kernels section asks first. The page's bounds are `kernel-pack-page.ts`'s `createRestoreGate`.
   */
  restore?: (kernel: string, read: KernelPackRead) => boolean | Promise<boolean>;
  /** Whether the store holds its build's lock while open (an open tab of the build); the worker's store does not. */
  holdBuild?: boolean;
  /** The first-use budget, {@link firstUseBudgetBytes} by default. */
  firstUseBudgetBytes?: number;
  storage?: Readonly<{
    estimate: () => Promise<Readonly<{ quota?: number; usage?: number }>>;
    persist: () => Promise<boolean>;
  }>;
  caches?: CacheStorage;
  locks?: LockManager;
  fetchFile?: typeof fetch;
  origin?: string;
}>;

/** The browser kernel pack store. */
export type KernelPackStore = Readonly<{
  /** Pin and install; joins an install of the same pack running in this tab or another. */
  prepare: (kernel: string, options?: Readonly<{ signal?: AbortSignal }>) => Promise<PrepareOutcome>;
  /**
   * The update rule's prepare of a pinned kernel: as `prepare`, but it never pins. A kernel whose pin is gone by the
   * time its install holds the pack lock (removed in any tab, `remove` takes that lock) settles writing nothing, and
   * the result is `undefined`; a declined data-saver question stays.
   */
  update: (kernel: string) => Promise<PrepareOutcome | undefined>;
  /** The kernel's row, re-checked file by file; a pinned, sealed pack missing a precache file starts the installer. */
  status: (kernel: string, options?: Readonly<{ interactive?: boolean }>) => Promise<KernelPackState>;
  /** The kernels pinned on this device, sorted. */
  pinnedKernels: () => Promise<readonly string[]>;
  /** Record that the person declined the data-saver question for a pin, kept until it is prepared or removed again. */
  declineRestore: (kernel: string) => Promise<void>;
  /** Whether the person declined the data-saver question for a pin. */
  restoreDeclined: (kernel: string) => Promise<boolean>;
  /** Unpin, drop the receipt and collect. */
  remove: (kernel: string) => Promise<void>;
  /**
   * Run every recorded release, then delete every stored file no pinned pack, or a pack it requires, a receipt, an
   * open older build or a first-use entry within the budget names, and every index copy but the one `current-index`
   * names, those a receipt or pin is of and those of an open build. With no index resolved it deletes no file while a
   * pin exists, and with no pin it keeps only the first-use entries within the budget, every receipt's files and every
   * open build's (KA5b). Skipped, and recorded for the next activation, remove or settled install, while the store
   * lock is not free; returns the files deleted (0 when skipped).
   */
  collectGarbage: () => Promise<number>;
  /** The answer to `persist()`, asked at the first pin and never awaited by an install; `undefined` before. */
  persistence: () => Promise<boolean | undefined>;
  /** Hear every install's events; the returned function, or the signal's abort, stops it. */
  subscribe: (listener: (event: KernelPackEvent) => void, options?: Readonly<{ signal?: AbortSignal }>) => () => void;
  /** Stop hearing and reporting events; an install that is running still settles. */
  close: () => void;
}>;

/** One file of a resolved closure. */
type ClosureFile = KernelPackFile & Readonly<{ pack: string; key: string }>;

/** The two places a file of a closure can be present. */
type Stores = Readonly<{ blobs: Cache; precache: PrecacheReader | undefined }>;

/**
 * Why an install runs: the person's prepare (`prepare`), a status read's restore (`restore`) or the update rule's
 * prepare of a pinned kernel (`update`). A restore or an update whose pin is gone by the time it holds the pack lock
 * writes nothing.
 */
type Purpose = 'prepare' | 'restore' | 'update';

/**
 * One install attempt: the index it installs from, its cancel signal, why it runs, and the files it wrote, which a
 * quota failure releases.
 */
type Attempt = Readonly<{
  index: KernelPackIndex;
  signal: AbortSignal | undefined;
  purpose: Purpose;
  written: string[];
}>;

/** A kernel's closure for one execution mode. */
export type KernelPackClosure = Readonly<{
  /** The packs and variants it holds, so a receipt of another build or mode never seals this one. */
  identity: string;
  /** Each pack id, the kernel's first. */
  packs: readonly string[];
  /** Each file once, by digest. */
  files: readonly ClosureFile[];
}>;

/**
 * The record that a kernel is pinned, the build of the index it was last installed from and the execution mode it was
 * installed for (absent in a KA4 pin: the reader's own).
 */
type Pin = Readonly<{ kernel: string; build: string; pinnedAt: string; threads?: boolean }>;

/** A release a quota failure recorded, which runs once the store lock is free. */
type Release = Readonly<{ kernel: string; files: readonly string[] }>;

/** The record that a closure is complete on this device. */
type Receipt = Readonly<{
  schema: 'tau-kernel-receipt-v1';
  kernel: string;
  build: string;
  identity: string;
  sealedAt: string;
  files: ReadonlyArray<Readonly<{ url: string; integrity: string }>>;
  /** The URLs counted from the precache; every other file is in the pack store. */
  fromPrecache: readonly string[];
}>;

const subtleAlgorithms: Readonly<Record<string, string>> = { sha256: 'SHA-256', sha384: 'SHA-384', sha512: 'SHA-512' };

const parseIntegrity = (integrity: string): Readonly<{ algorithm: string; base64: string }> => {
  const [, algorithm, base64] = /^(sha256|sha384|sha512)-([\d+/A-Za-z]+={0,2})$/u.exec(integrity.trim()) ?? [];
  if (algorithm === undefined || base64 === undefined) {
    throw new Error(`Unsupported integrity value: ${integrity}`);
  }
  return { algorithm, base64 };
};

/**
 * Where the pack store keeps a file: its digest's algorithm and hex under `/__tau/blobs/`.
 *
 * @param integrity - The file's Subresource Integrity value.
 * @param origin - The app origin.
 * @returns The absolute key.
 */
export const blobKey = (integrity: string, origin: string): string => {
  const { algorithm, base64 } = parseIntegrity(integrity);
  return new URL(`/__tau/blobs/${algorithm}/${uint8ArrayToHex(base64ToUint8Array(base64))}`, origin).href;
};

/**
 * The precache Workbox keeps for a worker's scope (`setCacheNameDetails` in `service-worker.ts`).
 *
 * @param scope - The registration's scope.
 * @returns The cache name.
 */
export const precacheCacheName = (scope: string): string => `${cachePrefix}-${precacheNamePart}-${scope}`;

const selectVariant = (
  variants: KernelPackIndex['packs'][string]['variants'],
  threads: boolean,
): KernelPackIndex['packs'][string]['variants'][number] | undefined =>
  variants.find((variant) => variant.target.threads === threads) ??
  variants.find((variant) => variant.target.threads === undefined);

/**
 * A kernel's closure: the variant of its pack for the host's execution mode and of every pack it requires.
 *
 * @param index - The kernel asset index.
 * @param kernel - The kernel's pack id.
 * @param host - Whether the host runs threaded variants, and its origin for the files' keys.
 * @returns The closure, or `undefined` when the index has no pack or no variant for this host.
 */
export const resolveClosure = (
  index: KernelPackIndex,
  kernel: string,
  host: Readonly<{ threads: boolean; origin: string }>,
): KernelPackClosure | undefined => {
  const { threads, origin } = host;
  const packs: string[] = [];
  const identity: string[] = [];
  const files = new Map<string, ClosureFile>();
  const visit = (id: string): boolean => {
    if (packs.includes(id)) {
      return true;
    }
    const entry = index.packs[id];
    const variant = entry === undefined ? undefined : selectVariant(entry.variants, threads);
    if (entry === undefined || variant === undefined) {
      return false;
    }
    packs.push(id);
    identity.push(`${id}\t${entry.packIntegrity}\t${String(variant.target.threads ?? '')}`);
    for (const file of variant.files) {
      const key = blobKey(file.integrity, origin);
      if (!files.has(key)) {
        files.set(key, { ...file, pack: id, key });
      }
    }
    return entry.requires.every((required) => visit(required));
  };
  return visit(kernel) ? { identity: identity.join('\n'), packs, files: [...files.values()] } : undefined;
};

/** An install's failure, with its outcome code. */
class KernelPackError extends Error {
  public readonly code: KernelPackErrorCode;

  public constructor(code: KernelPackErrorCode, message: string) {
    super(message);
    this.name = 'KernelPackError';
    this.code = code;
  }
}

const isAbort = (error: unknown): boolean =>
  (typeof error === 'object' && error !== null ? (error as { name?: unknown }).name : undefined) === 'AbortError';

const describeError = (error: unknown): string =>
  error instanceof Error ? error.message : typeof error === 'string' ? error : 'unknown error';

const defaultRestore = (_kernel: string, _read: KernelPackRead): boolean =>
  (globalThis.navigator as { connection?: { saveData?: boolean } } | undefined)?.connection?.saveData !== true;

/**
 * Open the kernel pack store over the page's (or a worker's) Cache Storage, Web Locks and network.
 *
 * @param options - The index, the execution mode, and the I/O.
 * @returns The store.
 */
export const openKernelPackStore = (options: KernelPackStoreOptions): KernelPackStore => {
  // `index.sealed` is not read here: whether an unsealed index may serve or be pinned is the read path's gate (KA5).
  const { threads } = options;
  const storage = options.caches ?? globalThis.caches;
  const locks = options.locks ?? globalThis.navigator.locks;
  const fetchFile = options.fetchFile ?? globalThis.fetch.bind(globalThis);
  const origin = options.origin ?? globalThis.location.origin;
  const storageManager = options.storage ?? globalThis.navigator.storage;
  const restoreAllowed = options.restore ?? defaultRestore;
  const budget = options.firstUseBudgetBytes ?? firstUseBudgetBytes;
  /** Resolved by `close`: lets go of the build lock an open store holds. */
  const closing = Promise.withResolvers<void>();
  const readPrecache = options.precache ?? (async () => undefined);
  const events = new Topic<KernelPackEvent>({ name: 'KernelPackStore.events' });
  /** Installs running anywhere, as this tab last heard of them. */
  const running = new Map<string, Readonly<{ done: number; total: number; reason?: DownloadReason }>>();
  /** The last failure of an install this tab ran, cleared by a success in any tab; a status read reports it. */
  const failures = new Map<string, Extract<PrepareOutcome, { status: 'failed' }>>();
  const channel = typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel(kernelPackChannelName);
  let closed = false;

  const observe = (event: KernelPackEvent): void => {
    if (event.type === 'progress') {
      running.set(event.kernel, {
        done: event.done,
        total: event.total,
        ...(event.reason === undefined ? {} : { reason: event.reason }),
      });
    } else {
      running.delete(event.kernel);
    }
    events.emit(event);
  };
  const report = (event: KernelPackEvent): void => {
    // A closed store reports nothing; an install that is running still settles (a closed channel throws on post).
    if (closed) {
      return;
    }
    observe(event);
    channel?.postMessage(event);
  };
  channel?.addEventListener('message', (message: MessageEvent<KernelPackEvent>) => {
    // Another tab readied the pack: this tab's failure no longer says anything of it.
    if (message.data.type === 'settled' && message.data.outcome.status === 'ready') {
      failures.delete(message.data.kernel);
    }
    observe(message.data);
  });

  const stateKey = (kind: KernelPackStateKind, name: string): string => kernelPackStateKey(kind, name, origin);
  /** Set while a collection skipped beside a download waits to run again. */
  const pendingCollectionKey = new URL('/__tau/kernel-packs/pending-collection', origin).href;
  /**
   * The build of the index of the last open that fetched online, on this origin (a rollback can move it back). Only
   * such an open moves it; an install never does.
   */
  const currentIndexKey = new URL('/__tau/kernel-packs/current-index', origin).href;
  const readJson = async <Value>(cache: Cache, key: string): Promise<Value | undefined> => {
    const response = await cache.match(key);
    return response === undefined ? undefined : ((await response.json()) as Value);
  };
  const writeJson = async (cache: Cache, key: string, value: unknown): Promise<void> => {
    await cache.put(key, new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } }));
  };
  /** The names a kind of state entry is stored under. */
  const stateNames = async (state: Cache, kind: KernelPackStateKind): Promise<string[]> => {
    const prefix = stateKey(kind, '');
    const requests = await state.keys();
    return requests
      .map((request) => request.url)
      .filter((url) => url.startsWith(prefix))
      .map((url) => decodeURIComponent(url.slice(prefix.length)));
  };
  const pinnedKernels = async (state: Cache): Promise<string[]> => stateNames(state, 'pins');
  /** The build `current-index` names, or `undefined` before any open fetched online. */
  const pointerBuild = async (state: Cache): Promise<string | undefined> => {
    const current = await readJson<Readonly<{ build: string }>>(state, currentIndexKey);
    return current?.build;
  };
  /** Keep a copy of an index, by its build; the caller holds the store lock until the write that roots the copy. */
  const storeIndex = async (state: Cache, index: KernelPackIndex): Promise<void> => {
    await writeJson(state, stateKey('indexes', index.build), index);
  };

  // Settled at once, so a fetch that rejects before the state cache opens is never an unhandled rejection.
  const settlePassed = async (): Promise<KernelPackIndex | undefined> => {
    try {
      return await options.index;
    } catch {
      return undefined;
    }
  };
  const passed = settlePassed();
  /**
   * Take the build's lock shared, held until `close`, and return once it is granted (no one takes it exclusively, so
   * that is at once). Called while the open still holds the store lock shared, so no collection runs between the open's
   * write or read of the index copy and the lock that keeps that copy and the build's files (KA5b). A store closed
   * before then takes the lock and lets go of it at once.
   */
  const holdBuildLock = async (build: string): Promise<void> => {
    if (options.holdBuild === false) {
      return;
    }
    const granted = Promise.withResolvers<void>();
    // async-iife: bootstrap -- held until `close`; only its grant is awaited.
    void (async () => {
      try {
        await locks.request(kernelBuildLockName(build), { mode: 'shared' }, async () => {
          granted.resolve();
          await closing.promise;
        });
      } catch {
        // Without Web Locks collection cannot see this tab; it still keeps every pin's and receipt's files.
      } finally {
        granted.resolve();
      }
    })();
    await granted.promise;
  };
  /**
   * The index this store runs on: the one fetched, now kept and named by `current-index`, or else the copy
   * `current-index` names, or `undefined`. Both writes, or both reads, hold the store lock shared, so a collection
   * never drops the copy between them, and the build's lock is taken before the store lock is let go.
   */
  const resolveIndex = async (): Promise<KernelPackIndex | undefined> => {
    const index = await passed;
    if (index === undefined) {
      return locks.request(kernelPackStoreLockName, { mode: 'shared' }, async () => {
        const state = await storage.open(kernelStateCacheName);
        const current = await pointerBuild(state);
        const copy =
          current === undefined ? undefined : await readJson<KernelPackIndex>(state, stateKey('indexes', current));
        if (copy !== undefined) {
          await holdBuildLock(copy.build);
        }
        return copy;
      });
    }
    await locks.request(kernelPackStoreLockName, { mode: 'shared' }, async () => {
      const state = await storage.open(kernelStateCacheName);
      await storeIndex(state, index);
      await writeJson(state, currentIndexKey, { build: index.build });
      await holdBuildLock(index.build);
    });
    return index;
  };
  /**
   * The index and the packs another pack requires (the core pack): installed with a kernel, never prepared alone. An
   * open whose index copy or pointer write is refused for quota resolves to that refusal (KA5b), which a status read
   * and a prepare report as `INSUFFICIENT_STORAGE`; any other failure, or no index, resolves to `undefined` (`OFFLINE`).
   */
  const resolveContext = async (): Promise<
    | Readonly<{ index: KernelPackIndex; requiredPacks: ReadonlySet<string> }>
    | Readonly<{ refused: 'INSUFFICIENT_STORAGE'; message: string }>
    | undefined
  > => {
    let index: KernelPackIndex | undefined;
    try {
      index = await resolveIndex();
    } catch (error) {
      return isQuotaError(error)
        ? {
            refused: 'INSUFFICIENT_STORAGE',
            message: `The kernel asset index cannot be kept on this device: ${describeError(error)}`,
          }
        : undefined;
    }
    return index === undefined
      ? undefined
      : { index, requiredPacks: new Set(Object.values(index.packs).flatMap((pack) => pack.requires)) };
  };
  const resolution = resolveContext();
  /** The index the store runs on, or `undefined` when it has none (offline with no copy, or its write refused). */
  const context = (async () => {
    const resolved = await resolution;
    return resolved === undefined || 'refused' in resolved ? undefined : resolved;
  })();
  const noIndex = 'The kernel asset index cannot be fetched and none is on this device.';
  /** Why the store has no index, as a status read and a prepare report it. */
  const noIndexError = async (): Promise<Readonly<{ code: KernelPackErrorCode; message: string }>> => {
    const resolved = await resolution;
    return resolved !== undefined && 'refused' in resolved
      ? { code: resolved.refused, message: resolved.message }
      : { code: 'OFFLINE', message: noIndex };
  };

  /** Where a file is now: the pack store, the precache (by a per-file `match`), or nowhere. */
  const locate = async (stores: Stores, file: ClosureFile): Promise<'store' | 'precache' | 'missing'> => {
    if ((await stores.blobs.match(file.key)) !== undefined) {
      return 'store';
    }
    const fromPrecache = await stores.precache?.match(new URL(file.url, origin).href);
    return fromPrecache === undefined ? 'missing' : 'precache';
  };

  const openStores = async (): Promise<Stores & Readonly<{ state: Cache }>> => {
    const [blobs, state, precache] = await Promise.all([
      storage.open(kernelBlobCacheName),
      storage.open(kernelStateCacheName),
      readPrecache(),
    ]);
    return { blobs, state, precache };
  };

  const acquire = async (blobs: Cache, file: ClosureFile, signal: AbortSignal | undefined): Promise<void> => {
    let response: Response;
    try {
      response = await fetchFile(new URL(file.url, origin).href, { credentials: 'same-origin', signal });
    } catch (error) {
      if (isAbort(error)) {
        throw new KernelPackError('CANCELLED', 'The download was cancelled.');
      }
      throw new KernelPackError(
        globalThis.navigator.onLine ? 'DOWNLOAD_FAILED' : 'OFFLINE',
        `${file.url}: ${describeError(error)}`,
      );
    }
    if (!response.ok) {
      throw new KernelPackError('DOWNLOAD_FAILED', `${file.url}: HTTP ${String(response.status)}`);
    }
    let bytes: ArrayBuffer;
    try {
      bytes = await response.arrayBuffer();
    } catch (error) {
      throw new KernelPackError(
        isAbort(error) ? 'CANCELLED' : 'DOWNLOAD_FAILED',
        `${file.url}: ${describeError(error)}`,
      );
    }
    const { algorithm, base64 } = parseIntegrity(file.integrity);
    const digest = await crypto.subtle.digest(subtleAlgorithms[algorithm] ?? 'SHA-384', bytes);
    if (bytes.byteLength !== file.byteLength || uint8ArrayToBase64(new Uint8Array(digest)) !== base64) {
      throw new KernelPackError('INTEGRITY_MISMATCH', `${file.url} does not match its pinned digest.`);
    }
    try {
      await blobs.put(
        file.key,
        new Response(bytes, {
          headers: { 'content-type': file.contentType, 'content-length': String(file.byteLength) },
        }),
      );
    } catch (error) {
      // `Cache.put` is atomic: a refused write leaves no entry (blueprint M5).
      throw new KernelPackError(isQuotaError(error) ? 'INSUFFICIENT_STORAGE' : 'DOWNLOAD_FAILED', describeError(error));
    }
  };

  /**
   * Fetch files a bounded number at once, stopping every lane at the first failure, a lookup's included, and returning
   * only once every lane has stopped, so no lane writes after the install lets go of its locks.
   */
  const acquireAll = async (
    attempt: Attempt & Readonly<{ blobs: Cache }>,
    files: readonly ClosureFile[],
    progress: (bytes: number) => void,
  ): Promise<void> => {
    const queue = [...files];
    const failure = new AbortController();
    const signal = attempt.signal === undefined ? failure.signal : AbortSignal.any([attempt.signal, failure.signal]);
    let firstError: KernelPackError | undefined;
    const lane = async (): Promise<void> => {
      for (let file = queue.shift(); file !== undefined && !signal.aborted; file = queue.shift()) {
        try {
          // One file at a time per lane. A file another install stored while this one waited is not fetched again.
          // oxlint-disable-next-line no-await-in-loop -- A lane fetches its files in turn; lanes run in parallel.
          const stored = await attempt.blobs.match(file.key);
          if (stored === undefined) {
            // oxlint-disable-next-line no-await-in-loop -- As above.
            await acquire(attempt.blobs, file, signal);
            attempt.written.push(file.key);
          }
        } catch (error) {
          firstError ??=
            error instanceof KernelPackError ? error : new KernelPackError('DOWNLOAD_FAILED', describeError(error));
          failure.abort();
          return;
        }
        progress(file.byteLength);
      }
    };
    await Promise.all(Array.from({ length: installConcurrency }, lane));
    if (firstError !== undefined) {
      throw firstError;
    }
    if (attempt.signal?.aborted === true) {
      throw new KernelPackError('CANCELLED', 'The download was cancelled.');
    }
  };

  /** How many files a receipt lists that are no longer where it counted them. */
  const recheck = async (
    stores: Stores,
    receipt: Receipt,
    closure: KernelPackClosure,
  ): Promise<Readonly<{ storeMissing: number; precacheMissing: number }>> => {
    const counted = new Set(receipt.fromPrecache);
    const places = await Promise.all(closure.files.map(async (file) => locate(stores, file)));
    let storeMissing = 0;
    let precacheMissing = 0;
    for (const [position, file] of closure.files.entries()) {
      if (places[position] === 'missing') {
        if (counted.has(file.url)) {
          precacheMissing += 1;
        } else {
          storeMissing += 1;
        }
      }
    }
    return { storeMissing, precacheMissing };
  };

  const sumBytes = (files: readonly ClosureFile[]): number => {
    let total = 0;
    for (const file of files) {
      total += file.byteLength;
    }
    return total;
  };

  /** Admission's refusal when the remainder does not fit `quota - usage` less the margin, else `undefined`. */
  const admit = async (kernel: string, remainder: number): Promise<PrepareOutcome | undefined> => {
    if (remainder === 0) {
      return undefined;
    }
    let estimate: Readonly<{ quota?: number; usage?: number }>;
    try {
      estimate = await storageManager.estimate();
    } catch {
      return undefined;
    }
    if (estimate.quota === undefined) {
      return undefined;
    }
    const available = estimate.quota - (estimate.usage ?? 0) - admissionMarginBytes;
    return remainder > available
      ? {
          status: 'blocked',
          kernel,
          reason: 'insufficient-storage',
          message: `${kernel} needs ${String(remainder)} bytes; ${String(Math.max(0, available))} bytes are available.`,
        }
      : undefined;
  };

  let persistence: Promise<boolean> | undefined;
  const requestPersistence = async (): Promise<boolean> => {
    try {
      return await storageManager.persist();
    } catch {
      return false;
    }
  };

  /**
   * Whether an install goes on, and why it downloads: a restore, the update of a pinned pack sealed for another build,
   * or neither. A restore whose pin or seal of this closure is gone, or an update whose pin is gone (removed while it
   * waited for the lock), stops with no outcome. An install whose index is not the pointer's, over a pin or receipt of
   * the pointer's build, stops `blocked` as `superseded`; only one whose index is the pointer's is an update.
   */
  const decide = (
    purpose: Purpose,
    closure: KernelPackClosure,
    found: Readonly<{
      kernel: string;
      build: string;
      pointer: string | undefined;
      pin: Pin | undefined;
      receipt: Receipt | undefined;
    }>,
  ):
    | Readonly<{ stop: true; outcome: PrepareOutcome | undefined }>
    | Readonly<{ stop: false; reason: DownloadReason | undefined }> => {
    const { kernel, build, pin, receipt } = found;
    const pointer = found.pointer ?? build;
    if (build !== pointer && (pin?.build === pointer || receipt?.build === pointer)) {
      const message = `A newer build has pinned or installed ${kernel}; reload to use it.`;
      return { stop: true, outcome: { status: 'blocked', kernel, reason: 'superseded', message } };
    }
    if (purpose === 'update' && pin === undefined) {
      return { stop: true, outcome: undefined };
    }
    if (purpose === 'restore') {
      return pin === undefined || receipt?.identity !== closure.identity
        ? { stop: true, outcome: undefined }
        : { stop: false, reason: 'restore' };
    }
    const update =
      build === pointer && pin !== undefined && receipt !== undefined && receipt.identity !== closure.identity;
    return { stop: false, reason: update ? 'update' : undefined };
  };

  /** Pin a kernel to a build and this store's execution mode, keeping when it was first pinned. */
  const writePin = async (
    state: Cache,
    kernel: string,
    of: Readonly<{ build: string; pin: Pin | undefined }>,
  ): Promise<void> => {
    const { build, pin } = of;
    if (pin?.build === build && pin.threads === threads) {
      return;
    }
    const pinned: Pin = { kernel, build, pinnedAt: pin?.pinnedAt ?? new Date().toISOString(), threads };
    await writeJson(state, stateKey('pins', kernel), pinned);
  };

  /**
   * Install a closure under its pack lock and the store lock shared. A restore whose pin or seal of this closure is gone
   * by then (removed while it waited for the lock) writes nothing and returns `undefined`; an install the pointer's
   * build superseded writes nothing and is blocked.
   */
  const install = async (
    kernel: string,
    closure: KernelPackClosure,
    attempt: Attempt,
  ): Promise<PrepareOutcome | undefined> => {
    const { index } = attempt;
    const stores = await openStores();
    const receipt = await readJson<Receipt>(stores.state, stateKey('receipts', kernel));
    const pin = await readJson<Pin>(stores.state, stateKey('pins', kernel));
    const pointer = await pointerBuild(stores.state);
    const decision = decide(attempt.purpose, closure, { kernel, build: index.build, pointer, pin, receipt });
    if (decision.stop) {
      return decision.outcome;
    }
    const { reason } = decision;
    // This kernel's next install has started: a release its last attempt left recorded no longer runs (the files are
    // this install's to count or fetch).
    await stores.state.delete(stateKey('releases', kernel));
    if (receipt?.identity === closure.identity) {
      const { storeMissing, precacheMissing } = await recheck(stores, receipt, closure);
      if (storeMissing === 0 && precacheMissing === 0) {
        return { status: 'ready', kernel };
      }
    }
    // Admit: the remainder is every file neither store holds.
    const places = await Promise.all(closure.files.map(async (file) => locate(stores, file)));
    const missing = closure.files.filter((_, position) => places[position] === 'missing');
    const remainder = sumBytes(missing);
    const refusal = await admit(kernel, remainder);
    if (refusal !== undefined) {
      return refusal;
    }
    const pins = await pinnedKernels(stores.state);
    // The copy the pin names, under the store lock, so collection never drops it between this write and the pin that
    // keeps it (a collection since this store opened may have). `current-index` stays where the newest open put it.
    await storeIndex(stores.state, index);
    await writePin(stores.state, kernel, { build: index.build, pin });
    if (!pins.includes(kernel)) {
      // Asked at the first pin and never awaited: a browser may hold the answer on a prompt (Firefox does). The
      // Kernels section shows it, since it cannot be assumed.
      persistence ??= pins.length === 0 ? requestPersistence() : undefined;
    }
    let done = 0;
    const reported: Readonly<{ reason?: DownloadReason }> = reason === undefined ? {} : { reason };
    report({ type: 'progress', kernel, done, total: remainder, ...reported });
    const progress = (bytes: number): void => {
      done += bytes;
      report({ type: 'progress', kernel, done, total: remainder, ...reported });
    };
    // Required packs first, each under its own lock, so two kernels never download the core pack twice.
    for (const pack of closure.packs.toReversed()) {
      const files = missing.filter((file) => file.pack === pack);
      if (files.length > 0) {
        const fetchPack = async (): Promise<void> => {
          await acquireAll({ ...attempt, blobs: stores.blobs }, files, progress);
        };
        // oxlint-disable-next-line no-await-in-loop -- Packs install in turn, each under its own lock.
        await (pack === kernel
          ? fetchPack()
          : locks.request(
              kernelPackLockName(pack),
              attempt.signal === undefined ? {} : { signal: attempt.signal },
              fetchPack,
            ));
      }
    }
    // Seal: only when every file of the closure is present now.
    const sealedPlaces = await Promise.all(closure.files.map(async (file) => locate(stores, file)));
    if (sealedPlaces.includes('missing')) {
      throw new KernelPackError('DOWNLOAD_FAILED', `${kernel} is missing files after its download.`);
    }
    const sealed: Receipt = {
      schema: 'tau-kernel-receipt-v1',
      kernel,
      build: index.build,
      identity: closure.identity,
      sealedAt: new Date().toISOString(),
      files: closure.files.map((file) => ({ url: file.url, integrity: file.integrity })),
      fromPrecache: closure.files
        .filter((_, position) => sealedPlaces[position] === 'precache')
        .map((file) => file.url),
    };
    await writeJson(stores.state, stateKey('receipts', kernel), sealed);
    return { status: 'ready', kernel };
  };

  /** Every receipt on the device. */
  const readReceipts = async (state: Cache): Promise<Receipt[]> => {
    const kernels = await stateNames(state, 'receipts');
    const receipts = await Promise.all(
      kernels.map(async (kernel) => readJson<Receipt>(state, stateKey('receipts', kernel))),
    );
    return receipts.filter((receipt): receipt is Receipt => receipt?.schema === 'tau-kernel-receipt-v1');
  };

  /** The builds an open store runs on, in any tab, as their build locks say; empty when the locks cannot be queried. */
  const openBuilds = async (): Promise<ReadonlySet<string>> => {
    const prefix = kernelBuildLockName('');
    try {
      const snapshot = await locks.query();
      return new Set(
        (snapshot.held ?? []).flatMap((lock) =>
          lock.name?.startsWith(prefix) === true ? [lock.name.slice(prefix.length)] : [],
        ),
      );
    } catch {
      return new Set();
    }
  };

  /** The first-use entries within the budget, most recently used first, and the rest, which collection drops. */
  const firstUseEntries = async (
    state: Cache,
  ): Promise<Readonly<{ kept: readonly FirstUseEntry[]; dropped: readonly FirstUseEntry[] }>> => {
    const urls = await stateNames(state, 'first-use');
    const entries = await Promise.all(
      urls.map(async (url) => readJson<FirstUseEntry>(state, stateKey('first-use', url))),
    );
    const sorted = entries
      .filter((entry): entry is FirstUseEntry => entry !== undefined)
      .toSorted((first, second) => second.usedAt.localeCompare(first.usedAt));
    const kept: FirstUseEntry[] = [];
    const dropped: FirstUseEntry[] = [];
    let total = 0;
    for (const entry of sorted) {
      total += entry.byteLength;
      (total <= budget ? kept : dropped).push(entry);
    }
    return { kept, dropped };
  };

  /**
   * The files collection keeps: every file of each pinned kernel's closure, sealed or not, and every file a receipt
   * names (a receipt of another build keeps its files until this build's seal replaces it); every file of an open
   * build other than the pointer's, which a tab of it still serves; and the first-use entries within the budget. A
   * pin's closure resolves in the index copy of the pin's build, for the execution mode it was pinned in, which
   * collection keeps, so a tab of another deploy or mode never deletes the files of a pack pinned but not yet sealed
   * there; only when that copy is missing does it resolve in this store's own index.
   *
   * @param index - This store's own index, for a pin whose build has no copy; `undefined` when the store has none, which
   *   collection allows only while no pin exists (KA5b).
   * @param state - The pins, receipts and index copies.
   * @param except - A kernel whose pin does not count, for the attempt of its own that is being released.
   */
  const liveFiles = async (index: KernelPackIndex | undefined, state: Cache, except?: string): Promise<Set<string>> => {
    const kernels = await pinnedKernels(state);
    const pinned = kernels.filter((kernel) => kernel !== except);
    const [receipts, builds, pointer, firstUse] = await Promise.all([
      readReceipts(state),
      openBuilds(),
      pointerBuild(state),
      firstUseEntries(state),
    ]);
    const copies = new Map<string, Promise<KernelPackIndex | undefined>>(
      index === undefined ? [] : [[index.build, Promise.resolve(index)]],
    );
    const copyOf = async (build: string): Promise<KernelPackIndex | undefined> => {
      let copy = copies.get(build);
      if (copy === undefined) {
        copy = readJson<KernelPackIndex>(state, stateKey('indexes', build));
        copies.set(build, copy);
      }
      return copy;
    };
    const pinnedFiles = await Promise.all(
      pinned.map(async (kernel) => {
        const pin = await readJson<Pin>(state, stateKey('pins', kernel));
        const pinIndex = pin === undefined ? index : ((await copyOf(pin.build)) ?? index);
        const host = { threads: pin?.threads ?? threads, origin };
        const closure = pinIndex === undefined ? undefined : resolveClosure(pinIndex, kernel, host);
        return (closure?.files ?? []).map((file) => file.key);
      }),
    );
    const openFiles = await Promise.all(
      [...builds]
        .filter((build) => build !== pointer)
        .map(async (build) => {
          const copy = await copyOf(build);
          return Object.values(copy?.packs ?? {}).flatMap((pack) =>
            pack.variants.flatMap((variant) => variant.files.map((file) => blobKey(file.integrity, origin))),
          );
        }),
    );
    return new Set([
      ...pinnedFiles.flat(),
      ...openFiles.flat(),
      ...receipts.flatMap((receipt) => receipt.files.map((file) => blobKey(file.integrity, origin))),
      ...firstUse.kept.map((entry) => blobKey(entry.integrity, origin)),
    ]);
  };

  /**
   * Drop every index copy but the one `current-index` names, each a receipt or pin is of, and each an open tab runs on
   * (a tab of an older build still reads its own); returns how many it dropped.
   */
  const collectIndexes = async (state: Cache): Promise<number> => {
    const [builds, receipts, kernels, current, open] = await Promise.all([
      stateNames(state, 'indexes'),
      readReceipts(state),
      pinnedKernels(state),
      pointerBuild(state),
      openBuilds(),
    ]);
    const pins = await Promise.all(kernels.map(async (kernel) => readJson<Pin>(state, stateKey('pins', kernel))));
    const live = new Set([
      current,
      ...open,
      ...receipts.map((receipt) => receipt.build),
      ...pins.map((pin) => pin?.build),
    ]);
    const dead = builds.filter((build) => !live.has(build));
    await Promise.all(dead.map(async (build) => state.delete(stateKey('indexes', build))));
    return dead.length;
  };

  /**
   * Run `work` holding the store lock exclusively, only if it is free at once (`ifAvailable`): never queued behind an
   * install, an open's write or another tab's collection.
   */
  const exclusively = async <Value>(
    work: () => Promise<Value>,
  ): Promise<Readonly<{ ran: true; value: Value }> | Readonly<{ ran: false }>> =>
    locks.request(kernelPackStoreLockName, { mode: 'exclusive', ifAvailable: true }, async (lock) =>
      lock === null ? { ran: false } : { ran: true, value: await work() },
    );

  /**
   * Delete the files each recorded release names (an attempt that failed for quota, F3), sparing every file collection
   * keeps but that kernel's own pin; the caller holds the store lock exclusively.
   */
  const runReleases = async (
    index: KernelPackIndex | undefined,
    opened: Readonly<{ blobs: Cache; state: Cache }>,
  ): Promise<void> => {
    if (index === undefined) {
      // Without an index no pin's closure resolves: the releases wait for a store that has one.
      return;
    }
    const kernels = await stateNames(opened.state, 'releases');
    for (const kernel of kernels) {
      // oxlint-disable-next-line no-await-in-loop -- Each release reads the store as the one before left it.
      const recorded = await readJson<Release>(opened.state, stateKey('releases', kernel));
      const files = recorded?.files ?? [];
      // oxlint-disable-next-line no-await-in-loop -- As above.
      const live = await liveFiles(index, opened.state, kernel);
      // oxlint-disable-next-line no-await-in-loop -- As above.
      await Promise.all(files.filter((key) => !live.has(key)).map(async (key) => opened.blobs.delete(key)));
      // oxlint-disable-next-line no-await-in-loop -- As above.
      await opened.state.delete(stateKey('releases', kernel));
    }
  };

  const openStateAndBlobs = async (): Promise<Readonly<{ blobs: Cache; state: Cache }>> => {
    const [blobs, state] = await Promise.all([storage.open(kernelBlobCacheName), storage.open(kernelStateCacheName)]);
    return { blobs, state };
  };

  const collectGarbage = async (): Promise<number> => {
    const resolved = await context;
    const attempt = async (): Promise<Readonly<{ ran: true; value: number }> | Readonly<{ ran: false }>> =>
      exclusively(async () => {
        const opened = await openStateAndBlobs();
        await runReleases(resolved?.index, opened);
        // Cleared before the live set is read, so a collection skipped behind this one records itself again after
        // it; a sweep that fails writes the record back for the next trigger.
        await opened.state.delete(pendingCollectionKey);
        try {
          await collectIndexes(opened.state);
          const pins = resolved === undefined ? await pinnedKernels(opened.state) : [];
          if (pins.length > 0) {
            // Without an index no pin's closure resolves, so every pinned file would look dead: delete none. With no
            // pin, the first-use entries within the budget, every receipt's files and every open build's are kept
            // and the rest deleted (KA5b), so first use stays bounded on a device that has no index copy.
            return 0;
          }
          const { dropped } = await firstUseEntries(opened.state);
          await Promise.all(dropped.map(async (entry) => opened.state.delete(stateKey('first-use', entry.url))));
          const live = await liveFiles(resolved?.index, opened.state);
          const requests = await opened.blobs.keys();
          const dead = requests.filter((request) => !live.has(request.url));
          await Promise.all(dead.map(async (request) => opened.blobs.delete(request)));
          return dead.length;
        } catch (error) {
          await writeJson(opened.state, pendingCollectionKey, { skippedAt: new Date().toISOString() }).catch(
            () => undefined,
          );
          throw error;
        }
      });
    const first = await attempt();
    if (first.ran) {
      return first.value;
    }
    await writeJson(await storage.open(kernelStateCacheName), pendingCollectionKey, {
      skippedAt: new Date().toISOString(),
    });
    // Once more now the record exists: an install that settled while it was written retried before it existed, and
    // the record would otherwise wait for a later trigger. A run clears it.
    const second = await attempt();
    return second.ran ? second.value : 0;
  };

  /**
   * Run what a skipped collection or release left recorded, if the store lock is free now: called after every settled
   * install, and by every collection (activation, remove).
   */
  const retryPending = async (): Promise<void> => {
    const state = await storage.open(kernelStateCacheName);
    const [releases, pending] = await Promise.all([stateNames(state, 'releases'), state.match(pendingCollectionKey)]);
    if (pending !== undefined) {
      await collectGarbage();
      return;
    }
    if (releases.length > 0) {
      const resolved = await context;
      await exclusively(async () => runReleases(resolved?.index, await openStateAndBlobs()));
    }
  };

  /**
   * Record the files an attempt wrote after a write hit the quota (F3), for {@link runReleases}, which runs once no
   * install holds the store lock: an install that counted one of them has then sealed or settled. When the record's own
   * write is refused (the quota still full), nothing is released: the attempt's pin keeps the files (a release kept
   * only in this tab's memory could delete files another tab's install has since counted). Never rejects.
   */
  const keepRelease = async (kernel: string, written: readonly string[]): Promise<void> => {
    try {
      const state = await storage.open(kernelStateCacheName);
      const recorded = await readJson<Release>(state, stateKey('releases', kernel));
      const release: Release = { kernel, files: [...new Set([...(recorded?.files ?? []), ...written])] };
      await writeJson(state, stateKey('releases', kernel), release);
    } catch {
      // Left to the attempt's pin, as above.
    }
  };

  /**
   * Report an outcome to every tab, but a `superseded` refusal only to this one (it says nothing of another tab's
   * install), and remember a failure for status reads; returns it.
   */
  const settle = (outcome: PrepareOutcome): PrepareOutcome => {
    if (outcome.status === 'failed') {
      failures.set(outcome.kernel, outcome);
    } else {
      failures.delete(outcome.kernel);
    }
    const event: KernelPackEvent = { type: 'settled', kernel: outcome.kernel, outcome };
    if (outcome.status === 'blocked' && outcome.reason === 'superseded') {
      if (!closed) {
        observe(event);
      }
    } else {
      report(event);
    }
    return outcome;
  };

  /** Why an install failed; a state write (the index copy, the pin or the receipt) refused for quota is one too (F3). */
  const errorCode = (error: unknown): KernelPackErrorCode =>
    error instanceof KernelPackError
      ? error.code
      : isAbort(error)
        ? 'CANCELLED'
        : isQuotaError(error)
          ? 'INSUFFICIENT_STORAGE'
          : 'DOWNLOAD_FAILED';

  /**
   * Prepare a kernel; `undefined` only for a restore or an update that found its kernel removed and settled writing
   * nothing.
   */
  const prepareWith = async (
    kernel: string,
    prepareOptions: Readonly<{ signal?: AbortSignal; purpose: Purpose }>,
  ): Promise<PrepareOutcome | undefined> => {
    const { signal, purpose } = prepareOptions;
    const resolved = await context;
    if (resolved === undefined) {
      return settle({ status: 'failed', kernel, ...(await noIndexError()) });
    }
    const { index, requiredPacks } = resolved;
    if (requiredPacks.has(kernel)) {
      // Preparing the core pack alone would take its lock before the store lock, which every kernel's install takes
      // in the other order: with collection waiting between them, neither would run.
      return settle({
        status: 'blocked',
        kernel,
        reason: 'unsupported-target',
        message: `${kernel} is installed with a kernel that requires it.`,
      });
    }
    if (!index.sealed) {
      return settle({
        status: 'blocked',
        kernel,
        reason: 'unsupported-target',
        message: `This deploy's kernel asset index is not sealed, so ${kernel} cannot be kept offline.`,
      });
    }
    const lockOptions = signal === undefined ? {} : { signal };
    const written: string[] = [];
    let outcome: PrepareOutcome | undefined;
    try {
      // Inside the try: a malformed integrity in the index settles as a failure.
      const closure = resolveClosure(index, kernel, { threads, origin });
      outcome =
        closure === undefined
          ? { status: 'blocked', kernel, reason: 'unsupported-target', message: `${kernel} has no pack for this host.` }
          : await locks.request(kernelPackLockName(kernel), lockOptions, async () =>
              locks.request(kernelPackStoreLockName, { mode: 'shared', ...lockOptions }, async () => {
                try {
                  return await install(kernel, closure, { index, signal, purpose, written });
                } catch (error) {
                  // Kept while this attempt still holds both locks: the kernel's next install, in any tab, deletes
                  // the record when it starts, so no late record releases a file that install counted.
                  if (errorCode(error) === 'INSUFFICIENT_STORAGE' && written.length > 0) {
                    await keepRelease(kernel, written);
                  }
                  throw error;
                }
              }),
            );
    } catch (error) {
      outcome = { status: 'failed', kernel, code: errorCode(error), message: describeError(error) };
    }
    // The install let go of its locks: a collection or release skipped beside it may run now. Not awaited, so the
    // outcome is never held behind another tab's collection.
    // async-iife: bootstrap -- the retry reports nothing; a failure leaves it recorded for the next one.
    void (async () => {
      try {
        await retryPending();
      } catch {
        // Recorded still: the next activation, remove or settled install runs it.
      }
    })();
    // A withdrawn restore or update reported no progress, so no tab waits on its outcome.
    return outcome === undefined ? undefined : settle(outcome);
  };
  const prepare = async (
    kernel: string,
    prepareOptions?: Readonly<{ signal?: AbortSignal }>,
  ): Promise<PrepareOutcome> => {
    // The person pinned, retried or chose "Download all": a data-saver question declined for this pin may ask again.
    // Best effort, so a prepare always settles with an outcome: a record left in place only keeps the question unasked.
    try {
      const state = await storage.open(kernelStateCacheName);
      await state.delete(stateKey('declined', kernel));
    } catch {
      // Kept: the next prepare clears it.
    }
    const outcome = await prepareWith(kernel, {
      ...(prepareOptions?.signal === undefined ? {} : { signal: prepareOptions.signal }),
      purpose: 'prepare',
    });
    if (outcome === undefined) {
      throw new Error('Only a restore or an update withdraws.');
    }
    return outcome;
  };

  /** The restores a status read started, by kernel, until each settles. */
  const restoring = new Map<string, Promise<void>>();
  const runRestore = async (kernel: string): Promise<void> => {
    try {
      await prepareWith(kernel, { purpose: 'restore' });
    } catch {
      // The restore's outcome is the next status read's to report; nothing awaits this one.
    } finally {
      restoring.delete(kernel);
    }
  };
  const startRestore = async (kernel: string, read: KernelPackRead): Promise<void> => {
    if (restoring.has(kernel) || !(await restoreAllowed(kernel, read)) || restoring.has(kernel)) {
      return;
    }
    restoring.set(kernel, runRestore(kernel));
  };

  /**
   * Whether a pack's installer still holds its lock, in any tab; `true` when the locks cannot be queried. Progress is
   * reported only under that lock, so a `running` entry whose lock is free has lost its tab and will hear no outcome.
   */
  const installerHeld = async (kernel: string): Promise<boolean> => {
    try {
      const snapshot = await locks.query();
      return (snapshot.held ?? []).some((lock) => lock.name === kernelPackLockName(kernel));
    } catch {
      return true;
    }
  };

  /**
   * The closure a status read judges a seal against: the kernel's in the pointer's index copy, when the pointer names
   * another build than this store's and that copy has it (`superseded`), else this store's own, so a tab whose kernel
   * the pointer's copy lacks still restores its own seal.
   */
  const sealClosure = async (
    state: Cache,
    own: KernelPackClosure,
    of: Readonly<{ index: KernelPackIndex; kernel: string }>,
  ): Promise<Readonly<{ closure: KernelPackClosure; superseded: boolean }>> => {
    const { index, kernel } = of;
    const pointer = await pointerBuild(state);
    if (pointer === undefined || pointer === index.build) {
      return { closure: own, superseded: false };
    }
    const pointerIndex = await readJson<KernelPackIndex>(state, stateKey('indexes', pointer));
    const closure = pointerIndex === undefined ? undefined : resolveClosure(pointerIndex, kernel, { threads, origin });
    return closure === undefined ? { closure: own, superseded: false } : { closure, superseded: true };
  };

  /**
   * What a kernel's seal and this tab's last failure say before its stored bytes are counted: a status when they decide
   * it, else whether this build's seal lost a file it counted from the precache (Install step 4) and whether the only
   * seal is of another build (or execution mode), which the update rule's download replaces.
   */
  const judgeSeal = async (
    stores: Stores & Readonly<{ state: Cache }>,
    kernel: string,
    closure: KernelPackClosure,
  ): Promise<KernelPackStatus | Readonly<{ sealedMissingPrecache: boolean; sealedOtherBuild: boolean }>> => {
    const receipt = await readJson<Receipt>(stores.state, stateKey('receipts', kernel));
    const rechecked = receipt?.identity === closure.identity ? await recheck(stores, receipt, closure) : undefined;
    // A seal whose every file is present says more than this tab's remembered failure: an install it did not hear of
    // (its tab closed before it settled) sealed it since.
    if (receipt !== undefined && rechecked?.storeMissing === 0 && rechecked.precacheMissing === 0) {
      return { state: 'available-offline', sealedAt: receipt.sealedAt };
    }
    const failure = failures.get(kernel);
    if (failure !== undefined) {
      return { state: 'error', code: failure.code, message: failure.message, retryable: true };
    }
    if (rechecked !== undefined && rechecked.storeMissing > 0) {
      return { state: 'not-downloaded', reason: 'evicted' };
    }
    return {
      sealedMissingPrecache: rechecked !== undefined,
      sealedOtherBuild: receipt !== undefined && receipt.identity !== closure.identity,
    };
  };

  const status = async (
    kernel: string,
    statusOptions?: Readonly<{ interactive?: boolean }>,
  ): Promise<KernelPackState> => {
    const read: KernelPackRead = { interactive: statusOptions?.interactive === true };
    const resolved = await context;
    const stores = await openStores();
    const pin = await stores.state.match(stateKey('pins', kernel));
    const pinned = pin !== undefined;
    if (resolved === undefined) {
      return {
        kernel,
        pinned,
        superseded: false,
        status: { state: 'error', ...(await noIndexError()), retryable: true },
      };
    }
    const { index, requiredPacks } = resolved;
    const own = resolveClosure(index, kernel, { threads, origin });
    if (own === undefined || requiredPacks.has(kernel)) {
      return { kernel, pinned, superseded: false, status: { state: 'unsupported', reason: 'unsupported-target' } };
    }
    const { closure, superseded } = await sealClosure(stores.state, own, { index, kernel });
    const row = (rowStatus: KernelPackStatus): KernelPackState => ({ kernel, pinned, superseded, status: rowStatus });
    const progress = running.get(kernel);
    if (progress !== undefined) {
      if (await installerHeld(kernel)) {
        return row({ state: 'downloading', ...progress });
      }
      // Its installer's tab went away without settling (closed or crashed mid-install): the stores say the rest.
      if (running.get(kernel) === progress) {
        running.delete(kernel);
      }
    }
    const seal = await judgeSeal(stores, kernel, closure);
    if ('state' in seal && seal.state !== 'not-downloaded') {
      return row(seal);
    }
    const places = await Promise.all(closure.files.map(async (file) => locate(stores, file)));
    // The bytes of the kernel's own files only: the packs it requires are every kernel's, so they say nothing of this
    // one.
    const presentBytes = sumBytes(
      closure.files.filter((file, position) => file.pack === kernel && places[position] === 'store'),
    );
    if ('state' in seal) {
      // A sealed pack partly evicted still reports the bytes it holds (owed from KA5b's review).
      return row(presentBytes > 0 ? { ...seal, presentBytes } : seal);
    }
    const { sealedMissingPrecache, sealedOtherBuild } = seal;
    // Every file of the closure, the packs it requires included, in the pack store or the precache (KA5b).
    const complete = !places.includes('missing');
    if (pinned) {
      // Only a sealed pack whose re-check failed is restored, and never in a tab the pointer's build superseded, whose
      // restore would be refused. One sealed only for another build waits for the update rule (KA5); one never sealed
      // (cancelled, failed or interrupted) waits for the person's retry.
      if (sealedMissingPrecache && !superseded) {
        await startRestore(kernel, read);
      }
      return row({
        state: 'on-device',
        presentBytes,
        complete,
        reason: sealedMissingPrecache ? 'missing-precache-file' : sealedOtherBuild ? 'other-build' : 'never-sealed',
      });
    }
    // Unpinned: on this device only when the whole closure is present; a partial pack is not downloaded, with its bytes.
    if (complete) {
      return row({ state: 'on-device', presentBytes, complete });
    }
    return row(presentBytes > 0 ? { state: 'not-downloaded', presentBytes } : { state: 'not-downloaded' });
  };

  const remove = async (kernel: string): Promise<void> => {
    await locks.request(kernelPackLockName(kernel), async () => {
      const state = await storage.open(kernelStateCacheName);
      await state.delete(stateKey('pins', kernel));
      await state.delete(stateKey('receipts', kernel));
      await state.delete(stateKey('declined', kernel));
    });
    failures.delete(kernel);
    await collectGarbage();
  };

  return {
    prepare,
    update: async (kernel) => prepareWith(kernel, { purpose: 'update' }),
    status,
    pinnedKernels: async () => {
      const kernels = await pinnedKernels(await storage.open(kernelStateCacheName));
      return kernels.toSorted();
    },
    declineRestore: async (kernel) => {
      const state = await storage.open(kernelStateCacheName);
      await writeJson(state, stateKey('declined', kernel), { declinedAt: new Date().toISOString() });
    },
    restoreDeclined: async (kernel) => {
      const state = await storage.open(kernelStateCacheName);
      return (await state.match(stateKey('declined', kernel))) !== undefined;
    },
    remove,
    collectGarbage,
    persistence: async () => persistence,
    subscribe: (listener, subscribeOptions) =>
      events.subscribe(
        listener,
        subscribeOptions?.signal === undefined ? undefined : { signal: subscribeOptions.signal },
      ),
    close: () => {
      closed = true;
      closing.resolve();
      events.dispose();
      channel?.close();
    },
  };
};
