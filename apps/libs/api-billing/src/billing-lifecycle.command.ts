import { z } from 'zod';
import type { Stripe } from 'stripe';
import { financialEnvironmentSchema, financialIdentitySchema } from '@taucad/billing';
import type { DatabaseService } from '@taucad/api-database';
import type { StripeAccountId, StripePriceId, StripeProductId } from '@taucad/billing/stripe-ids';
import { stripeChargeIdSchema } from '@taucad/billing/stripe-ids';
import {
  billingPolicyIdSchema,
  billingSubscriptionIdSchema,
  cashScanIdSchema,
  stripeSourceClaimIdSchema,
} from '@taucad/billing/ledger-ids';
import {
  accountClosureIdSchema,
  billingSubjectIdSchema,
  financialCaseIdSchema,
  paymentRequestIdSchema,
} from '@taucad/billing/billing-ids';
import type { Recorded } from '@taucad/billing/recorded-billing-id';
import { BillingPolicyService } from '#billing-policy.service.js';
import { CreditLedgerService } from '#credit-ledger.service.js';
import { BillingPaymentsService } from '#billing-payments.service.js';
import { BillingCashService } from '#billing-cash.service.js';
import { BillingCashReconciliationService } from '#billing-cash-reconciliation.service.js';
import { financialCaseStates, listFinancialCases } from '#billing-case-list.js';
import {
  disposeStripeSource,
  listStripeSources,
  requeueStripeSource,
  stripeSourceStates,
} from '#billing-stripe-source-operations.js';
import {
  BillingSupplierReconciliationService,
  operatorSupplierInvoiceSchema,
} from '#billing-supplier-reconciliation.service.js';
import { BillingPurchaseReconciliationService } from '#billing-purchase-reconciliation.service.js';
import { BillingAccountClosureService } from '#billing-account-closure.service.js';
import { recoverAndCancelStripeClosure } from '#billing-account-closure-stripe.js';
import { BillingTaxService } from '#billing-tax.service.js';
import type { BillingCollection } from '#billing-collection.js';

const id = financialIdentitySchema;
const date = z.iso.datetime({ offset: true }).transform((value) => new Date(value));
const limit = z.number().int().min(1).max(100);
const environment = financialEnvironmentSchema;
const requestSchema = z.discriminatedUnion('operation', [
  z.object({ operation: z.literal('reload-work'), environment, limit }).strict(),
  z.object({ operation: z.literal('expire-reload'), environment, limit }).strict(),
  z.object({ operation: z.literal('recover-renewals'), environment, limit }).strict(),
  z
    .object({
      operation: z.literal('prepare-renewal'),
      environment,
      accountId: billingSubjectIdSchema,
      subscriptionId: billingSubscriptionIdSchema,
      policyId: billingPolicyIdSchema,
      effectivePeriodStart: date,
      disclosedAt: date,
      disclosureEvidence: z.record(z.string(), z.unknown()),
      requestId: paymentRequestIdSchema,
    })
    .strict(),
  z
    .object({
      operation: z.literal('requalify-charge'),
      environment,
      chargeId: id.pipe(stripeChargeIdSchema),
      maximumRefundPages: limit,
    })
    .strict(),
  z
    .object({
      operation: z.literal('resolve-case'),
      environment,
      caseId: financialCaseIdSchema,
      disposition: z.enum(['resolved', 'rescoped']),
      reviewActorId: id,
      reason: z.string().min(1).max(2000),
    })
    .strict(),
  // Read-only: absent from the write operations, so the read key alone lists cases.
  z
    .object({
      operation: z.literal('list-cases'),
      environment,
      state: z.array(z.enum(financialCaseStates)).min(1),
      attributed: z.union([z.literal('any'), z.boolean()]),
      limit,
    })
    .strict(),
  // Read-only, like `list-cases`.
  z
    .object({
      operation: z.literal('list-stripe-sources'),
      environment,
      state: z.array(z.enum(stripeSourceStates)).min(1),
      limit,
    })
    .strict(),
  // Local queue writes only, like `resolve-case`: neither reads nor writes Stripe.
  z
    .object({
      operation: z.enum(['requeue-stripe-source', 'dispose-stripe-source']),
      environment,
      id: stripeSourceClaimIdSchema,
      reviewActorId: id,
      reason: z.string().min(1).max(2000),
    })
    .strict(),
  z
    .object({
      operation: z.literal('create-cash-scan'),
      environment,
      currency: z.literal('usd'),
      windowStart: date,
      windowEnd: date,
      lookbackStart: date,
    })
    .strict(),
  z
    .object({
      operation: z.literal('run-cash-scan'),
      environment,
      scanId: cashScanIdSchema,
      maximumPagesPerStream: limit,
    })
    .strict(),
  z
    .object({
      operation: z.literal('recover-closure'),
      environment,
      accountId: billingSubjectIdSchema,
      closureId: accountClosureIdSchema,
    })
    .strict(),
  z.object({ operation: z.literal('monitor-tax'), environment, asOf: date }).strict(),
  z
    .object({ operation: z.literal('reconcile-supplier-invoice'), environment, invoice: operatorSupplierInvoiceSchema })
    .strict(),
  z
    .object({
      operation: z.literal('run-purchase-scan'),
      environment,
      scanId: cashScanIdSchema,
      maximumObligations: limit,
      maximumGrants: limit,
      maximumSubscriptions: limit,
    })
    .strict(),
]);

/**
 * Strict protected-job composition. Provider mutations need the write key together with either the
 * isolated local fixture or a collection the deployment is allowed to perform. Refunds are made in the
 * Stripe Dashboard; `requalify-charge` re-reads a charge so its refunds and disputes reach the ledger.
 */
export async function runBillingLifecycleCommand(input: {
  database: Pick<DatabaseService, 'database'>;
  sourceStripe: Stripe;
  protectedStripe?: Stripe;
  environment: z.infer<typeof environment>;
  stripeAccountId: Recorded<StripeAccountId>;
  livemode: boolean;
  fixture?: { monthlyPriceId: Recorded<StripePriceId>; topupProductId: Recorded<StripeProductId> };
  collection?: BillingCollection;
  request: unknown;
}): Promise<unknown> {
  const request = requestSchema.parse(input.request);
  if (request.environment !== input.environment) {
    throw new Error('Lifecycle request environment mismatch');
  }
  const writeOperation = ['reload-work', 'expire-reload', 'prepare-renewal', 'recover-renewals'];
  const fixture = input.environment === 'development' && !input.livemode ? input.fixture : undefined;
  const collection = fixture ? ({ kind: 'local_fixture', ...fixture } as const) : input.collection;
  if (writeOperation.includes(request.operation) && (!collection || !input.protectedStripe)) {
    throw new Error('Lifecycle provider mutations require a write key and an enabled collection');
  }
  const config = { environment: input.environment, stripeAccountId: input.stripeAccountId, livemode: input.livemode };
  const policy = new BillingPolicyService(input.database);
  const ledger = new CreditLedgerService(input.database, policy);
  const cash = new BillingCashService(input.database, input.sourceStripe, ledger, config);
  const payments = new BillingPaymentsService(
    input.database,
    input.protectedStripe ?? input.sourceStripe,
    input.sourceStripe,
    {
      ...config,
      uiOrigin: 'http://127.0.0.1',
      webhookSecret: '',
      collection: collection ?? null,
    },
    policy,
    ledger,
    cash,
  );
  const reconciliation = new BillingCashReconciliationService(input.database, input.sourceStripe, config);
  const supplier = new BillingSupplierReconciliationService(input.database, config);
  const purchases = new BillingPurchaseReconciliationService(input.database, input.sourceStripe, config);
  switch (request.operation) {
    case 'reload-work': {
      return payments.processReloadWork(request);
    }
    case 'expire-reload': {
      return payments.expireReloadRecoveries(request);
    }
    case 'prepare-renewal': {
      return payments.prepareRenewalOffer(request);
    }
    case 'recover-renewals': {
      return payments.recoverRenewalOffers(request);
    }
    case 'requalify-charge': {
      return cash.reconcileCharge(request);
    }
    case 'resolve-case': {
      return reconciliation.resolveCaseByOperator(request);
    }
    case 'list-cases': {
      return listFinancialCases(input.database, config, request);
    }
    case 'list-stripe-sources': {
      return listStripeSources(input.database, config, request);
    }
    case 'requeue-stripe-source': {
      return requeueStripeSource(input.database, config, request);
    }
    case 'dispose-stripe-source': {
      return disposeStripeSource(input.database, config, request);
    }
    case 'create-cash-scan': {
      return reconciliation.createScan(request);
    }
    case 'run-cash-scan': {
      return reconciliation.runScan(request);
    }
    case 'reconcile-supplier-invoice': {
      return supplier.reconcileInvoiceTotal(request.invoice);
    }
    case 'run-purchase-scan': {
      return purchases.runScan(request);
    }
    case 'monitor-tax': {
      return new BillingTaxService(input.database).evaluateRegistration({ ...request, ...config });
    }
    case 'recover-closure': {
      const closure = new BillingAccountClosureService(
        input.database,
        {
          recoverAndCancel: async (obligation) =>
            recoverAndCancelStripeClosure(
              {
                ...config,
                database: input.database.database,
                sourceStripe: input.sourceStripe,
                ...(collection && input.protectedStripe ? { protectedStripe: input.protectedStripe } : {}),
              },
              obligation,
            ),
        },
        input.environment,
      );
      return closure.reconcile(request);
    }
  }
}
