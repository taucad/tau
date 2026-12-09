/**
 * How much style an interaction recalculates, read from a Chromium `devtools.timeline` trace (editor layout
 * performance R6). Each `UpdateLayoutTree` event is one style recalculation of a document and carries the number of
 * elements whose style it resolved, so the element counts say how far an interaction's style invalidation reached,
 * independent of how fast the runner is. `uiStyleRecalcTrace` records the trace; this module reads it, in Node.
 */

/** The trace categories a style recalculation trace records: the timeline and its invalidation tracking. */
export const styleRecalcTraceCategories = [
  'devtools.timeline',
  'disabled-by-default-devtools.timeline',
  'disabled-by-default-devtools.timeline.invalidationTracking',
] as const;

/** One Chromium trace event, as `Tracing.dataCollected` delivers it; only the fields read here. */
export type StyleTraceEvent = Readonly<{
  name: string;
  ph: string;
  pid?: number;
  args?: Readonly<{
    elementCount?: number;
    beginData?: Readonly<{ frame?: string }>;
    data?: Readonly<{
      frame?: string;
      reason?: string;
      changedAttribute?: string;
      changedClass?: string;
      changedId?: string;
      changedPseudo?: string;
      extraData?: string;
    }>;
  }>;
}>;

/** What a trace says about the style recalculations of one document. */
export type StyleRecalcSummary = Readonly<{
  /** `UpdateLayoutTree` events of the document, in trace order. */
  recalcs: number;
  /** Elements whose style they resolved, summed. */
  elements: number;
  /** The most elements one recalculation resolved: the widest scope an invalidation reached. */
  largest: number;
  /** The element count of each recalculation that resolved any, in trace order. */
  counts: readonly number[];
  /** The most frequent invalidation reasons of the document, most frequent first, for a failure message. */
  reasons: readonly string[];
}>;

const invalidationEvents = new Set([
  'StyleRecalcInvalidationTracking',
  'ScheduleStyleInvalidationTracking',
  'StyleInvalidatorInvalidationTracking',
]);

/**
 * Summarize the style recalculations of the document whose main frame is `frame`. Recalculations of other documents
 * (the test runner's own page, an iframe) are left out.
 *
 * @param events - The trace's events.
 * @param frame - The DevTools frame id of the document's main frame.
 * @returns The recalculation counts and the most frequent invalidation reasons.
 */
export const summarizeStyleRecalc = (events: readonly StyleTraceEvent[], frame: string): StyleRecalcSummary => {
  const counts: number[] = [];
  let recalcs = 0;
  const reasons = new Map<string, number>();
  for (const event of events) {
    if (event.name === 'UpdateLayoutTree' && event.ph === 'X' && event.args?.beginData?.frame === frame) {
      recalcs += 1;
      const count = event.args.elementCount ?? 0;
      if (count > 0) {
        counts.push(count);
      }
    } else if (invalidationEvents.has(event.name) && event.args?.data?.frame === frame) {
      const { data } = event.args;
      const changed = data.changedAttribute ?? data.changedClass ?? data.changedId ?? data.changedPseudo ?? '';
      const key = [data.reason ?? event.name, changed, data.extraData ?? ''].filter(Boolean).join(' ');
      reasons.set(key, (reasons.get(key) ?? 0) + 1);
    }
  }
  return {
    recalcs,
    elements: counts.reduce((sum, count) => sum + count, 0),
    largest: Math.max(0, ...counts),
    counts,
    reasons: [...reasons]
      .toSorted((first, second) => second[1] - first[1])
      .slice(0, 8)
      .map(([reason, count]) => `${count}× ${reason}`),
  };
};
