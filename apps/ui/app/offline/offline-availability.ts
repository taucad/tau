/**
 * What Settings' "Make Tau available offline" row reads (offline PWA blueprint revision 6, OW4): whether the person's
 * request is stored, whether the active version is whole, and how much of its catalogue is still to download.
 *
 * **Whole** is read from the worker's whole record, every time: the record the worker wrote for the build the version
 * records' `active` pointer names (`tau-versions-v3`). Nothing is remembered between readings, so a version an update
 * replaced reads not whole as soon as the new worker is active, whatever an earlier reading said. **Bytes** come from
 * the controlling worker's version-state answer, the sum of its catalogue entries' sizes not yet stored; they give the
 * row its progress and never decide whole. While the registration has a waiting worker the reading asks the active worker
 * nothing and shows no bytes ({@link isUpdateWaiting}, K1): the row's 2 s poll would otherwise keep an update waiting.
 *
 * **Settled** (OW7) is read the same way as whole, from the settled record of the active build (a reader that finds
 * both takes whole): the missing count, up to ten paths, and whether every shell's closure is stored. **The cause**
 * that keeps the fill from going on (`quota` or `no-headroom`) comes from the worker's answer, beside the bytes.
 *
 * Loaded by Settings, which the boot tier holds, so it imports only the version records' readers (`version-records.ts`)
 * and message names.
 */
import {
  isUpdateWaiting,
  settledPathsShown,
  versionStateCacheName,
  versionStateMessageType,
} from '#offline/pwa-messages.js';
import type { FillStopCause, VersionSettledSummary, VersionStateAnswer } from '#offline/pwa-messages.js';
import { readVersionPointers, readVersionSettled, readVersionWhole } from '#offline/version-records.js';

/** What the row shows. */
export type OfflineAvailability = Readonly<{
  /** Whether the active version's whole record exists. */
  whole: boolean;
  /** Bytes of the catalogue not yet stored, when the controlling worker answered. */
  bytesLeft: number | undefined;
  /** Bytes of the whole catalogue, when the controlling worker answered. */
  bytesTotal: number | undefined;
  /** The active version's settled record, summarised, when it is settled and not whole (OW7). */
  settled: VersionSettledSummary | undefined;
  /** What keeps the fill from going on, when the controlling worker named it (OW7). */
  cause: FillStopCause | undefined;
}>;

/** How long a reading waits for the worker's answer before it shows no bytes. Milliseconds. */
export const offlineAvailabilityWait = 1000;

/** What a reading reads from. */
export type OfflineAvailabilitySources = Readonly<{
  /** The origin's Cache Storage, or `undefined` where there is none. */
  caches: Pick<CacheStorage, 'has' | 'open'> | undefined;
  origin: string;
  /** The worker that controls the page, or `null` with none. */
  // oxlint-disable-next-line typescript/no-restricted-types -- The DOM answers an uncontrolled page with `null`.
  controller: Pick<ServiceWorker, 'postMessage'> | null;
  /** The page's registration, or `undefined` with none: with a waiting worker, nothing is asked of the controller. */
  registration: Pick<ServiceWorkerRegistration, 'waiting'> | undefined;
  /** Runs the callback after a delay; returns its cancel. */
  setTimer?: (callback: () => void, milliseconds: number) => () => void;
}>;

const defaultTimer = (callback: () => void, milliseconds: number): (() => void) => {
  const timer = setTimeout(callback, milliseconds);
  return () => {
    clearTimeout(timer);
  };
};

type ActiveRecords = Pick<OfflineAvailability, 'whole' | 'settled'>;

/**
 * The active version's whole and settled records, read now: not whole and not settled without the cache, the pointer or
 * the record, and not settled when whole.
 */
const readActiveRecords = async (
  storage: OfflineAvailabilitySources['caches'],
  origin: string,
): Promise<ActiveRecords> => {
  const none: ActiveRecords = { whole: false, settled: undefined };
  try {
    if (storage === undefined || !(await storage.has(versionStateCacheName))) {
      return none;
    }
    const state = await storage.open(versionStateCacheName);
    const { active } = await readVersionPointers(state, origin);
    if (active === undefined) {
      return none;
    }
    if ((await readVersionWhole(state, origin, active)) !== undefined) {
      return { whole: true, settled: undefined };
    }
    const settled = await readVersionSettled(state, origin, active);
    return {
      whole: false,
      settled:
        settled === undefined
          ? undefined
          : {
              count: settled.missing.length,
              paths: settled.missing.slice(0, settledPathsShown).map((entry) => entry.url),
              shells: settled.shells,
            },
    };
  } catch {
    return none;
  }
};

type WorkerAnswer = Pick<OfflineAvailability, 'bytesLeft' | 'bytesTotal' | 'cause'>;

const isCause = (value: unknown): value is FillStopCause => value === 'quota' || value === 'no-headroom';

/**
 * The controlling worker's catalogue bytes and the cause it names, or none with no worker, no answer in time or an
 * older worker.
 */
const askWorker = async (
  controller: OfflineAvailabilitySources['controller'],
  setTimer: NonNullable<OfflineAvailabilitySources['setTimer']>,
): Promise<WorkerAnswer> => {
  const none: WorkerAnswer = { bytesLeft: undefined, bytesTotal: undefined, cause: undefined };
  if (controller === null) {
    return none;
  }
  const channel = new MessageChannel();
  try {
    return await new Promise((resolve) => {
      const cancel = setTimer(() => {
        resolve(none);
      }, offlineAvailabilityWait);
      channel.port1.addEventListener('message', (event: MessageEvent) => {
        cancel();
        const data = event.data as Partial<VersionStateAnswer> | undefined;
        if (data?.type !== versionStateMessageType) {
          resolve(none);
          return;
        }
        const sized = typeof data.bytesLeft === 'number' && typeof data.bytesTotal === 'number';
        resolve({
          bytesLeft: sized ? data.bytesLeft : undefined,
          bytesTotal: sized ? data.bytesTotal : undefined,
          cause: isCause(data.cause) ? data.cause : undefined,
        });
      });
      channel.port1.start();
      controller.postMessage({ type: versionStateMessageType }, [channel.port2]);
    });
  } catch {
    return none;
  } finally {
    channel.port1.close();
  }
};

/**
 * Read what the row shows, now.
 *
 * @param sources - The origin's caches, its origin, the controlling worker and the page's registration.
 * @returns Whether the active version is whole or settled, from its records, and the catalogue's bytes left and total
 *   and the cause the worker names (none while a worker waits).
 */
export const readOfflineAvailability = async (sources: OfflineAvailabilitySources): Promise<OfflineAvailability> => {
  const [records, answer] = await Promise.all([
    readActiveRecords(sources.caches, sources.origin),
    askWorker(isUpdateWaiting(sources.registration) ? null : sources.controller, sources.setTimer ?? defaultTimer),
  ]);
  return { ...records, ...answer };
};
