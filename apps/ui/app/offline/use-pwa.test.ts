/**
 * Safe mode's departure from the web app's service worker (FP5): the controlling worker is told to stop writing caches
 * and confirms first, then every registration is unregistered and the worker caches are swept once.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkForRetiringWorker, leaveServiceWorker, startKernelPacks, stopWorkerCaching } from '#offline/use-pwa.js';
import { stopCachingMessageType } from '#offline/pwa-messages.js';

const install = (
  controller: Pick<ServiceWorker, 'postMessage'> | undefined,
  pending: Readonly<{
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
        { unregister, installing: pending.installing ?? null, waiting: pending.waiting ?? null },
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
