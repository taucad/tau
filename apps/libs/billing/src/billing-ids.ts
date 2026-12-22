/*
 * The credit ledger's id kinds (TypeScript policy § 14; branded ids ID7). The API mints each of them for one row of its
 * private billing schema and reports it on the financial wires, so the kind is declared here, beside the wires, where
 * the API, the page and the billing UI all read it.
 *
 * Every one of them is opaque. The API mints them with `randomUUID()`, and an unfunded owner's subject is
 * `unfunded:` and a hex digest, so no prefix names them. The format is the one the financial wires have always checked
 * them with (`financialIdentitySchema` in `financial-wire.ts`: 1 to 128 letters, digits and `. _ : -`), so no id the ledger ever wrote and no
 * receipt a page ever saved is refused for its shape. The brand, not the format, keeps one kind apart from another.
 */
import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/** The financial wires' identity alphabet (`financialIdentitySchema`), which every credit kind keeps. */
const financialIdPattern = /^[A-Za-z0-9._:-]+$/u;

/**
 * The billing subject a balance, receipt or usage snapshot is reported for: the owner's credit account
 * (`billing.credit_account.id`), or the `unfunded:` subject of an owner who has none yet.
 *
 * @public
 */
export type BillingSubjectId = Id<'BillingSubjectId'>;

/** Validates and brands a billing subject id: 1 to 128 letters, digits and `. _ : -`. @public */
export const billingSubjectIdSchema: IdSchema<BillingSubjectId> = idSchema(
  opaqueIdFormat({ noun: 'billing subject id', maxLength: 128, alphabet: 'any' }).regex(financialIdPattern),
);

// One model call's hold and its resolution. The agent host records it in a chat's log, so its kind lives below both.
export { creditOperationIdSchema } from '@taucad/project-core/credit-operation-id';
export type { CreditOperationId } from '@taucad/project-core/credit-operation-id';

/**
 * One credit ledger transaction (`billing.credit_transaction.id`): a resolution, a grant, a reversal or a correction.
 * A receipt names its base transaction and each correction's.
 *
 * @public
 */
export type CreditTransactionId = Id<'CreditTransactionId'>;

/** Validates and brands a credit transaction id: 1 to 128 letters, digits and `. _ : -`. @public */
export const creditTransactionIdSchema: IdSchema<CreditTransactionId> = idSchema(
  opaqueIdFormat({ noun: 'credit transaction id', maxLength: 128, alphabet: 'any' }).regex(financialIdPattern),
);
