/**
 * The page's side of the kernel pack store (kernel asset delivery blueprint KA5, Brain
 * `research/kernel-asset-delivery-blueprint.md`, Install step 4, Update rule, Stores): the store opened with the index
 * fetched from `/tau-kernel-assets.json` and the scope's one precache, the bounds of the restore a status read may
 * start, and the update rule. Loaded on demand behind `kernelPacksOnWeb` (`pwa-messages.ts`), never by a shell: the
 * index is fetched only when a pin exists, the update rule runs or (with KA3) the Kernels section opens.
 *
 * **Restore bounds.** A status read of a pinned pack that failed its re-check asks {@link createRestoreGate}'s
 * `restore` before it starts the installer: at most once per pack per page load, only while `navigator.onLine`, and
 * only when no tab holds or waits for the pack's lock (`tau-kernel-pack:<id>`). Under `Save-Data` only a read from the
 * Kernels section may start it, after the data-saver question; any other read starts nothing and does not use up the
 * page load's one start, which only a started installer or an asked question uses. A read made while another read of
 * the pack is deciding waits for it, then decides itself only if that one started nothing and asked nothing (so a
 * Kernels section read is never lost behind another read under `Save-Data`); a read never waits for an open
 * question's answer. A yes given as the page went offline
 * starts nothing then: it is kept, and the next online read starts without asking again. A declined question is
 * recorded beside the pin (`declineRestore`), so no read in any tab asks again until the person pins, retries or
 * chooses "Download all". The gate records the cause the section shows (starting, waiting for your answer, declined,
 * offline).
 *
 * **Update rule.** When a worker of a new build installs (`pwa-registration.ts`'s `onWorkerInstalled`), the page
 * fetches the new deploy's index, which moves `current-index`, and prepares each pinned kernel for it in turn
 * (`update`, which never pins one removed meanwhile); until a new pack seals the store reports it `on-device` with
 * reason `other-build`, and `downloading` with reason `update` while it runs. Not offline, and not under `Save-Data`,
 * where the Kernels section asks (KD3). A worker that installs while the rule runs runs it again once it ends, with
 * the index fetched then. A worker already active when the page attaches announces no install, so a page with a pin runs
 * the rule once at start when a worker of the page's own build controls it (KA5b; {@link controllerServesPage}). Under
 * an older controller, which may not serve what a prepare stores (one built with `kernelPacksOnWeb` off answers nothing
 * from the pack store), the start runs nothing: the page's own build's worker announces its install, or is found
 * waiting, and the rule runs then.
 */
import { activeVersionPath, versionStateCacheName } from '#offline/pwa-messages.js';
import { readBuildId } from '#lib/build-identity.js';
import {
  kernelPackLockName,
  kernelPackStateKey,
  kernelStateCacheName,
  openKernelPackStore,
  precacheCacheName,
} from '#offline/kernel-pack-store.js';
import type {
  KernelPackIndex,
  KernelPackRead,
  KernelPackStore,
  PrecacheReader,
  PrepareOutcome,
} from '#offline/kernel-pack-store.js';

/** Where every deploy serves its kernel asset index (`apps/ui/scripts/kernel-asset-index.ts`). */
export const kernelAssetIndexUrl = '/tau-kernel-assets.json';

/** Why a pinned pack missing a precache file is not restoring yet, for the Kernels section's row. */
export type RestoreCause = 'starting' | 'waiting-for-answer' | 'declined' | 'offline';

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Whether a file entry has every field the store reads. */
const isPackFile = (file: unknown): boolean =>
  isRecord(file) &&
  typeof file['url'] === 'string' &&
  typeof file['integrity'] === 'string' &&
  typeof file['byteLength'] === 'number' &&
  typeof file['contentType'] === 'string';

/**
 * Whether a pack entry has its integrity (part of every closure's identity, KA5b), the required packs and the variants,
 * with their targets and files, the store reads.
 */
const isPackEntry = (pack: unknown): boolean =>
  isRecord(pack) &&
  typeof pack['packIntegrity'] === 'string' &&
  Array.isArray(pack['requires']) &&
  pack['requires'].every((id) => typeof id === 'string') &&
  Array.isArray(pack['variants']) &&
  pack['variants'].every(
    (variant) =>
      isRecord(variant) &&
      isRecord(variant['target']) &&
      Array.isArray(variant['files']) &&
      variant['files'].every((file) => isPackFile(file)),
  );

/**
 * Whether a body is a kernel asset index as far as the store reads it, checked before the store keeps a copy and moves
 * `current-index` to it: a malformed one would otherwise be the copy every later offline open reads.
 *
 * @param value - The parsed body.
 * @returns `true` when it is one.
 */
const isKernelAssetIndex = (value: unknown): value is KernelPackIndex =>
  isRecord(value) &&
  value['schema'] === 'tau-kernel-assets-v1' &&
  typeof value['build'] === 'string' &&
  typeof value['sealed'] === 'boolean' &&
  isRecord(value['packs']) &&
  Object.values(value['packs']).every((pack) => isPackEntry(pack));

/**
 * Fetch the running deploy's kernel asset index, past every cache.
 *
 * @param fetcher - The page's `fetch`.
 * @returns The index; rejects offline, on an error status or a body that is not an index ({@link isKernelAssetIndex}).
 */
export const fetchKernelAssetIndex = async (fetcher: typeof fetch = globalThis.fetch): Promise<KernelPackIndex> => {
  const response = await fetcher(kernelAssetIndexUrl, { cache: 'no-store', credentials: 'same-origin' });
  if (!response.ok) {
    throw new Error(`${kernelAssetIndexUrl}: HTTP ${String(response.status)}`);
  }
  const index: unknown = await response.json();
  if (!isKernelAssetIndex(index)) {
    throw new Error(`${kernelAssetIndexUrl} is not a kernel asset index.`);
  }
  return index;
};

const saveDataOn = (): boolean =>
  (globalThis.navigator as { connection?: { saveData?: boolean } } | undefined)?.connection?.saveData === true;

/**
 * The bounds of the restore a status read may start (Install step 4), as the store's `restore` callback.
 *
 * @param deps - Whether the page is online and under `Save-Data`, Web Locks, the data-saver question (absent where no
 *   Kernels section shows one) and the declined record kept beside the pin.
 * @returns The callback and the cause each pack last waited on.
 */
export const createRestoreGate = (
  deps: Readonly<{
    onLine: () => boolean;
    saveData: () => boolean;
    locks: Pick<LockManager, 'query'>;
    ask?: (kernel: string) => Promise<boolean>;
    declined: Readonly<{
      isDeclined: (kernel: string) => Promise<boolean>;
      decline: (kernel: string) => Promise<void>;
    }>;
  }>,
): Readonly<{
  restore: (kernel: string, read: KernelPackRead) => Promise<boolean>;
  cause: (kernel: string) => RestoreCause | undefined;
}> => {
  /** The packs this page load started a restore for or asked about. */
  const used = new Set<string>();
  /**
   * For each pack a read is deciding now, settled once that read has decided or has reached the question: two reads at
   * once never both ask or both start, and no read waits for an answer.
   */
  const deciding = new Map<string, Promise<void>>();
  /** The packs the person said yes to as the page went offline: the next online read starts without asking again. */
  const accepted = new Set<string>();
  const causes = new Map<string, RestoreCause>();
  const lockContended = async (kernel: string): Promise<boolean> => {
    const name = kernelPackLockName(kernel);
    try {
      const snapshot = await deps.locks.query();
      return [...(snapshot.held ?? []), ...(snapshot.pending ?? [])].some((lock) => lock.name === name);
    } catch {
      return true;
    }
  };
  const decide = async (kernel: string, read: KernelPackRead, asking: () => void): Promise<boolean> => {
    if (!deps.onLine()) {
      causes.set(kernel, 'offline');
      return false;
    }
    if (await lockContended(kernel)) {
      return false;
    }
    if (accepted.has(kernel) && !deps.onLine()) {
      // A yes kept from an earlier read is used only online, read again after the lock query (KA5b): it stays kept.
      causes.set(kernel, 'offline');
      return false;
    }
    if (deps.saveData() && !accepted.has(kernel)) {
      const { ask } = deps;
      if (!read.interactive || ask === undefined) {
        return false;
      }
      if (await deps.declined.isDeclined(kernel)) {
        causes.set(kernel, 'declined');
        return false;
      }
      used.add(kernel);
      causes.set(kernel, 'waiting-for-answer');
      asking();
      if (!(await ask(kernel))) {
        await deps.declined.decline(kernel);
        causes.set(kernel, 'declined');
        return false;
      }
      if (!deps.onLine()) {
        // Answered as the page went offline: kept, so the next online read starts without asking again.
        accepted.add(kernel);
        used.delete(kernel);
        causes.set(kernel, 'offline');
        return false;
      }
    }
    accepted.delete(kernel);
    used.add(kernel);
    causes.set(kernel, 'starting');
    return true;
  };
  const restore = async (kernel: string, read: KernelPackRead): Promise<boolean> => {
    for (let current = deciding.get(kernel); current !== undefined; current = deciding.get(kernel)) {
      // oxlint-disable-next-line no-await-in-loop -- Each read waits for the decision before it, one at a time.
      await current;
    }
    // A decision that started or asked has put the pack in `used`; one that did neither leaves this read to decide.
    if (used.has(kernel)) {
      return false;
    }
    let reached = (): void => undefined;
    const settled = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const release = (): void => {
      if (deciding.get(kernel) === settled) {
        deciding.delete(kernel);
      }
      reached();
    };
    deciding.set(kernel, settled);
    try {
      return await decide(kernel, read, release);
    } finally {
      release();
    }
  };
  return { restore, cause: (kernel) => causes.get(kernel) };
};

/**
 * The scope's one precache (`precacheCacheName(scope)`), which every tab checks whatever its build; never created.
 *
 * @param scope - The registration's scope, the origin's root by default.
 * @returns The cache, or `undefined` when no worker installed one.
 */
export const readScopedPrecache = async (
  scope: string = new URL('/', globalThis.location.origin).href,
): Promise<PrecacheReader | undefined> => {
  const name = precacheCacheName(scope);
  return (await globalThis.caches.has(name)) ? globalThis.caches.open(name) : undefined;
};

/**
 * Whether any kernel is pinned on this device, read without creating the store's caches.
 *
 * @returns `true` when a pin exists.
 */
export const hasPinnedKernels = async (): Promise<boolean> => {
  if (!(await globalThis.caches.has(kernelStateCacheName))) {
    return false;
  }
  const state = await globalThis.caches.open(kernelStateCacheName);
  const prefix = kernelPackStateKey('pins', '', globalThis.location.origin);
  const requests = await state.keys();
  return requests.some((request) => request.url.startsWith(prefix));
};

/**
 * Open the page's kernel pack store: the index fetched now (its stored copy offline), the scope's precache and the
 * restore bounds. The store holds its build's lock until closed, so collection keeps what this tab serves.
 *
 * @param input - The data-saver question, which only the Kernels section shows, and the page's `fetch`.
 * @returns The store and the cause each pack's restore last waited on.
 */
export const openPageKernelPackStore = (
  input: Readonly<{ ask?: (kernel: string) => Promise<boolean>; fetcher?: typeof fetch }> = {},
): Readonly<{ store: KernelPackStore; restoreCause: (kernel: string) => RestoreCause | undefined }> => {
  // The declined record is the store's, which the gate reads only from a status read, after the store exists.
  const gate = createRestoreGate({
    onLine: () => globalThis.navigator.onLine,
    saveData: saveDataOn,
    locks: globalThis.navigator.locks,
    ...(input.ask === undefined ? {} : { ask: input.ask }),
    declined: {
      isDeclined: async (kernel) => store.restoreDeclined(kernel),
      decline: async (kernel) => store.declineRestore(kernel),
    },
  });
  const store = openKernelPackStore({
    index: fetchKernelAssetIndex(input.fetcher),
    threads: globalThis.crossOriginIsolated,
    precache: async () => readScopedPrecache(),
    restore: gate.restore,
  });
  return { store, restoreCause: gate.cause };
};

/**
 * The update rule: prepare every pinned kernel for the new build, one at a time, then close the store.
 *
 * @param input - Whether the page is online and under `Save-Data`, whether a pin exists, and how to open the store
 *   (with the new deploy's index fetched now).
 * @returns Each prepare's outcome, but a removed kernel's, which has none; none when nothing ran.
 */
export const updatePinnedKernels = async (
  input: Readonly<{
    onLine: () => boolean;
    saveData: () => boolean;
    hasPins: () => Promise<boolean>;
    open: () => KernelPackStore;
  }>,
): Promise<readonly PrepareOutcome[]> => {
  if (!input.onLine() || input.saveData() || !(await input.hasPins())) {
    return [];
  }
  const store = input.open();
  try {
    const outcomes: PrepareOutcome[] = [];
    for (const kernel of await store.pinnedKernels()) {
      // A kernel removed since the list was read stays removed: `update` checks the pin under the pack lock.
      // oxlint-disable-next-line no-await-in-loop -- One pack at a time, so an update never competes with itself.
      const outcome = await store.update(kernel);
      if (outcome !== undefined) {
        outcomes.push(outcome);
      }
    }
    return outcomes;
  } finally {
    store.close();
  }
};

/** What {@link startPageKernelPacks} runs on; the page's own by default. */
export type PageKernelPacksDeps = Readonly<{
  onLine: () => boolean;
  saveData: () => boolean;
  hasPins: () => Promise<boolean>;
  /** Open the page's store, with the running deploy's index fetched now. */
  open: () => KernelPackStore;
  /**
   * Whether a service worker of the page's own build already controls the page when it attaches (KA5b): no install
   * event fires for it, so the update rule runs once at start. Not by default.
   */
  workerActive?: () => boolean | Promise<boolean>;
}>;

/**
 * Whether the worker that controls the page is of the page's own build, by the `active` version pointer the worker
 * writes when it activates (`tau-versions-v3`). Only then does the start run the update rule: an older controller may
 * not serve what a prepare stores, and the page's own build's worker announces its install when it comes.
 *
 * @param input - Whether a worker controls the page, the page's build id (`0` when unknown) and the pointer's read.
 * @returns Whether the controller is of the page's build; `false` when anything is unknown.
 */
export const controllerServesPage = async (
  input: Readonly<{ controlled: boolean; buildId: number; readActiveBuild: () => Promise<number | undefined> }>,
): Promise<boolean> => {
  if (!input.controlled || input.buildId === 0) {
    return false;
  }
  try {
    return (await input.readActiveBuild()) === input.buildId;
  } catch {
    return false;
  }
};

/** The `active` version pointer's build id, or `undefined` when none is stored. Opens no cache. */
const readActiveBuild = async (): Promise<number | undefined> => {
  const stored = await globalThis.caches.match(new URL(activeVersionPath, globalThis.location.origin).href, {
    cacheName: versionStateCacheName,
  });
  const text = stored === undefined ? '' : await stored.text();
  return /^\d+$/u.test(text) ? Number(text) : undefined;
};

const pageDeps = (): PageKernelPacksDeps => ({
  onLine: () => globalThis.navigator.onLine,
  saveData: saveDataOn,
  hasPins: hasPinnedKernels,
  open: () => openPageKernelPackStore().store,
  workerActive: async () => {
    const controller = (globalThis.navigator as Partial<Navigator> | undefined)?.serviceWorker?.controller;
    return controllerServesPage({
      controlled: controller !== null && controller !== undefined,
      buildId: readBuildId(),
      readActiveBuild,
    });
  },
});

/**
 * Start the page's kernel packs: when a pin exists, keep a store open for the page's lifetime (its build stays rooted
 * while this tab runs it), and run the update rule whenever a new build's worker installs.
 *
 * @param deps - The page's state and store, the page's own by default.
 * @returns The update rule's trigger for `startServiceWorker`'s `onWorkerInstalled`, and a stop.
 */
export const startPageKernelPacks = (
  deps: PageKernelPacksDeps = pageDeps(),
): Readonly<{ onWorkerInstalled: () => void; stop: () => void }> => {
  const life: { page?: KernelPackStore; stopped: boolean } = { stopped: false };
  /** Set while the update rule runs; `dirty` when another worker installed meanwhile, which runs it again. */
  const update = { running: false, dirty: false };
  /** Whether a worker installed while the rule ran (read through a call: the loop's await changes it). */
  const rerun = (): boolean => update.dirty && !life.stopped;
  const stopped = (): boolean => life.stopped;
  const runUpdates = async (): Promise<void> => {
    update.running = true;
    try {
      do {
        update.dirty = false;
        try {
          // oxlint-disable-next-line no-await-in-loop -- One run at a time; a rerun fetches the then-current index.
          await updatePinnedKernels(deps);
        } catch {
          // The next new worker, or the Kernels section, tries again.
        }
      } while (rerun());
    } finally {
      update.running = false;
    }
  };
  const onWorkerInstalled = (): void => {
    if (update.running) {
      update.dirty = true;
      return;
    }
    void runUpdates();
  };
  // async-iife: bootstrap -- opening the store never blocks the page; with no pin nothing is fetched.
  void (async () => {
    try {
      const pinned = await deps.hasPins();
      if (pinned && !life.stopped) {
        life.page = deps.open();
        // A worker of the page's build already active at attach announces no install: its build may not be the pins'
        // (KA5b). An older controller runs nothing here: the page's own build's worker announces its install.
        const active = (await deps.workerActive?.()) === true;
        // A stop during the question starts nothing (read through a call: the await changes it).
        if (active && !stopped()) {
          onWorkerInstalled();
        }
      }
    } catch {
      // No Cache Storage: the kernels load from the network as with no worker.
    }
  })();
  return {
    onWorkerInstalled,
    stop: () => {
      life.stopped = true;
      life.page?.close();
    },
  };
};
