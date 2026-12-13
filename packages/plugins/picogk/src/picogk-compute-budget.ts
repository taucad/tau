import { readFileSync } from 'node:fs';
import { freemem, totalmem } from 'node:os';

const mebibyte = 1024 * 1024;

/** The memory a host has, in bytes. Injected so sizing never depends on the machine that runs a test. @internal */
export type HostMemory = {
  /** Memory still available to this process: what it could take without swapping, within any container limit. */
  readonly available: () => number;
  /** Memory this process may use in all: physical memory, or the container limit when lower. */
  readonly total: () => number;
};

/** The limits one build's compute request carries. @internal */
export type ComputeLimits = {
  readonly maxEncodedBytes: number;
  readonly maxNativeBytes: number;
};

/** What the worker carried in one delivered build, and its working set after it. @internal */
export type ComputeMemoryObservation = {
  /** The worker session the build ran in. */
  readonly session: string | undefined;
  /** Native bytes of the records the worker held in the build: the resolved preload and its new results. */
  readonly nativeBytes: number;
  /** The worker's working set after the build, when it reports one. */
  readonly workingSetBytes: number | undefined;
};

/** The budget's latest sizing, traced beside the worker's working set. @internal */
export type ComputeMemoryState = {
  /** The native and encoded limit the latest build was opened under. */
  readonly limitBytes: number;
  /** Native bytes the worker carried in the latest delivered build. */
  readonly nativeBytes: number;
  /** The memory available to the process when the limit was chosen. */
  readonly availableBytes: number;
  /** The working set the worker was held to when the limit was chosen; none before the worker reported one. */
  readonly targetBytes: number | undefined;
};

/** A budget sized from the host's memory, which holds the worker's real working set to a share of it. @internal */
export type ComputeMemoryBudget = {
  /** The limits for the next build, from the memory available now and the worker's latest working set. */
  readonly limits: () => ComputeLimits;
  /** Records one delivered build: the native bytes the worker carried and its working set after it. */
  readonly observe: (observation: ComputeMemoryObservation) => void;
  /** The latest sizing, its inputs and the native bytes carried. */
  readonly state: () => ComputeMemoryState;
  /**
   * The worker process was replaced. The working set it last reported belonged to the old process, whose memory is
   * returned, so the next build's limits do not answer it: the limit holds until the new worker reports its own.
   */
  readonly recycled: () => void;
};

/**
 * Budget constants. The floor is the fixed budget this sizing replaces, so a host short of memory behaves exactly as before.
 * The ceiling is the largest budget measured (1 GiB). The step factor converts a working-set gap into native limit
 * steps: rover-wheel's worker grew about 4 bytes per native byte of limit (2.8 GiB off, 4.1 GiB at 256 MiB, 6.9 GiB at
 * 1 GiB). It sizes the first build and the size of a shrink; it is never a charge, because the gate reads the working set.
 * @internal
 */
export const computeBudgetConstants = {
  floorBytes: 256 * mebibyte,
  ceilingBytes: 1024 * mebibyte,
  stepBytes: 128 * mebibyte,
  /** Share of the memory available to the process, plus what the worker already holds, that the worker may hold. */
  availableShare: 0.5,
  /** Share of total memory the whole worker may hold, whatever is free. */
  workerShare: 0.5,
  /** Share of total memory the first build's reuse may cost, before the worker reports a working set. */
  initialShare: 0.25,
  /** Below this share of total memory available, memory is tight: the budget drops to the floor. */
  tightShare: 0.1,
  /** Worker bytes per native byte of limit, from rover-wheel: sizes the first build and each shrink. */
  stepFactor: 4,
  /** Steps of worker growth that must fit under the target before the limit grows one step. */
  growthSteps: 2,
} as const;

/** What the host memory readers read: injected, so each platform's reader is tested with fixture contents. @internal */
export type HostMemorySource = {
  readonly platform: NodeJS.Platform;
  /** `os.freemem()`: MemAvailable on Linux, free physical memory on Windows, free pages only on macOS. */
  readonly freemem: () => number;
  readonly totalmem: () => number;
  /** `process.availableMemory()`: on macOS it counts inactive and purgeable pages; under a cgroup, limit minus usage. */
  readonly availableMemory: () => number;
  readonly constrainedMemory: () => number;
  /** A file's text, or undefined when it cannot be read. */
  readonly readFile: (path: string) => string | undefined;
};

/** A cgroup limit at or above this is no limit (cgroup v1 writes the largest page-aligned 64-bit value). */
const unlimited = 2 ** 62;
const cgroupRoot = '/sys/fs/cgroup';

const parseBytes = (text: string | undefined): number | undefined => {
  const value = text?.trim();
  if (value === undefined || !/^\d+$/.test(value)) {
    return undefined;
  }
  const bytes = Number(value);
  return bytes < unlimited ? bytes : undefined;
};

const statField = (stat: string | undefined, name: string): number | undefined =>
  parseBytes(
    stat
      ?.split('\n')
      .find((entry) => entry.startsWith(`${name} `))
      ?.slice(name.length + 1),
  );

/**
 * The file cache a cgroup's stat reports: its active and inactive file pages from the first prefix that has both, else
 * the first whole-cache total it offers. Shared memory sits on the anonymous lists, so the file lists leave it out.
 * @param stat - The cgroup's `memory.stat`.
 * @param prefixes - Stat prefixes to try, hierarchical first (`total_` on cgroup v1).
 * @param totals - Whole-cache totals to fall back to.
 * @returns The reclaimable file cache, or zero when the stat reports none.
 */
const fileCache = (stat: string | undefined, prefixes: readonly string[], totals: readonly string[]): number => {
  for (const prefix of prefixes) {
    const active = statField(stat, `${prefix}active_file`),
      inactive = statField(stat, `${prefix}inactive_file`);
    if (active !== undefined && inactive !== undefined) {
      return active + inactive;
    }
  }
  for (const total of totals) {
    const value = statField(stat, total);
    if (value !== undefined) {
      return value;
    }
  }
  return 0;
};

/**
 * The memory a Linux cgroup still allows: at each level from the process's own cgroup to the root that sets a limit,
 * the limit less usage, where usage leaves out the file cache (its active and inactive file pages, else the stat's
 * cache total). The kernel charges page cache to a cgroup, so limit minus raw usage (what `process.availableMemory()`
 * reports) falls towards zero as files are read, though the cache is reclaimed on demand. MemAvailable counts both file
 * lists as available too: leaving out only inactive file pages still read 1.1 GiB on a container where MemAvailable was
 * 7.4 GiB, because a rebuilt project's files sit on the active list.
 * @internal
 * @param readFile - Reads `/proc/self/cgroup` and the cgroup's memory files.
 * @returns The bytes the tightest limit still allows, or undefined when no level sets one.
 */
export const linuxCgroupAvailable = (readFile: HostMemorySource['readFile']): number | undefined => {
  const lines = readFile('/proc/self/cgroup')?.split('\n') ?? [];
  // A cgroup v1 line names the memory controller; cgroup v2 has the single unified line `0::<path>`.
  const v1 = lines.find((line) => line.split(':')[1]?.split(',').includes('memory'));
  const v2 = lines.find((line) => line.startsWith('0::'));
  const version = v1 ? 1 : v2 ? 2 : undefined;
  if (version === undefined) {
    return undefined;
  }
  const mount = version === 1 ? `${cgroupRoot}/memory` : cgroupRoot;
  const files =
    version === 1
      ? {
          limit: 'memory.limit_in_bytes',
          usage: 'memory.usage_in_bytes',
          prefixes: ['total_', ''],
          totals: ['total_cache', 'cache'],
        }
      : { limit: 'memory.max', usage: 'memory.current', prefixes: [''], totals: ['file'] };
  const path = (version === 1 ? v1 : v2)!.split(':').slice(2).join(':');
  let available: number | undefined;
  // Each ancestor's limit applies too; a level whose files are missing (a container without its own cgroup namespace
  // shows the host's path) is skipped, and the mount's root is read last.
  const segments = path.split('/').filter((segment) => segment !== '' && segment !== '..' && segment !== '.');
  for (let depth = segments.length; depth >= 0; depth--) {
    const directory = [mount, ...segments.slice(0, depth)].join('/');
    const limit = parseBytes(readFile(`${directory}/${files.limit}`));
    const usage = parseBytes(readFile(`${directory}/${files.usage}`));
    if (limit === undefined || usage === undefined) {
      continue;
    }
    const reclaimable = fileCache(readFile(`${directory}/memory.stat`), files.prefixes, files.totals);
    const allowed = Math.max(0, limit - Math.max(0, usage - reclaimable));
    available = available === undefined ? allowed : Math.min(available, allowed);
  }
  return available;
};

/**
 * Reads the host's memory per platform.
 * - Linux: MemAvailable (`os.freemem()`), within every cgroup limit with reclaimable file cache not counted as used.
 * - macOS: `process.availableMemory()`, which counts inactive and purgeable pages; `os.freemem()` counts free pages only,
 *   which a busy Mac keeps near zero.
 * - Windows and others: `os.freemem()`, the physical memory available.
 * @internal
 * @param source - The platform, the node:os and process readers, and a file reader.
 * @returns Readers of the memory available to this process and the total it may use.
 */
export const createHostMemory = (source: HostMemorySource): HostMemory => ({
  available: () => {
    if (source.platform === 'darwin') {
      return source.availableMemory();
    }
    const free = source.freemem();
    if (source.platform !== 'linux') {
      return free;
    }
    const cgroup = linuxCgroupAvailable(source.readFile);
    return cgroup === undefined ? free : Math.min(free, cgroup);
  },
  total: () => {
    const constrained = source.constrainedMemory();
    return constrained > 0 ? Math.min(source.totalmem(), constrained) : source.totalmem();
  },
});

/**
 * This process's host memory.
 * @internal
 */
export const hostMemory: HostMemory = createHostMemory({
  platform: process.platform,
  freemem,
  totalmem,
  availableMemory: () => process.availableMemory(),
  constrainedMemory: () => process.constrainedMemory(),
  readFile: (path) => {
    try {
      return readFileSync(path, 'utf8');
    } catch {
      return undefined;
    }
  },
});

/**
 * The working set the worker is held to: half of what it could reach (the memory available plus what it holds), and at
 * most half of total memory. The budget shrinks its limit above it, and the desktop worker is recycled above it.
 * @param total - The memory the process may use in all.
 * @param available - The memory still available to the process.
 * @param workingSetBytes - What the worker reported holding after its latest build.
 * @returns The target in bytes.
 */
const workerTarget = (total: number, available: number, workingSetBytes: number): number =>
  Math.min(
    computeBudgetConstants.availableShare * (available + workingSetBytes),
    computeBudgetConstants.workerShare * total,
  );

/**
 * Whether a worker's working set, reported after a delivered build, calls for recycling the worker before its next build.
 *
 * The threshold is the compute budget's own target, read again from the host's memory: a worker over it holds more than
 * the budget allows, and shrinking the limit does not return what the worker already holds to the operating system. A
 * restarted worker does. Memory that cannot be read never recycles.
 * @internal
 * @param memory - Where the host's available and total memory are read; the host's own by default.
 * @returns A predicate over the worker's working set in bytes.
 */
export const createWorkerRecyclePolicy =
  (memory: HostMemory = hostMemory) =>
  (workingSetBytes: number): boolean => {
    const total = memory.total(),
      available = memory.available();
    if (!Number.isFinite(total) || !Number.isFinite(available) || total <= 0) {
      return false;
    }
    return workingSetBytes > workerTarget(total, available, workingSetBytes);
  };

const clamp = (value: number, minimum: number, maximum: number): number => Math.min(maximum, Math.max(minimum, value));
const toStep = (bytes: number): number =>
  clamp(
    Math.floor(bytes / computeBudgetConstants.stepBytes) * computeBudgetConstants.stepBytes,
    computeBudgetConstants.floorBytes,
    computeBudgetConstants.ceilingBytes,
  );

/**
 * Sizes the compute budget from the host's memory and holds the worker's real working set under a target.
 *
 * The worker reports its working set after each build. The target is half the memory the worker could reach (what is
 * available plus what it holds), and at most half of total memory. A worker over the target shrinks the limit by the
 * steps its excess spans; a worker two steps' growth under it grows the limit one step; between the two the limit holds,
 * so the worker's held records stay named by reference. Each observation moves the limit at most once. The gate reads
 * the whole working set, so it needs no estimate of what a native byte costs and takes in no growth it cannot see.
 * Before the worker reports one, the limit is a quarter of total memory or half of what is available, over the step
 * factor. Tight memory (available under a tenth of total) or memory that cannot be read returns the limit to the floor.
 * @internal
 * @param memory - Where the host's available and total memory are read; the host's own by default.
 * @returns Limits for each build, and the latest sizing.
 */
export const createComputeMemoryBudget = (memory: HostMemory = hostMemory): ComputeMemoryBudget => {
  const constants = computeBudgetConstants;
  let current: number = constants.floorBytes;
  let carried = 0;
  let workingSet: number | undefined;
  // The working set the limit has not yet answered: each observation moves the limit once.
  let pending = false;
  let sized: Pick<ComputeMemoryState, 'availableBytes' | 'targetBytes'> = {
    availableBytes: 0,
    targetBytes: undefined,
  };
  return {
    limits: () => {
      const total = memory.total(),
        available = memory.available();
      if (
        !Number.isFinite(total) ||
        !Number.isFinite(available) ||
        total <= 0 ||
        available < constants.tightShare * total
      ) {
        // Memory is tight, or unknown: today's fixed budget, and the resident set shrinks to it.
        current = constants.floorBytes;
        pending = false;
        sized = { availableBytes: Number.isFinite(available) ? available : 0, targetBytes: undefined };
      } else if (workingSet === undefined) {
        // No working set yet (or a worker that reports none): sized from the host alone, with one step of hysteresis
        // downward so a budget near a step boundary does not change the limits, and resend every record, each build.
        const initial = toStep(
          Math.min(constants.availableShare * available, constants.initialShare * total) / constants.stepFactor,
        );
        if (initial > current || initial < current - constants.stepBytes) {
          current = initial;
        }
        sized = { availableBytes: available, targetBytes: undefined };
      } else {
        const target = workerTarget(total, available, workingSet);
        const stepGrowth = constants.stepFactor * constants.stepBytes;
        if (pending && workingSet > target) {
          const steps = Math.ceil((workingSet - target) / stepGrowth);
          current = toStep(current - steps * constants.stepBytes);
        } else if (pending && workingSet + constants.growthSteps * stepGrowth <= target) {
          current = toStep(current + constants.stepBytes);
        }
        pending = false;
        sized = { availableBytes: available, targetBytes: target };
      }
      return { maxEncodedBytes: current, maxNativeBytes: current };
    },
    observe: ({ nativeBytes, workingSetBytes }) => {
      carried = nativeBytes;
      if (workingSetBytes !== undefined) {
        workingSet = workingSetBytes;
        pending = true;
      }
    },
    state: () => ({ limitBytes: current, nativeBytes: carried, ...sized }),
    recycled: () => {
      pending = false;
    },
  };
};
