/*
 * The id a project's cloud repository is stored under (ID3e). Every key of the git storage plane names a project by it:
 * the repository prefix, LFS keys, the catalog preview, the tombstone and purge, grant and receipt facts, and the
 * mirror's copies. It is not `ProjectId`: the storage plane must still delete, purge and mirror a project stored under
 * an id format older than `proj_<21>` (the ID1 recovery path in `project-deletion.controller.ts`), so its format is
 * exactly what `isProjectRepositoryId` has always admitted, and every project id is one (`repositoryIdOfProject`).
 *
 * App-private: no published package names it.
 */
import { Logger } from '@nestjs/common';
import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';
import type { ProjectId } from '@taucad/project-core/project-id';

/**
 * A letter or digit, then at most 63 letters, digits, `_` or `-`: no separator, no traversal and no over-long name, so
 * no key built from one can leave its tenant prefix (NI15).
 */
export const projectRepositoryIdPattern = /^[A-Za-z\d][\w-]{0,63}$/u;

/** The id a project's repository is stored under in the git storage plane. */
export type ProjectRepositoryId = Id<'ProjectRepositoryId'>;

/** Validates and brands a project repository id: {@link projectRepositoryIdPattern}, and nothing else. */
export const projectRepositoryIdSchema: IdSchema<ProjectRepositoryId> = idSchema(
  opaqueIdFormat({ noun: 'project repository id', maxLength: 64 }).regex(
    projectRepositoryIdPattern,
    'A project repository id is a letter or digit, then at most 63 letters, digits, _ or -.',
  ),
);

/**
 * The routing → storage seam: a project id names its repository. `proj_` and 21 letters or digits always fits the
 * repository format (`project-repository-id.test.ts` proves it), so this never throws for a project id.
 *
 * @param projectId - The project, as tau-api routes it.
 * @returns The same text, as the id its repository is stored under.
 */
export const repositoryIdOfProject = (projectId: ProjectId): ProjectRepositoryId =>
  projectRepositoryIdSchema.parse(projectId);

/**
 * The error a project id that is not storable raises: the message `repositoryLocator` always raised, so a stored row
 * that does not parse is reported in the words it always was (`tau_mirror.round_failed`, `reconcile_repository_failed`).
 *
 * @param value - The project id as text.
 * @returns The error, not thrown.
 */
export const notStorableProjectId = (value: string): RangeError =>
  new RangeError(`projectId '${value}' is not a storable identifier`);

/**
 * A project id read as text where storing it is the next step (a database row, an operator's argument, a deletion
 * request), checked as `repositoryLocator` always checked it.
 *
 * @param value - The project id as text, unchecked.
 * @returns The project repository id.
 * @throws RangeError - When the value is not a storable identifier, with the message the locator always raised.
 */
export const storableProjectId = (value: string): ProjectRepositoryId => {
  const parsed = projectRepositoryIdSchema.safeParse(value);
  if (!parsed.success) {
    throw notStorableProjectId(value);
  }
  return parsed.data;
};

/**
 * A project repository id read back from storage, parsed on its own and silently: the caller reports a value that does
 * not parse in its own pass's words (a failed round, a failed reconcile). Use {@link readStoredRepositoryId} where the
 * pass has no report of its own.
 *
 * @param value - The stored text.
 * @returns The id, or `undefined` for a value the caller sets aside.
 */
export const parseStoredRepositoryId = (value: string): ProjectRepositoryId | undefined => {
  const parsed = projectRepositoryIdSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
};

const storedLogger = new Logger('ProjectRepositoryId');

/**
 * Warns that a stored value was set aside because it is not a project repository id. Called on every read, so every
 * pass that meets it says so, as the failure it used to raise did.
 *
 * @param value - The stored text.
 * @param where - What was being read (`'copy listing'`).
 */
export const warnSetAsideRepositoryId = (value: string, where: string): void => {
  storedLogger.warn(`set aside a ${where} entry whose project ${JSON.stringify(value)} is not a project repository id`);
};

/**
 * A project repository id read back from storage: a database row, an object key, a marker. Each value is parsed on its
 * own, so text that is not one sets aside only the row or key that holds it ({@link warnSetAsideRepositoryId}) and
 * never fails the listing around it. Everything Tau stored went through this format's check before it was written, so
 * a value set aside here was never a repository Tau could have stored, read or purged.
 *
 * @param value - The stored text.
 * @param where - What was being read, for the warning (`'copy listing'`).
 * @returns The id, or `undefined` for a value the caller skips.
 */
export const readStoredRepositoryId = (value: string, where: string): ProjectRepositoryId | undefined => {
  const parsed = parseStoredRepositoryId(value);
  if (parsed === undefined) {
    warnSetAsideRepositoryId(value, where);
  }
  return parsed;
};
