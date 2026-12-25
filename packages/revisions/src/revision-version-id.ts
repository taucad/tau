/*
 * The version id kind (TypeScript policy § 14; branded ids GI2). A version is one named revision, an annotated tag
 * under `refs/tags/v<number>`. Its id is random, minted when the version is made, and its tag's `Tau-Tag` record keeps
 * it through a rename or a move to another number, so two devices' tags are one version exactly when their ids are
 * equal. It is neither the version's number nor the revision it names.
 */
import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/**
 * One version of a project, whatever its name and number are now.
 *
 * @public
 */
export type RevisionVersionId = Id<'RevisionVersionId'>;

/**
 * A version id: 32 lowercase hex digits. Every build has read a tag record without one as a tag that is not a version.
 *
 * @public
 */
export const revisionVersionIdSchema: IdSchema<RevisionVersionId> = idSchema(
  opaqueIdFormat({ noun: 'version id', maxLength: 32 }).regex(
    /^[\da-f]{32}$/u,
    'Expected a version id: 32 lowercase hex digits.',
  ),
);
