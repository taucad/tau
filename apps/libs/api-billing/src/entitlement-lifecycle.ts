import type { BillingTier, EntitlementLifecycle, PaidPlan } from '@taucad/billing';
import type { subscription } from '@taucad/api-database/schema';

/** Milliseconds in a day. */
const day = 24 * 60 * 60 * 1000;

/**
 * How long a running subscription keeps its plan after its paid period ends while the renewal is settled (operator
 * ruling ED1): Terms §2's seven days, and the same span the database requires between `dunning_started_at` and
 * `grace_ends_at`. A paid renewal, or a provider-confirmed end, closes the window sooner. Milliseconds.
 */
export const renewalWindow = 7 * day;

/** How long an ended plan is reported as `lapsed` before the account reads as never subscribed. Milliseconds. */
export const lapsedNote = 30 * day;

/** The subscription columns the lifecycle reads. Nothing else decides access. */
export type LifecycleRow = Pick<
  typeof subscription.$inferSelect,
  'id' | 'plan' | 'slotState' | 'paidThrough' | 'cancelAtPeriodEnd' | 'failedRenewalInvoiceId' | 'graceEndsAt'
>;

/** The server's lifecycle: the client's, with the rollover deadline no customer has been told. */
export type Lifecycle =
  | Exclude<EntitlementLifecycle, { readonly kind: 'rollover' }>
  | (Extract<EntitlementLifecycle, { readonly kind: 'rollover' }> & {
      readonly until: Date;
    });

/** The account's lifecycle and the subscription that decides it (Enterprise overrides key on it). */
export type LifecycleResult<Row extends LifecycleRow> = Readonly<{
  lifecycle: Lifecycle;
  row: Row | undefined;
  /** The earliest instant after `now` at which any row's state changes; `undefined` when none will by time alone. */
  nextTransitionAt: Date | undefined;
}>;

const paidPlanOf = (plan: string): PaidPlan | undefined => (plan === 'pro' || plan === 'enterprise' ? plan : undefined);

const isEntitled = (lifecycle: Lifecycle): boolean =>
  lifecycle.kind === 'active' ||
  lifecycle.kind === 'ending' ||
  lifecycle.kind === 'rollover' ||
  lifecycle.kind === 'grace';

/** One recognised row's state at `now`, or `undefined` when it contributes nothing. */
type PaidTerms = Readonly<{
  plan: PaidPlan;
  /** Whether the slot is still running (not `ended`). */
  running: boolean;
  cancelling: boolean;
  paidThrough: Date;
  /** The stored grace deadline when a renewal failure is recorded. */
  grace: Date | undefined;
}>;

const classifyPaid = (
  { plan, running, cancelling, paidThrough, grace }: PaidTerms,
  now: number,
): Lifecycle | undefined => {
  if (running) {
    if (now < paidThrough.getTime()) {
      return cancelling
        ? { kind: 'ending', plan, endsAt: paidThrough, resumable: true }
        : { kind: 'active', plan, renewsAt: paidThrough };
    }
    const until = new Date(paidThrough.getTime() + renewalWindow);
    const deadline = grace ?? until;
    if (now < deadline.getTime()) {
      return grace === undefined
        ? {
            kind: 'rollover',
            plan,
            periodEndedAt: paidThrough,
            until,
            expected: cancelling ? 'end' : 'renewal',
          }
        : {
            kind: 'grace',
            plan,
            periodEndedAt: paidThrough,
            graceEndsAt: grace,
          };
    }
    return {
      kind: 'unsettled',
      plan,
      since: deadline,
      cause: grace === undefined && cancelling ? 'end_unconfirmed' : 'renewal_overdue',
    };
  }
  if (now < paidThrough.getTime()) {
    return { kind: 'ending', plan, endsAt: paidThrough, resumable: false };
  }
  if (grace !== undefined && now < grace.getTime()) {
    /* The provider ended the subscription before the grace promised at the failure ran out: keep the promise. */
    return { kind: 'ending', plan, endsAt: grace, resumable: false };
  }
  const endedAt = grace !== undefined && grace.getTime() > paidThrough.getTime() ? grace : paidThrough;
  return now < endedAt.getTime() + lapsedNote ? { kind: 'lapsed', plan, endedAt } : undefined;
};

/** One row's state at `now`, or `undefined` when it contributes nothing. */
const classify = (row: LifecycleRow, now: number): Lifecycle | undefined => {
  const { paidThrough } = row;
  if (paidThrough === null) {
    /* A checkout that has not been paid. */
    return undefined;
  }
  const grace = row.failedRenewalInvoiceId !== null && row.graceEndsAt !== null ? row.graceEndsAt : undefined;
  const plan = paidPlanOf(row.plan);
  const terms = {
    running: row.slotState !== 'ended',
    cancelling: row.cancelAtPeriodEnd === true,
    paidThrough,
    grace,
  };
  if (plan !== undefined) {
    return classifyPaid({ ...terms, plan }, now);
  }
  /* A plan name this build does not recognise grants nothing and is never assured. Wherever a recognised plan
   * would be entitled or unsettled, it is `unverified`; once ended and past its promise, it contributes nothing. */
  const state = classifyPaid({ ...terms, plan: 'pro' }, now);
  return state === undefined || state.kind === 'lapsed'
    ? undefined
    : {
        kind: 'unsettled',
        plan: undefined,
        since: new Date(Math.min(now, paidThrough.getTime())),
        cause: 'unverified',
      };
};

/** The instants at which one row's state can change, whatever it is now. */
const boundariesOf = (row: LifecycleRow): readonly number[] => {
  if (row.paidThrough === null) {
    return [];
  }
  const paidThrough = row.paidThrough.getTime();
  const grace = row.failedRenewalInvoiceId !== null && row.graceEndsAt !== null ? row.graceEndsAt.getTime() : undefined;
  if (row.slotState !== 'ended') {
    return [paidThrough, grace ?? paidThrough + renewalWindow];
  }
  const endedAt = Math.max(paidThrough, grace ?? paidThrough);
  return [paidThrough, ...(grace === undefined ? [] : [grace]), endedAt + lapsedNote];
};

const classRank = (lifecycle: Lifecycle): number =>
  isEntitled(lifecycle) ? 3 : lifecycle.kind === 'unsettled' ? 2 : lifecycle.kind === 'lapsed' ? 1 : 0;

const planRank = (lifecycle: Lifecycle): number => {
  const plan = lifecycle.kind === 'none' ? undefined : lifecycle.plan;
  return plan === 'enterprise' ? 2 : plan === 'pro' ? 1 : 0;
};

const kindRank: Readonly<Record<Lifecycle['kind'], number>> = {
  active: 4,
  rollover: 3,
  grace: 2,
  ending: 1,
  unsettled: 0,
  lapsed: 0,
  none: 0,
};

/** The instant a state is measured by: its forward deadline, or when it began. */
const instantOf = (lifecycle: Lifecycle): number => {
  switch (lifecycle.kind) {
    case 'none': {
      return 0;
    }
    case 'active': {
      return lifecycle.renewsAt.getTime();
    }
    case 'ending': {
      return lifecycle.endsAt.getTime();
    }
    case 'rollover': {
      return lifecycle.until.getTime();
    }
    case 'grace': {
      return lifecycle.graceEndsAt.getTime();
    }
    case 'unsettled': {
      return lifecycle.since.getTime();
    }
    case 'lapsed': {
      return lifecycle.endedAt.getTime();
    }
  }
};

/** Total order over (state, row): the larger one decides the account. */
const compare = (
  [left, leftRow]: readonly [Lifecycle, LifecycleRow],
  [right, rightRow]: readonly [Lifecycle, LifecycleRow],
): number =>
  classRank(left) - classRank(right) ||
  planRank(left) - planRank(right) ||
  kindRank[left.kind] - kindRank[right.kind] ||
  instantOf(left) - instantOf(right) ||
  (leftRow.id < rightRow.id ? -1 : leftRow.id > rightRow.id ? 1 : 0);

/**
 * The one answer to "which entitlement period is this account in, and what comes next" (billing entitlement
 * lifecycle blueprint). Pure and total: any rows, in any order, at any instant give exactly one state. Access reads
 * only `slot_state`, `paid_through`, the stored grace tuple and the clock; the cancel flag only picks a label.
 *
 * @param rows - The account's subscriptions in one environment, in any order.
 * @param now - Epoch milliseconds.
 * @returns The lifecycle, the deciding row, and the next instant the answer can change.
 */
export const lifecycleOf = <Row extends LifecycleRow>(rows: readonly Row[], now: number): LifecycleResult<Row> => {
  let best: readonly [Lifecycle, Row] | undefined;
  let next: number | undefined;
  for (const row of rows) {
    for (const boundary of boundariesOf(row)) {
      if (boundary > now && (next === undefined || boundary < next)) {
        next = boundary;
      }
    }
    const state = classify(row, now);
    if (state !== undefined && (best === undefined || compare([state, row], best) > 0)) {
      best = [state, row];
    }
  }
  return {
    lifecycle: best?.[0] ?? { kind: 'none' },
    row: best?.[1],
    nextTransitionAt: next === undefined ? undefined : new Date(next),
  };
};

/**
 * The tier a lifecycle grants: its plan while entitled, otherwise Free.
 *
 * @param lifecycle - The account's lifecycle.
 * @returns The tier.
 */
export const tierOf = (lifecycle: Lifecycle): BillingTier => {
  switch (lifecycle.kind) {
    case 'active':
    case 'ending':
    case 'rollover':
    case 'grace': {
      return lifecycle.plan;
    }
    case 'none':
    case 'unsettled':
    case 'lapsed': {
      return 'free';
    }
  }
};

/**
 * Whether the tier was established affirmatively. Only `unsettled` is not: the window ran out without a confirmed
 * outcome, or the plan name is unrecognised. The reuse and training purposes refuse without assurance.
 *
 * @param lifecycle - The account's lifecycle.
 * @returns `true` unless the lifecycle is `unsettled`.
 */
export const assuranceOf = (lifecycle: Lifecycle): boolean => lifecycle.kind !== 'unsettled';

/**
 * The lifecycle as clients see it: the rollover deadline is the server's, not a promise to the customer.
 *
 * @param lifecycle - The server lifecycle.
 * @returns The client lifecycle.
 */
export const clientLifecycleOf = (lifecycle: Lifecycle): EntitlementLifecycle => {
  if (lifecycle.kind !== 'rollover') {
    return lifecycle;
  }
  const { until: _until, ...client } = lifecycle;
  return client;
};
