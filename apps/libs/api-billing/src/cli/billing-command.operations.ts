import type postgres from 'postgres';
import { cashBlockingFinancialCaseKinds } from '#billing-cash-reconciliation.service.js';
import type { BillingCashReconciliationService } from '#billing-cash-reconciliation.service.js';
import type { BillingPurchaseReconciliationService } from '#billing-purchase-reconciliation.service.js';
import { reconciledStripeSourceTypes } from '#billing-stripe.js';
import type { BillingPaymentsService } from '#billing-payments.service.js';
import type { FinancialEnvironment } from '#billing-policy.js';
import type { MetricsService } from '@taucad/api-observability/metrics';
import { entitlementLifecycleKinds } from '@taucad/billing';
import { recordedBillingId } from '@taucad/billing/recorded-billing-id';
import { cashScanIdSchema } from '@taucad/billing/ledger-ids';
import { lifecycleOf } from '#entitlement-lifecycle.js';
import type { LifecycleRow } from '#entitlement-lifecycle.js';

/** Unpriced terminal operations of one provider, SKU and reason. */
type UnpricedOperations = {
  // oxlint-disable-next-line typescript/no-restricted-types -- SQL NULL: an operation admitted with no provider
  readonly provider: string | null;
  readonly sku: string;
  readonly reason: string;
  readonly operations: number;
};

/** Open or attention financial cases of one kind and attribution. */
type OpenCases = {
  readonly kind: string;
  /** Whether the cases name an account; an unattributed case is operator work that pages at once. */
  readonly attributed: boolean;
  readonly open: number;
  /** Seconds since the oldest of these cases was first seen. */
  readonly oldestAgeSeconds: number;
};

/** Stripe webhook sources stopped in attention, of one source type and stored outcome. */
type StripeSourceAttention = {
  readonly sourceType: string;
  /** `waiting` or `error` once past the wait bound, or `attention` when reconciliation stopped at once. */
  readonly outcome: string;
  readonly sources: number;
  /** Seconds since the oldest undelivered event behind these sources arrived; 0 when none is undelivered. */
  readonly oldestAgeSeconds: number;
};

/**
 * A subscription row the lifecycle gauges fold. `account` numbers the rows' accounts densely, so rows sharing one share
 * an account; the account id itself never leaves the database.
 */
type AccountSubscription = LifecycleRow & { readonly account: number };

/** An `AccountSubscription` as the gauge query returns it, each instant in epoch milliseconds where it has one. */
type StoredSubscription = Omit<AccountSubscription, 'paidThrough' | 'graceEndsAt'> & {
  readonly [K in 'paidThrough' | 'graceEndsAt']: Exclude<AccountSubscription[K], Date> | number;
};

/** The hourly gauges' reads, separated from the recording so the pass can be tested without a database. */
export type OperationsGaugeSource = {
  /** Open or attention financial cases of this environment, per kind and attribution. */
  readonly openCases: () => Promise<readonly OpenCases[]>;
  /** Terminal operations of this environment whose receipt carries no supplier cost, per provider, SKU and reason. */
  readonly unpricedOperations: () => Promise<readonly UnpricedOperations[]>;
  /** Stripe webhook sources of this environment in attention, per source type and outcome. */
  readonly stripeSourceAttention: () => Promise<readonly StripeSourceAttention[]>;
  /** Subscriptions of this environment that can still decide a lifecycle: every running slot, and ended ones recently. */
  readonly accountSubscriptions: () => Promise<readonly AccountSubscription[]>;
};

export type OperationsGaugeMetrics = Pick<
  MetricsService,
  | 'billingOpenFinancialCases'
  | 'billingOpenFinancialCaseAge'
  | 'billingSupplierUnpricedOperations'
  | 'billingStripeSourceAttention'
  | 'billingStripeSourceAttentionAge'
  | 'billingEntitlementLifecycle'
  | 'billingEntitlementLifecycleAge'
>;

/**
 * Every case kind the hourly pass reports, so each gets a zero for both attribution values and a rule
 * on it reads Normal rather than NoData: the cash, purchase and journal kinds, tax registration review
 * (`billing-tax.service.ts`) and the supplier invoice check (`billing-supplier-reconciliation.service.ts`).
 */
const reportedFinancialCaseKinds: readonly string[] = [
  ...cashBlockingFinancialCaseKinds,
  'tax_registration_review',
  'supplier_invoice_total_mismatch',
];

const attributionValues = [true, false] as const;

/** The outcomes a source in attention carries, each reported with a zero so a rule on them reads Normal, not NoData. */
const attentionOutcomes = ['waiting', 'attention', 'error'] as const;

/**
 * Reads the gauges from the durable tables, so operations settled by recovery count the same as live ones.
 *
 * Operations terminalized before the receipt carried a supplier cost have neither a cost nor a
 * reason; they predate the meter and are not reported as unpriced.
 */
export const createOperationsGaugeSource = (
  sql: postgres.Sql,
  environment: FinancialEnvironment,
): OperationsGaugeSource => ({
  // `first_seen_at`, not `first_effective_at`: the effective time is the scan window start, a day old on a first pass.
  openCases: async () => sql<OpenCases[]>`
    SELECT kind, account_id IS NOT NULL AS attributed, count(*)::int AS open,
      extract(epoch FROM clock_timestamp() - min(first_seen_at))::int AS "oldestAgeSeconds"
    FROM billing.billing_financial_case
    WHERE environment = ${environment} AND state IN ('open', 'attention')
    GROUP BY kind, attributed`,
  unpricedOperations: async () => sql<UnpricedOperations[]>`
    SELECT provider_id AS provider, sku, supplier_cost_unpriced_reason AS reason, count(*)::int AS operations
    FROM billing.credit_operation
    WHERE environment = ${environment} AND customer_state <> 'pending'
      AND supplier_cost_pico_usd IS NULL AND supplier_cost_unpriced_reason IS NOT NULL
    GROUP BY provider_id, sku, supplier_cost_unpriced_reason`,
  // `cash_charge` rows are the cash service's own claims, which this queue never parks.
  stripeSourceAttention: async () => sql<StripeSourceAttention[]>`
    SELECT s.source_type AS "sourceType", s.outcome, count(*)::int AS sources,
      coalesce(extract(epoch FROM clock_timestamp() - min(e.received_at))::int, 0) AS "oldestAgeSeconds"
    FROM billing.billing_stripe_source s
    LEFT JOIN billing.stripe_event_inbox e ON e.environment = s.environment
      AND e.stripe_account_id = s.stripe_account_id AND e.livemode = s.livemode
      AND e.source_type = s.source_type AND e.source_id = s.source_id AND e.state <> 'done'
    WHERE s.environment = ${environment} AND s.state = 'attention' AND s.source_type <> 'cash_charge'
    GROUP BY s.source_type, s.outcome`,
  // An ended slot decides nothing once its paid time, grace and 30-day lapsed note are all over; 31 days bounds that.
  // Instants travel as epoch milliseconds: Drizzle, sharing this client, replaces its timestamp parsers with strings.
  accountSubscriptions: async () => {
    const rows = await sql<StoredSubscription[]>`
      SELECT id, dense_rank() OVER (ORDER BY account_id)::int AS account, plan, slot_state AS "slotState",
        (extract(epoch FROM paid_through) * 1000)::float8 AS "paidThrough",
        cancel_at_period_end AS "cancelAtPeriodEnd", failed_renewal_invoice_id AS "failedRenewalInvoiceId",
        (extract(epoch FROM grace_ends_at) * 1000)::float8 AS "graceEndsAt"
      FROM public.subscription
      WHERE environment = ${environment} AND (slot_state <> 'ended'
        OR greatest(paid_through, grace_ends_at) > clock_timestamp() - interval '31 days')`;
    return rows.map(({ paidThrough, graceEndsAt, ...row }) => ({
      ...row,
      paidThrough: paidThrough === null ? null : new Date(paidThrough),
      graceEndsAt: graceEndsAt === null ? null : new Date(graceEndsAt),
    }));
  },
});

/**
 * Counts accounts by entitlement lifecycle kind, and how long the oldest has waited in `rollover` (since its period
 * ended) and in `unsettled` (since its renewal window ran out). A renewal Stripe has not settled within hours, or an
 * end it never confirmed, is otherwise silent: the customer keeps Pro, or quietly loses it. Every kind is reported.
 */
const recordEntitlementLifecycles = async (input: {
  readonly source: OperationsGaugeSource;
  readonly metrics: OperationsGaugeMetrics;
  readonly now: number;
}): Promise<void> => {
  const byAccount = new Map<number, AccountSubscription[]>();
  for (const row of await input.source.accountSubscriptions()) {
    byAccount.set(row.account, [...(byAccount.get(row.account) ?? []), row]);
  }
  const counts = new Map<string, number>(entitlementLifecycleKinds.map((kind) => [kind, 0]));
  let rolloverSince: number | undefined;
  let unsettledSince: number | undefined;
  for (const rows of byAccount.values()) {
    const { lifecycle } = lifecycleOf(rows, input.now);
    counts.set(lifecycle.kind, (counts.get(lifecycle.kind) ?? 0) + 1);
    if (lifecycle.kind === 'rollover') {
      rolloverSince = Math.min(rolloverSince ?? Infinity, lifecycle.periodEndedAt.getTime());
    } else if (lifecycle.kind === 'unsettled') {
      unsettledSince = Math.min(unsettledSince ?? Infinity, lifecycle.since.getTime());
    }
  }
  for (const kind of entitlementLifecycleKinds) {
    input.metrics.billingEntitlementLifecycle.record(counts.get(kind) ?? 0, {
      kind,
    });
  }
  const ageSeconds = (since: number | undefined): number =>
    since === undefined ? 0 : Math.max(0, Math.floor((input.now - since) / 1000));
  input.metrics.billingEntitlementLifecycleAge.record(ageSeconds(rolloverSince), { kind: 'rollover' });
  input.metrics.billingEntitlementLifecycleAge.record(ageSeconds(unsettledSince), { kind: 'unsettled' });
};

/**
 * A Stripe webhook source in attention stopped without settling: its retries ran past the 72 h bound, or its
 * reconciliation found something only a person can decide. No customer is refused anything, so the rule on it
 * warns. Every claimed source type and parked outcome gets a zero, and each pass with a parked source also writes
 * a `billing.alert` line, as the case gauges do.
 */
const recordStripeSourceAttention = async (input: {
  readonly source: OperationsGaugeSource;
  readonly metrics: OperationsGaugeMetrics;
  readonly environment: FinancialEnvironment;
}): Promise<void> => {
  const parked = await input.source.stripeSourceAttention();
  const sourceTypes = new Set([...reconciledStripeSourceTypes, ...parked.map((row) => row.sourceType)]);
  const outcomes = new Set<string>([...attentionOutcomes, ...parked.map((row) => row.outcome)]);
  for (const sourceType of sourceTypes) {
    for (const outcome of outcomes) {
      const row = parked.find((candidate) => candidate.sourceType === sourceType && candidate.outcome === outcome);
      // eslint-disable-next-line @typescript-eslint/naming-convention -- Prometheus label name
      const attributes = { source_type: sourceType, outcome };
      input.metrics.billingStripeSourceAttention.record(row?.sources ?? 0, attributes);
      input.metrics.billingStripeSourceAttentionAge.record(row?.oldestAgeSeconds ?? 0, attributes);
    }
  }
  const sources = parked.reduce((total, row) => total + row.sources, 0);
  if (sources > 0) {
    console.error(
      JSON.stringify({
        event: 'billing.alert',
        environment: input.environment,
        kind: 'stripe_source_attention',
        sources,
      }),
    );
  }
};

/**
 * Records the open-case count and oldest-case age gauges per kind and attribution, the
 * unpriced-operation gauge per provider, SKU and reason, and the Stripe source attention gauges per
 * source type and outcome.
 *
 * A case that names no account is operator work nobody else will see, so its attribution is a label
 * the paging rule selects on, and each pass also writes it to stderr as a `billing.alert`. The age
 * gauge lets a rule ask "open for a day" without a `for:` that a restart resets. A paid obligation
 * with no grant (for example a lost success webhook) holds the customer's money without credit. The
 * unpriced gauge is the durable cross-check of the supplier meter: a cut stream or an unpriced
 * dimension leaves a receipt with no supplier cost, and the monthly invoice check cannot see what it
 * does not count.
 */
export const recordOpenCases = async (input: {
  readonly source: OperationsGaugeSource;
  readonly metrics: OperationsGaugeMetrics;
  readonly environment: FinancialEnvironment;
  /** The pass's instant in milliseconds; the real clock by default. */
  readonly now?: number;
}): Promise<void> => {
  const openCases = await input.source.openCases();
  let unattributed = 0;
  let unfulfilled = 0;
  for (const row of openCases) {
    unattributed += row.attributed ? 0 : row.open;
    unfulfilled += row.kind === 'unfulfilled_purchase_obligation' ? row.open : 0;
  }
  for (const kind of new Set([...reportedFinancialCaseKinds, ...openCases.map((row) => row.kind)])) {
    for (const attributed of attributionValues) {
      const row = openCases.find((candidate) => candidate.kind === kind && candidate.attributed === attributed);
      const attributes = { kind, attributed: String(attributed) };
      input.metrics.billingOpenFinancialCases.record(row?.open ?? 0, attributes);
      input.metrics.billingOpenFinancialCaseAge.record(row?.oldestAgeSeconds ?? 0, attributes);
    }
  }
  if (unattributed > 0) {
    console.error(
      JSON.stringify({
        event: 'billing.alert',
        environment: input.environment,
        kind: 'unattributed_financial_case',
        open: unattributed,
      }),
    );
  }
  if (unfulfilled > 0) {
    console.error(
      JSON.stringify({
        event: 'billing.alert',
        environment: input.environment,
        kind: 'unfulfilled_purchase_obligation',
        open: unfulfilled,
      }),
    );
  }
  for (const row of await input.source.unpricedOperations()) {
    input.metrics.billingSupplierUnpricedOperations.record(row.operations, {
      'deployment.environment': input.environment,
      'gen_ai.provider.name': row.provider ?? 'unattributed',
      'tau.billing.sku': row.sku,
      'tau.billing.unpriced.reason': row.reason,
    });
  }
  await recordStripeSourceAttention(input);
  await recordEntitlementLifecycles({ ...input, now: input.now ?? Date.now() });
};

/**
 * The worker turns recovery notices into email only when it knows where the app lives and how to send.
 * Without either, no transport is built and the notices stay pending, untouched: `EmailService` without
 * `RESEND_API_KEY` renders and returns, which would mark a notice delivered that nobody received.
 */
export const recoveryNoticeEmailOrigin = (env: Readonly<Record<string, string | undefined>>): string | undefined => {
  const frontendURL = env['TAU_FRONTEND_URL']?.trim() ?? '';
  const resendApiKey = env['RESEND_API_KEY']?.trim() ?? '';
  return frontendURL !== '' && resendApiKey !== '' ? frontendURL : undefined;
};

/**
 * Drains the recovery-notice outbox once. A notice that used its last attempt is a `billing.alert`:
 * its customer was never told, and only an operator can re-queue it. So is a notice parked because the
 * owner's address is undeliverable (email bounce blueprint R10): the alert names each account, so the
 * operator can reach the customer another way. The grace period runs as normal (ruling E1).
 */
export const deliverRecoveryNotices = async (input: {
  readonly payments: Pick<BillingPaymentsService, 'deliverRecoveryNotices'>;
  readonly environment: FinancialEnvironment;
  readonly limit: number;
}): Promise<Awaited<ReturnType<BillingPaymentsService['deliverRecoveryNotices']>>> => {
  const report = await input.payments.deliverRecoveryNotices({ environment: input.environment, limit: input.limit });
  if (report.abandoned.length > 0) {
    console.error(
      JSON.stringify({
        event: 'billing.alert',
        environment: input.environment,
        kind: 'recovery_notice_abandoned',
        notices: report.abandoned,
      }),
    );
  }
  if (report.undeliverable.length > 0) {
    console.error(
      JSON.stringify({
        event: 'billing.alert',
        environment: input.environment,
        kind: 'recovery_notice_undeliverable',
        notices: report.undeliverable.map(({ notice }) => notice),
        accounts: [...new Set(report.undeliverable.map(({ accountId }) => accountId))],
      }),
    );
  }
  return report;
};

/** Everything the hourly reconciliation needs from the operations worker. */
export type HourlyOperationsJobs = {
  /** The worker's job runner: logs one JSON line per job and owns its failure. */
  readonly runJob: (event: string, run: () => Promise<unknown>) => Promise<void>;
  readonly cashScans: Pick<BillingCashReconciliationService, 'createScan' | 'isComplete' | 'runScan'>;
  readonly purchaseScans: Pick<BillingPurchaseReconciliationService, 'runScan'>;
  readonly recordOpenCases: () => Promise<void>;
  readonly environment: FinancialEnvironment;
  /** Milliseconds since the epoch. */
  readonly now: number;
};

const dayMilliseconds = 24 * 60 * 60_000;

/**
 * The operations worker's hourly jobs: independent source reconciliation over the previous
 * complete UTC day, then the case and supplier-meter gauges.
 */
export const runHourlyOperationsJobs = async (jobs: HourlyOperationsJobs): Promise<void> => {
  await jobs.runJob('billing.source_reconciliation', async () => {
    const windowEnd = new Date(Math.floor(jobs.now / dayMilliseconds) * dayMilliseconds);
    const windowStart = new Date(windowEnd.getTime() - dayMilliseconds);
    // The scan row is idempotent per window, so an hourly retry resumes the same durable cursors.
    const scanId = await jobs.cashScans.createScan({
      environment: jobs.environment,
      currency: 'usd',
      windowStart,
      windowEnd,
      lookbackStart: new Date(windowStart.getTime() - dayMilliseconds),
    });
    // The purchase comparison is stateless per pass, so it runs even when the cash scan is done or busy.
    let cash: string;
    try {
      if (await jobs.cashScans.isComplete(recordedBillingId(cashScanIdSchema, scanId))) {
        cash = 'complete';
      } else {
        const scanned = await jobs.cashScans.runScan({
          scanId: recordedBillingId(cashScanIdSchema, scanId),
          maximumPagesPerStream: 20,
        });
        cash = scanned.status;
      }
    } catch (error) {
      cash = error instanceof Error ? `failed:${error.message}` : 'failed';
    }
    let purchase: Awaited<ReturnType<HourlyOperationsJobs['purchaseScans']['runScan']>>;
    try {
      purchase = await jobs.purchaseScans.runScan({
        scanId: recordedBillingId(cashScanIdSchema, scanId),
        maximumObligations: 100,
        maximumGrants: 100,
        maximumSubscriptions: 100,
      });
    } catch (error) {
      // The gauges report the case table, so they are recorded even when a Stripe scan fails: that is
      // when the alert matters most. Their own failure must not replace the scan's error, which is the
      // diagnosis the operator needs.
      await jobs.recordOpenCases().catch((gaugeError: unknown) => {
        console.error(
          JSON.stringify({
            event: 'billing.case_gauge_failed',
            environment: jobs.environment,
            error: String(gaugeError),
          }),
        );
      });
      throw error;
    }
    await jobs.recordOpenCases();
    if (cash !== 'complete' && cash !== 'incomplete') {
      throw new Error(`cash scan ${cash}; purchases ${purchase.status}`);
    }
    return { scanId, cash, purchases: purchase.status };
  });
};
