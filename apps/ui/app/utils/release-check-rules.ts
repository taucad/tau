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
