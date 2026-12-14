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
 * **Fleet rule.** An install that started and ended `redundant` without reaching `installed` (an install handler that
 * failed, or the storage quota) counts as a failed install, in `localStorage` across loads; an install that completes
 * resets the count. An update check that fails before an install starts (offline, a 404) counts nothing. After
 * {@link failedInstallLimit} failed installs in a row the page unregisters and deletes the worker caches, so a browser
 * whose successor can never install is not held by its current worker.
 *
 * **Orphan rule** (offline PWA blueprint revision 6, OW2; H3). A page that finds no registration deletes nothing: a
 * first install that was cut short (the browser ended its event, the worker was stopped) leaves no registration, and
 * its partial precache is what the next install skips. The worker caches go only where a restart from zero is meant: a
 * kill switch build's page (`use-pwa.ts`), the fleet rule's retirement here, and safe mode.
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
import type { ServerVerdict } from '#filesystem/build-skew.js';
import type { ReportedBuildFloor } from '#lib/build-identity.js';
import {
  activateIfBuildMessageType,
  buildFloorMessageType,
  retiredServiceWorkerUrl,
  serviceWorkerMessageType,
  skipWaitingMessageType,
} from '#offline/pwa-messages.js';
import { deleteOrphanWorkerCaches } from '#offline/pwa-caches.js';
import type { ServiceWorkerInstallStatus, ServiceWorkerMessage } from '#offline/pwa-messages.js';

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
    /** This page's build id (`readBuildId`), or `0` when unknown: a worker waiting on that build is activated at once. */
    buildId?: number;
    /**
     * Called once per worker of a new build that installed beside an active one, or that the page found waiting: the
     * kernel pack update rule (KA5) prepares the pinned kernels' packs for that build. Fired on `installed`, not on a
     * lasting `waiting`, which the update rule may cut to one message.
     */
    onWorkerInstalled?: () => void;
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
    handedOn = { worker: active, floor };
    active.postMessage({ type: buildFloorMessageType, minBuildId: floor === 'none' ? undefined : floor });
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

  /** The fleet rule's retirement: unregister, then delete every worker cache. */
  const retire = async (current: ServiceWorkerRegistration): Promise<void> => {
    try {
      await current.unregister();
    } catch {
      // The next page load applies the rule again.
      return;
    }
    await deleteWorkerCaches();
  };

  const watchInstalls = (current: ServiceWorkerRegistration): void => {
    // oxlint-disable-next-line typescript/no-restricted-types -- The platform's `installing` is `null` when absent.
    const watch = (worker: ServiceWorker | null): void => {
      if (worker === null) {
        return;
      }
      let installed = false;
      // Read when the install starts: by `installed` a first install may already be the active worker.
      const hadActive = current.active !== null;
      worker.addEventListener('statechange', () => {
        if (worker.state === 'installed' || worker.state === 'activating' || worker.state === 'activated') {
          if (!installed) {
            installed = true;
            recordInstallOutcome(readStore(), 'installed');
            announceInstalled(worker, hadActive);
          }
        } else if (worker.state === 'redundant' && !installed && recordInstallOutcome(readStore(), 'failed')) {
          // async-iife: bootstrap -- a state listener cannot await; the page carries on worker-free.
          void retire(current);
          return;
        }
        applyRule();
      });
    };
    watch(current.installing);
    current.addEventListener('updatefound', () => {
      watch(current.installing);
    });
  };

  const onMessage = (event: MessageEvent): void => {
    if (isServiceWorkerMessage(event.data)) {
      options.onInstallStatus(event.data.status);
    }
  };
  container.addEventListener('message', onMessage);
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
    container.removeEventListener('message', onMessage);
  };
};
