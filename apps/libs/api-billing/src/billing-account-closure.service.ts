/* oxlint-disable typescript/no-restricted-types, curly, no-await-in-loop -- persisted nulls and sequential financial reconciliation are deliberate */
import { createHash, randomUUID } from 'node:crypto';
import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { and, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import type { WireAccountClosure, WirePaymentAction } from '@taucad/billing';
import { activePurchaseStates } from '#billing-payment-contract.js';
import type { FinancialEnvironment } from '#billing-policy.js';
import type { DatabaseService } from '@taucad/api-database';
import {
  billingAccountClosure,
  billingOwnerBinding,
  billingProviderLeg,
  billingPurchase,
  billingReloadConsent,
  creditAccount,
  subscription,
} from '@taucad/api-database/schema';
import type { UserId } from '@taucad/types/user-id';
import {
  billingSubjectIdSchema,
  accountClosureIdSchema,
  paymentActionIdSchema,
  paymentRequestIdSchema,
} from '@taucad/billing/billing-ids';
import type {
  BillingSubjectId,
  AccountClosureId,
  PaymentActionId,
  PaymentRequestId,
} from '@taucad/billing/billing-ids';
import type { StripeObjectId, StripeSubscriptionId } from '@taucad/billing/stripe-ids';
import type { Recorded } from '@taucad/billing/recorded-billing-id';
import type { BillingSubscriptionId, CustomerBindingId, ProviderLegId } from '@taucad/billing/ledger-ids';
import { stripeSubscriptionIdSchema } from '@taucad/billing/stripe-ids';
import { recordedBillingId, optionalRecordedBillingId } from '@taucad/billing/recorded-billing-id';
import { billingSubscriptionIdSchema, customerBindingIdSchema, providerLegIdSchema } from '@taucad/billing/ledger-ids';

/**
 * A closure as this API answers it. The subject is the stored credit account, branded where it parses as the wire's
 * subject kind; a stored value that does not parse is answered as the text it is, as before it was parsed, because a
 * read never fails on a row an earlier build wrote (OQ-B6).
 */
export type AccountClosureAnswer = Omit<WireAccountClosure, 'subjectId' | 'closureId'> &
  Readonly<{
    closureId: Recorded<AccountClosureId>;
    subjectId: BillingSubjectId | (typeof billingAccountClosure.$inferSelect)['accountId'];
  }>;

type Database = DatabaseService['database'];
type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

export type ClosureCancellationResult =
  | { readonly status: 'canceled'; readonly providerObjectId: Recorded<StripeObjectId> }
  | { readonly status: 'not_created' }
  | { readonly status: 'pending' }
  | { readonly status: 'attention'; readonly code: string };

export type ClosureCancellationAdapter = {
  /** The pending payment as its owner sees it, for the closure refusal; absent where no customer reads it. */
  describeAction?(input: {
    readonly authUserId: UserId;
    readonly actionId: Recorded<PaymentActionId>;
  }): Promise<WirePaymentAction>;
  recoverAndCancel(input: {
    readonly closureId: Recorded<AccountClosureId>;
    readonly accountId: Recorded<BillingSubjectId>;
    readonly customerBindingId: Recorded<CustomerBindingId>;
    readonly subscriptionId: Recorded<BillingSubscriptionId>;
    readonly stripeSubscriptionId: Recorded<StripeSubscriptionId> | null;
    readonly originalCreationLegId: Recorded<ProviderLegId> | null;
    readonly closureGeneration: bigint;
    readonly closureLeaseUntil: Date;
  }): Promise<ClosureCancellationResult>;
};

/** Raised inside the closure transaction; `prepare` turns it into the wire refusal once the account lock is gone. */
class PendingPurchaseRefusal extends Error {
  public readonly purchaseId: string;

  public constructor(purchaseId: string) {
    super('payment_action_pending');
    this.name = 'PendingPurchaseRefusal';
    this.purchaseId = purchaseId;
  }
}

/** Persists the financial tombstone before auth deletion and reconciles its external obligations. */
@Injectable()
export class BillingAccountClosureService {
  readonly #logger = new Logger(BillingAccountClosureService.name);

  public constructor(
    private readonly databaseService: Pick<DatabaseService, 'database'>,
    private readonly cancellation: ClosureCancellationAdapter,
    private readonly environment: FinancialEnvironment,
  ) {}

  public async prepare(input: {
    readonly authUserId: UserId;
    readonly requestId: Recorded<PaymentRequestId>;
  }): Promise<AccountClosureAnswer> {
    const discovered = await this.findRetainedBinding(input.authUserId);
    if (discovered === undefined) throw new NotFoundException('billing_owner_not_found');
    const requestHash = digest({ accountId: discovered.accountId, requestId: input.requestId });
    try {
      return await this.databaseService.database.transaction(async (tx) => {
        // The unlocked discovery prevents a binding-first deadlock. The account is always the first lock.
        await tx.execute(sql`select id from billing.credit_account where id = ${discovered.accountId} for update`);
        await tx.execute(sql`select id from billing.billing_owner_binding where id = ${discovered.id} for update`);
        const lockedBinding = await tx.query.billingOwnerBinding.findFirst({
          where: and(
            eq(billingOwnerBinding.id, discovered.id),
            eq(billingOwnerBinding.accountId, discovered.accountId),
            eq(billingOwnerBinding.environment, this.environment),
            eq(billingOwnerBinding.authUserId, input.authUserId),
          ),
        });
        if (lockedBinding === undefined) throw new ConflictException('billing_owner_changed');
        const existing = await tx.query.billingAccountClosure.findFirst({
          where: and(
            eq(billingAccountClosure.accountId, discovered.accountId),
            eq(billingAccountClosure.bindingId, discovered.id),
          ),
        });
        if (existing !== undefined) {
          if (existing.requestId !== input.requestId || existing.requestHash !== requestHash)
            throw new ConflictException('account_closure_request_conflict');
          return projectAccountClosure(existing, input.authUserId);
        }
        // Money may still move or await its grant, so closure waits for the payments service's active purchases.
        const [pendingPurchase] = await tx
          .select({ id: billingPurchase.id })
          .from(billingPurchase)
          .where(
            and(
              eq(billingPurchase.accountId, discovered.accountId),
              inArray(billingPurchase.state, activePurchaseStates),
            ),
          )
          .limit(1);
        if (pendingPurchase !== undefined) throw new PendingPurchaseRefusal(pendingPurchase.id);
        const now = new Date();
        const closureId = randomUUID();
        await tx.update(billingOwnerBinding).set({ revokedAt: now }).where(eq(billingOwnerBinding.id, discovered.id));
        await tx.update(creditAccount).set({ status: 'closing' }).where(eq(creditAccount.id, discovered.accountId));
        await tx
          .update(billingReloadConsent)
          .set({ state: 'revoked', updatedAt: now })
          .where(
            and(
              eq(billingReloadConsent.accountId, discovered.accountId),
              inArray(billingReloadConsent.state, ['pending_setup', 'enabled', 'paused_terms', 'disabled_failures']),
            ),
          );
        await tx.insert(billingAccountClosure).values({
          id: closureId,
          accountId: discovered.accountId,
          bindingId: discovered.id,
          environment: this.environment,
          requestId: input.requestId,
          requestHash,
          state: 'closing',
          requestedAt: now,
          bindingRevokedAt: now,
          obligationsFrozenAt: now,
          updatedAt: now,
        });
        await this.freezeSubscriptionObligations(tx, closureId, discovered.accountId, now);
        const [ready] = await tx
          .update(billingAccountClosure)
          .set({ state: 'ready_for_auth_deletion', updatedAt: now })
          .where(
            and(eq(billingAccountClosure.id, closureId), eq(billingAccountClosure.accountId, discovered.accountId)),
          )
          .returning();
        if (ready === undefined) throw new Error('account_closure_insert_failed');
        return projectAccountClosure(ready, input.authUserId);
      });
    } catch (error) {
      if (!(error instanceof PendingPurchaseRefusal)) throw error;
      // Object form, like the payments service's `action_already_pending`: the HTTP filter forwards only `code`
      // and a valid `action` of a structured 409, and the wire action is what the customer sees and can act on.
      // Projected after the transaction: the owner-scoped read needs nothing the account lock protects. A projection
      // that fails must not turn the refusal into a 404 or a 500: the bare code still refuses, the failure is logged,
      // and the UI then shows its held-payment copy.
      let action: WirePaymentAction | undefined;
      try {
        action = await this.cancellation.describeAction?.({
          authUserId: input.authUserId,
          actionId: recordedBillingId(paymentActionIdSchema, error.purchaseId),
        });
      } catch (projectionError) {
        // Reached only by a purchase row the service can no longer read (a malformed offer snapshot) or a binding that
        // vanished meanwhile; a purchase settled or cancelled in the window still projects. Logged to keep the signal.
        this.#logger.warn(
          {
            event: 'billing.closure_projection_failed',
            purchaseId: error.purchaseId,
            // The `err` serializer reads `.name`, so a thrown non-Error must not turn this catch into the 500 it averts.
            err: projectionError instanceof Error ? projectionError : new Error(String(projectionError)),
          },
          'Closure refusal kept its code without the pending payment projection',
        );
      }
      throw new ConflictException({ code: 'payment_action_pending', ...(action === undefined ? {} : { action }) });
    }
  }

  /** Better Auth `user.deleteUser.beforeDelete(user, request?)` calls this and must await it. */
  public async prepareForAuthDeletion(input: {
    readonly authUserId: UserId;
    readonly request?: Request;
  }): Promise<void> {
    const binding = await this.findRetainedBinding(input.authUserId);
    if (binding === undefined) return;
    const existing = await this.databaseService.database.query.billingAccountClosure.findFirst({
      where: and(
        eq(billingAccountClosure.accountId, binding.accountId),
        eq(billingAccountClosure.bindingId, binding.id),
      ),
    });
    const closure =
      existing === undefined
        ? await this.prepare({
            authUserId: input.authUserId,
            requestId: recordedBillingId(paymentRequestIdSchema, `auth-delete:${input.authUserId}`),
          })
        : projectAccountClosure(existing, input.authUserId);
    if (closure.state !== 'ready_for_auth_deletion' && closure.state !== 'closed') {
      throw new ConflictException('account_closure_not_ready_for_auth_deletion');
    }
  }

  public async status(input: {
    readonly authUserId: UserId;
    readonly closureId: Recorded<AccountClosureId>;
  }): Promise<AccountClosureAnswer> {
    const binding = await this.findRetainedBinding(input.authUserId);
    if (binding === undefined) throw new NotFoundException('account_closure_not_found');
    const row = await this.databaseService.database.query.billingAccountClosure.findFirst({
      where: and(
        eq(billingAccountClosure.id, input.closureId),
        eq(billingAccountClosure.bindingId, binding.id),
        eq(billingAccountClosure.environment, this.environment),
      ),
    });
    if (row === undefined) throw new NotFoundException('account_closure_not_found');
    return projectAccountClosure(row, input.authUserId);
  }

  /** Returns the retained owner's current closure after its active billing binding has been revoked. */
  public async current(input: { readonly authUserId: UserId }): Promise<AccountClosureAnswer | undefined> {
    const binding = await this.findRetainedBinding(input.authUserId);
    if (binding === undefined) return undefined;
    const row = await this.databaseService.database.query.billingAccountClosure.findFirst({
      where: and(
        eq(billingAccountClosure.bindingId, binding.id),
        eq(billingAccountClosure.environment, this.environment),
      ),
    });
    return row === undefined ? undefined : projectAccountClosure(row, input.authUserId);
  }

  public async reconcile(input: {
    readonly closureId: Recorded<AccountClosureId>;
    readonly accountId: Recorded<BillingSubjectId>;
  }): Promise<'processed' | 'pending' | 'attention'> {
    const claim = await this.databaseService.database.transaction(async (tx) => {
      await tx.execute(sql`select id from billing.credit_account where id = ${input.accountId} for update`);
      await tx.execute(sql`select id from billing.billing_account_closure where id = ${input.closureId} for update`);
      const [claimed] = await tx
        .update(billingAccountClosure)
        .set({
          generation: sql`${billingAccountClosure.generation} + 1`,
          leaseUntil: sql`clock_timestamp() + interval '5 minutes'`,
          attemptCount: sql`${billingAccountClosure.attemptCount} + 1`,
          updatedAt: sql`clock_timestamp()`,
        })
        .where(
          and(
            eq(billingAccountClosure.id, input.closureId),
            eq(billingAccountClosure.accountId, input.accountId),
            eq(billingAccountClosure.environment, this.environment),
            or(isNull(billingAccountClosure.leaseUntil), lte(billingAccountClosure.leaseUntil, sql`clock_timestamp()`)),
            inArray(billingAccountClosure.state, [
              'closing',
              'cancellation_pending',
              'ready_for_auth_deletion',
              'attention',
              'closed',
            ]),
          ),
        )
        .returning({
          generation: billingAccountClosure.generation,
          state: billingAccountClosure.state,
          leaseUntil: billingAccountClosure.leaseUntil,
        });
      return claimed;
    });
    if (claim?.leaseUntil === undefined || claim.leaseUntil === null) return 'pending';
    const obligations = await this.databaseService.database
      .select({
        subscriptionId: subscription.id,
        stripeSubscriptionId: subscription.stripeSubscriptionId,
        customerBindingId: subscription.customerBindingId,
      })
      .from(subscription)
      .where(
        and(
          eq(subscription.accountId, input.accountId),
          inArray(subscription.slotState, ['pending', 'current', 'attention']),
        ),
      );
    let pending = false;
    for (const obligation of obligations) {
      const creation = await this.databaseService.database.query.billingProviderLeg.findFirst({
        where: and(
          eq(billingProviderLeg.subscriptionId, obligation.subscriptionId),
          eq(billingProviderLeg.kind, 'checkout_subscription'),
        ),
      });
      const result = await this.cancellation.recoverAndCancel({
        ...input,
        customerBindingId: recordedBillingId(customerBindingIdSchema, obligation.customerBindingId),
        subscriptionId: recordedBillingId(billingSubscriptionIdSchema, obligation.subscriptionId),
        stripeSubscriptionId:
          obligation.stripeSubscriptionId === null
            ? null
            : recordedBillingId(stripeSubscriptionIdSchema, obligation.stripeSubscriptionId),
        originalCreationLegId: optionalRecordedBillingId(providerLegIdSchema, creation?.id) ?? null,
        closureGeneration: claim.generation,
        closureLeaseUntil: claim.leaseUntil,
      });
      if (result.status === 'attention') {
        return (await this.setState(
          input,
          claim.generation,
          claim.state === 'closed' ? 'closed' : 'attention',
          result.code,
        ))
          ? 'attention'
          : 'pending';
      }
      if (result.status === 'pending') pending = true;
    }
    if (!pending) {
      const closure = await this.databaseService.database.query.billingAccountClosure.findFirst({
        where: and(eq(billingAccountClosure.id, input.closureId), eq(billingAccountClosure.accountId, input.accountId)),
      });
      if (closure?.authDeletedAt !== null && closure?.authDeletedAt !== undefined) {
        const closed = await this.databaseService.database.transaction(async (tx) => {
          await tx.execute(sql`select id from billing.credit_account where id = ${input.accountId} for update`);
          await tx.execute(
            sql`select id from billing.billing_account_closure where id = ${input.closureId} for update`,
          );
          const changed = await tx.execute<{ id: string }>(sql`
            update billing.billing_account_closure
            set state = 'closed', closed_at = coalesce(closed_at, clock_timestamp()), lease_until = null,
                updated_at = clock_timestamp()
            where id = ${input.closureId} and account_id = ${input.accountId}
              and generation = ${claim.generation}
              and lease_until > clock_timestamp()
            returning id`);
          if (changed.length === 0) return false;
          await tx.update(creditAccount).set({ status: 'closed' }).where(eq(creditAccount.id, input.accountId));
          return true;
        });
        return closed ? 'processed' : 'pending';
      }
    }
    const applied = await this.setState(
      input,
      claim.generation,
      claim.state === 'closed'
        ? 'closed'
        : pending && claim.state !== 'ready_for_auth_deletion'
          ? 'cancellation_pending'
          : 'ready_for_auth_deletion',
      null,
    );
    return applied && !pending ? 'processed' : 'pending';
  }

  /**
   * Scheduled driver for `reconcile`: cancels the Stripe subscriptions of closing accounts and closes
   * accounts whose auth user is gone. Without it a deleted customer would keep being invoiced.
   * Closures in `attention` wait for an operator; each row is retried at most once a minute.
   */
  public async reconcileDue(input: { readonly limit: number }): Promise<{
    readonly processed: number;
    readonly pending: number;
    readonly attention: number;
  }> {
    const due = await this.databaseService.database.execute<{ id: string; account_id: string }>(sql`
      select c.id, c.account_id from billing.billing_account_closure c
      where c.environment = ${this.environment}
        and c.state in ('closing', 'cancellation_pending', 'ready_for_auth_deletion')
        and (c.lease_until is null or c.lease_until <= clock_timestamp())
        and c.updated_at <= clock_timestamp() - interval '1 minute'
        and (c.auth_deleted_at is not null or exists (
          select 1 from public.subscription s
          where s.account_id = c.account_id and s.slot_state in ('pending', 'current', 'attention')))
      order by c.updated_at
      limit ${input.limit}`);
    const outcomes = { processed: 0, pending: 0, attention: 0 };
    for (const row of due) {
      // Closures serialize on their account locks.
      outcomes[
        await this.reconcile({
          closureId: recordedBillingId(accountClosureIdSchema, row.id),
          accountId: recordedBillingId(billingSubjectIdSchema, row.account_id),
        })
      ] += 1;
    }
    return outcomes;
  }

  private async findRetainedBinding(authUserId: UserId) {
    return this.databaseService.database.query.billingOwnerBinding.findFirst({
      where: and(eq(billingOwnerBinding.environment, this.environment), eq(billingOwnerBinding.authUserId, authUserId)),
    });
  }

  // eslint-disable-next-line max-params-no-constructor/max-params-no-constructor -- the transaction and frozen closure identity are separate financial fences
  private async freezeSubscriptionObligations(
    tx: Transaction,
    closureId: string,
    accountId: string,
    now: Date,
  ): Promise<void> {
    const subscriptions = await tx
      .select({ id: subscription.id, bindingId: subscription.customerBindingId })
      .from(subscription)
      .where(
        and(
          eq(subscription.accountId, accountId),
          inArray(subscription.slotState, ['pending', 'current', 'attention']),
        ),
      );
    for (const item of subscriptions) {
      const legId = randomUUID();
      const request = { version: 'subscription-cancel-v1', subscriptionId: item.id, closureId };
      await tx.insert(billingProviderLeg).values({
        id: legId,
        accountId,
        environment: this.environment,
        customerBindingId: item.bindingId,
        subscriptionId: item.id,
        closureId,
        kind: 'subscription_cancel',
        requestId: `${closureId}:${item.id}`,
        requestHash: digest(request),
        request,
        idempotencyKey: `closure:${closureId}:subscription:${item.id}`,
        nextAttemptAt: now,
      });
    }
  }

  // eslint-disable-next-line max-params-no-constructor/max-params-no-constructor -- state and attention form one guarded transition payload
  private async setState(
    input: { readonly closureId: Recorded<AccountClosureId>; readonly accountId: Recorded<BillingSubjectId> },
    generation: bigint,
    state: WireAccountClosure['state'],
    attentionCode: string | null,
  ): Promise<boolean> {
    const changed = await this.databaseService.database.execute<{ id: string }>(sql`
      update billing.billing_account_closure
      set state = ${state}, attention_code = ${attentionCode}, lease_until = null,
          updated_at = clock_timestamp()
      where id = ${input.closureId} and account_id = ${input.accountId}
        and generation = ${generation}
        and lease_until > clock_timestamp()
      returning id`);
    return changed.length === 1;
  }
}

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

const projectionLogger = new Logger('BillingAccountClosureProjection');

/**
 * The closure row as its owner reads it.
 *
 * @param row - The stored closure.
 * @param ownerId - The signed-in owner the closure was read for.
 * @returns The answer; a subject that does not parse is kept as the stored text, with a warning.
 * @internal
 */
export function projectAccountClosure(
  row: typeof billingAccountClosure.$inferSelect,
  ownerId: UserId,
): AccountClosureAnswer {
  // The closing credit account the API minted is the closure's subject, parsed as the wire's subject kind. A stored
  // value that does not parse is answered as it is, with a warning naming the closure only, and never fails the read.
  const subject = billingSubjectIdSchema.safeParse(row.accountId);
  if (!subject.success) {
    projectionLogger.warn(`Account closure ${row.id} holds a credit account that is not a billing subject id`);
  }
  return {
    version: 'account-closure-v1',
    closureId: recordedBillingId(accountClosureIdSchema, row.id),
    ownerId,
    subjectId: subject.success ? subject.data : row.accountId,
    environment: row.environment as FinancialEnvironment,
    state: row.state as WireAccountClosure['state'],
    attention:
      row.state === 'attention'
        ? {
            reason: row.attentionCode === 'provider_outcome_unknown' ? 'provider_outcome_unknown' : 'operator_review',
            action: row.attentionCode === 'provider_outcome_unknown' ? 'wait' : 'contact_support',
          }
        : null,
    updatedAt: row.updatedAt.toISOString(),
  };
}
