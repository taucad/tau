/**
 * Milliseconds a closing worker may take to acknowledge its cleanup before its thread is terminated.
 *
 * It outlasts the worker's own two-second drain budget, so a worker that still answers keeps its delivered
 * publications.
 */
const disposeAcknowledgementLimit = 3000;

/**
 * Ask a worker to clean up, and wait for its answer only as long as a live worker could need.
 *
 * A thread running a model that never yields cannot read the request, so an unbounded wait would never end and the
 * thread would never be terminated.
 *
 * @param dispose - Sends the request and settles with the worker's answer.
 * @throws When the worker answers with an error, or its channel closes.
 */
export const acknowledgeDispose = async (dispose: () => Promise<unknown>): Promise<void> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, disposeAcknowledgementLimit);
  });
  try {
    await Promise.race([dispose(), expired]);
  } finally {
    clearTimeout(timer);
  }
};
