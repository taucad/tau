/**
 * Purpose: Decide whether a PicoGK soak resource reached steady state, at a resolution derived from measured noise.
 * Why: The benchmark-native gate must fail on retained per-edit growth without failing on garbage-collector
 * oscillation, and both properties are pinned by `soak-convergence.test.mts` in ordinary CI.
 * Usage: imported by `benchmark-native.mts`; not a command.
 */

/**
 * The median of a non-empty sample.
 * @param values - The samples.
 * @returns Their median.
 */
const median = (values: readonly number[]): number => {
  const ordered = [...values].sort((left, right) => left - right);
  const middle = (ordered.length - 1) / 2;
  return (ordered[Math.floor(middle)]! + ordered[Math.ceil(middle)]!) / 2;
};

/** The statistics and verdict of one resource over the final 100 soak edits. */
type ResourceConvergence = {
  readonly blockMedians: readonly number[];
  readonly growthPerEdit: number;
  readonly lastBlockGrowth: number;
  readonly spread: number;
  readonly resolution: number;
  readonly converged: boolean;
};

/** The resolution each soak resource is judged at, in its samples' unit. */
type SoakResolutions = {
  readonly managedHeapBytes: number;
  readonly residentKilobytes: number;
  readonly descriptors: number;
  readonly temporaryFiles: number;
};

/**
 * The Theil–Sen slope of a series: the median of the slopes between every pair of samples.
 * @param values - One sample per edit, oldest first.
 * @returns The robust growth per edit.
 */
const theilSenSlope = (values: readonly number[]): number =>
  median(
    values.flatMap((value, index) => values.slice(index + 1).map((next, offset) => (next - value) / (offset + 1))),
  );

/**
 * Whether the final 100 samples converged at `resolution` (the same unit as the samples).
 *
 * Retained growth is judged by the Theil–Sen slope over all 100 samples. A bounded oscillation of the measured 1.9 MB
 * amplitude biases it by at most about 2 KB per edit for any cycle up to 40 edits and any phase (11 KB for cycles up to
 * 80 edits), below the 22 KB detection floor. Block medians cannot do that: the .NET heap
 * snapshot changes only at a collection, about every 14 edits and alternating ephemeral generations, so its 28-edit
 * cycle aliases against 20-edit blocks and the block medians swing by the full cycle amplitude with phase (staging
 * runs 1957 and 1986, recorded in `soak-convergence.test.mts`).
 *
 * A resource fails when the slope is positive, `80 × slope` exceeds the resolution and the block-median spread
 * exceeds the resolution, so the gate still detects steady growth above `resolution / 80` per edit. It also fails
 * when the median of the last 20 samples rises more than the resolution above the highest sample of runs 40–80: a
 * late step that the slope alone would miss. Exact resources (resolution 0) fail on any such rise; an oscillating
 * resource must step past its own cycle peak.
 * @param values - One sample per edit, oldest first.
 * @param resolution - The smallest change that counts as growth.
 * @returns The block medians, the statistics and the verdict.
 */
export const resourceConvergence = (values: readonly number[], resolution = 0): ResourceConvergence => {
  // A warm-up step is not a leak; one downward sample does not disprove a leak.
  // Examine the final 100 runs at the declared detection resolution. A failure
  // means nonconvergence in this observation window, not proof of a memory leak.
  const tail = values.slice(-100);
  const blockMedians = Array.from({ length: 5 }, (_, index) => median(tail.slice(index * 20, (index + 1) * 20)));
  const growthPerEdit = theilSenSlope(tail);
  const lastBlockGrowth = blockMedians[4]! - Math.max(...tail.slice(40, 80));
  const spread = Math.max(...blockMedians) - Math.min(...blockMedians);
  return {
    blockMedians,
    growthPerEdit,
    lastBlockGrowth,
    spread,
    resolution,
    converged: !(
      (growthPerEdit > 0 && growthPerEdit * 80 > resolution && spread > resolution) ||
      lastBlockGrowth > resolution
    ),
  };
};

/**
 * The block-median spread of a known-good steady-state soak on a `macos-26` darwin-arm64 runner. Two runs on the same
 * commit (W15, PR #758, jobs 116855103956 and 116919128288) measured the same .NET managed-heap oscillation,
 * 1,193,104 bytes, with the last block falling by about 658 KB, and a worker RSS spread of 752 and 736 KB with the last
 * block falling. Neither run grew; both failed a zero-resolution gate.
 */
export const measuredSoakNoise = { managedHeapBytes: 1_193_104, residentKilobytes: 752 } as const;

/**
 * Headroom over the measured noise: enough to absorb run-to-run variation of the oscillation, while keeping the
 * detection floor (`resolution / 80` per edit) at about 22 KB of managed heap and 14 KB of RSS per edit.
 */
const soakNoiseMargin = 1.5;

/**
 * The resolution each soak resource is judged at. RSS also never drops below one memory page.
 * @param pageKilobytes - The host's memory page size in KB.
 * @returns Resolutions in the samples' units; descriptors and temporary files stay exact.
 */
export const soakResolutions = (pageKilobytes: number): SoakResolutions => ({
  managedHeapBytes: Math.ceil(measuredSoakNoise.managedHeapBytes * soakNoiseMargin),
  residentKilobytes: Math.max(
    pageKilobytes,
    Math.ceil((measuredSoakNoise.residentKilobytes * soakNoiseMargin) / pageKilobytes) * pageKilobytes,
  ),
  descriptors: 0,
  temporaryFiles: 0,
});
