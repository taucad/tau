/**
 * The person's standing request to keep Tau available offline under `Save-Data` (offline PWA blueprint revision 6,
 * Q3 B; Triggered). Settings' "Make Tau available offline" switch (OW4) stores it when turned on and deletes it when
 * turned off; it is not cleared when the version is whole. The page reads it before asking for fill batches, and the
 * installing worker reads it before an update's diff batch, so a device that opted in stays whole across updates.
 *
 * Kept in IndexedDB, which the page and the worker both reach, never in Cache Storage, which safe mode, the kill
 * switch and the fleet rule's retirement delete. Imports nothing, so the worker bundle and the page's on-demand chunk
 * carry only this.
 */

/** The IndexedDB database the request is kept in. */
export const offlineRequestDatabase = 'tau-offline-request';
const storeName = 'state';
const requestKey = 'request';

const openDatabase = async (factory: IDBFactory): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    const request = factory.open(offlineRequestDatabase, 1);
    request.addEventListener('upgradeneeded', () => {
      request.result.createObjectStore(storeName);
    });
    request.addEventListener('success', () => {
      resolve(request.result);
    });
    request.addEventListener('error', () => {
      reject(request.error ?? new Error('IndexedDB refused'));
    });
  });

const run = async <T>(
  factory: IDBFactory,
  mode: IDBTransactionMode,
  operation: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> => {
  const database = await openDatabase(factory);
  try {
    return await new Promise<T>((resolve, reject) => {
      const request = operation(database.transaction(storeName, mode).objectStore(storeName));
      request.addEventListener('success', () => {
        resolve(request.result);
      });
      request.addEventListener('error', () => {
        reject(request.error ?? new Error('IndexedDB refused'));
      });
    });
  } finally {
    database.close();
  }
};

/**
 * Whether the person's request is stored.
 *
 * @param factory - The realm's IndexedDB factory; without one there is no request.
 * @returns `true` when the request is stored; `false` when it is not, or cannot be read.
 */
export const readOfflineRequest = async (factory: IDBFactory | undefined): Promise<boolean> => {
  if (factory === undefined) {
    return false;
  }
  try {
    return (await run(factory, 'readonly', (store) => store.get(requestKey))) === true;
  } catch {
    return false;
  }
};

/**
 * Store the person's request, or delete it (the switch turned off).
 *
 * @param factory - The realm's IndexedDB factory.
 * @param requested - Whether the person asks for Tau to be kept offline.
 */
export const writeOfflineRequest = async (factory: IDBFactory, requested: boolean): Promise<void> => {
  await (requested
    ? run(factory, 'readwrite', (store) => store.put(true, requestKey))
    : run(factory, 'readwrite', (store) => store.delete(requestKey)));
};

/**
 * Whether the browser asks to save data (`Save-Data`, `navigator.connection.saveData`).
 *
 * @param navigatorLike - The realm's navigator.
 * @returns `true` under `Save-Data`.
 */
export const saveDataOn = (navigatorLike: unknown): boolean =>
  (navigatorLike as { connection?: { saveData?: boolean } } | undefined)?.connection?.saveData === true;

/**
 * Whether `Save-Data` keeps this realm from filling: it is on and the person's request is not stored.
 *
 * @param navigatorLike - The realm's navigator.
 * @param factory - The realm's IndexedDB factory.
 * @returns `true` when the fill and the diff batch must not run.
 */
export const saveDataBlocksFill = async (navigatorLike: unknown, factory: IDBFactory | undefined): Promise<boolean> =>
  saveDataOn(navigatorLike) && !(await readOfflineRequest(factory));

/**
 * The page's IndexedDB factory for the request, or `undefined` where the realm has none. The request is its own small
 * database, not the object-store provider's, because the service worker reads it too, in a realm that loads no app
 * code, and because it must outlive every worker cache.
 *
 * @returns The factory.
 */
// oxlint-disable-next-line tau-lint/no-direct-indexeddb -- Dedicated request database the service worker also reads; see the note above.
export const pageOfflineRequestStore = (): IDBFactory | undefined => globalThis.indexedDB;

/**
 * The channel on which a page announces that the person's request changed (Settings' switch, OW4), so every page of
 * the origin, the one that changed it included, asks for the fill at once instead of at its next page load.
 */
export const offlineRequestChannelName = 'tau-offline-request';

/** Tell every page of the origin that the request changed. Where the realm has no `BroadcastChannel`, nothing is sent. */
export const announceOfflineRequest = (): void => {
  if (typeof BroadcastChannel === 'undefined') {
    return;
  }
  const channel = new BroadcastChannel(offlineRequestChannelName);
  channel.postMessage({ type: offlineRequestChannelName });
  channel.close();
};

/**
 * Run the listener each time a page announces that the request changed ({@link announceOfflineRequest}).
 *
 * @param listener - Called on each announcement, from any page of the origin.
 * @returns The unsubscribe.
 */
export const subscribeOfflineRequest = (listener: () => void): (() => void) => {
  if (typeof BroadcastChannel === 'undefined') {
    return () => undefined;
  }
  const channel = new BroadcastChannel(offlineRequestChannelName);
  channel.addEventListener('message', listener);
  return () => {
    channel.removeEventListener('message', listener);
    channel.close();
  };
};
