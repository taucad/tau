import { freemem, totalmem } from 'node:os';

const mebibyte = 1024 * 1024;

/** The memory a host has, in bytes. Injected so sizing never depends on the machine that runs a test. @internal */
export type HostMemory = {
  /** Memory still available to this process: free memory, within any container limit. */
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
  /** The worker session the build ran in; a new session starts a new measurement. */
  readonly session: string | undefined;
  /** Native bytes of the records the worker held in the build: the resolved preload and its new results. */
  readonly nativeBytes: number;
  /** The worker's working set after the build, when it reports one. */
  readonly workingSetBytes: number | undefined;
};

/** A budget sized from the host's memory, which charges the resident set the worker memory it measurably costs. @internal */
export type ComputeMemoryBudget = {
  /** The limits for the next build, from the memory available now. */
  readonly limits: () => ComputeLimits;
  /** Records one delivered build, refining the worker bytes charged per resident native byte. */
  readonly observe: (observation: ComputeMemoryObservation) => void;
  /** The current charge: worker bytes per native byte, the native bytes carried, and their product. */
  readonly charge: () => { readonly factor: number; readonly nativeBytes: number; readonly chargedBytes: number };
};

/**
 * Budget constants. The floor is the fixed budget this sizing replaces, so a host short of memory behaves exactly as before.
 * The ceiling is the largest budget measured (1 GiB). The prior factor is the measured slope of worker RSS against the
 * native charge on rover-wheel: 4.1 GiB at a 0.27 GiB charge and 6.9 GiB at about 1 GiB, against 2.8 GiB with reuse off.
 * @internal
 */
export const computeBudgetConstants = {
  floorBytes: 256 * mebibyte,
  ceilingBytes: 1024 * mebibyte,
  stepBytes: 128 * mebibyte,
  /** Share of the memory available to the process (plus what the resident set already takes) that reuse may cost. */
  availableShare: 0.5,
  /** Share of total memory reuse may cost, whatever is free. */
  totalShare: 0.25,
  /** Below this share of total memory available, memory is tight: the budget drops to the floor. */
  tightShare: 0.1,
  priorFactor: 4,
  minimumFactor: 1,
  maximumFactor: 8,
  /** The smallest change in carried native bytes that a working-set difference is measured over. */
  minimumSpanBytes: 64 * mebibyte,
} as const;

/**
 * The host's memory through `node:os` and the process's own view, which accounts for a container's limit.
 * @internal
 */
export const hostMemory: HostMemory = {
  available: () => Math.min(freemem(), process.availableMemory()),
  total: () => {
    const constrained = process.constrainedMemory();
    return constrained > 0 ? Math.min(totalmem(), constrained) : totalmem();
  },
};

const clamp = (value: number, minimum: number, maximum: number): number => Math.min(maximum, Math.max(minimum, value));

/**
 * Sizes the compute budget from the host's memory and charges each resident native byte the worker memory it costs.
 *
 * The charge is measured: the worker reports its working set after each build, and the growth of that working set over
 * the growth of the native bytes it carried, within one worker session, is the worker bytes one native byte costs (its
 * decoded grid, its encoded body held by the plugin and the worker, and the engine's overhead). Until a session gives a
 * measurement, the prior from rover-wheel applies. The native limit is then the memory budget divided by that factor.
 * @internal
 * @param memory - Where the host's available and total memory are read; the host's own by default.
 * @returns Limits for each build, and the measured charge.
 */
export const createComputeMemoryBudget = (memory: HostMemory = hostMemory): ComputeMemoryBudget => {
  const constants = computeBudgetConstants;
  let factor: number = constants.priorFactor;
  let current: number = constants.floorBytes;
  let carried = 0;
  let anchor:
    | { readonly session: string | undefined; readonly nativeBytes: number; readonly workingSetBytes: number }
    | undefined;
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
      } else {
        // What the resident set already costs is not free memory, but it is the budget's own to spend.
        const budget = Math.min(
          constants.availableShare * (available + carried * factor),
          constants.totalShare * total,
        );
        const target = clamp(
          Math.floor(budget / factor / constants.stepBytes) * constants.stepBytes,
          constants.floorBytes,
          constants.ceilingBytes,
        );
        // One step of hysteresis downward, so a budget near a step boundary does not change the limits every build.
        if (target > current || target < current - constants.stepBytes) {
          current = target;
        }
      }
      return { maxEncodedBytes: current, maxNativeBytes: current };
    },
    observe: ({ session, nativeBytes, workingSetBytes }) => {
      carried = nativeBytes;
      if (workingSetBytes === undefined) {
        return;
      }
      // The lowest charge seen in this worker session is the base its growth is measured from.
      if (
        anchor === undefined ||
        anchor.session !== session ||
        nativeBytes <= anchor.nativeBytes ||
        workingSetBytes < anchor.workingSetBytes
      ) {
        anchor = { session, nativeBytes, workingSetBytes };
        return;
      }
      const span = nativeBytes - anchor.nativeBytes;
      if (span < constants.minimumSpanBytes) {
        return;
      }
      const sample = (workingSetBytes - anchor.workingSetBytes) / span;
      factor = clamp((factor + sample) / 2, constants.minimumFactor, constants.maximumFactor);
    },
    charge: () => ({ factor, nativeBytes: carried, chargedBytes: Math.round(carried * factor) }),
  };
};
