/*
 * Billing ids for tests (testing policy: a fixture parses its kind, never casts). Each format admits a readable name
 * such as `'acct-a'` or `'op-1'` as it is, so a test names the row it means.
 */
import { billingSubjectIdSchema, creditOperationIdSchema, creditTransactionIdSchema } from '#billing-ids.js';
import type { BillingSubjectId, CreditOperationId, CreditTransactionId } from '#billing-ids.js';
import { stripeEventIdSchema } from '#stripe-ids.js';
import type { StripeEventId } from '#stripe-ids.js';

/**
 * A billing subject id, parsed.
 *
 * @param name - 1 to 128 letters, digits and `. _ : -`.
 * @returns The billing subject id.
 * @public
 */
export const testBillingSubjectId = (name: string): BillingSubjectId => billingSubjectIdSchema.parse(name);

/**
 * A credit operation id, parsed.
 *
 * @param name - 1 to 128 letters, digits and `. _ : -`.
 * @returns The credit operation id.
 * @public
 */
export const testCreditOperationId = (name: string): CreditOperationId => creditOperationIdSchema.parse(name);

/**
 * A credit transaction id, parsed.
 *
 * @param name - 1 to 128 letters, digits and `. _ : -`.
 * @returns The credit transaction id.
 * @public
 */
export const testCreditTransactionId = (name: string): CreditTransactionId => creditTransactionIdSchema.parse(name);

/**
 * A Stripe event id, parsed.
 *
 * @param name - 1 to 255 characters.
 * @returns The Stripe event id.
 * @public
 */
export const testStripeEventId = (name: string): StripeEventId => stripeEventIdSchema.parse(name);
