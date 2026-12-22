/**
 * Whether an error is the engine's own (`Maximum call stack size exceeded`, `x is undefined`, a browser's `Failed to
 * fetch`) rather than a refusal written for a person.
 *
 * @param error - What was thrown.
 * @returns `true` for an error whose message no surface should show.
 */
export const isProgrammingFault = (error: unknown): boolean =>
  error instanceof RangeError ||
  error instanceof TypeError ||
  error instanceof ReferenceError ||
  error instanceof SyntaxError;
