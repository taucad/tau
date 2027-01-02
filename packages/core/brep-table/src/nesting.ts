/**
 * How deep a header may be nested (rule V3). Text of a few kilobytes can nest thousands of lists, which `JSON.parse`
 * reads and a walk that calls itself (`JSON.stringify` and most readers) does not survive.
 *
 * Proved in `specs/lean/Nesting.lean`: the answer is whether some value has that many lists and objects one in the other,
 * and it comes after as many rounds at most. `nesting.differential.test.ts` compares the two.
 */

const nested = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null;

/**
 * Whether a parsed JSON value has more than `most` lists and objects one in the other. It never calls itself.
 *
 * @param value - The value.
 * @param most - The most there may be.
 * @returns True for a value that is nested deeper.
 */
export function isNestedDeeper(value: unknown, most: number): boolean {
  let level = [value].filter((entry) => nested(entry));
  for (let round = 0; round < most && level.length > 0; round++) {
    level = level.flatMap((entry) => Object.values(entry).filter((inner) => nested(inner)));
  }
  return level.length > 0;
}
