import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { MockProxy } from 'vitest-mock-extended';
import type { KernelPackStore } from '#offline/kernel-pack-store.js';
import {
  controllerServesPage,
  createRestoreGate,
  fetchKernelAssetIndex,
  kernelAssetIndexUrl,
  startPageKernelPacks,
  updatePinnedKernels,
} from '#offline/kernel-pack-page.js';

/** Web Locks whose snapshot the test sets. */
const lockSnapshot = (held: readonly string[] = [], pending: readonly string[] = []): Pick<LockManager, 'query'> => ({
  query: async () => ({
    held: held.map((name): LockInfo => ({ name, mode: 'exclusive', clientId: 'other' })),
    pending: pending.map((name): LockInfo => ({ name, mode: 'exclusive', clientId: 'other' })),
  }),
});

const gateWith = (
  overrides: Partial<Parameters<typeof createRestoreGate>[0]> = {},
): ReturnType<typeof createRestoreGate> & { declined: Set<string> } => {
  const declined = new Set<string>();
  const gate = createRestoreGate({
    onLine: () => true,
    saveData: () => false,
    locks: lockSnapshot(),
    declined: {
      isDeclined: async (kernel) => declined.has(kernel),
      decline: async (kernel) => {
        declined.add(kernel);
      },
    },
    ...overrides,
  });
  return Object.assign(gate, { declined });
};

const reader = { interactive: false } as const;
const section = { interactive: true } as const;

describe('the restore callback’s bounds (KA5, Install step 4)', () => {
  it('should start a pack’s restore at most once per page load', async () => {
    const gate = gateWith();

    expect(await gate.restore('replicad', reader)).toBe(true);
    expect(gate.cause('replicad')).toBe('starting');
    expect(await gate.restore('replicad', reader)).toBe(false);
    expect(await gate.restore('openscad', reader)).toBe(true);
  });

  it('should start nothing offline, and say so, without using the page load’s start', async () => {
    let online = false;
    const gate = gateWith({ onLine: () => online });

    expect(await gate.restore('replicad', reader)).toBe(false);
    expect(gate.cause('replicad')).toBe('offline');
    online = true;
    expect(await gate.restore('replicad', reader)).toBe(true);
  });

  it('should start nothing while another tab holds or waits for the pack’s lock', async () => {
    expect(await gateWith({ locks: lockSnapshot(['tau-kernel-pack:replicad']) }).restore('replicad', reader)).toBe(
      false,
    );
    expect(await gateWith({ locks: lockSnapshot([], ['tau-kernel-pack:replicad']) }).restore('replicad', reader)).toBe(
      false,
    );
    expect(await gateWith({ locks: lockSnapshot(['tau-kernel-pack:openscad']) }).restore('replicad', reader)).toBe(
      true,
    );
  });

  it('should ask under Save-Data only from the Kernels section, and start on a yes', async () => {
    const ask = vi.fn(async () => true);
    const gate = gateWith({ saveData: () => true, ask });

    expect(await gate.restore('replicad', reader)).toBe(false);
    expect(ask).not.toHaveBeenCalled();
    expect(await gate.restore('replicad', section)).toBe(true);
    expect(ask).toHaveBeenCalledExactlyOnceWith('replicad');
  });

  it('should record a declined question beside the pin and ask nothing again', async () => {
    const answer = Promise.withResolvers<boolean>();
    const ask = vi.fn(async () => answer.promise);
    const gate = gateWith({ saveData: () => true, ask });

    const asking = gate.restore('replicad', section);
    await vi.waitFor(() => {
      expect(gate.cause('replicad')).toBe('waiting-for-answer');
    });
    answer.resolve(false);

    expect(await asking).toBe(false);
    expect(gate.cause('replicad')).toBe('declined');
    expect(gate.declined.has('replicad')).toBe(true);
    expect(await gate.restore('replicad', section)).toBe(false);
    // Another tab, or a reload of the section, reads the record beside the pin.
    const other = createRestoreGate({
      onLine: () => true,
      saveData: () => true,
      locks: lockSnapshot(),
      ask,
      declined: { isDeclined: async (kernel) => gate.declined.has(kernel), decline: async () => undefined },
    });
    expect(await other.restore('replicad', section)).toBe(false);
    expect(other.cause('replicad')).toBe('declined');
    expect(ask).toHaveBeenCalledOnce();
  });

  it('should ask once when two section reads of a pack decide at the same time', async () => {
    const answer = Promise.withResolvers<boolean>();
    const ask = vi.fn(async () => answer.promise);
    const gate = gateWith({ saveData: () => true, ask });

    const first = gate.restore('replicad', section);
    const second = gate.restore('replicad', section);
    answer.resolve(true);

    expect(await Promise.all([first, second])).toEqual([true, false]);
    expect(ask).toHaveBeenCalledOnce();
  });

  it('should ask a section read made while another read of the pack under Save-Data is still deciding', async () => {
    const ask = vi.fn(async () => true);
    const gate = gateWith({ saveData: () => true, ask });

    expect(await Promise.all([gate.restore('replicad', reader), gate.restore('replicad', section)])).toEqual([
      false,
      true,
    ]);
    expect(ask).toHaveBeenCalledOnce();
    expect(gate.cause('replicad')).toBe('starting');
  });

  it('should settle another read of a pack at once while its data-saver question waits for an answer', async () => {
    const answer = Promise.withResolvers<boolean>();
    const ask = vi.fn(async () => answer.promise);
    const gate = gateWith({ saveData: () => true, ask });

    const asking = gate.restore('replicad', section);
    await vi.waitFor(() => {
      expect(ask).toHaveBeenCalledOnce();
    });

    expect(await gate.restore('replicad', reader)).toBe(false);
    expect(await gate.restore('replicad', section)).toBe(false);
    answer.resolve(true);
    expect(await asking).toBe(true);
  });

  it('should settle a read made in the same tick as a section read that goes on to ask', async () => {
    const answer = Promise.withResolvers<boolean>();
    const ask = vi.fn(async () => answer.promise);
    const gate = gateWith({ saveData: () => true, ask });

    const asking = gate.restore('replicad', section);
    const other = await Promise.race([
      gate.restore('replicad', reader),
      new Promise<'waiting'>((resolve) => {
        setTimeout(() => {
          resolve('waiting');
        }, 300);
      }),
    ]);

    expect(other).toBe(false);
    answer.resolve(true);
    expect(await asking).toBe(true);
    expect(ask).toHaveBeenCalledOnce();
  });

  it('should start nothing on a yes given as the page went offline, and start on the next online read', async () => {
    let online = true;
    const answer = Promise.withResolvers<boolean>();
    const ask = vi.fn(async () => answer.promise);
    const gate = gateWith({ onLine: () => online, saveData: () => true, ask });

    const asking = gate.restore('replicad', section);
    await vi.waitFor(() => {
      expect(gate.cause('replicad')).toBe('waiting-for-answer');
    });
    online = false;
    answer.resolve(true);

    expect(await asking).toBe(false);
    expect(gate.cause('replicad')).toBe('offline');
    online = true;
    expect(await gate.restore('replicad', section)).toBe(true);
    expect(gate.cause('replicad')).toBe('starting');
    expect(ask).toHaveBeenCalledOnce();
  });

  it('should drop a kept yes when the page is offline by the time it would be used (KA5b)', async () => {
    const online: boolean[] = [];
    let onLine = true;
    const answer = Promise.withResolvers<boolean>();
    const ask = vi.fn(async () => answer.promise);
    const gate = gateWith({ onLine: () => online.shift() ?? onLine, saveData: () => true, ask });

    // A yes given as the page went offline is kept.
    const asking = gate.restore('replicad', section);
    await vi.waitFor(() => {
      expect(gate.cause('replicad')).toBe('waiting-for-answer');
    });
    onLine = false;
    answer.resolve(true);
    expect(await asking).toBe(false);

    // The next read starts online, and the page goes offline before the kept yes is used.
    online.push(true);
    expect(await gate.restore('replicad', section)).toBe(false);
    expect(gate.cause('replicad')).toBe('offline');
    onLine = true;
    expect(await gate.restore('replicad', section)).toBe(true);
    expect(ask).toHaveBeenCalledOnce();
  });

  it('should start nothing from the section under Save-Data when no question can be shown', async () => {
    const gate = gateWith({ saveData: () => true });

    expect(await gate.restore('replicad', section)).toBe(false);
    expect(gate.declined.has('replicad')).toBe(false);
  });
});

describe('the kernel asset index fetch (KA5)', () => {
  it('should fetch the index fresh and refuse a body that is not one', async () => {
    const index = { schema: 'tau-kernel-assets-v1', build: 'sha256-a', sealed: true, packs: {} };
    const fetcher = vi.fn(async () => Response.json(index));

    expect(await fetchKernelAssetIndex(fetcher)).toEqual(index);
    expect(fetcher).toHaveBeenCalledWith(kernelAssetIndexUrl, { cache: 'no-store', credentials: 'same-origin' });
    await expect(fetchKernelAssetIndex(async () => Response.json({ schema: 'other' }))).rejects.toThrow();
    await expect(fetchKernelAssetIndex(async () => new Response('', { status: 404 }))).rejects.toThrow();
  });

  it.each([
    ['packs is null', { packs: null }],
    ['packs is an array', { packs: [] }],
    ['sealed is missing', { sealed: undefined }],
    ['a pack has no variants', { packs: { replicad: { packIntegrity: 'sha256-p', requires: [] } } }],
    [
      'a variant’s files are not a list',
      { packs: { replicad: { packIntegrity: 'sha256-p', requires: [], variants: [{ target: {}, files: null }] } } },
    ],
    [
      'a file has no integrity',
      {
        packs: {
          replicad: {
            packIntegrity: 'sha256-p',
            requires: [],
            variants: [{ target: {}, files: [{ url: '/k.wasm', byteLength: 1, contentType: 'application/wasm' }] }],
          },
        },
      },
    ],
    [
      'a pack’s packIntegrity is not a string (KA5b)',
      { packs: { replicad: { packIntegrity: 7, requires: [], variants: [] } } },
    ],
  ])('should refuse an index whose structure is malformed (%s), before the store keeps it', async (_, malformed) => {
    const index = { schema: 'tau-kernel-assets-v1', build: 'sha256-a', sealed: true, packs: {}, ...malformed };

    await expect(fetchKernelAssetIndex(async () => Response.json(index))).rejects.toThrow(
      'is not a kernel asset index',
    );
  });
});

describe('the update rule (KA5)', () => {
  const storeWith = (
    pinned: readonly string[],
  ): MockProxy<KernelPackStore> & { prepared: string[]; closed: boolean } => {
    const prepared: string[] = [];
    const store = Object.assign(mock<KernelPackStore>(), { prepared, closed: false });
    store.pinnedKernels.mockResolvedValue(pinned);
    store.update.mockImplementation(async (kernel) => {
      prepared.push(kernel);
      return { status: 'ready', kernel };
    });
    store.close.mockImplementation(() => {
      store.closed = true;
    });
    return store;
  };

  it('should prepare every pinned kernel for the new build, in turn, and close the store', async () => {
    const store = storeWith(['openscad', 'replicad']);
    const open = vi.fn(() => store);

    const outcomes = await updatePinnedKernels({
      onLine: () => true,
      saveData: () => false,
      hasPins: async () => true,
      open,
    });

    expect(store.prepared).toEqual(['openscad', 'replicad']);
    expect(outcomes).toEqual([
      { status: 'ready', kernel: 'openscad' },
      { status: 'ready', kernel: 'replicad' },
    ]);
    expect(store.closed).toBe(true);
  });

  it('should leave out a kernel removed since the pins were listed, which its update never pins again', async () => {
    const store = storeWith(['openscad', 'replicad']);
    store.update.mockImplementation(async (kernel) => {
      store.prepared.push(kernel);
      return kernel === 'openscad' ? undefined : { status: 'ready', kernel };
    });

    const outcomes = await updatePinnedKernels({
      onLine: () => true,
      saveData: () => false,
      hasPins: async () => true,
      open: () => store,
    });

    expect(store.prepare).not.toHaveBeenCalled();
    expect(store.prepared).toEqual(['openscad', 'replicad']);
    expect(outcomes).toEqual([{ status: 'ready', kernel: 'replicad' }]);
  });

  it('should open nothing with no pin, offline, or under Save-Data, where the Kernels section asks', async () => {
    const open = vi.fn(() => storeWith(['replicad']));
    const run = async (input: Partial<Parameters<typeof updatePinnedKernels>[0]>): Promise<unknown> =>
      updatePinnedKernels({ onLine: () => true, saveData: () => false, hasPins: async () => true, open, ...input });

    expect(await run({ hasPins: async () => false })).toEqual([]);
    expect(await run({ onLine: () => false })).toEqual([]);
    expect(await run({ saveData: () => true })).toEqual([]);
    expect(open).not.toHaveBeenCalled();
  });
});

describe('the page’s update trigger (KA5)', () => {
  it('should run the update rule again, with the then-current index, for a worker that installs while it runs', async () => {
    let deployed = 'build-1';
    const held = Promise.withResolvers<void>();
    const fetched: string[] = [];
    const prepared: string[] = [];
    const open = vi.fn((): KernelPackStore => {
      const build = deployed;
      fetched.push(build);
      const store = mock<KernelPackStore>();
      store.pinnedKernels.mockResolvedValue(['replicad']);
      store.update.mockImplementation(async (kernel) => {
        if (build === 'build-1') {
          await held.promise;
        }
        prepared.push(`${kernel}@${build}`);
        return { status: 'ready', kernel };
      });
      return store;
    });
    // The bootstrap opens no page store; only the update rule opens one.
    const hasPins = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
    const packs = startPageKernelPacks({ onLine: () => true, saveData: () => false, hasPins, open });
    await vi.waitFor(() => {
      expect(hasPins).toHaveBeenCalledOnce();
    });

    packs.onWorkerInstalled();
    await vi.waitFor(() => {
      expect(fetched).toEqual(['build-1']);
    });
    deployed = 'build-2';
    packs.onWorkerInstalled();
    held.resolve();

    await vi.waitFor(() => {
      expect(prepared).toEqual(['replicad@build-1', 'replicad@build-2']);
    });
    expect(fetched).toEqual(['build-1', 'build-2']);
    packs.stop();
  });

  it('should run the update rule once for a worker already active when the page attaches (KA5b)', async () => {
    const updated: string[] = [];
    const open = vi.fn((): KernelPackStore => {
      const store = mock<KernelPackStore>();
      store.pinnedKernels.mockResolvedValue(['openscad', 'replicad']);
      store.update.mockImplementation(async (kernel) => {
        updated.push(kernel);
        return { status: 'ready', kernel };
      });
      return store;
    });
    const deps = { onLine: () => true, saveData: () => false, hasPins: async () => true, open };

    const attached = startPageKernelPacks({ ...deps, workerActive: () => true });
    await vi.waitFor(() => {
      expect(updated).toEqual(['openscad', 'replicad']);
    });
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
    expect(updated).toEqual(['openscad', 'replicad']);
    attached.stop();

    // With no worker active at attach (a first visit), the page store opens and the rule waits for an install.
    open.mockClear();
    updated.length = 0;
    const first = startPageKernelPacks({ ...deps, workerActive: () => false });
    await vi.waitFor(() => {
      expect(open).toHaveBeenCalledOnce();
    });
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
    expect(updated).toEqual([]);
    first.stop();
  });

  it('should run the update rule at start only when the controlling worker is of this page’s build (KA5b’s review)', async () => {
    const pageBuild = 1_766_000_000_000;
    const activeBuild = (build: number | undefined) => async () => build;
    expect(
      await controllerServesPage({ controlled: true, buildId: pageBuild, readActiveBuild: activeBuild(pageBuild) }),
    ).toBe(true);
    // An older controller, which may not serve the packs a prepare stores: the page's own worker's install runs the rule.
    expect(
      await controllerServesPage({ controlled: true, buildId: pageBuild, readActiveBuild: activeBuild(pageBuild - 1) }),
    ).toBe(false);
    expect(
      await controllerServesPage({ controlled: true, buildId: pageBuild, readActiveBuild: activeBuild(undefined) }),
    ).toBe(false);
    expect(
      await controllerServesPage({ controlled: false, buildId: pageBuild, readActiveBuild: activeBuild(pageBuild) }),
    ).toBe(false);
    expect(await controllerServesPage({ controlled: true, buildId: 0, readActiveBuild: activeBuild(0) })).toBe(false);
    expect(
      await controllerServesPage({
        controlled: true,
        buildId: pageBuild,
        readActiveBuild: async () => {
          throw new DOMException('blocked', 'SecurityError');
        },
      }),
    ).toBe(false);

    const updated: string[] = [];
    const open = vi.fn((): KernelPackStore => {
      const store = mock<KernelPackStore>();
      store.pinnedKernels.mockResolvedValue(['replicad']);
      store.update.mockImplementation(async (kernel) => {
        updated.push(kernel);
        return { status: 'ready', kernel };
      });
      return store;
    });
    const deps = { onLine: () => true, saveData: () => false, hasPins: async () => true, open };
    const older = startPageKernelPacks({ ...deps, workerActive: async () => false });
    await vi.waitFor(() => {
      expect(open).toHaveBeenCalledOnce();
    });
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
    expect(updated).toEqual([]);
    older.stop();

    const same = startPageKernelPacks({ ...deps, workerActive: async () => true });
    await vi.waitFor(() => {
      expect(updated).toEqual(['replicad']);
    });
    same.stop();
  });

  it('should run no update when the page stops while it asks whether its build’s worker is active', async () => {
    const updated: string[] = [];
    const open = vi.fn((): KernelPackStore => {
      const store = mock<KernelPackStore>();
      store.pinnedKernels.mockResolvedValue(['replicad']);
      store.update.mockImplementation(async (kernel) => {
        updated.push(kernel);
        return { status: 'ready', kernel };
      });
      return store;
    });
    const active = Promise.withResolvers<boolean>();
    const asked = vi.fn(async () => active.promise);
    const packs = startPageKernelPacks({
      onLine: () => true,
      saveData: () => false,
      hasPins: async () => true,
      open,
      workerActive: asked,
    });
    await vi.waitFor(() => {
      expect(asked).toHaveBeenCalledOnce();
    });

    packs.stop();
    active.resolve(true);
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
    expect(updated).toEqual([]);
  });
});
