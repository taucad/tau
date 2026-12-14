import { gitObjectIdFormat, idSchema } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/** A git object id, as the repository's configured object format prints it (TypeScript policy § 14). @public */
export type GitObjectId = Id<'GitObjectId'>;

/**
 * A git object id: 40 lowercase hex digits in a SHA-1 repository, 64 in a SHA-256 one.
 *
 * @public
 */
export const gitObjectIdSchema: IdSchema<GitObjectId> = idSchema(gitObjectIdFormat({ noun: 'git object id' }));
