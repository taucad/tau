/*
 * The id kinds billing's wires name (TypeScript policy § 14; branded ids ID7, GI5). The API mints most of them for one
 * row of its private billing schema and reports it to the page, the page mints a payment request's, and an operator
 * names the entries of a tariff. The kinds are declared here, beside the wires, where the API, the page and the billing
 * UI all read them. A row no wire names has its kind in `ledger-ids.ts`; Stripe's ids are in `stripe-ids.ts`.
 *
 * Every one of them is opaque. The API mints its own with `randomUUID()`, an unfunded owner's subject is `unfunded:`
 * and a hex digest, a policy activation is `sync-` and a content hash or an operator's own label, and a tariff's
 * entries are named after their route, so no prefix names them. They share one format, the one the financial wires have
 * always checked them with (`financialIdentitySchema` in `financial-wire.ts`: 1 to 128 letters, digits and `. _ : -`),
 * so no id the ledger ever wrote and no receipt a page ever saved is refused for its shape. The brand, not the format,
 * keeps one kind apart from another.
 *
 * Money moves by rows. The API reads an id off a row, or off a Stripe object, with `recordedBillingId`
 * (`recorded-billing-id.ts`), which never refuses one.
 */
import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/** The financial wires' identity format (`financialIdentitySchema`), which every kind of this module keeps. */
const billingIdFormat = opaqueIdFormat({ noun: 'billing id', maxLength: 128, alphabet: 'any' }).regex(
  /^[A-Za-z0-9._:-]+$/u,
  'A billing id holds letters, digits and . _ : - only.',
);

/**
 * The credit account money is held for (`billing.credit_account.id`), which billing's own code calls an `accountId`, or
 * the `unfunded:` subject of an owner who has none yet. A balance, receipt or usage snapshot is reported for it. It is
 * not a user, a Stripe account or a storage account.
 *
 * @public
 */
export type BillingSubjectId = Id<'BillingSubjectId'>;
/** Validates and brands a billing subject id: 1 to 128 letters, digits and `. _ : -`. @public */
export const billingSubjectIdSchema: IdSchema<BillingSubjectId> = idSchema(billingIdFormat);

/**
 * One credit ledger transaction (`billing.credit_transaction.id`): a resolution, a grant, a reversal or a correction. A
 * receipt names its base transaction and each correction's, and a fulfilled payment names it as its receipt.
 *
 * @public
 */
export type CreditTransactionId = Id<'CreditTransactionId'>;
/** Validates and brands a credit transaction id: 1 to 128 letters, digits and `. _ : -`. @public */
export const creditTransactionIdSchema: IdSchema<CreditTransactionId> = idSchema(billingIdFormat);

/**
 * One request a person makes that moves or stops money: a top-up, a subscription, a card setup, a portal visit, an
 * account closure or an invoice request. The page mints it once per gesture and sends it again with every retry, so the
 * API does the work at most once. It is not the id of the HTTP request that carries it.
 *
 * @public
 */
export type PaymentRequestId = Id<'PaymentRequestId'>;
/** Validates and brands a payment request id: 1 to 128 letters, digits and `. _ : -`. @public */
export const paymentRequestIdSchema: IdSchema<PaymentRequestId> = idSchema(billingIdFormat);

/**
 * A payment the page follows to its end: what the API answers a payment request with. It names the purchase,
 * subscription, card setup or portal visit the request made, by that row's own id.
 *
 * @public
 */
export type PaymentActionId = Id<'PaymentActionId'>;
/** Validates and brands a payment action id: 1 to 128 letters, digits and `. _ : -`. @public */
export const paymentActionIdSchema: IdSchema<PaymentActionId> = idSchema(billingIdFormat);

/**
 * One person's consent to automatic reload, with the limits they accepted (`billing.billing_reload_consent.id`).
 *
 * @public
 */
export type ReloadConsentId = Id<'ReloadConsentId'>;
/** Validates and brands a reload consent id: 1 to 128 letters, digits and `. _ : -`. @public */
export const reloadConsentIdSchema: IdSchema<ReloadConsentId> = idSchema(billingIdFormat);

/** One closing of a credit account (`billing.billing_account_closure.id`). @public */
export type AccountClosureId = Id<'AccountClosureId'>;
/** Validates and brands an account closure id: 1 to 128 letters, digits and `. _ : -`. @public */
export const accountClosureIdSchema: IdSchema<AccountClosureId> = idSchema(billingIdFormat);

/**
 * One financial exception an operator works to its end (`billing.billing_financial_case.id`). A cash reversal is not
 * one: see `ReversalCaseId`.
 *
 * @public
 */
export type FinancialCaseId = Id<'FinancialCaseId'>;
/** Validates and brands a financial case id: 1 to 128 letters, digits and `. _ : -`. @public */
export const financialCaseIdSchema: IdSchema<FinancialCaseId> = idSchema(billingIdFormat);

/** One publication of a tariff (`billing.billing_policy_activation.id`), which every charge is pinned to. @public */
export type PolicyActivationId = Id<'PolicyActivationId'>;
/** Validates and brands a policy activation id: 1 to 128 letters, digits and `. _ : -`. @public */
export const policyActivationIdSchema: IdSchema<PolicyActivationId> = idSchema(billingIdFormat);

/**
 * An offer a tariff sells, by the name the tariff gives it. A payment freezes it with its terms. It is not the row that
 * prepares a renewal's new terms: see `SubscriptionOfferId`.
 *
 * @public
 */
export type BillingOfferId = Id<'BillingOfferId'>;
/** Validates and brands a billing offer id: 1 to 128 letters, digits and `. _ : -`. @public */
export const billingOfferIdSchema: IdSchema<BillingOfferId> = idSchema(billingIdFormat);

/** A rate a tariff charges, by the name the tariff gives it. A receipt repeats it. @public */
export type BillingRateId = Id<'BillingRateId'>;
/** Validates and brands a billing rate id: 1 to 128 letters, digits and `. _ : -`. @public */
export const billingRateIdSchema: IdSchema<BillingRateId> = idSchema(billingIdFormat);

/**
 * What a route's usage is counted in, by the name the catalog gives it (`model-meter-v1:` and its route). A build
 * refuses a route whose contract it does not know.
 *
 * @public
 */
export type MeterContractId = Id<'MeterContractId'>;
/** Validates and brands a meter contract id: 1 to 128 letters, digits and `. _ : -`. @public */
export const meterContractIdSchema: IdSchema<MeterContractId> = idSchema(billingIdFormat);

/**
 * A supplier's own name for a model, as billing prices usage by it, records it on an operation and reports it back.
 *
 * It is not the model route the catalog lists (`ModelRouteId`), from which meter, rate, SKU and route names derive:
 * `openai-gpt-6.1-terra` runs `gpt-6.1-terra`. Suppliers namespace some ids (Together's `moonshotai/Kimi-K3.1-Pro`), so
 * this admits `/`-separated non-empty segments of the billing alphabet, a strict superset that keeps every id recorded
 * before it valid.
 *
 * @public
 */
export type SupplierModelId = Id<'SupplierModelId'>;
/** Validates and brands a supplier's model id: 1 to 128 characters in `/`-separated segments. @public */
export const supplierModelIdSchema: IdSchema<SupplierModelId> = idSchema(
  opaqueIdFormat({ noun: "supplier's model id", maxLength: 128, alphabet: 'any' }).regex(
    /^[A-Za-z0-9._:-]+(?:\/[A-Za-z0-9._:-]+)*$/u,
    "A supplier's model id holds letters, digits and . _ : - in /-separated segments.",
  ),
);

/**
 * The payment action a consent's card setup is followed as. The consent has no action of its own: the page confirms and
 * recovers the setup by the consent's id.
 *
 * @param consent - The consent being set up.
 * @returns The action that names it.
 * @public
 */
export const setupActionIdOf = (consent: ReloadConsentId): PaymentActionId => paymentActionIdSchema.parse(consent);
