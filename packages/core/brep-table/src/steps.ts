/**
 * Work that yields after each small piece, so a host can let other work of its thread in between.
 */
export type Steps<Result> = Generator<undefined, Result>;

/**
 * Do the work in one go.
 *
 * @param steps - The work.
 * @returns What it returns.
 */
export const finish = <Result>(steps: Steps<Result>): Result => {
  let step = steps.next();
  while (!step.done) {
    step = steps.next();
  }
  return step.value;
};
