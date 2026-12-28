import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';
import { randomUuid } from '@taucad/utils/id';

/** One attempt to prepare a plugin's dependencies. Its staging directory in the store is named after it. @public */
export type PreparationAttemptId = Id<'PreparationAttemptId'>;

/** Parses a {@link PreparationAttemptId}. Its characters are safe in a directory name. @public */
export const preparationAttemptIdSchema: IdSchema<PreparationAttemptId> = idSchema(
  opaqueIdFormat({ noun: 'preparation attempt id', maxLength: 128 }),
);

/**
 * Mints a preparation attempt id.
 *
 * @internal
 * @param purpose - Leads the staging directory's name when the attempt is not a caller's own.
 * @returns A fresh id.
 */
export const generatePreparationAttemptId = (purpose?: 'repair'): PreparationAttemptId =>
  preparationAttemptIdSchema.parse(purpose === undefined ? randomUuid() : `${purpose}-${randomUuid()}`);
