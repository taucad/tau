import { idSchema, opaqueIdFormat, randomUuid } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/**
 * One changeset a browser store wrote before its files (`uncommitted-changesets.ts`). The store that writes it mints
 * it, and a later page that recovers a crashed one deletes the record by it, so it outlives its realm (TypeScript
 * policy § 14).
 */
export type ChangesetId = Id<'ChangesetId'>;

/** A changeset id: a UUID in every record written, and any text of up to 128 characters. */
export const changesetIdSchema: IdSchema<ChangesetId> = idSchema(
  opaqueIdFormat({ noun: 'changeset id', maxLength: 128 }),
);

/**
 * Mint the id of a changeset about to be written.
 *
 * @returns A random UUID.
 */
export const generateChangesetId = (): ChangesetId => changesetIdSchema.parse(randomUuid());
