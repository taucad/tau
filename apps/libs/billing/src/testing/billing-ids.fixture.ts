/*
 * Billing ids for tests (testing policy: a fixture parses its kind, never casts). Each format admits a readable name
 * such as `'acct-a'` or `'op-1'` as it is, so a test names the row it means.
 */
import { creditOperationIdSchema } from '@taucad/project-core/credit-operation-id';
import { billingSubjectIdSchema } from '#billing-ids.js';
import type { CreditOperationId } from '@taucad/project-core/credit-operation-id';
import type { BillingSubjectId } from '#billing-ids.js';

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
