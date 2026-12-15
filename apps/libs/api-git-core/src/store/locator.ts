import { isProjectRepositoryId } from '#git.constants.js';
import type { RepositoryLocator } from '#store/port.js';

/**
 * Checks one id that lands verbatim in an object key: `isProjectRepositoryId`
 * is the same predicate that keeps a repository name off the filesystem today,
 * and it refuses a separator, a traversal and an over-long name, so no key can
 * leave its tenant prefix (NI15).
 */
const storable = (field: 'ownerId' | 'projectId', value: string): string => {
  if (!isProjectRepositoryId(value)) {
    throw new RangeError(`${field} '${value}' is not a storable identifier`);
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
export const storableOwnerId = (value: string): string => storable('ownerId', value);

/**
 * The one function that turns an owner and a project into the locator every
 * store call takes (NI14). Both ids land verbatim in an object key, so both
 * are checked here rather than at each call site (NI15).
 *
 * The project is checked as a repository id, not parsed as a project id: a
 * project stored under an older id format must still be deletable and
 * purgeable (the ID1 recovery path in `project-deletion.controller.ts`).
 */
export const repositoryLocator = (args: {
  ownerId: string;
  projectId: string;
  accountId?: string;
}): RepositoryLocator => ({
  ownerId: storable('ownerId', args.ownerId),
  projectId: storable('projectId', args.projectId),
  ...(args.accountId === undefined ? {} : { accountId: args.accountId }),
});
