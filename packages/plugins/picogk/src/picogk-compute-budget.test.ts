import { describe, expect, it } from 'vitest';
import {
  computeBudgetConstants,
  createComputeMemoryBudget,
  createHostMemory,
  createWorkerRecyclePolicy,
  hostMemory,
  linuxCgroupAvailable,
} from '#picogk-compute-budget.js';
import type { HostMemory, HostMemorySource } from '#picogk-compute-budget.js';

const mebibyte = 1024 * 1024;
const gibibyte = 1024 * mebibyte;
const session = '0f1e2d3c-4b5a-4968-8778-695a4b3c2d1e';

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
const build = (budget: ReturnType<typeof createComputeMemoryBudget>, workingSetBytes: number | undefined): number => {
  budget.observe({ session, nativeBytes: 100 * mebibyte, workingSetBytes });
  return limit(budget);
};

describe('PicoGK compute budget before the worker reports a working set', () => {
  it('should size the first limit from the host: half of available, at most a quarter of total, over the step factor', () => {
    // 8 GiB available of 32 GiB: half is 4 GiB of worker memory, 1 GiB of native at 4×.
    expect(limit(createComputeMemoryBudget(host(8 * gibibyte, 32 * gibibyte).memory))).toBe(gibibyte);
    // 4 GiB available: 2 GiB of worker memory, 512 MiB of native.
    expect(limit(createComputeMemoryBudget(host(4 * gibibyte, 32 * gibibyte).memory))).toBe(512 * mebibyte);
    // A quarter of total caps it whatever is free: a quarter of 8 GiB is 2 GiB, 512 MiB of native.
    expect(limit(createComputeMemoryBudget(host(7 * gibibyte, 8 * gibibyte).memory))).toBe(512 * mebibyte);
    // Rounded down to a 128 MiB step: 3 GiB available is 1.5 GiB of worker memory, 384 MiB of native.
    expect(limit(createComputeMemoryBudget(host(3 * gibibyte, 16 * gibibyte).memory))).toBe(384 * mebibyte);
    // The ceiling holds on a large host, and a small host keeps today's fixed 256 MiB.
    expect(limit(createComputeMemoryBudget(host(200 * gibibyte, 256 * gibibyte).memory))).toBe(
      computeBudgetConstants.ceilingBytes,
    );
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

  it('should hold the limit through a one-step dip while no working set is reported', () => {
    const { state, memory } = host(8 * gibibyte, 32 * gibibyte);
    const budget = createComputeMemoryBudget(memory);
    expect(limit(budget)).toBe(gibibyte);
    // A worker that reports no working set leaves the host-only sizing in place.
    expect(build(budget, undefined)).toBe(gibibyte);
    // A dip of one step (896 MiB) keeps the limit, so the worker's held records stay named by reference.
    state.available = 8 * gibibyte - 1;
    expect(limit(budget)).toBe(gibibyte);
    state.available = 6 * gibibyte;
    expect(limit(budget)).toBe(768 * mebibyte);
    state.available = 2 * gibibyte;
    expect(limit(budget)).toBe(256 * mebibyte);
    state.available = 8 * gibibyte;
    expect(limit(budget)).toBe(gibibyte);
    expect(budget.state()).toEqual({
      limitBytes: gibibyte,
      nativeBytes: 100 * mebibyte,
      availableBytes: 8 * gibibyte,
      targetBytes: undefined,
    });
  });
});

describe('PicoGK compute budget gated on the worker working set', () => {
  it('should hold the worker under half of what it could reach, and half of total memory', () => {
    // 6 GiB available of 16 GiB at a 2 GiB working set: target min(½ × 8, ½ × 16) = 4 GiB. 2 GiB + 1 GiB of growth fits.
    const { state, memory } = host(6 * gibibyte, 16 * gibibyte);
    const budget = createComputeMemoryBudget(memory);
    expect(limit(budget)).toBe(768 * mebibyte);
    expect(build(budget, 2 * gibibyte)).toBe(896 * mebibyte);
    expect(budget.state()).toMatchObject({ limitBytes: 896 * mebibyte, targetBytes: 4 * gibibyte });
    // 3.2 GiB with 5 GiB available: target 4.1 GiB, within two steps of growth (1 GiB) of it, so the limit holds and the
    // worker's held records stay named by reference.
    state.available = 5 * gibibyte;
    expect(build(budget, 3.2 * gibibyte)).toBe(896 * mebibyte);
    expect(budget.state().targetBytes).toBeCloseTo(4.1 * gibibyte);
    // A large host: ½ of 64 GiB caps nothing, the ceiling does.
    state.total = 64 * gibibyte;
    state.available = 40 * gibibyte;
    expect(build(budget, 3.2 * gibibyte)).toBe(gibibyte);
    expect(build(budget, 3.2 * gibibyte)).toBe(gibibyte);
    // Half of total caps the target whatever is free: 8 GiB of 16, though ½ × (40 + 7) is more.
    state.total = 16 * gibibyte;
    expect(build(budget, 7 * gibibyte)).toBe(gibibyte);
    expect(budget.state().targetBytes).toBe(8 * gibibyte);
  });

  it('should shrink by the steps the excess spans, and move once per observation', () => {
    const { state, memory } = host(6 * gibibyte, 16 * gibibyte);
    const budget = createComputeMemoryBudget(memory);
    expect(limit(budget)).toBe(768 * mebibyte);
    // 4 GiB available at 4.6 GiB: target 4.3 GiB; 0.3 GiB over is one step (512 MiB of worker per step).
    state.available = 4 * gibibyte;
    expect(build(budget, 4.6 * gibibyte)).toBe(640 * mebibyte);
    // No new working set: reading the limits again changes nothing.
    expect(limit(budget)).toBe(640 * mebibyte);
    // 1.3 GiB over the 3.5 GiB target is three steps.
    state.available = 2.2 * gibibyte;
    expect(build(budget, 4.8 * gibibyte)).toBe(256 * mebibyte);
    // Never below the floor, though the worker stays over its target: the floor is the budget this sizing replaced.
    expect(build(budget, 4.8 * gibibyte)).toBe(256 * mebibyte);
    // Room again: one step per build.
    state.available = 8 * gibibyte;
    expect(build(budget, 2 * gibibyte)).toBe(384 * mebibyte);
    expect(build(budget, 2 * gibibyte)).toBe(512 * mebibyte);
    // A worker that stops reporting holds the limit at its last gated value.
    expect(build(budget, undefined)).toBe(512 * mebibyte);
    expect(limit(budget)).toBe(512 * mebibyte);
  });

  it("should hold the limit after a recycle rather than answer the old worker's working set", () => {
    const { state, memory } = host(6 * gibibyte, 16 * gibibyte);
    const budget = createComputeMemoryBudget(memory);
    expect(limit(budget)).toBe(768 * mebibyte);
    // The old worker reported 4.6 GiB, over its target. It is recycled before the next build reads the limits, while
    // the host has not yet counted its memory as available again: the limit holds instead of shrinking.
    budget.observe({ session, nativeBytes: 100 * mebibyte, workingSetBytes: 4.6 * gibibyte });
    state.available = 4 * gibibyte;
    budget.recycled();
    expect(limit(budget)).toBe(768 * mebibyte);
    // The new worker's own report moves it again.
    expect(build(budget, 4.6 * gibibyte)).toBe(640 * mebibyte);
  });

  it('should drop to the floor at once when memory gets tight', () => {
    const { state, memory } = host(8 * gibibyte, 32 * gibibyte);
    const budget = createComputeMemoryBudget(memory);
    expect(limit(budget)).toBe(gibibyte);
    expect(build(budget, 2 * gibibyte)).toBe(gibibyte);
    state.available = 2 * gibibyte;
    expect(build(budget, 2 * gibibyte)).toBe(256 * mebibyte);
    expect(budget.state()).toEqual({
      limitBytes: 256 * mebibyte,
      nativeBytes: 100 * mebibyte,
      availableBytes: 2 * gibibyte,
      targetBytes: undefined,
    });
    state.available = Number.NaN;
    expect(limit(budget)).toBe(256 * mebibyte);
    expect(budget.state().availableBytes).toBe(0);
  });
});

describe('PicoGK desktop worker recycled at the budget target (D14)', () => {
  it('should recycle a worker over half of what it could reach, or over half of total memory', () => {
    const { state, memory } = host(4 * gibibyte, 16 * gibibyte);
    const recycle = createWorkerRecyclePolicy(memory);
    // Target ½ × (4 + 3) = 3.5 GiB: a 3 GiB worker stays.
    expect(recycle(3 * gibibyte)).toBe(false);
    // ½ × (4 + 4) = 4 GiB: equal to the target stays, one byte over it is recycled.
    expect(recycle(4 * gibibyte)).toBe(false);
    expect(recycle(4 * gibibyte + 1)).toBe(true);
    // Plenty available, but half of total binds: 8 GiB of 16 GiB.
    state.available = 12 * gibibyte;
    expect(recycle(8 * gibibyte)).toBe(false);
    expect(recycle(8 * gibibyte + 1)).toBe(true);
    // Rover-wheel on the cloud host (P6): 7.2 GiB against a 13.35 GiB limit with 4.5 GiB still available.
    state.total = 13.35 * gibibyte;
    state.available = 4.5 * gibibyte;
    expect(recycle(7.2 * gibibyte)).toBe(true);
    // The same host with compute off: 2.8 GiB.
    state.available = 9 * gibibyte;
    expect(recycle(2.8 * gibibyte)).toBe(false);
  });

  it('should never recycle on memory it cannot read, and read this host by default', () => {
    expect(createWorkerRecyclePolicy(host(Number.NaN, 16 * gibibyte).memory)(2 ** 50)).toBe(false);
    expect(createWorkerRecyclePolicy(host(gibibyte, Number.POSITIVE_INFINITY).memory)(2 ** 50)).toBe(false);
    expect(createWorkerRecyclePolicy(host(gibibyte, 0).memory)(2 ** 50)).toBe(false);
    const recycle = createWorkerRecyclePolicy();
    expect(recycle(0)).toBe(false);
    expect(recycle(hostMemory.total() + 1)).toBe(true);
  });
});

/** A host's files, by path; a missing path cannot be read. */
const files =
  (contents: Record<string, string>): HostMemorySource['readFile'] =>
  (path) =>
    contents[path];
const source = (overrides: Partial<HostMemorySource>): HostMemorySource => ({
  platform: 'linux',
  freemem: () => 9 * gibibyte,
  totalmem: () => 16 * gibibyte,
  availableMemory: () => 0.2 * gibibyte,
  constrainedMemory: () => 0,
  readFile: files({}),
  ...overrides,
});
// This test host's own cgroup v1 layout during a rover-wheel run: a 13.4 GiB limit whose usage is mostly page cache, and
// most of that cache on the active list.
const v1Path = '/process_api/01a242ba/claude-code-bash';
const v1Stat = `/sys/fs/cgroup/memory${v1Path}/memory.stat`;
const v1 = {
  '/proc/self/cgroup': `9:name=systemd:/\n4:memory:${v1Path}\n0::/\n`,
  [`/sys/fs/cgroup/memory${v1Path}/memory.limit_in_bytes`]: '14338465792\n',
  [`/sys/fs/cgroup/memory${v1Path}/memory.usage_in_bytes`]: '8433020928\n',
  [v1Stat]:
    'cache 5534605312\nrss 2898415616\ninactive_file 389156864\nactive_file 5019709440\n' +
    'total_cache 5534605312\ntotal_rss 2898415616\ntotal_inactive_file 389156864\ntotal_active_file 5019709440\n',
  '/sys/fs/cgroup/memory/process_api/01a242ba/memory.limit_in_bytes': '9223372036854771712\n',
  '/sys/fs/cgroup/memory/process_api/01a242ba/memory.usage_in_bytes': '9275781120\n',
  '/sys/fs/cgroup/memory/memory.limit_in_bytes': '9223372036854771712\n',
  '/sys/fs/cgroup/memory/memory.usage_in_bytes': '8371523584\n',
};
const v1Available = 14_338_465_792 - (8_433_020_928 - (389_156_864 + 5_019_709_440));

describe('PicoGK host memory readers', () => {
  it('should read a cgroup v1 limit less usage without its file cache', () => {
    // About 10.5 GiB, where limit − usage is 5.5 GiB and leaving out inactive file pages alone gives 5.9 GiB.
    expect(linuxCgroupAvailable(files(v1))).toBe(v1Available);
    // A stat without hierarchical totals reads the cgroup's own lists.
    const local = { ...v1, [v1Stat]: 'inactive_file 389156864\nactive_file 5019709440\n' };
    expect(linuxCgroupAvailable(files(local))).toBe(v1Available);
    // Without the active and inactive split, the cache total is reclaimable.
    const cacheOnly = { ...v1, [v1Stat]: 'cache 5534605312\nrss 2898415616\n' };
    expect(linuxCgroupAvailable(files(cacheOnly))).toBe(14_338_465_792 - (8_433_020_928 - 5_534_605_312));
    // Without a stat, usage counts whole; usage under the file cache counts as none.
    const noStat = { ...v1, [v1Stat]: 'rss 1\n' };
    expect(linuxCgroupAvailable(files(noStat))).toBe(14_338_465_792 - 8_433_020_928);
    const allCache = { ...v1, [v1Stat]: 'total_inactive_file 0\ntotal_active_file 9999999999\n' };
    expect(linuxCgroupAvailable(files(allCache))).toBe(14_338_465_792);
    // A host-namespace path the container cannot see falls back to the mount's root, which sets no limit here.
    expect(linuxCgroupAvailable(files({ '/proc/self/cgroup': '4:memory:/elsewhere\n' }))).toBeUndefined();
  });

  it('should read the tightest cgroup v2 limit from the process cgroup to the root', () => {
    const v2 = {
      '/proc/self/cgroup': '0::/user.slice/app.scope\n',
      '/sys/fs/cgroup/user.slice/app.scope/memory.max': 'max\n',
      '/sys/fs/cgroup/user.slice/app.scope/memory.current': `${3 * gibibyte}\n`,
      '/sys/fs/cgroup/user.slice/memory.max': `${4 * gibibyte}\n`,
      '/sys/fs/cgroup/user.slice/memory.current': `${3.5 * gibibyte}\n`,
      '/sys/fs/cgroup/user.slice/memory.stat': `anon ${gibibyte}\nfile ${2 * gibibyte}\nactive_file ${0.25 * gibibyte}\ninactive_file ${1.5 * gibibyte}\n`,
    };
    // The slice's 4 GiB limit binds: 4 − (3.5 − (0.25 + 1.5)) = 2.25 GiB.
    expect(linuxCgroupAvailable(files(v2))).toBe(2.25 * gibibyte);
    // Without the file lists the stat's file total is reclaimable: 4 − (3.5 − 2) = 2.5 GiB.
    const fileOnly = { ...v2, '/sys/fs/cgroup/user.slice/memory.stat': `anon ${gibibyte}\nfile ${2 * gibibyte}\n` };
    expect(linuxCgroupAvailable(files(fileOnly))).toBe(2.5 * gibibyte);
    // A process in no limited cgroup, or one whose cgroup cannot be read.
    expect(linuxCgroupAvailable(files({ '/proc/self/cgroup': '0::/\n' }))).toBeUndefined();
    expect(linuxCgroupAvailable(files({}))).toBeUndefined();
    expect(linuxCgroupAvailable(files({ '/proc/self/cgroup': '1:cpu:/\n' }))).toBeUndefined();
  });

  it('should read each platform from the source that counts reclaimable memory as available', () => {
    // Linux: MemAvailable within the cgroup, not the cgroup's limit − usage (0.2 GiB here, page cache counted as used).
    expect(createHostMemory(source({ freemem: () => 12 * gibibyte, readFile: files(v1) })).available()).toBe(
      v1Available,
    );
    expect(createHostMemory(source({ freemem: () => 4 * gibibyte, readFile: files(v1) })).available()).toBe(
      4 * gibibyte,
    );
    expect(createHostMemory(source({})).available()).toBe(9 * gibibyte);
    // On macOS free pages alone are near zero on a busy Mac; available memory counts inactive and purgeable pages.
    expect(
      createHostMemory(
        source({ platform: 'darwin', freemem: () => 0.06 * gibibyte, availableMemory: () => 3 * gibibyte }),
      ).available(),
    ).toBe(3 * gibibyte);
    // Windows: free physical memory is the available memory.
    expect(createHostMemory(source({ platform: 'win32', availableMemory: () => gibibyte })).available()).toBe(
      9 * gibibyte,
    );
    // Total is physical memory, or the container limit when lower.
    expect(createHostMemory(source({})).total()).toBe(16 * gibibyte);
    expect(createHostMemory(source({ constrainedMemory: () => 13 * gibibyte })).total()).toBe(13 * gibibyte);
    expect(createHostMemory(source({ constrainedMemory: () => 20 * gibibyte })).total()).toBe(16 * gibibyte);
  });

  it('should read this host', () => {
    expect(hostMemory.total()).toBeGreaterThan(0);
    expect(hostMemory.available()).toBeGreaterThan(0);
  });
});
