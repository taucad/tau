import { Logger } from '@nestjs/common';
import { isProjectRepositoryId } from '#git.constants.js';
import type { ProjectRepositoryId } from '#project-repository-id.js';
import type { RepositoryLocator } from '#store/port.js';
import { userIdSchema } from '@taucad/types/user-id';
import type { UserId } from '@taucad/types/user-id';
import type { StorageAccountId } from '@taucad/api-object-storage/storage-ids';

/**
 * Checks one id that lands verbatim in an object key: `isProjectRepositoryId`
 * is the same predicate that keeps a repository name off the filesystem today,
 * and it refuses a separator, a traversal and an over-long name, so no key can
 * leave its tenant prefix (NI15).
 */
const storable = (value: string): UserId => {
  /* `isProjectRepositoryId` admits a subset of the user id format (a letter or digit, then letters, digits, `_` or `-`,
     64 at most), so every storable owner is a user id and the parse below never refuses one. */
  if (!isProjectRepositoryId(value)) {
    throw new RangeError(`ownerId '${value}' is not a storable identifier`);
  }
  return userIdSchema.parse(value);
};

/**
 * The owner half of a locator, for a key that names an owner and no project
 * (an owner's tombstone marker, its tenant prefix).
 *
 * @param value - The owner id as text, unchecked: a stored key segment, a row, an operator's argument.
 * @returns The owner's user id, checked as `repositoryLocator` checks it.
 * @throws RangeError - When the owner id is not a storable identifier.
 */
export const storableOwnerId = (value: string): UserId => storable(value);

/**
 * {@link storableOwnerId} for a caller that refuses in its own words (a purge that reports and moves on).
 *
 * @param value - The owner id as text, unchecked.
 * @returns The owner's user id, or `undefined` when it is not a storable identifier.
 */
export const parseStorableOwnerId = (value: string): UserId | undefined =>
  isProjectRepositoryId(value) ? storable(value) : undefined;

const storedOwnerLogger = new Logger('StoredOwnerId');

/**
 * An owner read back from a database row that a listing visits (`project.owner_id`, a reference to `user.id`), parsed
 * on its own: text that is not a user id sets aside only the row that holds it, with a warning on every read, and never
 * fails the listing around it. Every user id Better Auth or Tau ever minted is a user id, so this sets nothing aside in
 * practice; whether the owner can name a key is still checked where it does (`repositoryLocator`), as it always was.
 *
 * @param value - The stored text.
 * @param where - What was being read, for the warning (`'LFS reservation'`).
 * @returns The owner's user id, or `undefined` for a row the caller skips.
 */
export const readStoredOwnerId = (value: string, where: string): UserId | undefined => {
  const parsed = userIdSchema.safeParse(value);
  if (!parsed.success) {
    storedOwnerLogger.warn(`set aside a ${where} row whose owner ${JSON.stringify(value)} is not a user id`);
    return undefined;
  }
  return parsed.data;
};

/**
 * The one function that turns an owner and a project into the locator every
 * store call takes (NI14). Both ids land verbatim in an object key, so both
 * are checked here rather than at each call site (NI15).
 *
 * The project is a `ProjectRepositoryId`, not a `ProjectId`: a project stored
 * under an older id format must still be deletable and purgeable (the ID1
 * recovery path in `project-deletion.controller.ts`). Its kind already holds
 * the check; a caller holding text parses it with `storableProjectId`, and one
 * holding a project id widens it with `repositoryIdOfProject`.
 */
export const repositoryLocator = (args: {
  ownerId: UserId;
  projectId: ProjectRepositoryId;
  accountId?: StorageAccountId;
}): RepositoryLocator => ({
  ownerId: storable(args.ownerId),
  projectId: args.projectId,
  ...(args.accountId === undefined ? {} : { accountId: args.accountId }),
});
