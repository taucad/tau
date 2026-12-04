import { afterEach, describe, expect, it, vi } from 'vitest';
import { computeBudgetConstants, createComputeMemoryBudget, hostMemory } from '#picogk-compute-budget.js';
import type { HostMemory } from '#picogk-compute-budget.js';

const mebibyte = 1024 * 1024;
const gibibyte = 1024 * mebibyte;
const session = '0f1e2d3c-4b5a-4968-8778-695a4b3c2d1e';
const restarted = '1a2b3c4d-5e6f-4a0b-9c1d-2e3f4a5b6c7d';

/** A host whose memory the test sets, so sizing never reads the machine that runs it. */
const host = (available: number, total: number) => {
  const state = { available, total };
  const memory: HostMemory = { available: () => state.available, total: () => state.total };
  return { state, memory };
};
const limit = (budget: ReturnType<typeof createComputeMemoryBudget>): number => {
  const { maxEncodedBytes, maxNativeBytes } = budget.limits();
  expect(maxEncodedBytes).toBe(maxNativeBytes);
  return maxNativeBytes;
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('PicoGK compute budget sized from host memory', () => {
  it('should size the native limit as a share of free memory over the charge factor, within a floor and a ceiling', () => {
    // 8 GiB available of 32 GiB: half is 4 GiB of worker memory, 1 GiB of native at the prior 4×.
    expect(limit(createComputeMemoryBudget(host(8 * gibibyte, 32 * gibibyte).memory))).toBe(gibibyte);
    // 4 GiB available: 2 GiB of worker memory, 512 MiB of native.
    expect(limit(createComputeMemoryBudget(host(4 * gibibyte, 32 * gibibyte).memory))).toBe(512 * mebibyte);
    // A share of total memory caps it whatever is free: a quarter of 8 GiB is 2 GiB, 512 MiB of native.
    expect(limit(createComputeMemoryBudget(host(7 * gibibyte, 8 * gibibyte).memory))).toBe(512 * mebibyte);
    // Rounded down to a 128 MiB step: 3 GiB available is 1.5 GiB of worker memory, 384 MiB of native.
    expect(limit(createComputeMemoryBudget(host(3 * gibibyte, 16 * gibibyte).memory))).toBe(384 * mebibyte);
    // The ceiling holds on a large host.
    expect(limit(createComputeMemoryBudget(host(200 * gibibyte, 256 * gibibyte).memory))).toBe(
      computeBudgetConstants.ceilingBytes,
    );
    // A small host keeps today's fixed 256 MiB.
    expect(limit(createComputeMemoryBudget(host(gibibyte, 4 * gibibyte).memory))).toBe(256 * mebibyte);
  });

  it("should keep today's 256 MiB where memory is tight or unknown", () => {
    // 3 GiB of 40 GiB is under the 10% tight threshold, though its share would allow 384 MiB.
    expect(limit(createComputeMemoryBudget(host(3 * gibibyte, 40 * gibibyte).memory))).toBe(
      computeBudgetConstants.floorBytes,
    );
    expect(limit(createComputeMemoryBudget(host(Number.NaN, 32 * gibibyte).memory))).toBe(256 * mebibyte);
    expect(limit(createComputeMemoryBudget(host(8 * gibibyte, Number.POSITIVE_INFINITY).memory))).toBe(256 * mebibyte);
    expect(limit(createComputeMemoryBudget(host(8 * gibibyte, 0).memory))).toBe(256 * mebibyte);
  });

  it('should drop to the floor when memory gets tight, and grow back only past one step of hysteresis', () => {
    const { state, memory } = host(8 * gibibyte, 32 * gibibyte);
    const budget = createComputeMemoryBudget(memory);
    expect(limit(budget)).toBe(gibibyte);
    // A dip of one step (896 MiB) keeps the limit, so the worker's held records stay named by reference.
    state.available = 8 * gibibyte - 1;
    expect(limit(budget)).toBe(gibibyte);
    // Two steps down is a real change.
    state.available = 6 * gibibyte;
    expect(limit(budget)).toBe(768 * mebibyte);
    // Tight memory: straight to the floor.
    state.available = 2 * gibibyte;
    expect(limit(budget)).toBe(256 * mebibyte);
    // Growth is taken at once.
    state.available = 8 * gibibyte;
    expect(limit(budget)).toBe(gibibyte);
  });

  it('should count what the resident set already costs as its own to spend', () => {
    const { state, memory } = host(8 * gibibyte, 32 * gibibyte);
    const budget = createComputeMemoryBudget(memory);
    expect(limit(budget)).toBe(gibibyte);
    // The worker now carries 1 GiB of native, 4 GiB of charge, which free memory no longer shows.
    budget.observe({ session, nativeBytes: gibibyte, workingSetBytes: undefined });
    state.available = 4 * gibibyte;
    expect(limit(budget)).toBe(gibibyte);
  });
});

describe('PicoGK compute charge measured from the worker working set', () => {
  it('should start at the prior and measure worker bytes per native byte within one worker session', () => {
    const budget = createComputeMemoryBudget(host(8 * gibibyte, 32 * gibibyte).memory);
    expect(budget.charge()).toEqual({ factor: 4, nativeBytes: 0, chargedBytes: 0 });
    // The first build anchors the session: 256 MiB carried at a 3 GiB working set.
    budget.observe({ session, nativeBytes: 256 * mebibyte, workingSetBytes: 3 * gibibyte });
    expect(budget.charge()).toEqual({ factor: 4, nativeBytes: 256 * mebibyte, chargedBytes: gibibyte });
    // Growth of less than 64 MiB of native is not measured.
    budget.observe({ session, nativeBytes: 300 * mebibyte, workingSetBytes: 4 * gibibyte });
    expect(budget.charge().factor).toBe(4);
    // 768 MiB more native grew the working set by 4.5 GiB: 6 bytes per byte, averaged with the prior to 5.
    budget.observe({ session, nativeBytes: gibibyte, workingSetBytes: 7.5 * gibibyte });
    expect(budget.charge()).toEqual({ factor: 5, nativeBytes: gibibyte, chargedBytes: 5 * gibibyte });
    // The charge sizes the limit: with 5 GiB of charge back, 6.5 GiB of worker memory over 5× is past the ceiling.
    expect(limit(budget)).toBe(gibibyte);
    // At 5× with nothing carried, 4 GiB of worker memory is 768 MiB of native, where the prior gave 1 GiB.
    budget.observe({ session, nativeBytes: 0, workingSetBytes: undefined });
    expect(limit(budget)).toBe(768 * mebibyte);
  });

  it('should keep the factor within its bounds', () => {
    const budget = createComputeMemoryBudget(host(8 * gibibyte, 32 * gibibyte).memory);
    budget.observe({ session, nativeBytes: 0, workingSetBytes: gibibyte });
    // A working set that barely moved: the factor never falls under one byte per byte.
    budget.observe({ session, nativeBytes: gibibyte, workingSetBytes: gibibyte });
    budget.observe({ session, nativeBytes: 2 * gibibyte, workingSetBytes: gibibyte });
    expect(budget.charge().factor).toBe(computeBudgetConstants.minimumFactor);
    const steep = createComputeMemoryBudget(host(8 * gibibyte, 32 * gibibyte).memory);
    steep.observe({ session, nativeBytes: 0, workingSetBytes: gibibyte });
    steep.observe({ session, nativeBytes: 128 * mebibyte, workingSetBytes: 5 * gibibyte });
    expect(steep.charge().factor).toBe(computeBudgetConstants.maximumFactor);
  });

  it('should measure again from a new anchor after a restart, a smaller charge or a smaller working set', () => {
    const budget = createComputeMemoryBudget(host(8 * gibibyte, 32 * gibibyte).memory);
    budget.observe({ session, nativeBytes: 512 * mebibyte, workingSetBytes: 4 * gibibyte });
    // A restarted worker is a new base, not a 3 GiB shrink.
    budget.observe({ session: restarted, nativeBytes: gibibyte, workingSetBytes: gibibyte });
    expect(budget.charge().factor).toBe(4);
    // Eviction lowered the charge: the base moves down with it.
    budget.observe({ session: restarted, nativeBytes: 512 * mebibyte, workingSetBytes: gibibyte });
    // A working set that fell (the runtime returned memory) is a new base too.
    budget.observe({ session: restarted, nativeBytes: gibibyte, workingSetBytes: 512 * mebibyte });
    expect(budget.charge().factor).toBe(4);
    // Growth from that base is measured: 512 MiB more native, 1 GiB more working set, 2× averaged with 4 is 3.
    budget.observe({ session: restarted, nativeBytes: 1.5 * gibibyte, workingSetBytes: 1.5 * gibibyte });
    expect(budget.charge().factor).toBe(3);
  });

  it('should read the host through node:os and the process container limit', () => {
    vi.spyOn(process, 'constrainedMemory').mockReturnValue(0);
    expect(hostMemory.total()).toBeGreaterThan(0);
    vi.spyOn(process, 'constrainedMemory').mockReturnValue(1024);
    expect(hostMemory.total()).toBe(1024);
    vi.spyOn(process, 'availableMemory').mockReturnValue(2048);
    expect(hostMemory.available()).toBeLessThanOrEqual(2048);
  });
});
