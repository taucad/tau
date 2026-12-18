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
 * Loaded by Settings, which the boot tier holds, so it imports only the store's record readers and message names.
 */
import { isUpdateWaiting, versionStateCacheName, versionStateMessageType } from '#offline/pwa-messages.js';
import type { VersionStateAnswer } from '#offline/pwa-messages.js';
import { readVersionPointers, readVersionWhole } from '#offline/service-worker-store.js';
import type { StoreCache } from '#offline/service-worker-store.js';

/** What the row shows. */
export type OfflineAvailability = Readonly<{
  /** Whether the active version's whole record exists. */
  whole: boolean;
  /** Bytes of the catalogue not yet stored, when the controlling worker answered. */
  bytesLeft: number | undefined;
  /** Bytes of the whole catalogue, when the controlling worker answered. */
  bytesTotal: number | undefined;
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

/** The active version's whole record, read now; not whole without the cache, the pointer or the record. */
const readActiveWhole = async (storage: OfflineAvailabilitySources['caches'], origin: string): Promise<boolean> => {
  try {
    if (storage === undefined || !(await storage.has(versionStateCacheName))) {
      return false;
    }
    const state = (await storage.open(versionStateCacheName)) as StoreCache;
    const { active } = await readVersionPointers(state, origin);
    return active !== undefined && (await readVersionWhole(state, origin, active)) !== undefined;
  } catch {
    return false;
  }
};

/** The controlling worker's catalogue bytes, or `undefined` with no worker, no answer in time or an older worker. */
const askBytes = async (
  controller: OfflineAvailabilitySources['controller'],
  setTimer: NonNullable<OfflineAvailabilitySources['setTimer']>,
): Promise<Pick<OfflineAvailability, 'bytesLeft' | 'bytesTotal'>> => {
  const none = { bytesLeft: undefined, bytesTotal: undefined };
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
        resolve(
          data?.type === versionStateMessageType &&
            typeof data.bytesLeft === 'number' &&
            typeof data.bytesTotal === 'number'
            ? { bytesLeft: data.bytesLeft, bytesTotal: data.bytesTotal }
            : none,
        );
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
 * @returns Whether the active version is whole, from its whole record, and the catalogue's bytes left and total (none
 *   while a worker waits).
 */
export const readOfflineAvailability = async (sources: OfflineAvailabilitySources): Promise<OfflineAvailability> => {
  const [whole, bytes] = await Promise.all([
    readActiveWhole(sources.caches, sources.origin),
    askBytes(isUpdateWaiting(sources.registration) ? null : sources.controller, sources.setTimer ?? defaultTimer),
  ]);
  return { whole, ...bytes };
};
