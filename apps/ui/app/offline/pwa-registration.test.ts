// @vitest-environment jsdom
/* oxlint-disable typescript/no-restricted-types -- `ServiceWorkerRegistration.waiting` and `installing` are `null` when absent; the double models the platform. */
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServerVerdict } from '#filesystem/build-skew.js';
import type { ReportedBuildFloor } from '#lib/build-identity.js';
import {
  activateIfBuildMessageType,
  buildFloorMessageType,
  fillHoldLease,
  fillHoldMessageType,
  fillMessageType,
  serviceWorkerMessageType,
  skipWaitingMessageType,
  versionStateCacheName,
} from '#offline/pwa-messages.js';
import type { FillAnswer, FillResult } from '#offline/pwa-messages.js';
import { versionRecordKeys } from '#offline/service-worker-store.js';
import type { InstallStarted } from '#offline/version-records.js';
import { offlineRequestDatabase, writeOfflineRequest } from '#offline/offline-request.js';

import {
  askWorkerForFill,
  countedInstallsKey,
  countFailedInstall,
  createFillDriver,
  createOpenHold,
  failedInstallLimit,
  failedInstallsKey,
  fillBackoffLimit,
  fillBackoffStart,
  judgeRedundantInstall,
  recordInstallOutcome,
  startServiceWorker,
  updateAction,
} from '#offline/pwa-registration.js';
import type { FillDriverDeps, FleetLock, PageClock, RedundantInstall } from '#offline/pwa-registration.js';

const skew = {
  verdict: 'unknown' as ServerVerdict,
  listeners: new Set<() => void>(),
  queryLiveBuild: vi.fn<() => Promise<void>>(),
};

const verdict = {
  readServerVerdict: () => skew.verdict,
  subscribeServerVerdict: (listener: () => void) => {
    skew.listeners.add(listener);
    return () => {
      skew.listeners.delete(listener);
    };
  },
  queryLiveBuild: skew.queryLiveBuild,
};

const setVerdict = (next: ServerVerdict): void => {
  skew.verdict = next;
  for (const listener of skew.listeners) {
    listener();
  }
};

/** A registration double whose waiting worker and install events the test controls. */
const createRegistration = (): {
  registration: ServiceWorkerRegistration;
  waiting: { postMessage: ReturnType<typeof vi.fn> } | null;
  active: { scriptURL: string; postMessage?: ReturnType<typeof vi.fn> } | null;
  update: ReturnType<typeof vi.fn>;
  unregister: ReturnType<typeof vi.fn>;
  installNewWorker: () => void;
  failNewInstall: (beforeRedundant?: (worker: EventTarget) => void) => void;
} => {
  const updateListeners: Array<() => void> = [];
  const state = {
    waiting: null as { postMessage: ReturnType<typeof vi.fn> } | null,
    active: null as { scriptURL: string; postMessage?: ReturnType<typeof vi.fn> } | null,
    installing: null as EventTarget | null,
  };
  const update = vi.fn().mockResolvedValue(undefined);
  const unregister = vi.fn().mockResolvedValue(true);
  const registration = {
    unregister,
    get waiting() {
      return state.waiting;
    },
    get installing() {
      return state.installing;
    },
    get active() {
      return state.active;
    },
    update,
    addEventListener: (type: string, listener: () => void) => {
      if (type === 'updatefound') {
        updateListeners.push(listener);
      }
    },
  } as unknown as ServiceWorkerRegistration;
  return {
    registration,
    get waiting() {
      return state.waiting;
    },
    set waiting(value) {
      state.waiting = value;
    },
    get active() {
      return state.active;
    },
    set active(value) {
      state.active = value;
    },
    update,
    unregister,
    failNewInstall: (beforeRedundant) => {
      // A worker whose install started and ended `redundant` without reaching `installed`.
      const worker = Object.assign(new EventTarget(), { state: 'installing' as ServiceWorkerState });
      state.installing = worker;
      for (const listener of updateListeners) {
        listener();
      }
      beforeRedundant?.(worker);
      state.installing = null;
      worker.state = 'redundant';
      worker.dispatchEvent(new Event('statechange'));
    },
    installNewWorker: () => {
      const worker = Object.assign(new EventTarget(), { state: 'installed' as ServiceWorkerState });
      state.installing = worker;
      for (const listener of updateListeners) {
        listener();
      }
      state.installing = null;
      state.waiting = { postMessage: vi.fn() };
      worker.dispatchEvent(new Event('statechange'));
    },
  };
};

let current: ReturnType<typeof createRegistration>;
let registered: boolean;
const onInstallStatus = vi.fn();
const register = vi.fn<(url: string) => Promise<ServiceWorkerRegistration>>();
const cacheNames = new Set<string>();
const cacheStorage = {
  keys: vi.fn(async () => [...cacheNames]),
  delete: vi.fn(async (name: string) => cacheNames.delete(name)),
};

beforeEach(() => {
  vi.useFakeTimers();
  skew.verdict = 'unknown';
  skew.listeners.clear();
  skew.queryLiveBuild.mockReset().mockResolvedValue(undefined);
  current = createRegistration();
  registered = true;
  cacheNames.clear();
  globalThis.localStorage.clear();
  Object.defineProperty(globalThis, 'caches', { configurable: true, value: cacheStorage });
  register.mockReset().mockImplementation(async () => {
    registered = true;
    return current.registration;
  });
  Object.defineProperty(globalThis.navigator, 'serviceWorker', {
    configurable: true,
    value: {
      register,
      getRegistration: async () => (registered ? current.registration : undefined),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    },
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  // oxlint-disable-next-line @typescript-eslint/no-dynamic-delete -- removing the jsdom test double.
  delete (globalThis.navigator as { serviceWorker?: unknown }).serviceWorker;
  // oxlint-disable-next-line @typescript-eslint/no-dynamic-delete -- removing the jsdom test double.
  delete (globalThis as { caches?: unknown }).caches;
});

describe('updateAction (ruling OD3)', () => {
  it.each([
    ['replaced', true, 'activate'],
    ['replaced', false, 'check-for-update'],
    ['unknown', true, 'ask-server'],
    ['unknown', false, 'none'],
    ['live', true, 'none'],
    ['live', false, 'none'],
  ] as const)('should answer verdict %s with a waiting worker %s by %s', (verdict, hasWaiting, action) => {
    expect(updateAction(verdict, hasWaiting)).toBe(action);
  });

  it.each(['live', 'unknown', 'replaced'] as const)(
    'should activate a worker waiting behind the retired /usage worker at once, the verdict %s',
    (verdict) => {
      expect(updateAction(verdict, true, true)).toBe('activate');
      expect(updateAction(verdict, false, true)).toBe(updateAction(verdict, false));
    },
  );
});

describe('startServiceWorker', () => {
  it('should keep a waiting worker waiting while the server still names this build', async () => {
    current.waiting = { postMessage: vi.fn() };
    skew.verdict = 'live';
    const stop = startServiceWorker({ inWorkspace: false, verdict, onInstallStatus });
    await vi.runAllTimersAsync();

    expect(register).toHaveBeenCalledExactlyOnceWith('/service-worker.js');
    expect(current.waiting.postMessage).not.toHaveBeenCalled();
    stop();
  });

  it('should activate the waiting worker silently once the verdict is replaced', async () => {
    const waiting = { postMessage: vi.fn() };
    current.waiting = waiting;
    const stop = startServiceWorker({ inWorkspace: false, verdict, onInstallStatus });
    await vi.runAllTimersAsync();
    // A waiting worker with no verdict yet: the page asks the server now.
    expect(skew.queryLiveBuild).toHaveBeenCalledOnce();
    expect(waiting.postMessage).not.toHaveBeenCalled();

    setVerdict('replaced');

    expect(waiting.postMessage).toHaveBeenCalledExactlyOnceWith({ type: skipWaitingMessageType });
    stop();
  });

  it('should look for the new worker once when the verdict is replaced and activate it when it is installed', async () => {
    const stop = startServiceWorker({ inWorkspace: false, verdict, onInstallStatus });
    await vi.runAllTimersAsync();

    setVerdict('replaced');
    setVerdict('replaced');
    expect(current.update).toHaveBeenCalledOnce();

    current.installNewWorker();

    expect(current.waiting?.postMessage).toHaveBeenCalledExactlyOnceWith({ type: skipWaitingMessageType });
    stop();
  });

  it('should apply the rule to an existing registration inside a workspace without registering', async () => {
    const waiting = { postMessage: vi.fn() };
    current.waiting = waiting;
    skew.verdict = 'replaced';
    const stop = startServiceWorker({ inWorkspace: true, verdict, onInstallStatus });
    await vi.runAllTimersAsync();

    expect(register).not.toHaveBeenCalled();
    expect(waiting.postMessage).toHaveBeenCalledExactlyOnceWith({ type: skipWaitingMessageType });
    stop();
  });

  it('should activate the web app’s worker waiting behind the retired /usage worker while this build is live', async () => {
    const waiting = { postMessage: vi.fn() };
    current.waiting = waiting;
    current.active = { scriptURL: 'https://tau.new/offline-shell-worker.js' };
    skew.verdict = 'live';
    const stop = startServiceWorker({ inWorkspace: false, verdict, onInstallStatus });
    await vi.runAllTimersAsync();

    expect(waiting.postMessage).toHaveBeenCalledExactlyOnceWith({ type: skipWaitingMessageType });
    stop();
  });

  it('should stop following the verdict once stopped', async () => {
    const stop = startServiceWorker({ inWorkspace: false, verdict, onInstallStatus });
    await vi.runAllTimersAsync();
    stop();

    setVerdict('replaced');

    expect(current.update).not.toHaveBeenCalled();
  });

  it('should ask a waiting worker to activate if it is of this page’s build while the verdict is live (FP3)', async () => {
    const waiting = { postMessage: vi.fn() };
    current.waiting = waiting;
    skew.verdict = 'live';
    const stop = startServiceWorker({ inWorkspace: false, verdict, onInstallStatus, buildId: 1_795_000_000_000 });
    await vi.runAllTimersAsync();
    setVerdict('live');

    expect(waiting.postMessage).toHaveBeenCalledExactlyOnceWith({
      type: activateIfBuildMessageType,
      buildId: 1_795_000_000_000,
    });
    stop();
  });

  it('should ask a newly installed worker the same once it waits', async () => {
    skew.verdict = 'live';
    const stop = startServiceWorker({ inWorkspace: false, verdict, onInstallStatus, buildId: 42 });
    await vi.runAllTimersAsync();

    current.installNewWorker();

    expect(current.waiting?.postMessage).toHaveBeenCalledExactlyOnceWith({
      type: activateIfBuildMessageType,
      buildId: 42,
    });
    stop();
  });

  it('should not ask when this page’s build is unknown', async () => {
    const waiting = { postMessage: vi.fn() };
    current.waiting = waiting;
    skew.verdict = 'live';
    const stop = startServiceWorker({ inWorkspace: false, verdict, onInstallStatus });
    await vi.runAllTimersAsync();

    expect(waiting.postMessage).not.toHaveBeenCalled();
    stop();
  });

  it('should delete nothing when it finds no registration, so a cut install resumes from what it stored (OW2, H3)', async () => {
    registered = false;
    const left = [
      'tau-assets-v3',
      'tau-precache-v3-http://localhost/',
      'tau-state-v3',
      'tau-versions-v3',
      'another-app',
    ];
    for (const name of left) {
      cacheNames.add(name);
    }
    const stop = startServiceWorker({ inWorkspace: false, verdict, onInstallStatus });
    await vi.runAllTimersAsync();

    expect([...cacheNames]).toStrictEqual(left);
    expect(cacheStorage.delete).not.toHaveBeenCalled();
    expect(register).toHaveBeenCalledOnce();
    expect(onInstallStatus).not.toHaveBeenCalled();
    stop();
  });

  it('should delete nothing inside a workspace that finds no registration', async () => {
    registered = false;
    cacheNames.add('tau-precache-v3-http://localhost/');
    const stop = startServiceWorker({ inWorkspace: true, verdict, onInstallStatus });
    await vi.runAllTimersAsync();

    expect([...cacheNames]).toStrictEqual(['tau-precache-v3-http://localhost/']);
    expect(register).not.toHaveBeenCalled();
    stop();
  });

  it('should keep the worker caches a registration owns', async () => {
    cacheNames.add('tau-assets-v3');
    const stop = startServiceWorker({ inWorkspace: false, verdict, onInstallStatus });
    await vi.runAllTimersAsync();

    expect([...cacheNames]).toStrictEqual(['tau-assets-v3']);
    stop();
  });

  it('should unregister and delete the worker caches after the limit of failed installs in a row (fleet rule)', async () => {
    cacheNames.add('tau-precache-v3-http://localhost/');
    cacheNames.add('tau-versions-v3');
    const stop = startServiceWorker({ inWorkspace: false, verdict, onInstallStatus });
    await vi.runAllTimersAsync();

    for (let failure = 1; failure < failedInstallLimit; failure += 1) {
      current.failNewInstall();
    }
    await vi.runAllTimersAsync();
    expect(current.unregister).not.toHaveBeenCalled();

    current.failNewInstall();
    await vi.runAllTimersAsync();
    expect(current.unregister).toHaveBeenCalledOnce();
    expect([...cacheNames]).toStrictEqual([]);
    stop();
  });

  it('should count no failure for an update check that starts no install, nor for a completed one', async () => {
    const stop = startServiceWorker({ inWorkspace: false, verdict, onInstallStatus });
    await vi.runAllTimersAsync();
    current.failNewInstall();
    current.installNewWorker();
    for (let failure = 1; failure < failedInstallLimit; failure += 1) {
      current.failNewInstall();
    }
    await vi.runAllTimersAsync();

    expect(current.unregister).not.toHaveBeenCalled();
    stop();
  });
});

describe('the kernel pack update rule’s hook (KA5)', () => {
  it('should tell it once when a new build’s worker installs beside the active one', async () => {
    current.active = { scriptURL: 'http://localhost/service-worker.js' };
    const onWorkerInstalled = vi.fn();
    const stop = startServiceWorker({ inWorkspace: false, verdict, onInstallStatus, onWorkerInstalled });
    await vi.runAllTimersAsync();
    expect(onWorkerInstalled).not.toHaveBeenCalled();

    current.installNewWorker();
    await vi.runAllTimersAsync();

    expect(onWorkerInstalled).toHaveBeenCalledOnce();
    stop();
  });

  it('should tell it when the page finds a new build’s worker already waiting', async () => {
    current.active = { scriptURL: 'http://localhost/service-worker.js' };
    current.waiting = { postMessage: vi.fn() };
    const onWorkerInstalled = vi.fn();
    const stop = startServiceWorker({ inWorkspace: false, verdict, onInstallStatus, onWorkerInstalled });
    await vi.runAllTimersAsync();

    expect(onWorkerInstalled).toHaveBeenCalledOnce();
    stop();
  });

  it('should not tell it of a first install, which no build preceded on this device', async () => {
    const onWorkerInstalled = vi.fn();
    const stop = startServiceWorker({ inWorkspace: false, verdict, onInstallStatus, onWorkerInstalled });
    await vi.runAllTimersAsync();

    current.installNewWorker();
    await vi.runAllTimersAsync();

    expect(onWorkerInstalled).not.toHaveBeenCalled();
    stop();
  });
});

describe('the build floor relay (FP2)', () => {
  const reported = { floor: undefined as ReportedBuildFloor | undefined, listeners: new Set<() => void>() };
  const buildFloor = {
    readReportedBuildFloor: () => reported.floor,
    subscribeReportedBuildFloor: (listener: () => void) => {
      reported.listeners.add(listener);
      return () => {
        reported.listeners.delete(listener);
      };
    },
  };
  const report = (floor: ReportedBuildFloor): void => {
    reported.floor = floor;
    for (const listener of reported.listeners) {
      listener();
    }
  };

  beforeEach(() => {
    reported.floor = undefined;
    reported.listeners.clear();
  });

  it('should hand the active worker each floor the page’s own build check reports, once per change', async () => {
    const active = { scriptURL: 'https://tau.new/service-worker.js', postMessage: vi.fn() };
    current.active = active;
    const stop = startServiceWorker({ inWorkspace: false, verdict, onInstallStatus, buildFloor });
    await vi.runAllTimersAsync();
    // Nothing asked yet: nothing to hand on.
    expect(active.postMessage).not.toHaveBeenCalled();

    report(1_795_000_000_000);
    report(1_795_000_000_000);
    report('none');

    expect(active.postMessage.mock.calls).toStrictEqual([
      [{ type: buildFloorMessageType, minBuildId: 1_795_000_000_000 }],
      [{ type: buildFloorMessageType, minBuildId: undefined }],
    ]);
    stop();
  });

  it('should hand on a floor reported before the registration was found', async () => {
    const active = { scriptURL: 'https://tau.new/service-worker.js', postMessage: vi.fn() };
    current.active = active;
    reported.floor = 7;
    const stop = startServiceWorker({ inWorkspace: true, verdict, onInstallStatus, buildFloor });
    await vi.runAllTimersAsync();

    expect(active.postMessage).toHaveBeenCalledExactlyOnceWith({ type: buildFloorMessageType, minBuildId: 7 });
    stop();
  });

  it('should send no request of its own for the floor', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    current.active = { scriptURL: 'https://tau.new/service-worker.js', postMessage: vi.fn() };
    const stop = startServiceWorker({ inWorkspace: false, verdict, onInstallStatus, buildFloor });
    await vi.runAllTimersAsync();
    report(7);

    expect(fetchSpy).not.toHaveBeenCalled();
    stop();
    vi.unstubAllGlobals();
  });
});

describe('recordInstallOutcome (fleet rule)', () => {
  it('should count failed installs in a row across loads and reset on a completed one', () => {
    const store = globalThis.localStorage;
    expect(recordInstallOutcome(store, 'failed')).toBe(false);
    expect(store.getItem(failedInstallsKey)).toBe('1');
    expect(recordInstallOutcome(store, 'installed')).toBe(false);
    expect(store.getItem(failedInstallsKey)).toBeNull();
    const outcomes = Array.from({ length: failedInstallLimit }, () => recordInstallOutcome(store, 'failed'));
    expect(outcomes.at(-1)).toBe(true);
    expect(outcomes.slice(0, -1).every((outcome) => !outcome)).toBe(true);
    expect(store.getItem(failedInstallsKey)).toBeNull();
  });

  it('should count nothing without storage, or when it throws', () => {
    expect(recordInstallOutcome(undefined, 'failed')).toBe(false);
    const throwing = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: vi.fn(),
      removeItem: vi.fn(),
    };
    expect(recordInstallOutcome(throwing, 'failed')).toBe(false);
  });
});

/** One `localStorage` and one exclusive lock that every page instance (tab) of a test shares. */
const createSharedTabs = (): { store: Storage; lock: FleetLock } => {
  const entries = new Map<string, string>();
  const store = {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => {
      entries.set(key, value);
    },
    removeItem: (key: string) => {
      entries.delete(key);
    },
  } as unknown as Storage;
  let queue: Promise<void> = Promise.resolve();
  const lock: FleetLock = async <T>(_name: string, callback: () => Promise<T>): Promise<T> => {
    const previous = queue;
    let release: () => void = () => undefined;
    queue = new Promise((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      // Yield inside the lock, so an unlocked count would interleave.
      await Promise.resolve();
      return await callback();
    } finally {
      release();
    }
  };
  return { store, lock };
};

const started = (nonce: string, buildId: number): InstallStarted => ({ nonce, buildId, time: 0 });

/** A tab's handling of one `redundant` install: the judgement, then the count across tabs. */
const tabSeesRedundant = async (
  tabs: ReturnType<typeof createSharedTabs>,
  install: Partial<RedundantInstall>,
): Promise<boolean> => {
  const full: RedundantInstall = {
    replacedBy: null,
    messagedBootTier: false,
    newest: undefined,
    storedNonce: undefined,
    ...install,
  };
  return judgeRedundantInstall(full) === 'count' && countFailedInstall(tabs.store, full.newest?.nonce, tabs.lock);
};

const failedCount = (tabs: ReturnType<typeof createSharedTabs>): number =>
  Number(tabs.store.getItem(failedInstallsKey) ?? '0');

describe('the fleet rule’s nonce check (OW3, H3)', () => {
  it('should count nothing for an install made redundant after it stored its boot tier, by message or by record', async () => {
    const tabs = createSharedTabs();
    expect(await tabSeesRedundant(tabs, { messagedBootTier: true, newest: started('a', 2) })).toBe(false);
    expect(await tabSeesRedundant(tabs, { newest: started('a', 2), storedNonce: 'a' })).toBe(false);
    expect(failedCount(tabs)).toBe(0);
    expect(
      judgeRedundantInstall({ replacedBy: null, messagedBootTier: false, newest: started('a', 2), storedNonce: 'a' }),
    ).toBe('stored');
  });

  it('should count an install made redundant before its boot tier, as before', async () => {
    const tabs = createSharedTabs();
    await tabSeesRedundant(tabs, { newest: started('a', 2) });
    expect(failedCount(tabs)).toBe(1);
  });

  it('should not let a leftover record hide a later fault: three cut installs of N+2 count and the third retires', async () => {
    const tabs = createSharedTabs();
    // N+1's install was cut after its boot tier: its "boot tier stored" record for build 2 stays.
    const retires = [];
    for (const nonce of ['b1', 'b2', 'b3']) {
      // The records the page reads: the newest "install started" is N+2's, and build 3 has no "boot tier stored".
      // oxlint-disable-next-line eslint/no-await-in-loop -- each install of N+2 ends before the next starts.
      retires.push(await tabSeesRedundant(tabs, { newest: started(nonce, 3), storedNonce: undefined }));
    }
    expect(retires).toStrictEqual([false, false, true]);
  });

  it('should count a retry of a cut install that ends before its own boot tier, though the earlier record is there', async () => {
    const tabs = createSharedTabs();
    expect(await tabSeesRedundant(tabs, { newest: started('c', 2), storedNonce: 'a' })).toBe(false);
    expect(failedCount(tabs)).toBe(1);
  });

  it('should count nothing for an install whose place another installing or waiting worker took (the guard)', async () => {
    const tabs = createSharedTabs();
    expect(
      judgeRedundantInstall({
        replacedBy: {},
        messagedBootTier: false,
        newest: started('a', 2),
        storedNonce: undefined,
      }),
    ).toBe('replaced');
    expect(await tabSeesRedundant(tabs, { replacedBy: {}, newest: started('a', 2) })).toBe(false);
    expect(failedCount(tabs)).toBe(0);
  });

  it('should count one install once across three tabs, and three installs three times with exactly one retirement', async () => {
    const tabs = createSharedTabs();
    const once = await Promise.all([0, 1, 2].map(async () => tabSeesRedundant(tabs, { newest: started('x', 2) })));
    expect(once).toStrictEqual([false, false, false]);
    expect(failedCount(tabs)).toBe(1);

    const fresh = createSharedTabs();
    const retirements: boolean[] = [];
    for (const nonce of ['x1', 'x2', 'x3']) {
      retirements.push(
        // oxlint-disable-next-line eslint/no-await-in-loop -- the installs end one after another, each seen by every tab.
        ...(await Promise.all([0, 1, 2].map(async () => tabSeesRedundant(fresh, { newest: started(nonce, 2) })))),
      );
    }
    expect(retirements.filter(Boolean)).toHaveLength(1);
    expect(retirements.slice(-3).some(Boolean)).toBe(true);
  });

  it('should count nothing for a frozen tab’s late redundant of an install the other tabs counted, with no time window', async () => {
    vi.useFakeTimers();
    const tabs = createSharedTabs();
    await Promise.all([0, 1].map(async () => tabSeesRedundant(tabs, { newest: started('x', 2) })));
    await vi.advanceTimersByTimeAsync(31_000);
    expect(await tabSeesRedundant(tabs, { newest: started('x', 2) })).toBe(false);
    expect(failedCount(tabs)).toBe(1);
  });

  it.each([
    ['with a request', 'y'],
    ['under Save-Data without a request', 'y'],
  ])(
    'should count nothing for a frozen tab’s redundant of X after a newer install Y stored its boot tier and activated (%s)',
    async (_case, nonce) => {
      const tabs = createSharedTabs();
      await Promise.all([0, 1].map(async () => tabSeesRedundant(tabs, { newest: started('x', 2) })));
      // Y ran no diff batch, wrote "boot tier stored" with its nonce and activated; no installing or waiting worker.
      expect(await tabSeesRedundant(tabs, { replacedBy: null, newest: started(nonce, 3), storedNonce: nonce })).toBe(
        false,
      );
      expect(failedCount(tabs)).toBe(1);
    },
  );

  it('should count nothing for an install that never wrote "install started" when the newest nonce is already counted', async () => {
    const tabs = createSharedTabs();
    await tabSeesRedundant(tabs, { newest: started('x', 2) });
    expect(await tabSeesRedundant(tabs, { newest: started('x', 2) })).toBe(false);
    expect(failedCount(tabs)).toBe(1);
    expect(JSON.parse(tabs.store.getItem(countedInstallsKey) ?? '[]')).toStrictEqual(['x']);
  });
});

describe('startServiceWorker’s fleet rule with the worker’s message and the version records (OW3, H3)', () => {
  const recordCaches = (records: Record<string, unknown>) => {
    const state = {
      match: async (key: string) => (key in records ? Response.json(records[key]) : undefined),
    };
    Object.defineProperty(globalThis, 'caches', {
      configurable: true,
      value: {
        ...cacheStorage,
        has: async (name: string) => name === versionStateCacheName,
        open: async () => state,
      },
    });
  };

  it('should count nothing when the page got the worker’s "boot tier stored" message before it turned redundant', async () => {
    recordCaches({});
    const stop = startServiceWorker({ inWorkspace: false, verdict, onInstallStatus });
    await vi.runAllTimersAsync();
    const container = globalThis.navigator.serviceWorker as unknown as { addEventListener: ReturnType<typeof vi.fn> };
    const onMessage = container.addEventListener.mock.calls.find(([type]) => type === 'message')?.[1] as (
      event: MessageEvent,
    ) => void;
    for (let failure = 0; failure < failedInstallLimit; failure += 1) {
      current.failNewInstall((worker) => {
        onMessage({
          data: {
            type: serviceWorkerMessageType,
            status: 'installing',
            bootTierStored: { nonce: `n${failure}`, buildId: 2 },
          },
          source: worker,
        } as unknown as MessageEvent);
      });
    }
    await vi.runAllTimersAsync();
    expect(globalThis.localStorage.getItem(failedInstallsKey)).toBeNull();
    expect(current.unregister).not.toHaveBeenCalled();
    stop();
  });

  it('should count nothing when the version records hold the newest nonce’s "boot tier stored"', async () => {
    const { origin } = globalThis.location;
    recordCaches({
      [versionRecordKeys.installStarted(origin)]: started('n', 2),
      [versionRecordKeys.bootTierStored(origin, 2)]: { nonce: 'n' },
    });
    const stop = startServiceWorker({ inWorkspace: false, verdict, onInstallStatus });
    await vi.runAllTimersAsync();
    for (let failure = 0; failure < failedInstallLimit; failure += 1) {
      current.failNewInstall();
    }
    await vi.runAllTimersAsync();
    expect(globalThis.localStorage.getItem(failedInstallsKey)).toBeNull();
    expect(current.unregister).not.toHaveBeenCalled();
    stop();
  });

  it('should count a redundant install once when the records hold no "boot tier stored" for the newest nonce', async () => {
    const { origin } = globalThis.location;
    recordCaches({ [versionRecordKeys.installStarted(origin)]: started('n', 2) });
    const stop = startServiceWorker({ inWorkspace: false, verdict, onInstallStatus });
    await vi.runAllTimersAsync();
    current.failNewInstall();
    current.failNewInstall();
    await vi.runAllTimersAsync();
    expect(globalThis.localStorage.getItem(failedInstallsKey)).toBe('1');
    stop();
  });
});

/** A fake clock whose timers run on `advance`. */
const createFakeClock = (): PageClock & { advance: (milliseconds: number) => Promise<void> } => {
  let now = 1_000_000;
  let timers: Array<{ at: number; callback: () => void }> = [];
  return {
    now: () => now,
    setTimer: (callback, milliseconds) => {
      const timer = { at: now + milliseconds, callback };
      timers.push(timer);
      return () => {
        timers = timers.filter((other) => other !== timer);
      };
    },
    advance: async (milliseconds) => {
      const end = now + milliseconds;
      for (;;) {
        const due = timers.filter((timer) => timer.at <= end).sort((a, b) => a.at - b.at)[0];
        if (due === undefined) {
          break;
        }
        timers = timers.filter((timer) => timer !== due);
        now = due.at;
        due.callback();
        // oxlint-disable-next-line eslint/no-await-in-loop -- each due timer runs, and its effects settle, before the next.
        await flush();
      }
      now = end;
      await flush();
    },
  };
};

const flush = async (): Promise<void> => {
  for (let turn = 0; turn < 10; turn += 1) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- each turn lets one more microtask settle.
    await Promise.resolve();
  }
};

/** A fill driver over fakes: the test sets each answer, idles the page and flips the network. */
const createDriverHarness = (overrides: Partial<FillDriverDeps> = {}) => {
  const clock = createFakeClock();
  const idle: Array<() => void> = [];
  const online = new Set<() => void>();
  const answers: Array<FillAnswer | undefined> = [];
  const state = { online: true, holding: false, mayAsk: true };
  const ask = vi.fn<() => Promise<FillAnswer | undefined>>(
    async () => answers.shift() ?? { type: fillMessageType, result: 'stored', stored: 1 },
  );
  const driver = createFillDriver({
    clock,
    whenIdle: (callback) => {
      idle.push(callback);
      return () => {
        idle.splice(idle.indexOf(callback), 1);
      };
    },
    isOnline: () => state.online,
    subscribeOnline: (listener) => {
      online.add(listener);
      return () => {
        online.delete(listener);
      };
    },
    mayAsk: async () => state.mayAsk,
    isHolding: () => state.holding,
    ask,
    ...overrides,
  });
  return {
    clock,
    driver,
    state,
    ask,
    answers,
    answer: (result: FillResult, extra: Partial<FillAnswer> = {}) => {
      answers.push({ type: fillMessageType, result, ...extra });
    },
    /** Runs every pending idle callback, as an idle page would. */
    idle: async () => {
      for (const callback of idle.splice(0)) {
        callback();
      }
      await flush();
    },
    pendingIdle: () => idle.length,
    goOnline: async () => {
      state.online = true;
      for (const listener of online) {
        listener();
      }
      await flush();
    },
  };
};

describe('the page’s fill trigger (OW3, F6 page side)', () => {
  it('should send no request offline, under Save-Data without the request, or while the page’s own open holds', async () => {
    const harness = createDriverHarness();
    harness.state.online = false;
    harness.driver.schedule();
    await harness.idle();
    expect(harness.ask).not.toHaveBeenCalled();

    harness.state.online = true;
    harness.state.mayAsk = false;
    harness.driver.schedule();
    await harness.idle();
    expect(harness.ask).not.toHaveBeenCalled();

    harness.state.mayAsk = true;
    harness.state.holding = true;
    harness.driver.schedule();
    await harness.idle();
    expect(harness.ask).not.toHaveBeenCalled();
  });

  it('should send no request while an update waits, and ask again once the new worker takes control', async () => {
    const waiting = { now: false };
    const harness = createDriverHarness({ isUpdateWaiting: () => waiting.now });
    harness.answer('stored', { stored: 400 });
    harness.driver.schedule();
    await harness.idle();
    expect(harness.ask).toHaveBeenCalledOnce();
    // The update installed during that batch: the page sends nothing more to the worker it replaces.
    waiting.now = true;
    await harness.idle();
    expect(harness.ask).toHaveBeenCalledOnce();
    expect(harness.pendingIdle()).toBe(0);
    waiting.now = false;
    harness.driver.onControllerChange();
    await harness.idle();
    expect(harness.ask).toHaveBeenCalledTimes(2);
  });

  it('should ask again at idle after stored n, and after stored 0 until nothing-storable ends its requests', async () => {
    const harness = createDriverHarness();
    harness.answer('stored', { stored: 3 });
    harness.answer('stored', { stored: 0 });
    harness.answer('nothing-storable');
    harness.driver.schedule();
    await harness.idle();
    await harness.idle();
    await harness.idle();
    expect(harness.ask).toHaveBeenCalledTimes(3);
    harness.driver.schedule();
    await harness.idle();
    expect(harness.ask).toHaveBeenCalledTimes(3);
    expect(harness.pendingIdle()).toBe(0);
  });

  it.each(['stopped', 'nothing-storable', 'whole', 'no-headroom'] as const)(
    'should end its requests on %s until a new worker takes control',
    async (result) => {
      const harness = createDriverHarness();
      harness.answer(result);
      harness.driver.schedule();
      await harness.idle();
      harness.driver.schedule();
      await harness.idle();
      await harness.clock.advance(fillBackoffLimit * 2);
      await harness.goOnline();
      expect(harness.ask).toHaveBeenCalledOnce();

      harness.driver.onControllerChange();
      await harness.idle();
      expect(harness.ask).toHaveBeenCalledTimes(2);
    },
  );

  it('should ask again at idle after the worker’s fill-wanted, though whole had ended its requests (KA5a)', async () => {
    const harness = createDriverHarness();
    harness.answer('whole');
    harness.driver.schedule();
    await harness.idle();
    harness.driver.schedule();
    await harness.idle();
    expect(harness.ask).toHaveBeenCalledOnce();

    harness.driver.onWanted();
    await harness.idle();
    expect(harness.ask).toHaveBeenCalledTimes(2);
  });

  it('should ask again when another client’s hold lease ends on the fake clock', async () => {
    const harness = createDriverHarness();
    harness.answer('held', { until: harness.clock.now() + fillHoldLease });
    harness.driver.schedule();
    await harness.idle();
    await harness.clock.advance(fillHoldLease - 1);
    await harness.idle();
    expect(harness.ask).toHaveBeenCalledOnce();
    await harness.clock.advance(1);
    await harness.idle();
    expect(harness.ask).toHaveBeenCalledTimes(2);
  });

  it('should ask again on online after a network answer, or after a backoff of 30 s doubling to 10 min', async () => {
    const harness = createDriverHarness();
    harness.answer('network');
    harness.driver.schedule();
    await harness.idle();
    await harness.goOnline();
    await harness.idle();
    expect(harness.ask).toHaveBeenCalledTimes(2);

    const backoff = createDriverHarness();
    for (let answer = 0; answer < 7; answer += 1) {
      backoff.answer('network');
    }
    backoff.driver.schedule();
    await backoff.idle();
    const waits = [];
    let expected = fillBackoffStart;
    for (let retry = 0; retry < 6; retry += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- each wait of the backoff elapses before the next.
      await backoff.clock.advance(expected - 1);
      // oxlint-disable-next-line eslint/no-await-in-loop -- each wait of the backoff elapses before the next.
      await backoff.idle();
      const before = backoff.ask.mock.calls.length;
      // oxlint-disable-next-line eslint/no-await-in-loop -- each wait of the backoff elapses before the next.
      await backoff.clock.advance(1);
      // oxlint-disable-next-line eslint/no-await-in-loop -- each wait of the backoff elapses before the next.
      await backoff.idle();
      waits.push(backoff.ask.mock.calls.length - before);
      expected = Math.min(expected * 2, fillBackoffLimit);
    }
    expect(waits).toStrictEqual([1, 1, 1, 1, 1, 1]);
    expect(expected).toBe(fillBackoffLimit);
  });

  it('should ask again once the page’s own hold is released', async () => {
    const harness = createDriverHarness();
    harness.state.holding = true;
    harness.driver.schedule();
    await harness.idle();
    expect(harness.ask).not.toHaveBeenCalled();
    harness.state.holding = false;
    harness.driver.schedule();
    await harness.idle();
    expect(harness.ask).toHaveBeenCalledOnce();
  });

  it('should follow the stored request: with it under Save-Data the page asks until whole, and with it removed asks for none', async () => {
    // The fake IndexedDB settles on real macrotasks.
    vi.useRealTimers();
    const settleStore = async (): Promise<void> => {
      await new Promise((resolve) => {
        setTimeout(resolve, 20);
      });
    };
    const { saveDataBlocksFill } = await import('#offline/offline-request.js');
    const factory = new IDBFactory();
    const saveData = { connection: { saveData: true } };
    const harness = createDriverHarness({ mayAsk: async () => !(await saveDataBlocksFill(saveData, factory)) });
    harness.answer('stored', { stored: 5 });
    harness.answer('whole');

    harness.driver.schedule();
    await harness.idle();
    await settleStore();
    expect(harness.ask).not.toHaveBeenCalled();

    await writeOfflineRequest(factory, true);
    harness.driver.schedule();
    for (let round = 0; round < 3; round += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- each batch is answered before the page asks again.
      await harness.idle();
      // oxlint-disable-next-line eslint/no-await-in-loop -- each batch is answered before the page asks again.
      await settleStore();
    }
    expect(harness.ask).toHaveBeenCalledTimes(2);
    // The request is standing: still stored after whole.
    expect(await saveDataBlocksFill(saveData, factory)).toBe(false);

    await writeOfflineRequest(factory, false);
    harness.driver.onControllerChange();
    await harness.idle();
    await settleStore();
    expect(harness.ask).toHaveBeenCalledTimes(2);
    expect(offlineRequestDatabase).toBe('tau-offline-request');
  });
});

describe('the switch’s announcement (OW4)', () => {
  it('should make a page under Save-Data ask for batches as soon as the request is stored, and none once it is removed', async () => {
    vi.useRealTimers();
    const settle = async (): Promise<void> => {
      await new Promise((resolve) => {
        setTimeout(resolve, 50);
      });
    };
    // A browser with `requestIdleCallback` (Chrome's), idle at once: jsdom has none, and `page-idle.ts` would wait a quiet
    // period per batch there (OW9, L1).
    vi.stubGlobal('requestIdleCallback', (callback: () => void) => setTimeout(callback, 0));
    vi.stubGlobal('cancelIdleCallback', (handle: ReturnType<typeof setTimeout>) => {
      clearTimeout(handle);
    });
    const { announceOfflineRequest } = await import('#offline/offline-request.js');
    const factory = new IDBFactory();
    Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: factory });
    Object.defineProperty(globalThis.navigator, 'connection', { configurable: true, value: { saveData: true } });
    const asked: unknown[] = [];
    const answers: FillResult[] = ['stored', 'whole'];
    const controller = {
      postMessage: (message: { type?: string }, transfer?: Transferable[]) => {
        if (message.type !== fillMessageType) {
          return;
        }
        asked.push(message);
        (transfer?.[0] as MessagePort | undefined)?.postMessage({
          type: fillMessageType,
          result: answers.shift() ?? 'whole',
          stored: 1,
        });
      },
    };
    Object.defineProperty(globalThis.navigator, 'serviceWorker', {
      configurable: true,
      value: {
        register,
        controller,
        getRegistration: async () => current.registration,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });
    try {
      const stop = startServiceWorker({
        inWorkspace: false,
        verdict,
        onInstallStatus,
        fill: { startsFill: () => true, subscribeRoute: () => () => undefined, openUnderWay: () => false },
      });
      await settle();
      expect(asked, 'under Save-Data without the request').toHaveLength(0);

      await writeOfflineRequest(factory, true);
      announceOfflineRequest();
      await vi.waitFor(() => {
        expect(asked).toHaveLength(2);
      });
      stop();

      // Turned off: a new page, announced to, asks for none.
      await writeOfflineRequest(factory, false);
      const again = startServiceWorker({
        inWorkspace: false,
        verdict,
        onInstallStatus,
        fill: { startsFill: () => true, subscribeRoute: () => () => undefined, openUnderWay: () => false },
      });
      announceOfflineRequest();
      await settle();
      await settle();
      expect(asked).toHaveLength(2);
      again();
    } finally {
      // oxlint-disable-next-line @typescript-eslint/no-dynamic-delete -- removing the jsdom test double.
      delete (globalThis.navigator as { connection?: unknown }).connection;
      // oxlint-disable-next-line @typescript-eslint/no-dynamic-delete -- removing the jsdom test double.
      delete (globalThis as { indexedDB?: unknown }).indexedDB;
      vi.unstubAllGlobals();
    }
  });
});

describe('askWorkerForFill', () => {
  it('should send no request without a controller, and read network when no answer comes', async () => {
    expect(await askWorkerForFill(null)).toBeUndefined();
    const clock = createFakeClock();
    const pending = askWorkerForFill({ postMessage: () => undefined }, clock);
    await clock.advance(180_000);
    expect(await pending).toStrictEqual({ type: fillMessageType, result: 'network' });
  });

  it('should hand back the worker’s answer from the port', async () => {
    const answer = await askWorkerForFill({
      postMessage: (_message: unknown, transfer?: Transferable[] | StructuredSerializeOptions) => {
        const [port] = (Array.isArray(transfer) ? transfer : []) as MessagePort[];
        port?.postMessage({ type: fillMessageType, result: 'held', until: 5 });
      },
    });
    expect(answer).toStrictEqual({ type: fillMessageType, result: 'held', until: 5 });
  });
});

describe('a project open’s hold (OW3, H1)', () => {
  const createHold = () => {
    const clock = createFakeClock();
    const posted: Array<{ nonce: string; until: number }> = [];
    let mark: (() => void) | undefined;
    const onRelease = vi.fn();
    const hold = createOpenHold({
      clock,
      post: (message) => {
        expect(message.type).toBe(fillHoldMessageType);
        posted.push({ nonce: message.nonce, until: message.until });
      },
      watchUsefulMark: (callback) => {
        mark = callback;
        return () => {
          mark = undefined;
        };
      },
      onRelease,
      newNonce: () => 'open-1',
    });
    return { clock, posted, hold, onRelease, reachMark: () => mark?.() };
  };

  it('should hold until the open’s useful mark, then release', () => {
    const { clock, posted, hold, onRelease, reachMark } = createHold();
    hold.start();
    expect(hold.isHolding()).toBe(true);
    expect(posted).toStrictEqual([{ nonce: 'open-1', until: clock.now() + fillHoldLease }]);
    reachMark();
    expect(hold.isHolding()).toBe(false);
    expect(posted.at(-1)).toStrictEqual({ nonce: 'open-1', until: 0 });
    expect(onRelease).toHaveBeenCalledOnce();
  });

  it('should end at the lease when the useful mark never comes', async () => {
    const { clock, posted, hold } = createHold();
    hold.start();
    await clock.advance(fillHoldLease - 1);
    expect(hold.isHolding()).toBe(true);
    await clock.advance(1);
    expect(hold.isHolding()).toBe(false);
    expect(posted.at(-1)).toStrictEqual({ nonce: 'open-1', until: 0 });
  });
});

describe('no post to the active worker while an update waits (OW9, M5)', () => {
  const reported = { floor: undefined as ReportedBuildFloor | undefined, listeners: new Set<() => void>() };
  const buildFloor = {
    readReportedBuildFloor: () => reported.floor,
    subscribeReportedBuildFloor: (listener: () => void) => {
      reported.listeners.add(listener);
      return () => {
        reported.listeners.delete(listener);
      };
    },
  };

  /** A registration with an active controller, a waiting worker and an installing one, and a route the test drives. */
  const setUp = () => {
    const active = { scriptURL: 'https://tau.new/service-worker.js', postMessage: vi.fn(), state: 'activated' };
    const installing = Object.assign(new EventTarget(), { postMessage: vi.fn(), state: 'installing' });
    const waiting = { postMessage: vi.fn() };
    const registration = {
      active,
      installing,
      waiting,
      update: vi.fn().mockResolvedValue(undefined),
      addEventListener: vi.fn(),
    } as unknown as ServiceWorkerRegistration;
    Object.defineProperty(globalThis.navigator, 'serviceWorker', {
      configurable: true,
      value: {
        controller: active,
        register: vi.fn(async () => registration),
        getRegistration: async () => registration,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });
    const route = { listeners: new Set<(openStarted: boolean) => void>() };
    const fill = {
      startsFill: () => false,
      subscribeRoute: (listener: (openStarted: boolean) => void) => {
        route.listeners.add(listener);
        return () => {
          route.listeners.delete(listener);
        };
      },
      openUnderWay: () => false,
    };
    const openProject = (): void => {
      for (const listener of route.listeners) {
        listener(true);
      }
    };
    return { active, installing, waiting, fill, openProject };
  };

  beforeEach(() => {
    reported.floor = undefined;
    reported.listeners.clear();
  });

  it('should post no build floor, hold or release to the active worker, and still hold an installing worker', async () => {
    const { active, installing, fill, openProject } = setUp();
    reported.floor = 7;
    const stop = startServiceWorker({ inWorkspace: false, verdict, onInstallStatus, buildFloor, fill });
    await vi.advanceTimersByTimeAsync(0);
    openProject();
    await vi.advanceTimersByTimeAsync(fillHoldLease);

    expect(active.postMessage).not.toHaveBeenCalled();
    const holds = installing.postMessage.mock.calls.map(([message]) => message as { type: string; until: number });
    expect(holds.map(({ type }) => type)).toStrictEqual([fillHoldMessageType, fillHoldMessageType]);
    expect(holds.at(-1)?.until).toBe(0);
    stop();
  });
});

describe('the install outcome (OW9, offline_install)', () => {
  it('should report installed once for an install that completes', async () => {
    const onInstallOutcome = vi.fn();
    const stop = startServiceWorker({ inWorkspace: false, verdict, onInstallStatus, onInstallOutcome });
    await vi.runAllTimersAsync();
    await vi.advanceTimersByTimeAsync(1500);
    current.installNewWorker();
    await vi.runAllTimersAsync();
    expect(onInstallOutcome).toHaveBeenCalledOnce();
    expect(onInstallOutcome.mock.calls[0]?.[0]).toBe('installed');
    expect(typeof onInstallOutcome.mock.calls[0]?.[1]).toBe('number');
    stop();
  });

  it('should report redundant before and after the boot tier, and retired on the fleet rule’s retirement', async () => {
    const { origin } = globalThis.location;
    const records: Record<string, unknown> = {};
    Object.defineProperty(globalThis, 'caches', {
      configurable: true,
      value: {
        ...cacheStorage,
        has: async (name: string) => name === versionStateCacheName,
        open: async () => ({
          match: async (key: string) => (key in records ? Response.json(records[key]) : undefined),
        }),
      },
    });
    const onInstallOutcome = vi.fn();
    const stop = startServiceWorker({ inWorkspace: false, verdict, onInstallStatus, onInstallOutcome });
    await vi.runAllTimersAsync();

    records[versionRecordKeys.installStarted(origin)] = started('a', 2);
    records[versionRecordKeys.bootTierStored(origin, 2)] = { nonce: 'a' };
    current.failNewInstall();
    await vi.runAllTimersAsync();
    expect(onInstallOutcome.mock.calls.map(([outcome]) => outcome as string)).toStrictEqual([
      'redundant-after-boot-tier',
    ]);

    for (let failure = 0; failure < failedInstallLimit; failure += 1) {
      records[versionRecordKeys.installStarted(origin)] = started(`b${String(failure)}`, 3);
      current.failNewInstall();
      // oxlint-disable-next-line no-await-in-loop -- each install is judged before the next starts.
      await vi.runAllTimersAsync();
    }
    expect(onInstallOutcome.mock.calls.map(([outcome]) => outcome as string)).toStrictEqual([
      'redundant-after-boot-tier',
      'redundant-before-boot-tier',
      'redundant-before-boot-tier',
      'retired',
    ]);
    stop();
  });
});

describe('the worker’s fill-wanted message (KA5a)', () => {
  it('should make a page whose requests whole ended ask for a batch again', async () => {
    vi.useRealTimers();
    vi.stubGlobal('requestIdleCallback', (callback: () => void) => setTimeout(callback, 0));
    vi.stubGlobal('cancelIdleCallback', (handle: ReturnType<typeof setTimeout>) => {
      clearTimeout(handle);
    });
    const asked: unknown[] = [];
    const controller = {
      postMessage: (message: { type?: string }, transfer?: Transferable[]) => {
        if (message.type !== fillMessageType) {
          return;
        }
        asked.push(message);
        (transfer?.[0] as MessagePort | undefined)?.postMessage({ type: fillMessageType, result: 'whole' });
      },
    };
    const container = Object.assign(new EventTarget(), {
      register,
      controller,
      getRegistration: async () => current.registration,
    });
    Object.defineProperty(globalThis.navigator, 'serviceWorker', { configurable: true, value: container });
    try {
      const stop = startServiceWorker({
        inWorkspace: false,
        verdict,
        onInstallStatus,
        fill: { startsFill: () => true, subscribeRoute: () => () => undefined, openUnderWay: () => false },
      });
      await vi.waitFor(() => {
        expect(asked).toHaveLength(1);
      });

      container.dispatchEvent(new MessageEvent('message', { data: { type: 'fill-wanted' } }));
      await vi.waitFor(() => {
        expect(asked).toHaveLength(2);
      });
      stop();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
