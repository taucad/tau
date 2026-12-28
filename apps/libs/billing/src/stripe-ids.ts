/*
 * Stripe's id kinds (TypeScript policy § 14; branded ids ID7 and GI5, census disposition B3). Stripe mints these ids and
 * Tau stores them in its private billing schema and compares them across webhooks, source fetches and its own rows.
 *
 * Each is opaque: Stripe documents its ids as strings of at most 255 characters and promises nothing about their
 * shape, so the one format they share bounds only the length (255, the most Stripe documents) and accepts any character.
 * Stripe's prefixes (`acct_`, `cus_`, `evt_` and the rest) are never assumed and never constrain Tau's own prefix table
 * (ruling OQ-B5): the brand, not the prefix, keeps a Stripe account apart from a Tau account. The page never names one,
 * except to ask for an invoice it was shown.
 *
 * A field of the SDK's own types stays what the SDK says it is. An id gets its kind where billing's own code takes it
 * from there, with `recordedBillingId` (`recorded-billing-id.ts`), so no Stripe object is refused for an id.
 */
import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

const stripeIdFormat = opaqueIdFormat({ noun: 'Stripe id', maxLength: 255, alphabet: 'any' });

/** A Stripe webhook event, the key of Tau's event inbox. @public */
export type StripeEventId = Id<'StripeEventId'>;
/** Validates and brands a Stripe event id: any 1 to 255 characters. @public */
export const stripeEventIdSchema: IdSchema<StripeEventId> = idSchema(
  opaqueIdFormat({ noun: 'Stripe event id', maxLength: 255, alphabet: 'any' }),
);

/**
 * The Stripe account Tau is paid through. It is not a credit account, whose id billing's code calls an `accountId`.
 *
 * @public
 */
export type StripeAccountId = Id<'StripeAccountId'>;
/** Validates and brands a Stripe account id: any 1 to 255 characters. @public */
export const stripeAccountIdSchema: IdSchema<StripeAccountId> = idSchema(stripeIdFormat);

/**
 * An object of any Stripe type, named beside its type: what a webhook event is about, or what a request to Stripe made.
 *
 * @public
 */
export type StripeObjectId = Id<'StripeObjectId'>;
/** Validates and brands a Stripe object id: any 1 to 255 characters. @public */
export const stripeObjectIdSchema: IdSchema<StripeObjectId> = idSchema(stripeIdFormat);

/** A Stripe customer: one credit account's payer. @public */
export type StripeCustomerId = Id<'StripeCustomerId'>;
/** Validates and brands a Stripe customer id: any 1 to 255 characters. @public */
export const stripeCustomerIdSchema: IdSchema<StripeCustomerId> = idSchema(stripeIdFormat);

/** A Stripe product, what a top-up buys. @public */
export type StripeProductId = Id<'StripeProductId'>;
/** Validates and brands a Stripe product id: any 1 to 255 characters. @public */
export const stripeProductIdSchema: IdSchema<StripeProductId> = idSchema(stripeIdFormat);

/** A Stripe price, the monthly charge of a plan. @public */
export type StripePriceId = Id<'StripePriceId'>;
/** Validates and brands a Stripe price id: any 1 to 255 characters. @public */
export const stripePriceIdSchema: IdSchema<StripePriceId> = idSchema(stripeIdFormat);

/** A Stripe subscription. @public */
export type StripeSubscriptionId = Id<'StripeSubscriptionId'>;
/** Validates and brands a Stripe subscription id: any 1 to 255 characters. @public */
export const stripeSubscriptionIdSchema: IdSchema<StripeSubscriptionId> = idSchema(stripeIdFormat);

/** One item of a Stripe subscription. @public */
export type StripeSubscriptionItemId = Id<'StripeSubscriptionItemId'>;
/** Validates and brands a Stripe subscription item id: any 1 to 255 characters. @public */
export const stripeSubscriptionItemIdSchema: IdSchema<StripeSubscriptionItemId> = idSchema(stripeIdFormat);

/** The schedule that moves a Stripe subscription to new terms. @public */
export type StripeSubscriptionScheduleId = Id<'StripeSubscriptionScheduleId'>;
/** Validates and brands a Stripe subscription schedule id: any 1 to 255 characters. @public */
export const stripeSubscriptionScheduleIdSchema: IdSchema<StripeSubscriptionScheduleId> = idSchema(stripeIdFormat);

/** A Stripe invoice. @public */
export type StripeInvoiceId = Id<'StripeInvoiceId'>;
/** Validates and brands a Stripe invoice id: any 1 to 255 characters. @public */
export const stripeInvoiceIdSchema: IdSchema<StripeInvoiceId> = idSchema(stripeIdFormat);

/** A Stripe Checkout session, the hosted page a person pays or saves a card on. @public */
export type StripeCheckoutSessionId = Id<'StripeCheckoutSessionId'>;
/** Validates and brands a Stripe checkout session id: any 1 to 255 characters. @public */
export const stripeCheckoutSessionIdSchema: IdSchema<StripeCheckoutSessionId> = idSchema(stripeIdFormat);

/** A Stripe payment intent, one attempt to collect one payment. @public */
export type StripePaymentIntentId = Id<'StripePaymentIntentId'>;
/** Validates and brands a Stripe payment intent id: any 1 to 255 characters. @public */
export const stripePaymentIntentIdSchema: IdSchema<StripePaymentIntentId> = idSchema(stripeIdFormat);

/** A Stripe setup intent, which saves a card. @public */
export type StripeSetupIntentId = Id<'StripeSetupIntentId'>;
/** Validates and brands a Stripe setup intent id: any 1 to 255 characters. @public */
export const stripeSetupIntentIdSchema: IdSchema<StripeSetupIntentId> = idSchema(stripeIdFormat);

/** A saved card, as Stripe names it. @public */
export type StripePaymentMethodId = Id<'StripePaymentMethodId'>;
/** Validates and brands a Stripe payment method id: any 1 to 255 characters. @public */
export const stripePaymentMethodIdSchema: IdSchema<StripePaymentMethodId> = idSchema(stripeIdFormat);

/** A Stripe charge: money that moved. @public */
export type StripeChargeId = Id<'StripeChargeId'>;
/** Validates and brands a Stripe charge id: any 1 to 255 characters. @public */
export const stripeChargeIdSchema: IdSchema<StripeChargeId> = idSchema(stripeIdFormat);

/** A Stripe refund. @public */
export type StripeRefundId = Id<'StripeRefundId'>;
/** Validates and brands a Stripe refund id: any 1 to 255 characters. @public */
export const stripeRefundIdSchema: IdSchema<StripeRefundId> = idSchema(stripeIdFormat);

/** A Stripe dispute. @public */
export type StripeDisputeId = Id<'StripeDisputeId'>;
/** Validates and brands a Stripe dispute id: any 1 to 255 characters. @public */
export const stripeDisputeIdSchema: IdSchema<StripeDisputeId> = idSchema(stripeIdFormat);

/** One movement of money on Tau's Stripe balance. @public */
export type StripeBalanceTransactionId = Id<'StripeBalanceTransactionId'>;
/** Validates and brands a Stripe balance transaction id: any 1 to 255 characters. @public */
export const stripeBalanceTransactionIdSchema: IdSchema<StripeBalanceTransactionId> = idSchema(stripeIdFormat);

/** A Stripe tax calculation, the quote for one payment. @public */
export type StripeTaxCalculationId = Id<'StripeTaxCalculationId'>;
/** Validates and brands a Stripe tax calculation id: any 1 to 255 characters. @public */
export const stripeTaxCalculationIdSchema: IdSchema<StripeTaxCalculationId> = idSchema(stripeIdFormat);

/** A Stripe tax transaction, the recorded tax of one payment. @public */
export type StripeTaxTransactionId = Id<'StripeTaxTransactionId'>;
/** Validates and brands a Stripe tax transaction id: any 1 to 255 characters. @public */
export const stripeTaxTransactionIdSchema: IdSchema<StripeTaxTransactionId> = idSchema(stripeIdFormat);

/** A configuration of the Stripe customer portal. @public */
export type StripePortalConfigurationId = Id<'StripePortalConfigurationId'>;
/** Validates and brands a Stripe portal configuration id: any 1 to 255 characters. @public */
export const stripePortalConfigurationIdSchema: IdSchema<StripePortalConfigurationId> = idSchema(stripeIdFormat);
