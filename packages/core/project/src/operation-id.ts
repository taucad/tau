/*
 * The operation id kind (TypeScript policy § 14; branded ids ID2, GI2). One project library operation: a journaled
 * create, duplicate or permanent delete, the import staging a create commits, or one workspace selection. The project
 * library mints it. Declared here because `@taucad/filesystem` names the staging directory by it and cannot depend on
 * the library.
 *
 * Operations were minted under the request prefix before they had their own, and an import staged then is still on
 * disk under that name. A reader of stagings takes a `StoredOperationId`, which admits it as a legacy kind.
 */
import { generatePrefixedId, idPrefix, idSchema, opaqueIdFormat, prefixedIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';
import { z } from 'zod';

/**
 * One project library operation.
 *
 * @public
 */
export type OperationId = Id<'OperationId'>;

/**
 * An operation id: `op_` and 21 letters or digits.
 *
 * @public
 */
export const operationIdSchema: IdSchema<OperationId> = idSchema(
  prefixedIdFormat({ prefix: idPrefix.operation, noun: 'operation id' }),
);

/**
 * Mint an operation id.
 *
 * @returns A fresh `op_` id.
 * @public
 */
export const generateOperationId = (): OperationId => operationIdSchema.parse(generatePrefixedId(idPrefix.operation));

/**
 * An operation an earlier build named, before operations had a prefix of their own. Read only, never minted.
 *
 * @public
 */
export type LegacyOperationId = Id<'LegacyOperationId'>;

/**
 * A legacy operation id: 1 to 128 letters, digits, `_` or `-`, the rule an import staging directory has always held.
 *
 * @public
 */
export const legacyOperationIdSchema: IdSchema<LegacyOperationId> = idSchema(
  opaqueIdFormat({ noun: 'operation id', maxLength: 128 }).regex(/^[\w-]+$/u, 'Expected an operation id.'),
);

/**
 * An operation as a store names it, by this build or an earlier one.
 *
 * @public
 */
export type StoredOperationId = OperationId | LegacyOperationId;

/**
 * Reads an operation id a store holds, whichever build wrote it.
 *
 * @public
 */
export const storedOperationIdSchema = z.union([operationIdSchema, legacyOperationIdSchema]);
