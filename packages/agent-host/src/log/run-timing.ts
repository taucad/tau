/**
 * The test-only factor on a run's liveness bounds (`TAU_E2E_RUN_TIMING_SCALE`).
 *
 * The heartbeat (`runHeartbeatMilliseconds`) and the staleness bound (`foreignRunStaleMilliseconds`) are
 * minutes long, so an e2e that waits for a dead writer to go stale (host attachment row 17) would wait about thirteen
 * minutes. Every process of such a run is started with the same factor, so the bounds keep their ratio and a live
 * writer still never looks stale. Only a value in (0, 1] counts; anything else is 1, so the bounds can only shrink.
 *
 * Read once, from a Node process's own environment: a browser has none, and the page scales its own reads of these
 * bounds from `window.ENV` (`chat-own-segment-source.ts`). A packaged Tau Desktop strips every `TAU_E2E_*` name.
 *
 * @module
 */

/**
 * Parse a run timing factor.
 *
 * @param raw - The variable's value, if any.
 * @returns The factor in (0, 1], or 1.
 */
export const runTimingScaleOf = (raw: string | undefined): number => {
  const value = Number(raw);
  return raw !== undefined && value > 0 && value <= 1 ? value : 1;
};

/** This process's factor; 1 outside an automated run. */
export const runTimingScale = runTimingScaleOf(
  (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.['TAU_E2E_RUN_TIMING_SCALE'],
);
