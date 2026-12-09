// @vitest-environment node
/**
 * R6's trace reading: only the traced document's own style recalculations count, and its invalidation reasons come
 * most frequent first.
 */

import { describe, expect, it } from 'vitest';
import { summarizeStyleRecalc } from '#support/style-recalc-trace.js';
import type { StyleTraceEvent } from '#support/style-recalc-trace.js';

const frame = 'MAIN';
const otherFrame = 'RUNNER';

const recalc = (elementCount: number | undefined, eventFrame = frame, ph = 'X'): StyleTraceEvent => ({
  name: 'UpdateLayoutTree',
  ph,
  args: { ...(elementCount === undefined ? {} : { elementCount }), beginData: { frame: eventFrame } },
});

const invalidation = (
  name: string,
  data: NonNullable<NonNullable<StyleTraceEvent['args']>['data']>,
  eventFrame = frame,
): StyleTraceEvent => ({ name, ph: 'I', args: { data: { ...data, frame: eventFrame } } });

describe('summarizeStyleRecalc', () => {
  it("should count only complete recalculations of the traced document's main frame", () => {
    const summary = summarizeStyleRecalc(
      [
        recalc(12),
        recalc(500, otherFrame),
        recalc(3),
        recalc(0),
        recalc(undefined),
        recalc(900, frame, 'B'),
        { name: 'Layout', ph: 'X', args: { beginData: { frame } } },
        recalc(40),
      ],
      frame,
    );

    expect(summary).toEqual({ recalcs: 5, elements: 55, largest: 40, counts: [12, 3, 40], reasons: [] });
  });

  it('should report nothing for a trace without recalculations of the document', () => {
    expect(summarizeStyleRecalc([recalc(7, otherFrame)], frame)).toEqual({
      recalcs: 0,
      elements: 0,
      largest: 0,
      counts: [],
      reasons: [],
    });
  });

  it('should order the invalidation reasons most frequent first and leave out other frames', () => {
    const style = invalidation('ScheduleStyleInvalidationTracking', { changedAttribute: 'style' });
    const hasRule = invalidation('StyleRecalcInvalidationTracking', { reason: 'Affected by :has()' });
    const ownClass = invalidation('StyleInvalidatorInvalidationTracking', {
      reason: 'Invalidation set invalidates self',
      changedClass: 'open',
      extraData: 'subtree',
    });
    const runner = invalidation('StyleRecalcInvalidationTracking', { reason: 'Runner only' }, otherFrame);

    const summary = summarizeStyleRecalc(
      [hasRule, style, style, ownClass, style, hasRule, runner, runner, runner, runner],
      frame,
    );

    expect(summary.reasons).toEqual([
      '3× ScheduleStyleInvalidationTracking style',
      '2× Affected by :has()',
      '1× Invalidation set invalidates self open subtree',
    ]);
  });

  it('should keep the eight most frequent reasons', () => {
    const events = Array.from({ length: 10 }, (_, index) =>
      Array.from({ length: index + 1 }, () =>
        invalidation('StyleRecalcInvalidationTracking', { reason: `reason ${index}` }),
      ),
    ).flat();

    const { reasons } = summarizeStyleRecalc(events, frame);

    expect(reasons).toHaveLength(8);
    expect(reasons[0]).toBe('10× reason 9');
    expect(reasons.at(-1)).toBe('3× reason 2');
  });
});
