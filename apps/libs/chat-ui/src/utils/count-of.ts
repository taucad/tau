/**
 * One number format for chat tool cards and activity lines: counts of 1,000 and more are grouped ("2,400 lines").
 */

/**
 * A count in the chat's number format: `7`, `2,400`.
 *
 * @param count - How many.
 * @returns The count, grouped by thousands.
 */
export const formatCount = (count: number): string => count.toLocaleString('en-US');

/**
 * A count with its noun: `1 requirement`, `3 requirements`, `2,400 lines`.
 *
 * @param count - How many.
 * @param singular - The noun for one.
 * @param plural - The noun for any other count, when it is not `singular` + `s`.
 * @returns The phrase.
 */
export const countOf = (count: number, singular: string, plural = `${singular}s`): string =>
  `${formatCount(count)} ${count === 1 ? singular : plural}`;
