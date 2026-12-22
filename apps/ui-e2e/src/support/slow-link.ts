/**
 * The offline PWA blueprint's slow-link row (revision 6, OW3; report-only, outside the red gate): the decision rule over
 * a project open's canvas-visible medians, the step down of the fill's bounds it applies, and the page and link helpers
 * the row in `service-worker-deploy.test.ts` runs on (over `link-emulator.ts`).
 */

/** The fill's bounds: no fetch starts after `noNewFetch`, and a fetch still running at `abort` is aborted. Seconds. */
export type FillBounds = Readonly<{ noNewFetch: number; abort: number }>;

/** The bounds the blueprint starts from (Bounded): 120 s and 150 s. */
export const startingBounds: FillBounds = { noNewFetch: 120, abort: 150 };

/**
 * The bounds to try after a failing case: the abort bound 30 s lower, the no-new-fetch bound 30 s below it, down to 60
 * and 30 s; `undefined` once 60 and 30 s have failed (the blueprint is revised instead).
 *
 * @param bounds - The bounds that failed.
 * @returns The next pair, or `undefined` when none is left.
 */
export const lowerBounds = (bounds: FillBounds): FillBounds | undefined => {
  const abort = bounds.abort - 30;
  return abort < 60 ? undefined : { abort, noNewFetch: abort - 30 };
};

/**
 * The median of a sample, `undefined` for none.
 *
 * @param values - The sample.
 * @returns Its median.
 */
export const median = (values: readonly number[]): number | undefined => {
  const sorted = values.toSorted((a, b) => a - b);
  if (sorted.length === 0) {
    return undefined;
  }
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
};

/** One case of the decision rule, against its baseline. Milliseconds from navigation start. */
export type CaseVerdict = Readonly<{
  case: string;
  median: number | undefined;
  baseline: number | undefined;
  /** The larger of 10 s and 25 % of the baseline. */
  allowed: number | undefined;
  passes: boolean;
}>;

/**
 * The slow-link row's decision rule: a case fails when its canvas-visible median is later than its baseline's by more
 * than the larger of 10 s and 25 % of the baseline. A case or baseline with no open that drew its canvas fails.
 *
 * @param name - The case.
 * @param samples - The case's canvas-visible times.
 * @param baselineSamples - The baseline's, on a device in the same state with the fill paused.
 * @returns The verdict.
 */
export const judgeCase = (
  name: string,
  samples: readonly number[],
  baselineSamples: readonly number[],
): CaseVerdict => {
  const caseMedian = median(samples);
  const baseline = median(baselineSamples);
  if (caseMedian === undefined || baseline === undefined) {
    return { case: name, median: caseMedian, baseline, allowed: undefined, passes: false };
  }
  const allowed = Math.max(10_000, baseline * 0.25);
  return { case: name, median: caseMedian, baseline, allowed, passes: caseMedian - baseline <= allowed };
};

/** `localStorage` key the {@link fillPausePageScript} reads: `'1'` while the fill is paused. */
export const fillPausedKey = 'tau-e2e-fill-paused';

/**
 * A page script that pauses the fill while `localStorage[fillPausedKey]` is `'1'`: the page's fill requests
 * (`tau-fill`) are not sent, so no batch starts, and nothing else the page does changes (unlike `Save-Data`, which the
 * page's prefetch rules also read). Holds still go.
 */
export const fillPausePageScript = `(() => {
  const post = ServiceWorker.prototype.postMessage;
  ServiceWorker.prototype.postMessage = function (message, ...rest) {
    if (message && message.type === 'tau-fill' && localStorage.getItem(${JSON.stringify(fillPausedKey)}) === '1') return;
    return post.call(this, message, ...rest);
  };
})();`;

/** The selector of a project's viewer canvas. */
export const projectCanvas = '[data-testid="cad-viewer-canvas-region"] canvas';

/** Each worker version's statuses, with the time each was first seen (`ServiceWorker.workerVersionUpdated`). */
export type VersionTimeline = Map<string, Array<Readonly<{ status: string; at: number }>>>;

/**
 * Record a version's status in a {@link VersionTimeline}, once per change.
 *
 * @param timeline - The timeline.
 * @param seen - The version, its status now, and when (epoch milliseconds).
 */
export const noteVersionStatus = (
  timeline: VersionTimeline,
  { versionId, status, at }: Readonly<{ versionId: string; status: string; at: number }>,
): void => {
  const seen = timeline.get(versionId) ?? [];
  if (seen.at(-1)?.status !== status) {
    timeline.set(versionId, [...seen, { status, at }]);
  }
};

/**
 * When a version first reached a status, `undefined` if it never did.
 *
 * @param timeline - The timeline.
 * @param versionId - The version.
 * @param status - The status.
 * @returns Epoch milliseconds.
 */
export const reachedAt = (timeline: VersionTimeline, versionId: string, status: string): number | undefined =>
  timeline.get(versionId)?.find((entry) => entry.status === status)?.at;
