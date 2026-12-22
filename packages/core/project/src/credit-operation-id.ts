/*
 * The credit operation id kind (TypeScript policy § 14; branded ids ID7, GI3). One funded model call: the API mints
 * the id when it admits the call, answers it in a response header, and reports it on receipts and usage. The agent host
 * records it in the chat's log beside the call. Declared here because the published agent host names it and cannot
 * depend on the billing library, which re-exports it beside the ledger's other kinds.
 *
 * The API mints a UUID. The format is the one the financial wires have always checked it with.
 */
import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/**
 * One credit operation: a model call's hold and its resolution (`billing.credit_operation.id`). A receipt, a usage
 * event and an operation lookup name it.
 *
 * @public
 */
export type CreditOperationId = Id<'CreditOperationId'>;

/**
 * A credit operation id: 1 to 128 letters, digits and `. _ : -`.
 *
 * @public
 */
export const creditOperationIdSchema: IdSchema<CreditOperationId> = idSchema(
  opaqueIdFormat({ noun: 'credit operation id', maxLength: 128, alphabet: 'any' }).regex(/^[A-Za-z0-9._:-]+$/u),
);
