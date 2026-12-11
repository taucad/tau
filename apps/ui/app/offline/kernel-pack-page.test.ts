import { describe, expect, it, vi } from 'vitest';
import type { KernelPackStore, PrepareOutcome } from '#offline/kernel-pack-store.js';
import {
  createRestoreGate,
  fetchKernelAssetIndex,
  kernelAssetIndexUrl,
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
});

describe('the update rule (KA5)', () => {
  const storeWith = (pinned: readonly string[]): KernelPackStore & { prepared: string[]; closed: boolean } => {
    const prepared: string[] = [];
    const store = {
      prepared,
      closed: false,
      pinnedKernels: async () => pinned,
      prepare: async (kernel: string): Promise<PrepareOutcome> => {
        prepared.push(kernel);
        return { status: 'ready', kernel };
      },
      close: () => {
        store.closed = true;
      },
    };
    return store as unknown as KernelPackStore & { prepared: string[]; closed: boolean };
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
