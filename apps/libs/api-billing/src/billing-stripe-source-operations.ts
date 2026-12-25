import { ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';
import type { DatabaseService } from '@taucad/api-database';
import { billingStripeSource, stripeEventInbox } from '@taucad/api-database/schema';
import type { StripeAccountId } from '@taucad/billing/stripe-ids';
import type { Recorded } from '@taucad/billing/recorded-billing-id';
import type { StripeSourceClaimId } from '@taucad/billing/ledger-ids';
import type { FinancialEnvironment } from '#billing-policy.js';

/** The states a Stripe webhook source can hold. `attention` stopped without settling and waits for an operator. */
export const stripeSourceStates = ['pending', 'processing', 'done', 'attention'] as const;

type StripeSourceScope = {
  readonly environment: FinancialEnvironment;
  readonly stripeAccountId: Recorded<StripeAccountId>;
  readonly livemode: boolean;
};

type StripeSourceRow = typeof billingStripeSource.$inferSelect;

/** One listed Stripe webhook source: what an operator needs to decide whether to requeue or dispose of it. */
export type StripeSourceListing = Pick<
  StripeSourceRow,
  | 'id'
  | 'sourceType'
  | 'sourceId'
  | 'state'
  | 'outcome'
  | 'stripeStatus'
  | 'outcomeEvidence'
  | 'errorCode'
  | 'nextAttemptAt'
> & {
  /** Events Stripe delivered for the object that no pass has finished. */
  readonly pendingEvents: number;
  /** Whole seconds since the oldest of those events arrived, on the database clock; 0 when there is none. */
  readonly ageSeconds: number;
};

/** An operator's requeue or disposal of one source, with the actor and the reason the audit keeps. */
type StripeSourceOperatorAction = {
  readonly environment: FinancialEnvironment;
  /** The source row's id, as `list-stripe-sources` prints it. */
  readonly id: Recorded<StripeSourceClaimId>;
  readonly reviewActorId: string;
  readonly reason: string;
};

const scoped = (scope: StripeSourceScope) =>
  and(
    eq(billingStripeSource.environment, scope.environment),
    eq(billingStripeSource.stripeAccountId, scope.stripeAccountId),
    eq(billingStripeSource.livemode, scope.livemode),
    // The cash service's own claims share the table; this queue never parks them.
    ne(billingStripeSource.sourceType, 'cash_charge'),
  );

/**
 * Lists the Stripe webhook sources of one Stripe scope, oldest wait first, for the `list-stripe-sources` lifecycle
 * operation. Read-only: every listed id can be passed to `requeue-stripe-source` or `dispose-stripe-source`.
 */
export async function listStripeSources(
  databaseService: Pick<DatabaseService, 'database'>,
  scope: StripeSourceScope,
  filter: { readonly state: ReadonlyArray<(typeof stripeSourceStates)[number]>; readonly limit: number },
): Promise<{ readonly sources: readonly StripeSourceListing[] }> {
  const undelivered = databaseService.database
    .select({
      sourceType: stripeEventInbox.sourceType,
      sourceId: stripeEventInbox.sourceId,
      pendingEvents: sql<number>`count(*)::int`.as('pending_events'),
      oldestReceivedAt: sql<Date>`min(${stripeEventInbox.receivedAt})`.as('oldest_received_at'),
    })
    .from(stripeEventInbox)
    .where(
      and(
        eq(stripeEventInbox.environment, scope.environment),
        eq(stripeEventInbox.stripeAccountId, scope.stripeAccountId),
        eq(stripeEventInbox.livemode, scope.livemode),
        ne(stripeEventInbox.state, 'done'),
      ),
    )
    .groupBy(stripeEventInbox.sourceType, stripeEventInbox.sourceId)
    .as('undelivered');
  const rows = await databaseService.database
    .select({
      id: billingStripeSource.id,
      sourceType: billingStripeSource.sourceType,
      sourceId: billingStripeSource.sourceId,
      state: billingStripeSource.state,
      outcome: billingStripeSource.outcome,
      stripeStatus: billingStripeSource.stripeStatus,
      outcomeEvidence: billingStripeSource.outcomeEvidence,
      errorCode: billingStripeSource.errorCode,
      nextAttemptAt: billingStripeSource.nextAttemptAt,
      pendingEvents: sql<number>`coalesce(${undelivered.pendingEvents}, 0)::int`,
      ageSeconds: sql<number>`coalesce(extract(epoch FROM clock_timestamp() - ${undelivered.oldestReceivedAt})::int, 0)`,
    })
    .from(billingStripeSource)
    .leftJoin(
      undelivered,
      and(
        eq(undelivered.sourceType, billingStripeSource.sourceType),
        eq(undelivered.sourceId, billingStripeSource.sourceId),
      ),
    )
    .where(and(scoped(scope), inArray(billingStripeSource.state, [...filter.state])))
    .orderBy(asc(undelivered.oldestReceivedAt), asc(billingStripeSource.id))
    .limit(filter.limit);
  return { sources: rows };
}

/**
 * Locks one source of this scope that an operator may act on: it must be in `attention`, since a source in any
 * other state is still being reconciled or already finished.
 */
const lockParkedSource = async (
  tx: Parameters<Parameters<DatabaseService['database']['transaction']>[0]>[0],
  scope: StripeSourceScope,
  id: string,
): Promise<StripeSourceRow> => {
  const [found] = await tx
    .select()
    .from(billingStripeSource)
    .where(and(eq(billingStripeSource.id, id), scoped(scope)))
    .for('update');
  if (found === undefined) {
    throw new ConflictException('stripe_source_not_found');
  }
  if (found.state !== 'attention') {
    throw new ConflictException('stripe_source_not_in_attention');
  }
  return found;
};

/**
 * Makes a source in `attention` due at once, for one more reconciliation after an operator fixed its cause (a
 * restored binding, say). The next claim records its own outcome; a source still past its wait bound that waits
 * again goes straight back to `attention`. The bumped generation fences any stale claimant.
 */
export async function requeueStripeSource(
  databaseService: Pick<DatabaseService, 'database'>,
  scope: StripeSourceScope,
  action: StripeSourceOperatorAction,
): Promise<{ readonly id: string; readonly before: 'attention'; readonly after: 'pending' }> {
  if (action.environment !== scope.environment) {
    throw new ConflictException('stripe_source_scope');
  }
  return databaseService.database.transaction(async (tx) => {
    const found = await lockParkedSource(tx, scope, action.id);
    const operatorAction = {
      action: 'requeue',
      reviewActorId: action.reviewActorId,
      reason: action.reason,
      at: new Date().toISOString(),
    };
    const [updated] = await tx
      .update(billingStripeSource)
      .set({
        state: 'pending',
        nextAttemptAt: sql`clock_timestamp()`,
        generation: sql`${billingStripeSource.generation} + 1`,
        outcomeEvidence: { ...found.outcomeEvidence, operatorAction },
      })
      .where(and(eq(billingStripeSource.id, found.id), eq(billingStripeSource.state, 'attention')))
      .returning({ id: billingStripeSource.id });
    if (updated === undefined) {
      throw new ServiceUnavailableException('stripe_source_changed');
    }
    return { id: found.id, before: 'attention', after: 'pending' };
  });
}

/**
 * Finishes a source in `attention` that an operator has decided needs nothing more, such as an unowned object no
 * Tau environment will ever bind: it becomes `done` with outcome `idle`, keeping its last outcome and evidence
 * beside the operator's reason, and its undelivered events are finished with it. A later Stripe event for the
 * object revives it as any finished source.
 */
export async function disposeStripeSource(
  databaseService: Pick<DatabaseService, 'database'>,
  scope: StripeSourceScope,
  action: StripeSourceOperatorAction,
): Promise<{ readonly id: string; readonly before: 'attention'; readonly after: 'done' }> {
  if (action.environment !== scope.environment) {
    throw new ConflictException('stripe_source_scope');
  }
  return databaseService.database.transaction(async (tx) => {
    const found = await lockParkedSource(tx, scope, action.id);
    await tx
      .update(stripeEventInbox)
      .set({ state: 'done', leaseUntil: null, errorCode: null })
      .where(
        and(
          eq(stripeEventInbox.environment, found.environment),
          eq(stripeEventInbox.stripeAccountId, found.stripeAccountId),
          eq(stripeEventInbox.livemode, found.livemode),
          eq(stripeEventInbox.sourceType, found.sourceType),
          eq(stripeEventInbox.sourceId, found.sourceId),
          eq(stripeEventInbox.state, 'pending'),
        ),
      );
    const [updated] = await tx
      .update(billingStripeSource)
      .set({
        state: 'done',
        leaseUntil: null,
        errorCode: null,
        outcome: 'idle',
        outcomeEvidence: {
          reason: 'operator_disposed',
          operatorAction: {
            action: 'dispose',
            reviewActorId: action.reviewActorId,
            reason: action.reason,
            at: new Date().toISOString(),
          },
          previous: { outcome: found.outcome, evidence: found.outcomeEvidence },
        },
      })
      .where(and(eq(billingStripeSource.id, found.id), eq(billingStripeSource.state, 'attention')))
      .returning({ id: billingStripeSource.id });
    if (updated === undefined) {
      throw new ServiceUnavailableException('stripe_source_changed');
    }
    return { id: found.id, before: 'attention', after: 'done' };
  });
}
