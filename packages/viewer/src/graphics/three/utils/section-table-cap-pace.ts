/** A frame at 60 Hz, in milliseconds: what the frames of a table with its caps must hold at the 95th percentile. */
export const tableCapFrameMilliseconds = 16.7;

/** The frames a verdict rests on: enough that one slow frame is not the 95th percentile. */
const measuredFrames = 30;

/** How long nothing may change before a view counts as at rest, in milliseconds. */
export const tableCapRestMilliseconds = 100;

/**
 * Whether the caps of a table are drawn in every frame, or only while the view is at rest (BRep WGSL blueprint, H4): a
 * table keeps them in motion as long as its frames with caps hold 60 Hz at the 95th percentile. Once one window of frames
 * does not, they wait for rest until {@link TableCapPace.reset}, so they never flicker between the two.
 */
export type TableCapPace = Readonly<{
  /** Whether caps wait for the view to rest. */
  isAtRestOnly: () => boolean;
  /** Take the GPU time of a frame that drew caps. */
  add: (milliseconds: number) => void;
  /** Judge anew: another table is on screen, or it is drawn at another size. */
  reset: () => void;
}>;

/** Creates the pace of the table on screen. */
export const createTableCapPace = (): TableCapPace => {
  let times: number[] = [];
  let isAtRestOnly = false;
  return {
    isAtRestOnly: () => isAtRestOnly,
    add: (milliseconds) => {
      times.push(milliseconds);
      if (times.length === measuredFrames) {
        const p95 = times.toSorted((a, b) => a - b)[Math.ceil(measuredFrames * 0.95) - 1]!;
        isAtRestOnly ||= p95 > tableCapFrameMilliseconds;
        times = [];
      }
    },
    reset: () => {
      times = [];
      isAtRestOnly = false;
    },
  };
};
