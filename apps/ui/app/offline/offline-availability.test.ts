// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { versionStateCacheName, versionStateMessageType } from '#offline/pwa-messages.js';
import { versionRecordKeys } from '#offline/service-worker-store.js';
import { activeVersionPath } from '#offline/version-records.js';
import { offlineAvailabilityWait, readOfflineAvailability } from '#offline/offline-availability.js';
import type { OfflineAvailabilitySources } from '#offline/offline-availability.js';

const origin = 'https://tau.new';

/** An in-memory Cache Storage holding the version records' cache only, keyed by URL. */
const createStorage = (): {
  storage: NonNullable<OfflineAvailabilitySources['caches']>;
  records: Map<string, string>;
  exists: { value: boolean };
} => {
  const records = new Map<string, string>();
  const exists = { value: true };
  const state = {
    match: async (key: string) => {
      const text = records.get(key);
      return text === undefined ? undefined : new Response(text);
    },
  };
  const storage = {
    has: async (name: string) => name === versionStateCacheName && exists.value,
    open: async () => state as unknown as Cache,
  };
  return { storage, records, exists };
};

const activate = (records: Map<string, string>, buildId: number): void => {
  records.set(new URL(activeVersionPath, origin).href, String(buildId));
};

const recordWhole = (records: Map<string, string>, buildId: number): void => {
  records.set(versionRecordKeys.whole(origin, buildId), JSON.stringify({ superseded: [] }));
};

/** A controlling worker that answers the version-state question with `answer`, or never when it is `undefined`. */
const createController = (answer: Record<string, unknown> | undefined): Pick<ServiceWorker, 'postMessage'> => ({
  postMessage: ((message: unknown, transfer: Transferable[]) => {
    const port = transfer[0] as MessagePort;
    if (answer !== undefined && (message as { type?: string }).type === versionStateMessageType) {
      port.postMessage({ type: versionStateMessageType, ...answer });
    }
  }) as ServiceWorker['postMessage'],
});

describe('readOfflineAvailability (OW4)', () => {
  it('should read whole from the active version’s whole record, and bytes from the controlling worker', async () => {
    const { storage, records } = createStorage();
    activate(records, 1000);
    recordWhole(records, 1000);
    const reading = await readOfflineAvailability({
      caches: storage,
      origin,
      registration: undefined,
      controller: createController({ whole: true, buildId: 1000, bytesLeft: 0, bytesTotal: 2048 }),
    });
    expect(reading).toStrictEqual({
      whole: true,
      bytesLeft: 0,
      bytesTotal: 2048,
      settled: undefined,
      cause: undefined,
    });
  });

  it('should read not whole once a new version is active, whatever an earlier reading said: nothing is remembered', async () => {
    const { storage, records } = createStorage();
    const controller = createController({ whole: false, buildId: 2000, bytesLeft: 512, bytesTotal: 2048 });
    activate(records, 1000);
    recordWhole(records, 1000);
    const before = await readOfflineAvailability({ caches: storage, origin, controller, registration: undefined });
    expect(before.whole).toBe(true);

    // An update activated: its version has no whole record yet, though the previous one's is still kept.
    activate(records, 2000);
    expect(
      await readOfflineAvailability({ caches: storage, origin, controller, registration: undefined }),
    ).toStrictEqual({
      whole: false,
      bytesLeft: 512,
      bytesTotal: 2048,
      settled: undefined,
      cause: undefined,
    });

    recordWhole(records, 2000);
    const after = await readOfflineAvailability({ caches: storage, origin, controller, registration: undefined });
    expect(after.whole).toBe(true);
  });

  it('should take the record over the worker’s answer: the bytes never decide whole', async () => {
    const { storage, records } = createStorage();
    activate(records, 1000);
    const reading = await readOfflineAvailability({
      caches: storage,
      origin,
      registration: undefined,
      controller: createController({ whole: true, buildId: 1000, bytesLeft: 0, bytesTotal: 2048 }),
    });
    expect(reading.whole).toBe(false);
  });

  it('should read not whole with no version records, no active pointer or no Cache Storage', async () => {
    const { storage, records, exists } = createStorage();
    recordWhole(records, 1000);
    const noPointer = await readOfflineAvailability({
      caches: storage,
      origin,
      controller: null,
      registration: undefined,
    });
    expect(noPointer.whole).toBe(false);
    activate(records, 1000);
    exists.value = false;
    const noRecords = await readOfflineAvailability({
      caches: storage,
      origin,
      controller: null,
      registration: undefined,
    });
    expect(noRecords.whole).toBe(false);
    expect(
      await readOfflineAvailability({ caches: undefined, origin, controller: null, registration: undefined }),
    ).toStrictEqual({
      whole: false,
      bytesLeft: undefined,
      bytesTotal: undefined,
      settled: undefined,
      cause: undefined,
    });
  });

  it('should show no bytes with no controller, an older worker’s answer, or no answer within the wait', async () => {
    const { storage } = createStorage();
    expect(
      await readOfflineAvailability({ caches: storage, origin, controller: null, registration: undefined }),
    ).toMatchObject({
      bytesLeft: undefined,
    });
    const older = createController({ whole: false, buildId: 1000 });
    expect(
      await readOfflineAvailability({ caches: storage, origin, controller: older, registration: undefined }),
    ).toMatchObject({
      bytesLeft: undefined,
    });
    const waits: number[] = [];
    const silent = await readOfflineAvailability({
      caches: storage,
      origin,
      registration: undefined,
      controller: createController(undefined),
      setTimer: (callback, milliseconds) => {
        waits.push(milliseconds);
        callback();
        return () => undefined;
      },
    });
    expect(silent).toStrictEqual({
      whole: false,
      bytesLeft: undefined,
      bytesTotal: undefined,
      settled: undefined,
      cause: undefined,
    });
    expect(waits).toStrictEqual([offlineAvailabilityWait]);
  });

  it('should post no version-state message while a worker waits, and still read whole from the record (K1)', async () => {
    const { storage, records } = createStorage();
    activate(records, 1000);
    recordWhole(records, 1000);
    const posted: unknown[] = [];
    const controller: Pick<ServiceWorker, 'postMessage'> = {
      postMessage: ((message: unknown) => {
        posted.push(message);
      }) as ServiceWorker['postMessage'],
    };
    const next: Partial<ServiceWorker> = { state: 'installed' };
    const waiting = { waiting: next as ServiceWorker };
    expect(await readOfflineAvailability({ caches: storage, origin, controller, registration: waiting })).toStrictEqual(
      {
        whole: true,
        bytesLeft: undefined,
        bytesTotal: undefined,
        settled: undefined,
        cause: undefined,
      },
    );
    expect(posted).toStrictEqual([]);
  });

  it('should read the active version’s settled record, with or without its shells, and whole over it', async () => {
    const { storage, records } = createStorage();
    activate(records, 1000);
    const missing = Array.from({ length: 12 }, (_, index) => ({
      url: `/assets/blocked-${String(index)}.js`,
      reason: 'blocked',
    }));
    const recordSettled = (shells: boolean): void => {
      records.set(versionRecordKeys.settled(origin, 1000), JSON.stringify({ superseded: [], missing, shells }));
    };
    const read = async () =>
      readOfflineAvailability({ caches: storage, origin, controller: null, registration: undefined });
    recordSettled(true);
    const withShells = await read();
    expect(withShells.settled).toStrictEqual({
      count: 12,
      paths: missing.slice(0, 10).map(({ url }) => url),
      shells: true,
    });
    recordSettled(false);
    expect(await read()).toMatchObject({ whole: false, settled: { count: 12, shells: false } });
    recordWhole(records, 1000);
    expect(await read()).toMatchObject({ whole: true, settled: undefined });
  });

  it('should read the cause the controlling worker names: paused for headroom, stopped for quota', async () => {
    const { storage, records } = createStorage();
    activate(records, 1000);
    for (const cause of ['no-headroom', 'quota'] as const) {
      const controller = createController({ whole: false, buildId: 1000, bytesLeft: 512, bytesTotal: 2048, cause });
      // oxlint-disable-next-line no-await-in-loop -- two causes, one reading each.
      const reading = await readOfflineAvailability({ caches: storage, origin, controller, registration: undefined });
      expect(reading).toStrictEqual({ whole: false, bytesLeft: 512, bytesTotal: 2048, settled: undefined, cause });
    }
  });
});
