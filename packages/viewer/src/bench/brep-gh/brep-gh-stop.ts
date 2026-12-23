/**
 * Hardware bench kit (W20): tells a run the operator stopped from one that ended without a word. Both leave a row
 * started and not ended; only the second may have taken the machine down. The command calls this on Ctrl-C, a closed
 * terminal or `SIGTERM`, the page when it is left. Plain text in and out: neither side may wait for the other then.
 */

/**
 * Marks the row under way in a results file as stopped by hand (`stops`), not as one that ended the run (`starts`).
 *
 * @param text - The results file as last saved.
 * @returns Its text with every open start counted as a stop.
 */
export const stoppedByHand = (text: string): string => {
  const results = JSON.parse(text) as { starts: Record<string, number>; stops: Record<string, number> };
  for (const row of Object.keys(results.starts)) {
    results.stops[row] = (results.stops[row] ?? 0) + 1;
  }
  results.starts = {};
  return `${JSON.stringify(results, undefined, 2)}\n`;
};
