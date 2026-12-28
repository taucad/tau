/**
 * Safe mode's departure from the web app's service worker (FP5): the controlling worker is told to stop writing caches
 * and confirms first, then every registration is unregistered and the worker caches are swept once.
 */
import { act, render } from '@testing-library/react';
import { createElement } from 'react';
import { Outlet, RouterProvider, createMemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  checkForRetiringWorker,
  leaveServiceWorker,
  startKernelPacks,
  stopWorkerCaching,
  useServiceWorker,
} from '#offline/use-pwa.js';
import { fillHoldMessageType, fillMessageType, stopCachingMessageType, usefulMarkName } from '#offline/pwa-messages.js';

// The offline telemetry (OW9) reads its state at idle by asking the worker; its own suite covers it.
vi.mock('#offline/offline-telemetry.js', () => ({
  startOfflineTelemetry: () => ({
    onInstallOutcome: () => undefined,
    onFillEvent: () => undefined,
    stop: () => undefined,
  }),
}));

const install = (
  controller: Pick<ServiceWorker, 'postMessage'> | undefined,
  pending: Readonly<{
    active?: Pick<ServiceWorker, 'postMessage'>;
    installing?: Pick<ServiceWorker, 'postMessage'>;
    waiting?: Pick<ServiceWorker, 'postMessage'>;
  }> = {},
) => {
  const names = new Set(['tau-assets-v3', 'tau-precache-v3-http://localhost/', 'tau-versions-v3', 'another-app']);
  const steps: string[] = [];
  const unregister = vi.fn(async () => {
    steps.push('unregister');
    return true;
  });
  Object.defineProperty(globalThis.navigator, 'serviceWorker', {
    configurable: true,
    // oxlint-disable-next-line unicorn/no-null -- the browser's own value for an uncontrolled page.
    value: {
      // oxlint-disable-next-line unicorn/no-null -- the browser's own value for an empty place.
      getRegistrations: async () => [
        {
          unregister,
          active: pending.active ?? null,
          installing: pending.installing ?? null,
          waiting: pending.waiting ?? null,
        },
      ],
      getRegistration: async () => undefined,
      controller: controller ?? null,
    },
  });
  vi.stubGlobal('caches', {
    keys: async () => [...names],
    delete: async (name: string) => {
      steps.push(`delete ${name}`);
      return names.delete(name);
    },
  });
  return { names, steps };
};

/** A worker that confirms the stop on the message's port, as `service-worker.ts` does. */
const confirmingWorker = (steps: string[]): Pick<ServiceWorker, 'postMessage'> => ({
  postMessage: (message: unknown, transfer?: Transferable[] | StructuredSerializeOptions) => {
    steps.push(`message ${(message as { type: string }).type}`);
    const [port] = (Array.isArray(transfer) ? transfer : []) as MessagePort[];
    port?.postMessage({ type: stopCachingMessageType });
  },
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  // oxlint-disable-next-line @typescript-eslint/no-dynamic-delete -- removing the jsdom test double.
  delete (globalThis.navigator as { serviceWorker?: unknown }).serviceWorker;
});

describe('leaveServiceWorker (FP5)', () => {
  it('should stop the controlling worker before it unregisters and sweeps once', async () => {
    const steps: string[] = [];
    const { names, steps: recorded } = install(confirmingWorker(steps));
    await leaveServiceWorker();
    expect([...names]).toStrictEqual(['another-app']);
    expect(steps).toStrictEqual([`message ${stopCachingMessageType}`]);
    expect(recorded[0]).toBe('unregister');
  });

  it('should stop the installing and waiting workers too, so an update’s diff batch writes nothing more (OW3, F5)', async () => {
    const controllerSteps: string[] = [];
    const installingSteps: string[] = [];
    const waitingSteps: string[] = [];
    const { names, steps: recorded } = install(confirmingWorker(controllerSteps), {
      installing: confirmingWorker(installingSteps),
      waiting: confirmingWorker(waitingSteps),
    });
    await leaveServiceWorker();
    for (const steps of [controllerSteps, installingSteps, waitingSteps]) {
      expect(steps).toStrictEqual([`message ${stopCachingMessageType}`]);
    }
    expect(recorded[0]).toBe('unregister');
    expect([...names]).toStrictEqual(['another-app']);
  });

  it('should stop an active worker that is not the controller, which fills for the other pages (OW9, M6)', async () => {
    const activeSteps: string[] = [];
    const { names, steps: recorded } = install(undefined, { active: confirmingWorker(activeSteps) });
    await leaveServiceWorker();
    expect(activeSteps).toStrictEqual([`message ${stopCachingMessageType}`]);
    expect(recorded[0]).toBe('unregister');
    expect([...names]).toStrictEqual(['another-app']);
  });

  it('should unregister and sweep with no controlling worker', async () => {
    const { names } = install(undefined);
    await leaveServiceWorker();
    expect([...names]).toStrictEqual(['another-app']);
  });
});

describe('stopWorkerCaching (FP5)', () => {
  it('should resolve true on the worker’s confirmation', async () => {
    await expect(stopWorkerCaching(confirmingWorker([]))).resolves.toBe(true);
  });

  it('should give up at the timeout on a worker that predates the message', async () => {
    vi.useFakeTimers();
    const silent = { postMessage: vi.fn() };
    const stopped = stopWorkerCaching(silent, 1000);
    await vi.advanceTimersByTimeAsync(1000);
    await expect(stopped).resolves.toBe(false);
  });
});

describe('startKernelPacks (KA5)', () => {
  it('should start the page’s kernel packs only behind the flag', async () => {
    const packs = { onWorkerInstalled: vi.fn(), stop: vi.fn() };
    const load = vi.fn(async () => ({ startPageKernelPacks: () => packs }));

    expect(await startKernelPacks(false, load)).toBeUndefined();
    expect(load).not.toHaveBeenCalled();
    expect(await startKernelPacks(true, load)).toBe(packs);
  });

  it('should settle without kernel packs when their chunk or start fails, so the registration still starts', async () => {
    expect(
      await startKernelPacks(true, async () => {
        throw new TypeError('Failed to fetch dynamically imported module');
      }),
    ).toBeUndefined();
    expect(
      await startKernelPacks(true, async () => ({
        startPageKernelPacks: () => {
          throw new Error('No Cache Storage');
        },
      })),
    ).toBeUndefined();
  });
});

describe('checkForRetiringWorker (kill switch)', () => {
  it('should delete every worker cache, the version records included, when a kill switch page finds no registration', async () => {
    const { names } = install(undefined);

    await checkForRetiringWorker();

    expect([...names]).toStrictEqual(['another-app']);
  });
});

describe('useServiceWorker’s hold (OW3, H1; F6)', () => {
  beforeEach(() => {
    // A browser with `requestIdleCallback` (Chrome's), idle at once: jsdom has none, and `page-idle.ts` would wait a
    // quiet period there (OW9, L1).
    vi.stubGlobal('requestIdleCallback', (callback: () => void) => setTimeout(callback, 0));
    vi.stubGlobal('cancelIdleCallback', (handle: ReturnType<typeof setTimeout>) => {
      clearTimeout(handle);
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  /**
   * The page's measures (`vitest.setup.ts` stubs User Timing out of jsdom): `present` measures the open's useful mark
   * from the open's start to now, which stays in the timeline until `clear` removes the page recorder's measures, as
   * its `makeRoom` does at its bound.
   */
  const installTimeline = () => {
    let entries: Array<Pick<PerformanceEntry, 'name' | 'entryType' | 'startTime' | 'duration'>> = [];
    const observers = new Set<PerformanceObserverCallback>();
    const byName = (name: string): PerformanceEntryList =>
      entries.filter((entry) => entry.name === name) as PerformanceEntryList;
    vi.spyOn(performance, 'getEntriesByName').mockImplementation(byName);
    vi.stubGlobal(
      'PerformanceObserver',
      class {
        readonly #callback: PerformanceObserverCallback;
        public constructor(callback: PerformanceObserverCallback) {
          this.#callback = callback;
        }
        public observe(): void {
          observers.add(this.#callback);
        }
        public disconnect(): void {
          observers.delete(this.#callback);
        }
      },
    );
    return {
      present: (openStart: number): void => {
        const entry: Pick<PerformanceEntry, 'name' | 'entryType' | 'startTime' | 'duration'> = {
          name: usefulMarkName,
          entryType: 'measure',
          startTime: openStart,
          duration: performance.now() - openStart,
        };
        entries.push(entry);
        for (const callback of observers) {
          callback(
            {
              getEntriesByName: (name: string) => [entry].filter((each) => each.name === name),
            } as PerformanceObserverEntryList,
            {} as PerformanceObserver,
          );
        }
      },
      clear: (): void => {
        entries = [];
      },
    };
  };

  /** The page's controlling worker: records each message's type and answers a fill request `whole`. */
  const installWorker = () => {
    const messages: string[] = [];
    const controller = {
      postMessage: (message: { type: string }, transfer?: readonly MessagePort[]) => {
        messages.push(message.type);
        if (message.type === fillMessageType) {
          transfer?.[0]?.postMessage({ type: fillMessageType, result: 'whole' });
        }
      },
    };
    // oxlint-disable-next-line unicorn/no-null -- the platform's value for an empty place.
    const registration = { installing: null, waiting: null, active: null, addEventListener: () => undefined };
    Object.defineProperty(globalThis.navigator, 'serviceWorker', {
      configurable: true,
      value: {
        controller,
        register: async () => registration,
        getRegistration: async () => registration,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      },
    });
    return messages;
  };

  it('should hold the fill for a second project open in the same document until its canvas is presented', async () => {
    vi.stubEnv('PROD', true);
    vi.stubEnv('TAU_SERVICE_WORKER', 'enabled');
    const messages = installWorker();
    const { present } = installTimeline();
    const chrome = () => {
      useServiceWorker();
      return createElement(Outlet);
    };
    const router = createMemoryRouter(
      [
        {
          id: 'root',
          element: createElement(chrome),
          children: [
            { id: 'routes/w.$workspace.$project', path: '/w/:workspace/:project', element: null },
            { id: 'routes/projects_', path: '/projects', element: null },
          ],
        },
      ],
      { initialEntries: ['/w/acme/a'] },
    );
    render(createElement(RouterProvider, { router }));

    // Project A, the document's own open: held until its canvas is presented, then filled.
    await vi.waitFor(() => {
      expect(messages).toContain(fillHoldMessageType);
    });
    present(0);
    await vi.waitFor(() => {
      expect(messages).toContain(fillMessageType);
    });

    await act(async () => router.navigate('/projects'));
    await vi.waitFor(() => {
      expect(messages.filter((type) => type === fillMessageType)).toHaveLength(2);
    });

    // Project B, opened by a client navigation: held again, and no fill batch is asked for during its open.
    messages.length = 0;
    const openStart = performance.now();
    await act(async () => router.navigate('/w/acme/b'));
    await vi.waitFor(() => {
      expect(messages).toContain(fillHoldMessageType);
    });
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
    expect(messages).not.toContain(fillMessageType);

    present(openStart);
    await vi.waitFor(() => {
      expect(messages).toContain(fillMessageType);
    });
  });

  it('should not hold the fill after a later project open whose earlier marks the recorder cleared during it', async () => {
    vi.stubEnv('PROD', true);
    vi.stubEnv('TAU_SERVICE_WORKER', 'enabled');
    const messages = installWorker();
    const { present, clear } = installTimeline();
    const chrome = () => {
      useServiceWorker();
      return createElement(Outlet);
    };
    const router = createMemoryRouter(
      [
        {
          id: 'root',
          element: createElement(chrome),
          children: [
            { id: 'routes/w.$workspace.$project', path: '/w/:workspace/:project', element: null },
            { id: 'routes/projects_', path: '/projects', element: null },
          ],
        },
      ],
      { initialEntries: ['/w/acme/a'] },
    );
    render(createElement(RouterProvider, { router }));

    // Earlier opens: the document's own and three by client navigation, each presented, their marks kept.
    await vi.waitFor(() => {
      expect(messages).toContain(fillHoldMessageType);
    });
    present(0);
    const openAndPresent = async (project: string): Promise<void> => {
      await act(async () => router.navigate('/projects'));
      const openStart = performance.now();
      await act(async () => router.navigate(`/w/acme/${project}`));
      present(openStart);
    };
    await openAndPresent('b');
    await openAndPresent('c');
    await openAndPresent('d');
    await act(async () => router.navigate('/projects'));
    await vi.waitFor(() => {
      expect(messages.at(-1)).toBe(fillMessageType);
    });

    // Project z: the recorder reaches its bound during the open and clears its measures, then z presents its canvas.
    const openStart = performance.now();
    await act(async () => router.navigate('/w/acme/z'));
    clear();
    present(openStart);
    messages.length = 0;

    // The open has ended: the registration's start finds no open under way, holds nothing and fills.
    await vi.waitFor(() => {
      expect(messages).toContain(fillMessageType);
    });
    expect(messages).not.toContain(fillHoldMessageType);
  });
});
