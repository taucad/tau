import { isProjectRepositoryId } from '#git.constants.js';
import type { ProjectRepositoryId } from '#project-repository-id.js';
import type { RepositoryLocator } from '#store/port.js';

/**
 * Checks one id that lands verbatim in an object key: `isProjectRepositoryId`
 * is the same predicate that keeps a repository name off the filesystem today,
 * and it refuses a separator, a traversal and an over-long name, so no key can
 * leave its tenant prefix (NI15).
 */
const storable = (value: string): string => {
  if (!isProjectRepositoryId(value)) {
    throw new RangeError(`ownerId '${value}' is not a storable identifier`);
  }
  return value;
};

/**
 * The owner half of a locator, for a key that names an owner and no project
 * (an owner's tombstone marker, its tenant prefix).
 *
 * @param value - The owner id as text, unchecked.
 * @returns The owner id, checked as `repositoryLocator` checks it.
 * @throws RangeError - When the owner id is not a storable identifier.
 */
export const storableOwnerId = (value: string): string => storable(value);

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
  ownerId: string;
  projectId: ProjectRepositoryId;
  accountId?: string;
}): RepositoryLocator => ({
  ownerId: storable(args.ownerId),
  projectId: args.projectId,
  ...(args.accountId === undefined ? {} : { accountId: args.accountId }),
});
