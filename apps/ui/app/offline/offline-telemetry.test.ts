/**
 * The offline page side's telemetry (offline PWA blueprint revision 7, OW9 item 4; Observability): each event once,
 * under the analytics boundary's three-state decision; the worker's report records drained once across tabs.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  admitOfflineCapture,
  declineOfflineCapture,
  readOfflineCapture,
  releaseOfflineCapture,
  subscribeOfflineCapture,
} from '#telemetry/offline-capture.js';
import { isOfflineReportKey, writeOfflineReport } from '#offline/offline-report.js';
import { fillMessageType, versionStateCacheName } from '#offline/pwa-messages.js';
import { startOfflineTelemetry, wholeProgressKey } from '#offline/offline-telemetry.js';
import type { OfflineReading, OfflineTelemetryDeps, TelemetryContainer } from '#offline/offline-telemetry.js';
import type { FleetLock } from '#offline/pwa-registration.js';

/* eslint-disable @typescript-eslint/naming-convention -- event properties are analytics wire names. */

const origin = 'https://tau.new';
const build = 1_800_000_000_000;

/** One origin's Cache Storage, shared by the tabs of a test. */
const createDevice = () => {
  const records = new Map<string, Response>();
  let present = false;
  const cache = {
    keys: async () => [...records.keys()].map((url) => new Request(url)),
    match: async (key: string) => records.get(key)?.clone(),
    delete: vi.fn(async (key: string) => records.delete(key)),
    put: async (key: string, response: Response) => {
      records.set(key, response);
    },
  };
  const caches = {
    has: async (name: string) => present && name === versionStateCacheName,
    open: async () => cache,
  } as unknown as Pick<CacheStorage, 'has' | 'open'>;
  const storage = new Map<string, string>();
  /** One exclusive lock per name, shared by the tabs, as `navigator.locks` is. */
  const tails = new Map<string, Promise<unknown>>();
  const lock: FleetLock = async <T>(name: string, callback: () => Promise<T>): Promise<T> => {
    const previous = tails.get(name);
    const run = (async (): Promise<T> => {
      try {
        await previous;
      } catch {
        // The previous holder's failure releases the lock all the same.
      }
      return callback();
    })();
    tails.set(name, run);
    return run;
  };
  let clock = 1_000_000;
  const report = async (event: 'rebuild' | 'repair', props = {}): Promise<void> => {
    present = true;
    await writeOfflineReport(
      {
        origin,
        write: async (key, response) => {
          records.set(key, response);
          return 'stored';
        },
        records: cache,
        clients: { matchAll: async () => [] },
      },
      { event, props },
    );
  };
  const setActive = (buildId: number, whole: boolean): void => {
    present = true;
    records.set(`${origin}/__tau/active`, new Response(String(buildId)));
    if (whole) {
      records.set(`${origin}/__tau/whole/${String(buildId)}`, Response.json({ superseded: [] }));
    }
  };
  return {
    caches,
    cache,
    storage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storage.set(key, value);
      },
    },
    raw: storage,
    lock,
    report,
    setActive,
    reportKeys: () => [...records.keys()].filter((key) => isOfflineReportKey(origin, key)),
    now: () => clock,
    advance: (milliseconds: number) => {
      clock += milliseconds;
    },
  };
};

/** A tab on the device: its container, its idle signal and its telemetry. */
const openTab = (
  device: ReturnType<typeof createDevice>,
  options: Readonly<{ reading?: OfflineReading; startsFill?: boolean; online?: boolean; saveData?: boolean }> = {},
) => {
  const target = new EventTarget();
  const container = Object.assign(target, {
    controller: { postMessage: vi.fn() },
    // oxlint-disable-next-line unicorn/no-null -- the platform's value for an empty place.
    getRegistration: async () => ({ waiting: null }),
  }) as unknown as TelemetryContainer;
  let idle: (() => void) | undefined;
  const readAvailability = vi.fn(
    async (): Promise<OfflineReading> =>
      options.reading ?? {
        whole: false,
        bytesLeft: undefined,
        bytesTotal: undefined,
        settled: undefined,
        cause: undefined,
      },
  );
  const deps: OfflineTelemetryDeps = {
    buildId: build,
    startsFill: () => options.startsFill ?? true,
    container,
    caches: device.caches,
    origin,
    storage: device.storage,
    lock: device.lock,
    whenIdle: (callback) => {
      idle = callback;
      return () => {
        idle = undefined;
      };
    },
    readAvailability,
    isOnline: () => options.online ?? true,
    saveDataBlocks: async () => options.saveData ?? false,
    saveData: () => options.saveData ?? false,
    standalone: () => false,
    now: device.now,
  };
  const telemetry = startOfflineTelemetry(deps);
  return {
    telemetry,
    readAvailability,
    idle: async () => {
      idle?.();
      await vi.waitFor(async () => {
        await Promise.resolve();
      });
      await settle();
    },
    post: async (data: unknown) => {
      target.dispatchEvent(new MessageEvent('message', { data }));
      await settle();
    },
  };
};

const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 20; turn += 1) {
    // oxlint-disable-next-line no-await-in-loop -- lets each reading's chain of awaits run.
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  }
};

/** An admitted capture that records each event. */
const admit = () => {
  const events: Array<{ event: string; properties: Readonly<Record<string, unknown>> }> = [];
  admitOfflineCapture((event, properties) => {
    events.push({ event, properties });
    return true;
  });
  return events;
};

afterEach(() => {
  releaseOfflineCapture();
  vi.useRealTimers();
});

describe('offline-capture', () => {
  it('should follow the boundary’s three states, undecided before any call', () => {
    const seen: string[] = [];
    expect(readOfflineCapture().decision).toBe('undecided');
    const unsubscribe = subscribeOfflineCapture((state) => {
      seen.push(state.decision);
    });
    admitOfflineCapture(() => true);
    declineOfflineCapture();
    releaseOfflineCapture();
    unsubscribe();
    admitOfflineCapture(() => true);
    expect(seen).toStrictEqual(['admitted', 'declined', 'undecided']);
  });
});

describe('offline telemetry events (OW9, Observability)', () => {
  it('should send each event once with its properties, and no timer reads the state', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'Date'] });
    const events = admit();
    const device = createDevice();
    device.setActive(build, false);
    const tab = openTab(device);
    await tab.idle();

    expect(events).toStrictEqual([
      {
        event: 'offline_state',
        properties: {
          state: 'filling',
          controlled: true,
          worker_build_matches: true,
          save_data: false,
          standalone: false,
        },
      },
    ]);
    vi.advanceTimersByTime(3_600_000);
    await settle();
    expect(tab.readAvailability).toHaveBeenCalledOnce();

    tab.telemetry.onInstallOutcome('installed', 1234.4);
    expect(events.at(-1)).toStrictEqual({ event: 'offline_install', properties: { outcome: 'installed', ms: 1234 } });

    // Two batches, then the worker's `whole`: the state is read again, and `offline_whole` sent once.
    tab.telemetry.onFillEvent({ kind: 'asked' });
    device.advance(5000);
    tab.telemetry.onFillEvent({
      kind: 'answered',
      answer: { type: fillMessageType, result: 'stored', stored: 400, buildId: build },
      ends: false,
    });
    tab.telemetry.onFillEvent({ kind: 'asked' });
    tab.telemetry.onFillEvent({
      kind: 'answered',
      answer: { type: fillMessageType, result: 'stored', stored: 10, buildId: build },
      ends: false,
    });
    device.setActive(build, true);
    tab.readAvailability.mockResolvedValue({
      whole: true,
      bytesLeft: 0,
      bytesTotal: 10,
      settled: undefined,
      cause: undefined,
    });
    device.advance(1000);
    tab.telemetry.onFillEvent({
      kind: 'answered',
      answer: { type: fillMessageType, result: 'whole', buildId: build },
      ends: true,
    });
    await settle();
    await tab.post({ type: fillMessageType, result: 'whole' });

    const names = events.map(({ event }) => event);
    expect(names.filter((name) => name === 'offline_whole')).toHaveLength(1);
    expect(events.find(({ event }) => event === 'offline_whole')?.properties).toStrictEqual({
      ms_since_first_ask: 6000,
      batches: 2,
      settled: false,
    });
    expect(events.findLast(({ event }) => event === 'offline_state')?.properties['state']).toBe('whole');

    // A second tab of the same device sends no second `offline_whole` for the build.
    const second = openTab(device, {
      reading: { whole: true, bytesLeft: 0, bytesTotal: 10, settled: undefined, cause: undefined },
    });
    await second.idle();
    expect(events.filter(({ event }) => event === 'offline_whole')).toHaveLength(1);
  });

  it('should send a settled reading (OW7) as `settled` with its missing count and paths', async () => {
    const events = admit();
    const device = createDevice();
    device.setActive(build, false);
    const paths = Array.from({ length: 10 }, (_, index) => `/assets/f${String(index)}.js`);
    const tab = openTab(device, {
      reading: {
        whole: false,
        bytesLeft: 5,
        bytesTotal: 10,
        settled: { count: 12, paths, shells: true },
        cause: undefined,
      },
    });
    await tab.idle();
    expect(events[0]).toStrictEqual({
      event: 'offline_state',
      properties: {
        state: 'settled',
        controlled: true,
        worker_build_matches: true,
        missing_files: 12,
        missing_paths: paths,
        save_data: false,
        standalone: false,
      },
    });
  });

  it('should send `offline_whole` with `settled: true` when the build settles (OW7)', async () => {
    const events = admit();
    const device = createDevice();
    device.setActive(build, false);
    const tab = openTab(device, {
      reading: {
        whole: false,
        bytesLeft: 1,
        bytesTotal: 10,
        settled: { count: 1, paths: ['/assets/f0.js'], shells: true },
        cause: undefined,
      },
    });
    await tab.idle();
    expect(events.filter(({ event }) => event === 'offline_whole')).toStrictEqual([
      { event: 'offline_whole', properties: { ms_since_first_ask: null, batches: 0, settled: true } },
    ]);
  });

  it('should send a reading whose cause is `quota` (OW7) as `stopped` with that cause', async () => {
    const events = admit();
    const device = createDevice();
    device.setActive(build, false);
    const tab = openTab(device, {
      reading: { whole: false, bytesLeft: 5, bytesTotal: 10, settled: undefined, cause: 'quota' },
    });
    await tab.idle();
    expect(events).toStrictEqual([
      {
        event: 'offline_state',
        properties: {
          state: 'stopped',
          cause: 'quota',
          controlled: true,
          worker_build_matches: true,
          save_data: false,
          standalone: false,
        },
      },
    ]);
  });

  it.each([
    [{ online: false }, 'stopped', 'offline'],
    [{ saveData: true }, 'stopped', 'save-data'],
    [{ startsFill: false }, 'boot', undefined],
  ] as const)('should derive %o as %s', async (options, state, cause) => {
    const events = admit();
    const device = createDevice();
    const tab = openTab(device, options);
    await tab.idle();
    expect(events[0]?.properties['state']).toBe(state);
    expect(events[0]?.properties['cause']).toBe(cause);
    expect(events[0]?.properties['worker_build_matches']).toBe(false);
  });

  it('should send nothing while analytics are declined', async () => {
    declineOfflineCapture();
    const device = createDevice();
    device.setActive(build, true);
    const tab = openTab(device, {
      reading: { whole: true, bytesLeft: 0, bytesTotal: 1, settled: undefined, cause: undefined },
    });
    await tab.idle();
    tab.telemetry.onInstallOutcome('retired', 1);
    expect(device.raw.get(wholeProgressKey)).toBeUndefined();
    // Nothing was kept for a later admission either: a decline drops what the page owes.
    const events = admit();
    await settle();
    expect(events).toStrictEqual([]);
  });
});

describe('the worker’s report records (OW9, Observability)', () => {
  it('should send at the next page load a report written while no page listened, once with two tabs, and delete it', async () => {
    const events = admit();
    const device = createDevice();
    await device.report('rebuild', { boot_entries: 3 });
    const first = openTab(device);
    const second = openTab(device);
    await Promise.all([first.idle(), second.idle()]);

    expect(events.filter(({ event }) => event === 'offline_report')).toHaveLength(1);
    expect(events.find(({ event }) => event === 'offline_report')?.properties).toMatchObject({
      report: 'rebuild',
      boot_entries: 3,
    });
    expect(device.reportKeys()).toStrictEqual([]);

    // A report written while the tabs are open is drained on the worker's message, once.
    await device.report('repair');
    await Promise.all([first.post({ type: 'tau-offline-report' }), second.post({ type: 'tau-offline-report' })]);
    expect(events.filter(({ event }) => event === 'offline_report')).toHaveLength(2);
    expect(device.reportKeys()).toStrictEqual([]);
  });

  it('should delete the records unsent when analytics are declined', async () => {
    declineOfflineCapture();
    const device = createDevice();
    await device.report('rebuild');
    const tab = openTab(device);
    await tab.idle();
    expect(device.reportKeys()).toStrictEqual([]);
  });
});

describe('no decision known at idle (OW9, item 4)', () => {
  it('should send nothing, delete no record and write no marker; admission then sends each once', async () => {
    const device = createDevice();
    device.setActive(build, true);
    await device.report('rebuild');
    const tab = openTab(device, {
      reading: { whole: true, bytesLeft: 0, bytesTotal: 1, settled: undefined, cause: undefined },
    });
    await tab.idle();
    tab.telemetry.onInstallOutcome('installed', 10);
    await settle();

    expect(device.reportKeys()).toHaveLength(1);
    expect(device.cache.delete).not.toHaveBeenCalled();
    expect(device.raw.get(wholeProgressKey)).toBeUndefined();

    const events = admit();
    await settle();
    expect(events.map(({ event }) => event).toSorted()).toStrictEqual([
      'offline_install',
      'offline_report',
      'offline_state',
      'offline_whole',
    ]);
    expect(device.reportKeys()).toStrictEqual([]);
    expect(JSON.parse(device.raw.get(wholeProgressKey) ?? '{}')).toMatchObject({ [String(build)]: { sent: true } });

    // A later admission (a re-run of the boundary) sends none of them again.
    releaseOfflineCapture();
    const again = admit();
    await settle();
    expect(again).toStrictEqual([]);
  });

  it('should drop the waiting events and delete the records on a decline', async () => {
    const device = createDevice();
    await device.report('rebuild');
    const tab = openTab(device);
    await tab.idle();
    tab.telemetry.onInstallOutcome('installed', 10);
    declineOfflineCapture();
    await settle();
    expect(device.reportKeys()).toStrictEqual([]);

    const events = admit();
    await settle();
    expect(events).toStrictEqual([]);
  });
});

/* eslint-enable @typescript-eslint/naming-convention -- restore application naming rules. */
