/**
 * What the count of release checks makes of a number, and how often it may send. Proved in
 * `specs/lean/ReleaseCheck.lean`: change the two together. `release-check-rules.differential.test.ts` holds these
 * functions against the model's answers.
 */

/**
 * The bucket a value falls in: how many of the edges it is over. A value on an edge belongs below it, and one that is
 * no number is over every edge, so a broken measurement never looks like a small one.
 *
 * @param edges - The upper edges, in rising order.
 * @param value - The value.
 * @returns The bucket, from 0 to the number of edges.
 */
export const bucketOf = (edges: readonly number[], value: number): number =>
  edges.filter((edge) => !(value <= edge)).length;

/** What a comparison found, as far as the size of the difference depends on it. */
export type ComparedSize = Readonly<{
  outcome: 'no-claim' | 'agrees' | 'differs';
  /** Whether the kernel's table has other faces than the program's: one missing, one more, or one of another kind. */
  hasOtherFaces: boolean;
  /** The largest difference of two values that were compared. */
  maxError: number;
}>;

/**
 * The size of a difference: a bucket, or `faces` for one that has no size. Where faces do not pair off, their values are
 * not compared, and the largest difference is that of the faces that did: nothing, for the worst a program can do.
 *
 * @param edges - The upper edges of the buckets, in rising order.
 * @param least - The smallest line a compared value has to pass: a `differs` with nothing over it is of no value.
 * @param found - What the comparison found.
 * @returns The bucket, `faces`, or `none` where the program promised nothing.
 */
export const differenceOf = (
  edges: readonly number[],
  least: number,
  { outcome, hasOtherFaces, maxError }: ComparedSize,
): number | 'faces' | 'none' => {
  if (outcome === 'no-claim') {
    return 'none';
  }
  return outcome === 'differs' && (hasOtherFaces || maxError <= least) ? 'faces' : bucketOf(edges, maxError);
};

/** What has been sent in the minute that began at `since`; `undefined` before the first event. */
export type SendAllowance = Readonly<{ since: number; sent: number }> | undefined;

/** How long one allowance lasts, in milliseconds. */
export const allowanceWindow = 60_000;

/** How many events one allowance has: more than a person releases in a minute, and little for a page that loops. */
export const allowanceLimit = 20;

/**
 * Whether one more event may be sent now.
 *
 * @param allowance - The allowance before the event.
 * @param now - The time, in milliseconds.
 * @returns The allowance after it, and whether it may be sent.
 */
export const spendAllowance = (
  allowance: SendAllowance,
  now: number,
): Readonly<{ allowance: SendAllowance; isAllowed: boolean }> => {
  const { since, sent } =
    allowance === undefined || now - allowance.since >= allowanceWindow ? { since: now, sent: 0 } : allowance;
  return sent < allowanceLimit
    ? { allowance: { since, sent: sent + 1 }, isAllowed: true }
    : { allowance: { since, sent }, isAllowed: false };
};
