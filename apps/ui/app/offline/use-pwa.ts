/**
 * The page side of the web app's service worker that every document carries (progressive loading PL7): when to start
 * the registration (`pwa-registration.ts`, loaded on demand, so the interactive tier carries only this), and safe
 * mode's departure from it.
 *
 * **When.** Once the page has loaded and the main thread is idle, so the precache download never competes with the
 * requests a first visit needs. Inside a project workspace the registration only attaches to a worker an earlier page
 * installed (B-27, D-UI-26: installing there competed with the kernel, wasm and editor downloads of an opening
 * project); the visitor's next page outside it installs.
 *
 * Web builds only: `TAU_SERVICE_WORKER` is defined by `apps/ui/vite.config.ts` alone, so the desktop (`tau://`) and
 * `tau serve --ui` bundles, which boot offline from their packaged index fallback, never register anything.
 *
 * **Kill switch.** A build with `TAU_SERVICE_WORKER_KILL_SWITCH=true` (`TAU_SERVICE_WORKER` is `retired`) registers
 * nothing: its `/service-worker.js` is the retiring worker (`service-worker-kill-switch.ts`). The page only asks an
 * existing registration to check for it (`registration.update()`), so a page that loaded without the old worker (a
 * forced reload) still retires it; a page the old worker served gets it from the browser's own update check. With no
 * registration left, a kill switch build's page deletes every worker cache; an ordinary build's page deletes nothing
 * (the orphan rule, `pwa-registration.ts`; offline PWA blueprint revision 6, OW2).
 */
import { useEffect, useRef } from 'react';
import { useLocation, useMatches } from 'react-router';
import { buildId, queryLiveBuild, readServerVerdict, subscribeServerVerdict } from '#filesystem/build-skew.js';
import { isDesktopTarget } from '#lib/build-target.js';
import { readReportedBuildFloor, subscribeReportedBuildFloor } from '#lib/build-identity.js';
import { isSafeModeRequested } from '#lib/boot-signals.js';
import { routeClassOfRouteId, startsFill } from '#lib/route-classes.js';
import { kernelPacksOnWeb, stopCachingMessageType, usefulMarkName } from '#offline/pwa-messages.js';
import type { startPageKernelPacks } from '#offline/kernel-pack-page.js';
import { whenPageIdle } from '#offline/page-idle.js';
import type { OfflineTelemetry } from '#offline/offline-telemetry.js';

/**
 * Start the page's kernel packs (KA5, `kernel-pack-page.ts`) behind `kernelPacksOnWeb`. Never rejects: a chunk that
 * does not load (a replaced build's) leaves the page without them, and the registration starts all the same.
 *
 * @param enabled - Whether `kernelPacksOnWeb` is on.
 * @param load - The module's loader, the chunk by default.
 * @returns The update rule's trigger and a stop, or `undefined` when off or not loaded.
 */
export const startKernelPacks = async (
  enabled: boolean,
  load: () => Promise<Readonly<{ startPageKernelPacks: typeof startPageKernelPacks }>> = async () =>
    import('#offline/kernel-pack-page.js'),
): Promise<Readonly<{ onWorkerInstalled: () => void; stop: () => void }> | undefined> => {
  if (!enabled) {
    return undefined;
  }
  try {
    const page = await load();
    return page.startPageKernelPacks();
  } catch {
    return undefined;
  }
};

/** Longest wait for an idle period after load before registering anyway. Milliseconds. */
export const registerIdleLimit = 10_000;

/**
 * Whether this bundle registers the worker. Three gates: `PROD` (a dev server has no built worker),
 * `TAU_SERVICE_WORKER` (only the web build defines it; dotted access, since Vite substitutes `import.meta.env.X`
 * textually) and `isDesktopTarget()` (belt and braces for the Electron build).
 *
 * @returns `true` in a production web bundle.
 */
export const isServiceWorkerBuild = (): boolean =>
  import.meta.env.PROD && import.meta.env.TAU_SERVICE_WORKER === 'enabled' && !isDesktopTarget();

/**
 * Whether this bundle ships the kill switch: a production web bundle whose `/service-worker.js` retires the worker.
 *
 * @returns `true` in a production web bundle built with `TAU_SERVICE_WORKER_KILL_SWITCH=true`.
 */
export const isServiceWorkerRetiredBuild = (): boolean =>
  import.meta.env.PROD && import.meta.env.TAU_SERVICE_WORKER === 'retired' && !isDesktopTarget();

/**
 * Ask an existing registration to fetch the retiring worker (kill switch), or, with none left, delete the worker caches
 * nothing owns. Never registers.
 */
export const checkForRetiringWorker = async (): Promise<void> => {
  try {
    const registration = await globalThis.navigator.serviceWorker.getRegistration();
    if (registration === undefined) {
      // Retired already: delete what no worker owns, such as the empty asset cache an in-flight fetch of the retired
      // worker re-created after it deleted its caches (FP3).
      if ('caches' in globalThis) {
        // Loaded here, off Home's critical tier: only a page with no registration needs it.
        const { deleteOrphanWorkerCaches } = await import('#offline/pwa-caches.js');
        await deleteOrphanWorkerCaches(globalThis.caches);
      }
      return;
    }
    await registration.update();
  } catch {
    // Offline or refused: the browser's next update check fetches the retiring worker.
  }
};

/** Project workspace routes: `/w/{workspace}/{project}` and its sub-routes. */
export const isWorkspacePath = (pathname: string): boolean => pathname.startsWith('/w/');

/**
 * Run `start` once the page has loaded and the main thread is idle (`page-idle.ts`: where `requestIdleCallback` is
 * missing, the first quiet period after load, never a zero-delay timer; OW9, L1).
 *
 * @param start - Called once, after load and idle.
 * @returns Cancels a start that has not run yet.
 */
const afterLoadAndIdle = (start: () => void): (() => void) => {
  let cancelIdle: (() => void) | undefined;
  const scheduleIdle = (): void => {
    cancelIdle = whenPageIdle(start, { idleTimeout: registerIdleLimit });
  };
  if (document.readyState === 'complete') {
    scheduleIdle();
  } else {
    globalThis.addEventListener('load', scheduleIdle, { once: true });
  }
  return () => {
    globalThis.removeEventListener('load', scheduleIdle);
    cancelIdle?.();
  };
};

/** How long safe mode waits for the controlling worker to confirm it has stopped writing caches. Milliseconds. */
export const stopCachingTimeoutMilliseconds = 10_000;

/**
 * Ask the worker that controls this page to stop writing caches for the rest of its life (FP5), and wait for its
 * answer: it comes once no write of the worker can follow. A worker that predates the message never answers; the
 * wait then ends at the timeout.
 *
 * @param worker - The controlling worker.
 * @param timeoutMilliseconds - The longest wait.
 * @returns Whether the worker confirmed.
 */
export const stopWorkerCaching = async (
  worker: Pick<ServiceWorker, 'postMessage'>,
  timeoutMilliseconds = stopCachingTimeoutMilliseconds,
): Promise<boolean> => {
  const channel = new MessageChannel();
  try {
    return await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        resolve(false);
      }, timeoutMilliseconds);
      channel.port1.addEventListener('message', () => {
        clearTimeout(timer);
        resolve(true);
      });
      channel.port1.start();
      worker.postMessage({ type: stopCachingMessageType }, [channel.port2]);
    });
  } finally {
    channel.port1.close();
  }
};

/**
 * Safe mode (`?safe=1`) under a worker: stop the cache writes of the controlling worker, of every registration's active
 * worker (which runs the fill for other pages even when it does not control this one, as after a forced reload; offline
 * PWA blueprint revision 7, OW9, M6) and of every installing and waiting worker (an update's diff batch runs in the
 * installing worker's install event; revision 6, OW3), unregister every registration and then delete the worker caches,
 * so the next load reaches the network as if no worker were there (FP5). The workers keep running until they end, but
 * write nothing more, so the one sweep is final. A page in safe mode registers nothing.
 */
export const leaveServiceWorker = async (): Promise<void> => {
  try {
    const registrations = await globalThis.navigator.serviceWorker.getRegistrations();
    const workers = new Set<ServiceWorker>();
    const { controller } = globalThis.navigator.serviceWorker;
    if (controller !== null) {
      workers.add(controller);
    }
    for (const registration of registrations) {
      for (const worker of [registration.active, registration.installing, registration.waiting]) {
        if (worker !== null) {
          workers.add(worker);
        }
      }
    }
    await Promise.all([...workers].map(async (worker) => stopWorkerCaching(worker)));
    await Promise.all(registrations.map(async (registration) => registration.unregister()));
    if ('caches' in globalThis) {
      // Loaded here, off Home's critical tier: only a page in safe mode needs it.
      const { deleteOrphanWorkerCaches } = await import('#offline/pwa-caches.js');
      await deleteOrphanWorkerCaches(globalThis.caches);
    }
  } catch {
    // Storage refused: the next safe-mode load tries again.
  }
};

/**
 * Start the offline telemetry (OW9, `offline-telemetry.ts`). Never rejects: a chunk that does not load leaves the page
 * without it, and the registration starts all the same.
 *
 * @param startsFillNow - Whether the page now shows a route whose class asks for the fill.
 * @returns The telemetry, or `undefined` when its chunk did not load.
 */
const startTelemetry = async (startsFillNow: () => boolean): Promise<OfflineTelemetry | undefined> => {
  // Client only (SSR bundle policy): the guard drops the telemetry's chunk and its graph from the server build.
  if (import.meta.env.SSR) {
    return undefined;
  }
  try {
    const { startOfflineTelemetry } = await import('#offline/offline-telemetry.js');
    return startOfflineTelemetry({ buildId, startsFill: startsFillNow });
  } catch {
    return undefined;
  }
};

/**
 * Start the service worker's registration from a page's document chrome (`offline-shell.tsx` and its self-host
 * variant) once the page is idle, and restart it when the visitor leaves or enters a project workspace.
 */
export function useServiceWorker(): void {
  const { pathname } = useLocation();
  const inWorkspace = isWorkspacePath(pathname);
  const routeId = useMatches().at(-1)?.id;
  /* The fill reads the route at the time it asks (card C1 option A), so a client navigation needs no new registration. */
  const route = useRef<{
    id: string | undefined;
    pathname: string;
    /**
     * When the current project open started, on the page's `performance.now()` clock: its useful mark is the first to end
     * at or after it. The recorder clears its measures at its bound, so a count of marks could go back (F6).
     */
    openStart: number;
    listeners: Set<(openStarted: boolean) => void>;
  }>({
    id: routeId,
    pathname,
    openStart: 0,
    listeners: new Set(),
  });
  useEffect(() => {
    const previous = route.current.id;
    const entered = previous !== routeId || route.current.pathname !== pathname;
    route.current.id = routeId;
    route.current.pathname = pathname;
    const openStarted = routeClassOfRouteId(routeId ?? '')?.id === 'project';
    if (openStarted && entered) {
      // A project opened by a client navigation: an earlier open's marks end before it, so this open is under way until
      // a mark ends after its start (H1). The document's own open starts at navigation start (0).
      route.current.openStart = performance.now();
    }
    if (previous === routeId && !openStarted) {
      return;
    }
    for (const listener of route.current.listeners) {
      listener(openStarted);
    }
  }, [routeId, pathname]);
  useEffect(() => {
    if (!('serviceWorker' in globalThis.navigator)) {
      if (!isServiceWorkerBuild()) {
        return;
      }
      // A browser with no service worker: the telemetry still counts it (`offline_state` `none`, `unsupported`).
      let telemetry: OfflineTelemetry | undefined;
      let left = false;
      const cancelTelemetry = afterLoadAndIdle(() => {
        // async-iife: bootstrap -- telemetry must never block the view.
        void (async () => {
          telemetry = await startTelemetry(() => false);
          if (left) {
            telemetry?.stop();
          }
        })();
      });
      return () => {
        left = true;
        cancelTelemetry();
        telemetry?.stop();
      };
    }
    if (isSafeModeRequested(globalThis.location.search)) {
      // async-iife: bootstrap -- leaving the worker must never block safe mode's view.
      void leaveServiceWorker();
      return;
    }
    if (isServiceWorkerRetiredBuild()) {
      return afterLoadAndIdle(() => {
        // async-iife: bootstrap -- retiring must never block the view the visitor came for.
        void checkForRetiringWorker();
      });
    }
    if (!isServiceWorkerBuild()) {
      return;
    }
    let stop: (() => void) | undefined;
    let stopKernelPacks: (() => void) | undefined;
    let stopTelemetry: (() => void) | undefined;
    let stopped = false;
    const cancelStart = afterLoadAndIdle(() => {
      // async-iife: bootstrap -- registering must never block the view the visitor came for.
      void (async () => {
        try {
          const { startServiceWorker } = await import('#offline/pwa-registration.js');
          // The kernel pack store (KA5): the page's store while a pin exists, and the update rule on a new build. A
          // failure there never keeps the worker from registering.
          const kernelPacks = await startKernelPacks(kernelPacksOnWeb);
          const telemetry = await startTelemetry(() => startsFill(route.current.id));
          if (stopped) {
            kernelPacks?.stop();
            telemetry?.stop();
          } else {
            stopKernelPacks = kernelPacks?.stop;
            stopTelemetry = telemetry?.stop;
            stop = startServiceWorker({
              inWorkspace,
              verdict: { readServerVerdict, subscribeServerVerdict, queryLiveBuild },
              buildFloor: { readReportedBuildFloor, subscribeReportedBuildFloor },
              /* No page shows the install outcome since the offline usage shell was retired (W12). */
              onInstallStatus: () => undefined,
              buildId,
              fill: {
                startsFill: () => startsFill(route.current.id),
                subscribeRoute: (listener) => {
                  route.current.listeners.add(listener);
                  return () => {
                    route.current.listeners.delete(listener);
                  };
                },
                openUnderWay: () =>
                  routeClassOfRouteId(route.current.id ?? '')?.id === 'project' &&
                  !performance
                    .getEntriesByName(usefulMarkName)
                    .some(({ startTime, duration }) => startTime + duration >= route.current.openStart),
              },
              ...(kernelPacks === undefined ? {} : { onWorkerInstalled: kernelPacks.onWorkerInstalled }),
              ...(telemetry === undefined
                ? {}
                : { onInstallOutcome: telemetry.onInstallOutcome, onFillEvent: telemetry.onFillEvent }),
            });
          }
        } catch {
          // The module did not load (a replaced build's chunk): the build-skew recovery owns that page.
        }
      })();
    });
    return () => {
      stopped = true;
      cancelStart();
      stop?.();
      stopKernelPacks?.();
      stopTelemetry?.();
    };
  }, [inWorkspace]);
}
