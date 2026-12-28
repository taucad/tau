/*
 * The id kinds of billing's private rows (TypeScript policy § 14; branded ids GI5): what the API mints, stores and
 * compares, and no wire names. Server-only. The kinds a wire names are in `billing-ids.ts`.
 *
 * They are opaque: most are a `randomUUID()`, a policy is `policy:`, its environment and its content hash, a Stripe
 * source claim is a hash of what it claims, and a budget and a promotion are named by the operator who funds them. All
 * keep the financial wires' identity format, as the tariff document and the operator's commands always checked them,
 * and the brand keeps one kind apart from another. A row's id is read with `recordedBillingId`
 * (`recorded-billing-id.ts`), which never refuses one.
 */
import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/** The financial wires' identity format (`financialIdentitySchema`), as in `billing-ids.ts`. */
const ledgerIdFormat = opaqueIdFormat({ noun: 'ledger id', maxLength: 128, alphabet: 'any' }).regex(
  /^[A-Za-z0-9._:-]+$/u,
  'A ledger id holds letters, digits and . _ : - only.',
);

/** One payment for credit: a top-up or an automatic reload (`billing.billing_purchase.id`). @public */
export type BillingPurchaseId = Id<'BillingPurchaseId'>;
/** Validates and brands a billing purchase id: 1 to 128 letters, digits and `. _ : -`. @public */
export const billingPurchaseIdSchema: IdSchema<BillingPurchaseId> = idSchema(ledgerIdFormat);

/** One paid month of a subscription (`billing.billing_period.id`). @public */
export type BillingPeriodId = Id<'BillingPeriodId'>;
/** Validates and brands a billing period id: 1 to 128 letters, digits and `. _ : -`. @public */
export const billingPeriodIdSchema: IdSchema<BillingPeriodId> = idSchema(ledgerIdFormat);

/**
 * One subscription as Tau keeps it (`subscription.id`). Stripe's own id for it is a `StripeSubscriptionId`.
 *
 * @public
 */
export type BillingSubscriptionId = Id<'BillingSubscriptionId'>;
/** Validates and brands a billing subscription id: 1 to 128 letters, digits and `. _ : -`. @public */
export const billingSubscriptionIdSchema: IdSchema<BillingSubscriptionId> = idSchema(ledgerIdFormat);

/** The new terms prepared for a subscription's next renewal (`billing.billing_subscription_offer.id`). @public */
export type SubscriptionOfferId = Id<'SubscriptionOfferId'>;
/** Validates and brands a subscription offer id: 1 to 128 letters, digits and `. _ : -`. @public */
export const subscriptionOfferIdSchema: IdSchema<SubscriptionOfferId> = idSchema(ledgerIdFormat);

/** The tie between a credit account and its Stripe customer (`billing.billing_stripe_customer.id`). @public */
export type CustomerBindingId = Id<'CustomerBindingId'>;
/** Validates and brands a customer binding id: 1 to 128 letters, digits and `. _ : -`. @public */
export const customerBindingIdSchema: IdSchema<CustomerBindingId> = idSchema(ledgerIdFormat);

/** The tie between a credit account and the user who owns it (`billing.billing_owner_binding.id`). @public */
export type OwnerBindingId = Id<'OwnerBindingId'>;
/** Validates and brands an owner binding id: 1 to 128 letters, digits and `. _ : -`. @public */
export const ownerBindingIdSchema: IdSchema<OwnerBindingId> = idSchema(ledgerIdFormat);

/** One request to Stripe that may be sent at most once (`billing.billing_provider_leg.id`). @public */
export type ProviderLegId = Id<'ProviderLegId'>;
/** Validates and brands a provider leg id: 1 to 128 letters, digits and `. _ : -`. @public */
export const providerLegIdSchema: IdSchema<ProviderLegId> = idSchema(ledgerIdFormat);

/**
 * One Stripe object Tau reconciles, and the claim that lets one pass at a time apply it
 * (`billing.billing_stripe_source.id`).
 *
 * @public
 */
export type StripeSourceClaimId = Id<'StripeSourceClaimId'>;
/** Validates and brands a stripe source claim id: 1 to 128 letters, digits and `. _ : -`. @public */
export const stripeSourceClaimIdSchema: IdSchema<StripeSourceClaimId> = idSchema(ledgerIdFormat);

/**
 * The record of what refunds and disputes took back from one payment (`billing.billing_reversal_case.id`). An
 * operator's case is a `FinancialCaseId`.
 *
 * @public
 */
export type ReversalCaseId = Id<'ReversalCaseId'>;
/** Validates and brands a reversal case id: 1 to 128 letters, digits and `. _ : -`. @public */
export const reversalCaseIdSchema: IdSchema<ReversalCaseId> = idSchema(ledgerIdFormat);

/** One comparison of Stripe's money movements with the ledger (`billing.billing_cash_scan.id`). @public */
export type CashScanId = Id<'CashScanId'>;
/** Validates and brands a cash scan id: 1 to 128 letters, digits and `. _ : -`. @public */
export const cashScanIdSchema: IdSchema<CashScanId> = idSchema(ledgerIdFormat);

/** One immutable tax observation (`billing.billing_tax_fact.id`). @public */
export type TaxFactId = Id<'TaxFactId'>;
/** Validates and brands a tax fact id: 1 to 128 letters, digits and `. _ : -`. @public */
export const taxFactIdSchema: IdSchema<TaxFactId> = idSchema(ledgerIdFormat);

/** One stored tariff document (`billing.billing_policy.id`). @public */
export type BillingPolicyId = Id<'BillingPolicyId'>;
/** Validates and brands a billing policy id: 1 to 128 letters, digits and `. _ : -`. @public */
export const billingPolicyIdSchema: IdSchema<BillingPolicyId> = idSchema(ledgerIdFormat);

/** A sum an operator sets aside to give credit from (`billing.billing_budget.id`). @public */
export type BillingBudgetId = Id<'BillingBudgetId'>;
/** Validates and brands a billing budget id: 1 to 128 letters, digits and `. _ : -`. @public */
export const billingBudgetIdSchema: IdSchema<BillingBudgetId> = idSchema(ledgerIdFormat);

/** A promotion that gives credit, by the name its tariff gives it. @public */
export type PromotionProgramId = Id<'PromotionProgramId'>;
/** Validates and brands a promotion program id: 1 to 128 letters, digits and `. _ : -`. @public */
export const promotionProgramIdSchema: IdSchema<PromotionProgramId> = idSchema(ledgerIdFormat);

/**
 * A supplier's own id for one model request, kept with the usage it reported so an unanswered request can be asked after.
 *
 * @public
 */
export type SupplierRequestId = Id<'SupplierRequestId'>;
/** Validates and brands a supplier's request id: any 1 to 256 characters. @public */
export const supplierRequestIdSchema: IdSchema<SupplierRequestId> = idSchema(
  opaqueIdFormat({ noun: "supplier's request id", maxLength: 256, alphabet: 'any' }),
);
