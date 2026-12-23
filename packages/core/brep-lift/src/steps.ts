/**
 * Do work that yields between small pieces in one go.
 * @param steps - The work.
 * @returns What it returns.
 */
export function finish<Result>(steps: Generator<undefined, Result>): Result {
  let step = steps.next();
  while (!step.done) {
    step = steps.next();
  }
  return step.value;
}
