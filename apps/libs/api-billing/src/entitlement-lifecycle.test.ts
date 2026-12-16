import type { Arbitrary } from 'fast-check';
import { array, assert, boolean, constantFrom, integer, option, property, record } from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { LifecycleRow } from '#entitlement-lifecycle.js';
import { assuranceOf, lapsedNote, lifecycleOf, renewalWindow, tierOf } from '#entitlement-lifecycle.js';

const hour = 60 * 60 * 1000;
const periodEnd = Date.UTC(2026, 11, 6, 3, 29, 12);
const graceEnd = periodEnd + renewalWindow;

const row = (overrides: Partial<LifecycleRow> = {}): LifecycleRow => ({
  id: 'sub-a',
  plan: 'pro',
  slotState: 'current',
  paidThrough: new Date(periodEnd),
  cancelAtPeriodEnd: false,
  failedRenewalInvoiceId: null,
  graceEndsAt: null,
  ...overrides,
});

const failed = {
  failedRenewalInvoiceId: 'in_1',
  graceEndsAt: new Date(graceEnd),
} as const;

const kindAt = (rows: readonly LifecycleRow[], now: number): string => lifecycleOf(rows, now).lifecycle.kind;

describe('lifecycleOf: one row at each half-open boundary', () => {
  it.each([
    ['running, renewing', row(), periodEnd, ['active', 'rollover', 'rollover']],
    ['running, renewing, window end', row(), periodEnd + renewalWindow, ['rollover', 'unsettled', 'unsettled']],
    ['running, cancelling', row({ cancelAtPeriodEnd: true }), periodEnd, ['ending', 'rollover', 'rollover']],
    ['running, failed renewal', row(failed), periodEnd, ['active', 'grace', 'grace']],
    ['running, failed renewal, grace end', row(failed), graceEnd, ['grace', 'unsettled', 'unsettled']],
    ['ended', row({ slotState: 'ended' }), periodEnd, ['ending', 'lapsed', 'lapsed']],
    ['ended, note end', row({ slotState: 'ended' }), periodEnd + lapsedNote, ['lapsed', 'none', 'none']],
    ['ended in grace', row({ slotState: 'ended', ...failed }), graceEnd, ['ending', 'lapsed', 'lapsed']],
    [
      'ended in grace, note end',
      row({ slotState: 'ended', ...failed }),
      graceEnd + lapsedNote,
      ['lapsed', 'none', 'none'],
    ],
    // oxlint-disable-next-line eslint/max-params -- it.each spreads each table row into the callback's arguments.
  ] as const)('%s', (_name, subject, boundary, [before, on, after]) => {
    expect(kindAt([subject], boundary - 1)).toBe(before);
    expect(kindAt([subject], boundary)).toBe(on);
    expect(kindAt([subject], boundary + 1)).toBe(after);
  });

  it('ignores a checkout that has not been paid', () => {
    expect(lifecycleOf([row({ paidThrough: null, slotState: 'pending' })], periodEnd)).toEqual({
      lifecycle: { kind: 'none' },
      row: undefined,
      nextTransitionAt: undefined,
    });
  });

  it('labels a scheduled end in the window, and keeps the rollover deadline off the client', () => {
    const { lifecycle } = lifecycleOf([row({ cancelAtPeriodEnd: true })], periodEnd + hour);
    expect(lifecycle).toMatchObject({ kind: 'rollover', expected: 'end' });
  });

  it('names why the window ran out', () => {
    expect(lifecycleOf([row()], graceEnd).lifecycle).toMatchObject({
      kind: 'unsettled',
      cause: 'renewal_overdue',
    });
    expect(lifecycleOf([row({ cancelAtPeriodEnd: true })], graceEnd).lifecycle).toMatchObject({
      kind: 'unsettled',
      cause: 'end_unconfirmed',
    });
  });

  it('never assures an unrecognised plan, and forgets it once ended', () => {
    const unknown = row({ plan: 'team-2027' });
    const { lifecycle } = lifecycleOf([unknown], periodEnd - hour);
    expect(lifecycle).toMatchObject({
      kind: 'unsettled',
      cause: 'unverified',
      plan: undefined,
    });
    expect(tierOf(lifecycle)).toBe('free');
    expect(assuranceOf(lifecycle)).toBe(false);
    expect(kindAt([{ ...unknown, slotState: 'ended' }], periodEnd + hour)).toBe('none');
  });
});

describe('lifecycleOf: audit regressions', () => {
  it('F1/F3: the production lapsed row is lapsed and Free, not a running cancellation', () => {
    const production = row({
      slotState: 'ended',
      cancelAtPeriodEnd: true,
      paidThrough: new Date('2026-12-07T22:29:23Z'),
    });
    const { lifecycle } = lifecycleOf([production], Date.parse('2026-12-16T00:00:00Z'));

    expect(lifecycle).toEqual({
      kind: 'lapsed',
      plan: 'pro',
      endedAt: new Date('2026-12-07T22:29:23Z'),
    });
    expect(tierOf(lifecycle)).toBe('free');
    expect(assuranceOf(lifecycle)).toBe(true);
  });

  it('F4: past grace with Stripe still retrying is unsettled, not past due on Free', () => {
    const { lifecycle } = lifecycleOf([row(failed)], graceEnd + hour);
    expect(lifecycle.kind).toBe('unsettled');
    expect(assuranceOf(lifecycle)).toBe(false);
  });

  it('F6: Pro stays Pro across the renewal payment hour and to the end of the window', () => {
    for (const now of [periodEnd + 1, periodEnd + 61 * 60 * 1000, periodEnd + 6 * 24 * hour]) {
      const { lifecycle } = lifecycleOf([row()], now);
      expect(tierOf(lifecycle)).toBe('pro');
      expect(assuranceOf(lifecycle)).toBe(true);
    }
  });

  it('F6: a paid renewal returns to active with the next period', () => {
    const renewed = row({ paidThrough: new Date(periodEnd + 31 * 24 * hour) });
    expect(lifecycleOf([renewed], periodEnd + 61 * 60 * 1000).lifecycle).toMatchObject({
      kind: 'active',
    });
  });
});

describe('lifecycleOf: several rows', () => {
  it('prefers an entitled row over a lapsed one, whatever the order', () => {
    const lapsed = row({
      id: 'sub-old',
      slotState: 'ended',
      paidThrough: new Date(periodEnd - 40 * 24 * hour),
    });
    const current = row({
      id: 'sub-new',
      paidThrough: new Date(periodEnd + 24 * hour),
    });
    expect(lifecycleOf([lapsed, current], periodEnd).row?.id).toBe('sub-new');
    expect(lifecycleOf([current, lapsed], periodEnd).row?.id).toBe('sub-new');
  });

  it('reports the next instant any row changes state', () => {
    const lapsed = row({
      id: 'sub-old',
      slotState: 'ended',
      paidThrough: new Date(periodEnd - 24 * hour),
    });
    const { nextTransitionAt } = lifecycleOf([lapsed], periodEnd);
    expect(nextTransitionAt).toEqual(new Date(periodEnd - 24 * hour + lapsedNote));
  });
});

const instants = integer({ min: periodEnd - 60 * 24 * hour, max: periodEnd + 60 * 24 * hour });
const rowArbitrary: Arbitrary<LifecycleRow> = record({
  id: constantFrom('a', 'b', 'c', 'd'),
  plan: constantFrom('pro', 'enterprise', 'team-2027'),
  slotState: constantFrom('pending', 'current', 'attention', 'ended'),
  paidThrough: option(instants, { nil: null }),
  cancelAtPeriodEnd: option(boolean(), { nil: null }),
  failed: boolean(),
}).map(({ failed: hasFailure, paidThrough, ...rest }) => ({
  ...rest,
  paidThrough: paidThrough === null ? null : new Date(paidThrough),
  failedRenewalInvoiceId: hasFailure && paidThrough !== null ? 'in_x' : null,
  graceEndsAt: hasFailure && paidThrough !== null ? new Date(paidThrough + renewalWindow) : null,
}));
const rowsArbitrary = array(rowArbitrary, { maxLength: 4 });

describe('lifecycleOf: properties', () => {
  it('P1/P2: total, and independent of row order and duplication', () => {
    assert(
      property(rowsArbitrary, instants, (rows, now) => {
        const forward = lifecycleOf(rows, now);
        expect(lifecycleOf([...rows].reverse(), now).lifecycle).toEqual(forward.lifecycle);
        expect(lifecycleOf([...rows, ...rows], now).lifecycle).toEqual(forward.lifecycle);
      }),
    );
  });

  it('P3: the cancel flag never changes the tier', () => {
    assert(
      property(rowsArbitrary, instants, boolean(), (rows, now, flag) => {
        const flipped = rows.map((subject) => ({
          ...subject,
          cancelAtPeriodEnd: flag,
        }));
        expect(tierOf(lifecycleOf(flipped, now).lifecycle)).toBe(tierOf(lifecycleOf(rows, now).lifecycle));
      }),
    );
  });

  it('P4: for fixed rows, access never returns once it has gone', () => {
    assert(
      property(rowsArbitrary, instants, instants, (rows, first, second) => {
        const [earlier, later] = first <= second ? [first, second] : [second, first];
        if (tierOf(lifecycleOf(rows, earlier).lifecycle) === 'free') {
          expect(tierOf(lifecycleOf(rows, later).lifecycle)).toBe('free');
        }
      }),
    );
  });

  it('P5: recording a failure at the boundary of a running subscription changes no tier', () => {
    /* The dunning writer records a failure only on a running slot; an ended row's recorded grace is a kept promise. */
    assert(
      property(rowArbitrary, instants, (subject, now) => {
        if (subject.paidThrough === null || subject.failedRenewalInvoiceId !== null || subject.slotState === 'ended') {
          return;
        }
        const withFailure = {
          ...subject,
          failedRenewalInvoiceId: 'in_y',
          graceEndsAt: new Date(subject.paidThrough.getTime() + renewalWindow),
        };
        expect(tierOf(lifecycleOf([withFailure], now).lifecycle)).toBe(tierOf(lifecycleOf([subject], now).lifecycle));
      }),
    );
  });

  it('P6: no row is entitled at or after the end of its window or grace', () => {
    assert(
      property(rowsArbitrary, instants, (rows, now) => {
        if (tierOf(lifecycleOf(rows, now).lifecycle) === 'free') {
          return;
        }
        const bound = Math.max(
          ...rows.map((subject) =>
            subject.paidThrough === null
              ? Number.NEGATIVE_INFINITY
              : Math.max(subject.paidThrough.getTime() + renewalWindow, subject.graceEndsAt?.getTime() ?? 0),
          ),
        );
        expect(now).toBeLessThan(bound);
      }),
    );
  });

  it('P8/P9: forward instants are after now, and the kind holds until the next transition', () => {
    assert(
      property(rowsArbitrary, instants, (rows, now) => {
        const { lifecycle, nextTransitionAt } = lifecycleOf(rows, now);
        const forward =
          lifecycle.kind === 'active'
            ? lifecycle.renewsAt
            : lifecycle.kind === 'ending'
              ? lifecycle.endsAt
              : lifecycle.kind === 'grace'
                ? lifecycle.graceEndsAt
                : lifecycle.kind === 'rollover'
                  ? lifecycle.until
                  : undefined;
        if (forward !== undefined) {
          expect(forward.getTime()).toBeGreaterThan(now);
        }
        if (lifecycle.kind === 'lapsed') {
          expect(lifecycle.endedAt.getTime()).toBeLessThanOrEqual(now);
        }
        if (nextTransitionAt !== undefined) {
          expect(nextTransitionAt.getTime()).toBeGreaterThan(now);
          expect(lifecycleOf(rows, nextTransitionAt.getTime() - 1).lifecycle.kind).toBe(lifecycle.kind);
        }
      }),
    );
  });

  it('P10: only unsettled withholds assurance, and a paid tier is always assured', () => {
    assert(
      property(rowsArbitrary, instants, (rows, now) => {
        const { lifecycle } = lifecycleOf(rows, now);
        expect(assuranceOf(lifecycle)).toBe(lifecycle.kind !== 'unsettled');
        if (tierOf(lifecycle) !== 'free') {
          expect(assuranceOf(lifecycle)).toBe(true);
        }
      }),
    );
  });
});
