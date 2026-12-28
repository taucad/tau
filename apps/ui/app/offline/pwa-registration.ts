/**
 * Registers the web app's one service worker (progressive loading PL7, `service-worker.ts`) and applies its update rule
 * (ruling OD3). Loaded on demand by `use-pwa.ts` once the page is idle. The page-side modules are named without
 * "worker": the build checks (`check-server-output.mts`, the warm manifest) take a chunk named after a worker for a
 * worker bundle.
 *
 * **Update rule.** A new deploy's worker installs beside the active one and waits: the page keeps the worker and
 * precache it loaded with. It activates silently, with no reload, once the build-skew verdict (`build-skew.ts`, the
 * one owner of the server's answer) is `replaced`, so the next document load (a navigation `stale-build-navigation.ts`
 * turns into one, a reload, a new tab) gets the new deploy. A tab that never navigates is offered the reload by the
 * sidebar's update control, which shows as soon as the verdict is `replaced`; a reload asks the network first anyway.
 *
 * | Verdict | A worker is waiting | Action |
 * | --- | --- | --- |
 * | `replaced` | yes | Activate it |
 * | `replaced` | no | Check for the new worker (`registration.update()`), once per verdict; it activates when installed |
 * | `unknown` | yes | Ask the server now (`queryLiveBuild`), so the rule can decide |
 * | `live`, or `unknown` with none | either | Nothing |
 *
 * A page already on the waiting worker's build (a reload under the previous worker asks the network first, so it lands
 * on the live build) asks the waiting worker to activate if it is of that build (`activateIfBuildMessageType`): the
 * worker compares the build id its own build wrote into it, and activation then loses that page nothing. Without it the
 * worker waits for as long as the tab lives (D6, FP3 of Brain `research/pl7-service-worker-staging-defects-blueprint.md`).
 *
 * **Kernel packs (KA5).** A worker of a new build that installs beside an active one, or that the page finds waiting,
 * is announced once (`onWorkerInstalled`), so the kernel pack update rule (`kernel-pack-page.ts`) prepares the pinned
 * kernels' packs for that build whether or not the worker activates soon after.
 *
 * **Fleet rule** (offline PWA blueprint revision 6, H3). An install that started and ended `redundant` without
 * reaching `installed` counts as a failed install, in `localStorage` across loads, only when it never stored its boot
 * tier and no newer worker took its place ({@link judgeRedundantInstall}): the worker's "boot tier stored" message, or
 * the "boot tier stored" record carrying the newest "install started" record's nonce, clears it, and so does another
 * installing or waiting worker. Each failed install is counted once across tabs, by that nonce, under a Web Lock
 * ({@link countFailedInstall}), with no time window. An install that completes resets the count. An update check that
 * fails before an install starts (offline, a 404) counts nothing. After {@link failedInstallLimit} failed installs in a
 * row the page unregisters and deletes the worker caches, so a browser whose successor can never install is not held
 * by its current worker.
 *
 * **Fill** (offline PWA blueprint revision 6, Two phases; Q3 B). A page the active worker controls asks it for the next
 * fill batch at idle ({@link createFillDriver}) and acts on its answer (`FillResult`): it never asks offline, under
 * `Save-Data` without the person's stored request (`offline-request.ts`), while its own project open holds the fill, or
 * on a route whose class is off the allowlist (`startsFill`, card C1 option A). Settings' "Make Tau available offline"
 * switch (OW4) announces each change of the request, and every page asks again at once ({@link subscribeOfflineRequest}),
 * so under `Save-Data` the fill starts when the switch is turned on, in the page that turned it on and any other, and
 * goes on after Settings closes. Only `stopped`, `nothing-storable`,
 * `whole` and `no-headroom` end its requests, until a new worker takes control. A project open sends the worker a hold
 * ({@link createOpenHold}) that ends at the open's useful mark, its canvas's first presented frame, or after the lease.
 *
 * **Orphan rule** (offline PWA blueprint revision 6, OW2; H3). A page that finds no registration deletes nothing: a
 * first install that was cut short (the browser ended its event, the worker was stopped) leaves no registration, and
 * its partial precache is what the next install skips. The worker caches go only where a restart from zero is meant: a
 * kill switch build's page (`use-pwa.ts`), the fleet rule's retirement here, and safe mode.
 *
 * **No post to the active worker while an update waits** (offline PWA blueprint revision 7, OW9; K1). Every message
 * the page sends the active worker goes through `postToActiveWorker` (`code-load-tags.ts`), which sends nothing while
 * the registration has a waiting worker: the build floor waits for the new worker, the open's hold and its release go to
 * an installing worker only, and the fill driver does not ask.
 *
 * **Install outcomes** (OW9, telemetry). Each install the page watches ends in one outcome (`onInstallOutcome`):
 * `installed`, `redundant-before-boot-tier`, `redundant-after-boot-tier` or `retired` (the fleet rule's retirement).
 *
 * **Build floor (FP2).** Each `minBuildId` the page's own `/health/build` check (`build-skew.ts`, at the moments
 * `stale-build-navigation.ts` asks) finds is handed to the active worker (`buildFloorMessageType`), once per change: the
 * worker keeps the last one and serves the cached shells of a build below it only offline. The worker asks no server
 * itself: FP1's rule is that it never sends a request in the page's stead, and the page already asks.
 *
 * One exception: a waiting worker that would replace the retired `/usage` worker (`/offline-shell-worker.js`, which
 * ui@0.3.0 and earlier registered at the same scope) activates at once, whatever the verdict. That worker serves no
 * deploy the page could be on, and once this page registers `/service-worker.js` the browser checks only the new
 * script for updates, so the retiring worker every build ships at the old URL would never reach it: left to the rule,
 * the old worker would keep its pages and its caches for as long as a tab stays open.
 */
import { randomUuid } from '@taucad/ids';
import type { ServerVerdict } from '#filesystem/build-skew.js';
import type { ReportedBuildFloor } from '#lib/build-identity.js';
import {
  activateIfBuildMessageType,
  buildFloorMessageType,
  fillHoldLease,
  fillHoldMessageType,
  fillMessageType,
  isFillWantedMessage,
  isUpdateWaiting,
  retiredServiceWorkerUrl,
  serviceWorkerMessageType,
  skipWaitingMessageType,
  usefulMarkName,
  versionStateCacheName,
} from '#offline/pwa-messages.js';
import { deleteOrphanWorkerCaches } from '#offline/pwa-caches.js';
import { postToActiveWorker } from '#offline/code-load-tags.js';
import { whenPageIdle } from '#offline/page-idle.js';
import { pageOfflineRequestStore, saveDataBlocksFill, subscribeOfflineRequest } from '#offline/offline-request.js';
import { readBootTierStored, readInstallStarted } from '#offline/version-records.js';
import type { InstallStarted } from '#offline/version-records.js';
import type { FillAnswer, ServiceWorkerInstallStatus, ServiceWorkerMessage } from '#offline/pwa-messages.js';

/** Where the build writes the worker (`scripts/build-service-worker.ts`); its scope is the whole origin. */
export const serviceWorkerUrl = '/service-worker.js';

/** What the page does about a new worker, by the rule in the file comment. */
export type UpdateAction = 'activate' | 'check-for-update' | 'ask-server' | 'none';

/**
 * The update rule (ruling OD3).
 *
 * @param verdict - What the server last said about this build.
 * @param hasWaiting - Whether a newer worker is installed and waiting.
 * @param replacesRetiredWorker - Whether the active worker is the retired `/usage` worker.
 * @returns What to do.
 */
export const updateAction = (
  verdict: ServerVerdict,
  hasWaiting: boolean,
  replacesRetiredWorker = false,
): UpdateAction => {
  if (hasWaiting && replacesRetiredWorker) {
    return 'activate';
  }
  if (verdict === 'replaced') {
    return hasWaiting ? 'activate' : 'check-for-update';
  }
  return hasWaiting && verdict === 'unknown' ? 'ask-server' : 'none';
};

/** Failed installs in a row after which the page unregisters the worker and deletes its caches (fleet rule). */
export const failedInstallLimit = 3;

/** Where the page keeps the count of failed installs in a row. */
export const failedInstallsKey = 'tau-service-worker-failed-installs';

/** Storage as the fleet rule uses it. */
export type FailedInstallStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const readStore = (): FailedInstallStore | undefined => {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
};

/**
 * Record how an install ended and say whether the fleet rule now retires the worker.
 *
 * @param store - Where the count is kept, or `undefined` when storage is unavailable (nothing is counted).
 * @param outcome - `installed` resets the count; `failed` (started, ended `redundant`) adds one.
 * @returns `true` once {@link failedInstallLimit} failed installs in a row are counted.
 */
export const recordInstallOutcome = (
  store: FailedInstallStore | undefined,
  outcome: 'installed' | 'failed',
): boolean => {
  try {
    if (store === undefined) {
      return false;
    }
    if (outcome === 'installed') {
      store.removeItem(failedInstallsKey);
      return false;
    }
    const failures = (Number(store.getItem(failedInstallsKey)) || 0) + 1;
    if (failures >= failedInstallLimit) {
      store.removeItem(failedInstallsKey);
      return true;
    }
    store.setItem(failedInstallsKey, String(failures));
    return false;
  } catch {
    return false;
  }
};

/** Where the page keeps the nonces of the failed installs any tab already counted (H3), newest last. */
export const countedInstallsKey = 'tau-service-worker-counted-installs';

/** How many counted nonces the page keeps: more than {@link failedInstallLimit}, so a retirement's are all kept. */
const countedInstallsKept = 16;

/** The Web Lock under which a tab counts a failed install, so the tabs count each install once. */
export const fleetLockName = 'tau-service-worker-fleet';

/** What a page knows about an install that ended `redundant` before `installed`. */
export type RedundantInstall = Readonly<{
  /** Another worker in the registration's installing or waiting place, or `null`. */
  // oxlint-disable-next-line typescript/no-restricted-types -- The platform's `installing` and `waiting` are `null` when absent.
  replacedBy: object | null;
  /** Whether the worker posted that it stored its boot tier (its "boot tier stored" message, by `event.source`). */
  messagedBootTier: boolean;
  /** The newest "install started" record, or `undefined` when none is stored. */
  newest: InstallStarted | undefined;
  /** The nonce of the "boot tier stored" record for the newest record's build, or `undefined`. */
  storedNonce: string | undefined;
}>;

/**
 * Whether a `redundant` install counts as failed (H3).
 *
 * - `replaced`: another installing or waiting worker took its place (the guard).
 * - `stored`: it stored its boot tier, by its message or by the record that carries the newest nonce.
 * - `count`: neither; the newest nonce names the install to count once across tabs.
 *
 * @param install - What the page knows about it.
 * @returns The judgement.
 */
export const judgeRedundantInstall = (install: RedundantInstall): 'replaced' | 'stored' | 'count' => {
  if (install.replacedBy !== null) {
    return 'replaced';
  }
  if (install.messagedBootTier) {
    return 'stored';
  }
  const { newest, storedNonce } = install;
  return newest !== undefined && storedNonce === newest.nonce ? 'stored' : 'count';
};

/** Runs a callback under a named exclusive lock: `navigator.locks.request`, or the callback alone where locks are absent. */
export type FleetLock = <T>(name: string, callback: () => Promise<T>) => Promise<T>;

const readCounted = (store: FailedInstallStore): string[] => {
  try {
    const parsed = JSON.parse(store.getItem(countedInstallsKey) ?? '[]') as unknown;
    return Array.isArray(parsed) ? parsed.filter((nonce): nonce is string => typeof nonce === 'string') : [];
  } catch {
    return [];
  }
};

/**
 * Count a failed install once across tabs (H3): under {@link fleetLockName}, a nonce any tab already counted counts
 * nothing; otherwise the nonce is kept and the install counted ({@link recordInstallOutcome}). An install with no
 * "install started" record (`nonce` undefined) is counted by this tab alone.
 *
 * @param store - Where the counts are kept, or `undefined` (nothing is counted).
 * @param nonce - The newest "install started" record's nonce.
 * @param lock - The lock to count under.
 * @returns `true` when this count reached {@link failedInstallLimit}: this tab, and only this tab, retires the worker.
 */
export const countFailedInstall = async (
  store: FailedInstallStore | undefined,
  nonce: string | undefined,
  lock: FleetLock,
): Promise<boolean> =>
  lock(fleetLockName, async () => {
    if (store === undefined) {
      return false;
    }
    if (nonce !== undefined) {
      const counted = readCounted(store);
      if (counted.includes(nonce)) {
        return false;
      }
      try {
        store.setItem(countedInstallsKey, JSON.stringify([...counted, nonce].slice(-countedInstallsKept)));
      } catch {
        return false;
      }
    }
    return recordInstallOutcome(store, 'failed');
  });

/** The page's Web Lock, or the callback alone where the platform has none. */
const pageLock: FleetLock = async <T>(name: string, callback: () => Promise<T>): Promise<T> => {
  const locks = (globalThis.navigator as { locks?: LockManager } | undefined)?.locks;
  return locks === undefined ? callback() : (locks.request(name, callback) as Promise<T>);
};

/** The install records in the version records' cache (H3); none when the cache or storage is absent. */
const readInstallRecords = async (): Promise<Pick<RedundantInstall, 'newest' | 'storedNonce'>> => {
  try {
    const storage = globalThis.caches;
    if (!(await storage.has(versionStateCacheName))) {
      return { newest: undefined, storedNonce: undefined };
    }
    const state = await storage.open(versionStateCacheName);
    const { origin } = globalThis.location;
    const newest = await readInstallStarted(state, origin);
    return {
      newest,
      storedNonce: newest === undefined ? undefined : await readBootTierStored(state, origin, newest.buildId),
    };
  } catch {
    return { newest: undefined, storedNonce: undefined };
  }
};

/** First wait after a `network` answer before asking again while online (Triggered). Milliseconds. */
export const fillBackoffStart = 30_000;

/** Longest wait after `network` answers in a row. Milliseconds. */
export const fillBackoffLimit = 600_000;

/** How long a page waits for the worker's answer to a fill request: past the batch's 150 s abort bound. */
export const fillAnswerTimeout = 180_000;

/** A clock the fill's page side runs on: the page's, or a test's fake. */
export type PageClock = Readonly<{
  now: () => number;
  setTimer: (callback: () => void, milliseconds: number) => () => void;
}>;

const pageClock: PageClock = {
  now: () => Date.now(),
  setTimer: (callback, milliseconds) => {
    const timer = setTimeout(callback, milliseconds);
    return () => {
      clearTimeout(timer);
    };
  },
};

/** What the fill driver reads and calls. */
export type FillDriverDeps = Readonly<{
  clock: PageClock;
  /** Runs the callback once the main thread is idle; returns a cancel. */
  whenIdle: (callback: () => void) => () => void;
  isOnline: () => boolean;
  /** Runs the listener on each `online` event; returns an unsubscribe. */
  subscribeOnline: (listener: () => void) => () => void;
  /** The page's predicate at the time of asking: an allowlisted route and no `Save-Data` without the request. */
  mayAsk: () => Promise<boolean>;
  /** Whether this page's own project open holds the fill. */
  isHolding: () => boolean;
  /**
   * Whether the registration has a waiting worker. No request goes to the active worker then: Chrome activated a
   * waiting worker whose `skipWaiting()` came while the active one had an event in flight only if no event followed
   * (K1, D6: a request sent after it, even one answered at once, left the update waiting past 200 s). The page asks again
   * when the new worker takes control.
   */
  isUpdateWaiting?: () => boolean;
  /** Sends one fill request to the controlling worker; `undefined` with no controller, `network` on no answer. */
  ask: () => Promise<FillAnswer | undefined>;
  /** Told of each request and each answer (OW9's telemetry). */
  onEvent?: (event: FillEvent) => void;
}>;

/** The page's fill trigger (Triggered). */
export type FillDriver = Readonly<{
  /** Ask at the next idle period, unless stopped, waiting or already asking. */
  schedule: () => void;
  /** A new worker took control: end any stop or wait and ask again. */
  onControllerChange: () => void;
  /**
   * The worker recorded a want (KA5a, `fill-wanted`): end a stop and ask at idle. A backoff or a hold's wait already
   * pending stays, so the want never makes the page ask sooner than its last answer allows.
   */
  onWanted: () => void;
  /** Stop for the page's life. */
  stop: () => void;
}>;

/**
 * The page's fill trigger: asks at idle, acts on each answer, and never asks offline, while its own open holds the
 * fill, or when its predicate refuses (the caller schedules again when that changes).
 *
 * @param deps - The clock, the idle signal, the network state, the predicate, the hold and the request.
 * @returns The driver.
 */
export const createFillDriver = (deps: FillDriverDeps): FillDriver => {
  /** Read through an object: a callback may stop the driver while a request is awaited. */
  const life = { stopped: false };
  const isStopped = (): boolean => life.stopped;
  /** Ended by `stopped`, `nothing-storable`, `whole`, `no-headroom` or no controller, until a new worker controls. */
  let halted = false;
  let asking = false;
  let backoff = fillBackoffStart;
  let pending: (() => void) | undefined;

  const clearPending = (): void => {
    pending?.();
    pending = undefined;
  };

  const wait = (resumeDelay: number | undefined): void => {
    clearPending();
    const cancels: Array<() => void> = [];
    const resume = (): void => {
      clearPending();
      schedule();
    };
    if (resumeDelay !== undefined) {
      cancels.push(deps.clock.setTimer(resume, resumeDelay));
    }
    cancels.push(deps.subscribeOnline(resume));
    pending = () => {
      for (const cancel of cancels) {
        cancel();
      }
    };
  };

  const act = (answer: FillAnswer | undefined): void => {
    switch (answer?.result) {
      case 'stored': {
        backoff = fillBackoffStart;
        schedule();
        return;
      }
      case 'held': {
        clearPending();
        pending = deps.clock.setTimer(
          () => {
            pending = undefined;
            schedule();
          },
          Math.max(0, (answer.until ?? deps.clock.now()) - deps.clock.now()),
        );
        return;
      }
      case 'network': {
        wait(backoff);
        backoff = Math.min(backoff * 2, fillBackoffLimit);
        return;
      }
      default: {
        halted = true;
      }
    }
  };

  const ask = async (): Promise<void> => {
    if (life.stopped || halted || asking) {
      return;
    }
    if (!deps.isOnline()) {
      wait(undefined);
      return;
    }
    if (deps.isHolding() || deps.isUpdateWaiting?.() === true || !(await deps.mayAsk()) || isStopped()) {
      return;
    }
    asking = true;
    deps.onEvent?.({ kind: 'asked' });
    let answer: FillAnswer | undefined;
    try {
      answer = await deps.ask();
    } catch {
      answer = { type: fillMessageType, result: 'network' };
    } finally {
      asking = false;
    }
    if (!isStopped()) {
      act(answer);
      deps.onEvent?.({ kind: 'answered', answer, ends: endsFillRequests(answer) });
    }
  };

  function schedule(): void {
    if (life.stopped || halted || asking || pending !== undefined) {
      return;
    }
    pending = deps.whenIdle(() => {
      pending = undefined;
      // async-iife: bootstrap -- an idle callback cannot await; the answer re-enters through `act`.
      void ask();
    });
  }

  return {
    schedule,
    onControllerChange: () => {
      halted = false;
      backoff = fillBackoffStart;
      clearPending();
      schedule();
    },
    onWanted: () => {
      halted = false;
      schedule();
    },
    stop: () => {
      life.stopped = true;
      clearPending();
    },
  };
};

/**
 * Send one fill request to a worker on a message port and wait for its answer.
 *
 * @param worker - The controlling worker, or `null` with none (no request: the page is not controlled).
 * @param clock - The clock its timeout runs on.
 * @returns The answer; `network` when none comes within {@link fillAnswerTimeout}; `undefined` with no worker.
 */
export const askWorkerForFill = async (
  // oxlint-disable-next-line typescript/no-restricted-types -- The platform's `controller` is `null` when absent.
  worker: Pick<ServiceWorker, 'postMessage'> | null,
  clock: PageClock = pageClock,
): Promise<FillAnswer | undefined> => {
  if (worker === null) {
    return undefined;
  }
  const channel = new MessageChannel();
  try {
    return await new Promise<FillAnswer>((resolve) => {
      const cancel = clock.setTimer(() => {
        resolve({ type: fillMessageType, result: 'network' });
      }, fillAnswerTimeout);
      channel.port1.addEventListener('message', (event: MessageEvent) => {
        cancel();
        const data = event.data as Partial<FillAnswer> | undefined;
        resolve(
          data?.type === fillMessageType && typeof data.result === 'string'
            ? (data as FillAnswer)
            : { type: fillMessageType, result: 'network' },
        );
      });
      channel.port1.start();
      worker.postMessage({ type: fillMessageType }, [channel.port2]);
    });
  } finally {
    channel.port1.close();
  }
};

/** What a project open's hold reads and calls (H1). */
export type OpenHoldDeps = Readonly<{
  clock: PageClock;
  /** Posts the hold (`until` 0 releases it) to the workers that may fill: the controller and an installing worker. */
  post: (message: Readonly<{ type: typeof fillHoldMessageType; nonce: string; until: number }>) => void;
  /** Runs the callback once the open's useful mark is reached; returns a cancel. */
  watchUsefulMark: (callback: () => void) => () => void;
  /** Called when the hold ends, so the page's own fill may ask again. */
  onRelease: () => void;
  /** Draws the hold's nonce, which names it to the workers until it ends. */
  newNonce?: () => string;
}>;

/** A page's hold on the fill while its project open runs (H1). */
export type OpenHold = Readonly<{
  /** A project open started: hold until its useful mark or the lease, whichever is first. */
  start: () => void;
  isHolding: () => boolean;
  stop: () => void;
}>;

/**
 * The hold a project open sends: the worker starts no fetch while it is live, from this page or any other (H1).
 *
 * @param deps - The clock, the post, the useful mark and the release callback.
 * @returns The hold.
 */
export const createOpenHold = (deps: OpenHoldDeps): OpenHold => {
  let live: Readonly<{ nonce: string; cancel: () => void }> | undefined;
  const release = (): void => {
    if (live === undefined) {
      return;
    }
    const { nonce, cancel } = live;
    live = undefined;
    cancel();
    deps.post({ type: fillHoldMessageType, nonce, until: 0 });
    deps.onRelease();
  };
  return {
    start: () => {
      live?.cancel();
      const nonce = live?.nonce ?? (deps.newNonce ?? randomUuid)();
      const cancelTimer = deps.clock.setTimer(release, fillHoldLease);
      const cancelMark = deps.watchUsefulMark(release);
      live = {
        nonce,
        cancel: () => {
          cancelTimer();
          cancelMark();
        },
      };
      deps.post({ type: fillHoldMessageType, nonce, until: deps.clock.now() + fillHoldLease });
    },
    isHolding: () => live !== undefined,
    stop: () => {
      release();
    },
  };
};

/** Watch the page's timeline for the useful mark measured from now on. */
const watchPageUsefulMark = (callback: () => void): (() => void) => {
  if (typeof PerformanceObserver === 'undefined') {
    return () => undefined;
  }
  const observer = new PerformanceObserver((list) => {
    if (list.getEntriesByName(usefulMarkName).length > 0) {
      observer.disconnect();
      callback();
    }
  });
  try {
    observer.observe({ type: 'measure' });
  } catch {
    return () => undefined;
  }
  return () => {
    observer.disconnect();
  };
};

/** How an install the page watched ended (OW9, `offline_install`). */
export type InstallOutcome = 'installed' | 'redundant-before-boot-tier' | 'redundant-after-boot-tier' | 'retired';

/** What the page's fill did, for the offline telemetry (OW9): a request sent, or an answer and whether it ends them. */
export type FillEvent =
  | Readonly<{ kind: 'asked' }>
  | Readonly<{ kind: 'answered'; answer: FillAnswer | undefined; ends: boolean }>;

/**
 * Whether an answer ends a page's fill requests until a new worker takes control (Triggered).
 *
 * @param answer - The worker's answer, or `undefined` with no controller.
 * @returns `true` for every answer but `stored`, `held` and `network`.
 */
export const endsFillRequests = (answer: FillAnswer | undefined): boolean =>
  answer === undefined || !['stored', 'held', 'network'].includes(answer.result);

/** The fill's page side, as `use-pwa.ts` hands it in. */
export type FillOptions = Readonly<{
  /** Whether the page now shows a route whose class asks for the fill (`startsFill`, card C1 option A). */
  startsFill: () => boolean;
  /** Runs the listener when a project open starts, and when the route changes; returns an unsubscribe. */
  subscribeRoute: (listener: (openStarted: boolean) => void) => () => void;
  /** Whether a project open is under way when the registration starts: its useful mark not yet reached. */
  openUnderWay: () => boolean;
}>;

/** The fleet rule's sweep of every worker cache; a failure (no Cache Storage, a storage error) leaves them. */
const deleteWorkerCaches = async (): Promise<void> => {
  try {
    await deleteOrphanWorkerCaches(globalThis.caches);
  } catch {
    // Nothing to delete with, or storage refused: the caches stay, owned by no registration.
  }
};

const isServiceWorkerMessage = (data: unknown): data is ServiceWorkerMessage =>
  typeof data === 'object' && data !== null && (data as { type?: unknown }).type === serviceWorkerMessageType;

/**
 * Register the worker (or, inside a workspace, attach to an existing registration) and apply the update rule for as
 * long as the page lives.
 *
 * @param options - Whether a project workspace is open, the build-skew verdict, and where install outcomes go.
 * @returns Stops listening; the registration itself stays.
 */
/**
 * The build-skew verdict, as `build-skew.ts` exports it. Handed in by the caller, which already holds the module in the
 * interactive tier, so this module, loaded on demand, adds no edge to the page's static graph.
 */
export type VerdictSource = Readonly<{
  readServerVerdict: () => ServerVerdict;
  subscribeServerVerdict: (listener: () => void) => () => void;
  queryLiveBuild: () => Promise<void>;
}>;

/** The floor the page's build check reported, as `build-identity.ts` exports it; handed in like the verdict. */
export type BuildFloorSource = Readonly<{
  readReportedBuildFloor: () => ReportedBuildFloor | undefined;
  subscribeReportedBuildFloor: (listener: () => void) => () => void;
}>;

export const startServiceWorker = (
  options: Readonly<{
    inWorkspace: boolean;
    verdict: VerdictSource;
    /** Where the page's build check reports the server's build floor; without it no floor is handed on (FP2). */
    buildFloor?: BuildFloorSource;
    onInstallStatus: (status: ServiceWorkerInstallStatus) => void;
    /** Called once per install the page watched, when it ends, with how long it took since the page saw it start. */
    onInstallOutcome?: (outcome: InstallOutcome, milliseconds: number) => void;
    /** Told of each fill request and answer (OW9's telemetry). */
    onFillEvent?: (event: FillEvent) => void;
    /** This page's build id (`readBuildId`), or `0` when unknown: a worker waiting on that build is activated at once. */
    buildId?: number;
    /**
     * Called once per worker of a new build that installed beside an active one, or that the page found waiting: the
     * kernel pack update rule (KA5) prepares the pinned kernels' packs for that build. Fired on `installed`, not on a
     * lasting `waiting`, which the update rule may cut to one message.
     */
    onWorkerInstalled?: () => void;
    /** The fill's page side; without it the page asks for no fill batch and sends no hold. */
    fill?: FillOptions;
    /** The lock the fleet rule counts under: the page's Web Lock by default. */
    fleetLock?: FleetLock;
  }>,
): (() => void) => {
  const { readServerVerdict, subscribeServerVerdict, queryLiveBuild } = options.verdict;
  if (!('serviceWorker' in globalThis.navigator)) {
    return () => undefined;
  }
  const container = globalThis.navigator.serviceWorker;
  let registration: ServiceWorkerRegistration | undefined;
  let checkedForVerdict = false;
  let stopped = false;
  const buildId = options.buildId ?? 0;
  /** Waiting workers already asked to activate if they are of this page's build. */
  const offered = new WeakSet<ServiceWorker>();
  /** Workers of a new build the kernel pack update rule has been told of. */
  const announced = new WeakSet<ServiceWorker>();
  /** Tell the update rule of a worker of a new build, once: only beside an active worker, so never a first install. */
  const announceInstalled = (worker: ServiceWorker, hadActive: boolean): void => {
    if (stopped || !hadActive || announced.has(worker)) {
      return;
    }
    announced.add(worker);
    options.onWorkerInstalled?.();
  };
  /** The last floor handed on, and the worker it went to. */
  let handedOn: Readonly<{ worker: ServiceWorker; floor: ReportedBuildFloor }> | undefined;

  /** Hand the active worker the floor the page's build check last found, once per floor and worker. */
  const handOnBuildFloor = (): void => {
    const floor = options.buildFloor?.readReportedBuildFloor();
    const active = registration?.active;
    if (stopped || floor === undefined || active === null || active === undefined) {
      return;
    }
    if (handedOn?.worker === active && handedOn.floor === floor) {
      return;
    }
    // While an update waits nothing is posted, and the floor goes to the worker that activates next (K1).
    if (
      postToActiveWorker(
        { registration, worker: active },
        { type: buildFloorMessageType, minBuildId: floor === 'none' ? undefined : floor },
      )
    ) {
      handedOn = { worker: active, floor };
    }
  };

  const applyRule = (): void => {
    if (registration === undefined || stopped) {
      return;
    }
    const verdict = readServerVerdict();
    if (verdict !== 'replaced') {
      checkedForVerdict = false;
    }
    const { waiting } = registration;
    const activeScript = registration.active?.scriptURL;
    const replacesRetiredWorker =
      activeScript !== undefined && new URL(activeScript).pathname === retiredServiceWorkerUrl;
    const action = updateAction(verdict, waiting !== null, replacesRetiredWorker);
    if (action !== 'activate' && waiting !== null && buildId !== 0 && !offered.has(waiting)) {
      offered.add(waiting);
      waiting.postMessage({ type: activateIfBuildMessageType, buildId });
    }
    if (action === 'activate') {
      waiting?.postMessage({ type: skipWaitingMessageType });
    } else if (action === 'check-for-update' && !checkedForVerdict) {
      checkedForVerdict = true;
      const current = registration;
      // async-iife: bootstrap -- a verdict listener cannot await; an installed worker re-enters through `statechange`.
      void (async () => {
        try {
          await current.update();
        } catch {
          // Offline: the rule waits for the next verdict change or the browser's own update check.
        }
      })();
    } else if (action === 'ask-server') {
      // async-iife: bootstrap -- the answer arrives through `subscribeServerVerdict`.
      void queryLiveBuild();
    }
    // A worker that became active since (an activation) gets the floor too.
    handOnBuildFloor();
  };

  /** The fleet rule's retirement: unregister, then delete every worker cache. Says whether it unregistered. */
  const retire = async (current: ServiceWorkerRegistration): Promise<boolean> => {
    try {
      await current.unregister();
    } catch {
      // The next page load applies the rule again.
      return false;
    }
    await deleteWorkerCaches();
    return true;
  };

  /** Workers that posted that they stored their boot tier (H3), by the message's `event.source`. */
  const storedBootTier = new WeakSet<MessageEventSource>();

  /**
   * The fleet rule for an install that ended `redundant` before `installed` (H3); retires on the limit. Answers the
   * install's outcome: `retired` on a retirement, otherwise whether it stored its boot tier.
   */
  const judgeAndCount = async (current: ServiceWorkerRegistration, worker: ServiceWorker): Promise<InstallOutcome> => {
    const others = [current.installing, current.waiting].find((other) => other !== null && other !== worker);
    const records = await readInstallRecords();
    const messagedBootTier = storedBootTier.has(worker);
    const judgement = judgeRedundantInstall({ replacedBy: others ?? null, messagedBootTier, ...records });
    const storedItsBootTier =
      messagedBootTier || (records.newest !== undefined && records.storedNonce === records.newest.nonce);
    const redundant = storedItsBootTier ? 'redundant-after-boot-tier' : 'redundant-before-boot-tier';
    if (judgement !== 'count' || stopped) {
      return redundant;
    }
    if (await countFailedInstall(readStore(), records.newest?.nonce, options.fleetLock ?? pageLock)) {
      return (await retire(current)) ? 'retired' : redundant;
    }
    return redundant;
  };

  /** Hand an install's outcome on, unless the page stopped listening. */
  const reportOutcome = (outcome: InstallOutcome, startedAt: number): void => {
    if (!stopped) {
      options.onInstallOutcome?.(outcome, Math.max(0, pageClock.now() - startedAt));
    }
  };

  const watchInstalls = (current: ServiceWorkerRegistration): void => {
    // oxlint-disable-next-line typescript/no-restricted-types -- The platform's `installing` is `null` when absent.
    const watch = (worker: ServiceWorker | null): void => {
      if (worker === null) {
        return;
      }
      let installed = false;
      let ended = false;
      const startedAt = pageClock.now();
      // Read when the install starts: by `installed` a first install may already be the active worker.
      const hadActive = current.active !== null;
      worker.addEventListener('statechange', () => {
        if (worker.state === 'installed' || worker.state === 'activating' || worker.state === 'activated') {
          if (!installed) {
            installed = true;
            recordInstallOutcome(readStore(), 'installed');
            announceInstalled(worker, hadActive);
            reportOutcome('installed', startedAt);
          }
        } else if (worker.state === 'redundant' && !installed && !ended) {
          ended = true;
          // async-iife: bootstrap -- a state listener cannot await; a retirement leaves the page worker-free.
          void (async () => {
            reportOutcome(await judgeAndCount(current, worker), startedAt);
          })();
        }
        applyRule();
      });
    };
    watch(current.installing);
    current.addEventListener('updatefound', () => {
      watch(current.installing);
    });
  };

  /** The fill's page side, once created below: the want message wakes it (KA5a). */
  const wanted = { onWanted: (): void => undefined };
  const onMessage = (event: MessageEvent): void => {
    if (isServiceWorkerMessage(event.data)) {
      if (event.data.bootTierStored !== undefined && event.source !== null) {
        storedBootTier.add(event.source);
      }
      options.onInstallStatus(event.data.status);
      return;
    }
    if (isFillWantedMessage(event.data)) {
      wanted.onWanted();
    }
  };
  container.addEventListener('message', onMessage);

  /** The fill's page side (Triggered) and the open's hold (H1), when the caller hands them in. */
  const { fill } = options;
  const hold =
    fill === undefined
      ? undefined
      : createOpenHold({
          clock: pageClock,
          post: (message) => {
            // The controller only while no update waits (K1); an installing worker's diff batch reads the hold too.
            postToActiveWorker({ registration, worker: container.controller }, message);
            const installing = registration?.installing ?? null;
            if (installing !== null && installing !== container.controller) {
              installing.postMessage(message);
            }
          },
          watchUsefulMark: watchPageUsefulMark,
          onRelease: () => {
            driver?.schedule();
          },
        });
  const driver =
    fill === undefined || hold === undefined
      ? undefined
      : createFillDriver({
          clock: pageClock,
          whenIdle: whenPageIdle,
          isOnline: () => globalThis.navigator.onLine,
          subscribeOnline: (listener) => {
            globalThis.addEventListener('online', listener);
            return () => {
              globalThis.removeEventListener('online', listener);
            };
          },
          mayAsk: async () =>
            fill.startsFill() && !(await saveDataBlocksFill(globalThis.navigator, pageOfflineRequestStore())),
          isHolding: hold.isHolding,
          isUpdateWaiting: () => isUpdateWaiting(registration),
          ask: async () => askWorkerForFill(container.controller),
          ...(options.onFillEvent === undefined ? {} : { onEvent: options.onFillEvent }),
        });
  if (driver !== undefined) {
    wanted.onWanted = driver.onWanted;
  }
  const onControllerChange = (): void => {
    driver?.onControllerChange();
  };
  container.addEventListener('controllerchange', onControllerChange);
  // Settings' switch stored or removed the person's request (OW4), in this page or another: ask now, not at the next load.
  const unsubscribeRequest =
    driver === undefined
      ? undefined
      : subscribeOfflineRequest(() => {
          driver.schedule();
        });
  const unsubscribeRoute = fill?.subscribeRoute((openStarted) => {
    if (openStarted) {
      hold?.start();
    }
    driver?.schedule();
  });
  const unsubscribeVerdict = subscribeServerVerdict(applyRule);
  const unsubscribeFloor = options.buildFloor?.subscribeReportedBuildFloor(handOnBuildFloor);

  const attach = async (): Promise<void> => {
    try {
      // With no registration the worker caches stay (orphan rule): a cut install's files are the next install's start.
      const existing = await container.getRegistration();
      const current = options.inWorkspace ? existing : await container.register(serviceWorkerUrl);
      if (current === undefined || stopped) {
        return;
      }
      registration = current;
      if (current.waiting !== null) {
        announceInstalled(current.waiting, current.active !== null);
      }
      watchInstalls(current);
      applyRule();
      if (fill?.openUnderWay() === true) {
        hold?.start();
      }
      driver?.schedule();
    } catch {
      options.onInstallStatus('failed');
    }
  };
  // async-iife: bootstrap -- the caller does not wait for the registration; failures surface as the install status.
  void attach();

  return () => {
    stopped = true;
    unsubscribeVerdict();
    unsubscribeFloor?.();
    unsubscribeRoute?.();
    unsubscribeRequest?.();
    driver?.stop();
    hold?.stop();
    container.removeEventListener('message', onMessage);
    container.removeEventListener('controllerchange', onControllerChange);
  };
};
