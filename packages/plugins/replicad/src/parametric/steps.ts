/**
 * Long synchronous work on the kernel's thread, in steps the next edit can come between. The work yields after each
 * small piece; how many pieces a step takes follows the clock, so the clock decides when the thread is free and never
 * what the work returns.
 *
 * @internal
 */

/** Work that yields wherever it may be put down. @internal */
export type Steps<Result> = Generator<undefined, Result>;

/** How long a step takes new pieces, in ms: most of a 16 ms frame is left for the last one, which may be a long one. */
const stepBudget = 4;

/**
 * Let the worker read its messages, then stop if this request was aborted.
 * @param signal - The request's signal.
 * @internal
 */
export const checkpoint = async (signal: AbortSignal): Promise<void> => {
  await new Promise<void>((resolve) => {
    // Not `scheduler.yield`: a yielding task continues before the messages that wait. Not a timer: browsers hold a
    // chain of them back 4 ms each, which a long assembly would pay after every step.
    if (typeof setImmediate === 'function') {
      setImmediate(resolve);
      return;
    }
    const { port1, port2 } = new MessageChannel();
    port1.addEventListener(
      'message',
      () => {
        port1.close();
        resolve();
      },
      { once: true },
    );
    port1.start();
    port2.postMessage(undefined);
  });
  signal.throwIfAborted();
};

/**
 * Do the work a step at a time, with a checkpoint between steps.
 * @param steps - The work.
 * @param signal - The request's signal; the work is dropped where it stands when it aborts.
 * @returns What the work returns.
 * @internal
 */
export const inSteps = async <Result>(steps: Steps<Result>, signal: AbortSignal): Promise<Result> => {
  for (;;) {
    const end = performance.now() + stepBudget;
    let step = steps.next();
    while (!step.done && performance.now() < end) {
      step = steps.next();
    }
    if (step.done) {
      return step.value;
    }
    // oxlint-disable-next-line no-await-in-loop -- the steps are one after the other by definition.
    await checkpoint(signal);
  }
};
