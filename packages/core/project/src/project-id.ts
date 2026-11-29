/*
 * The two keys of a project directory (project identity blueprint, Vocabulary and Data model).
 *
 * - A **project id** names a project: one line of history on every device and in the cloud. It is what a directory's
 *   `.tau/project.json` carries and what `projectIdSchema` guards.
 * - A **working-copy id** keys this device's row for one project directory. The device assigns it; it is never written
 *   into the directory, never sent to the cloud and never compared across devices.
 *
 * The brands keep the two apart: neither assigns to the other, and a project id becomes a working-copy id only through
 * {@link migratedWorkingCopyId}.
 */

declare const projectIdBrand: unique symbol;
declare const workingCopyIdBrand: unique symbol;

/** The id of a project, as its directory's identity record and the cloud carry it. @public */
export type ProjectId = string & { readonly [projectIdBrand]: true };

/** The device-local key of one working copy: one project directory on this device. @public */
export type WorkingCopyId = string & { readonly [workingCopyIdBrand]: true };

/* `idPrefix.workingCopy` in `@taucad/types`, followed by the 21-character body `generatePrefixedId` mints. */
const mintedWorkingCopyIdPattern = /^wc_[\dA-Za-z]{21}$/u;

/**
 * Validate and brand a minted working-copy id.
 *
 * A project id is refused: the key of a migrated row is made with {@link migratedWorkingCopyId}, never parsed.
 *
 * @param value - A key minted with the working-copy id prefix.
 * @returns The branded key.
 * @throws TypeError when the value is not a minted working-copy id.
 * @public
 */
export const parseWorkingCopyId = (value: string): WorkingCopyId => {
  if (!mintedWorkingCopyIdPattern.test(value)) {
    throw new TypeError('WorkingCopyId must be a minted working-copy id.');
  }
  // oxlint-disable-next-line typescript-eslint/consistent-type-assertions -- runtime validation establishes the brand.
  return value as WorkingCopyId;
};

/**
 * The key of a migrated row: a row the device store's upgrade carried over keeps its project id as its key, so no
 * existing database, lock name or stored entry moves (blueprint OQ3). Every row created afterwards takes a minted key.
 *
 * @param projectId - The project id the row held before the upgrade.
 * @returns The same value, as the row's working-copy id.
 * @public
 */
export const migratedWorkingCopyId = (projectId: ProjectId): WorkingCopyId =>
  // oxlint-disable-next-line typescript-eslint/consistent-type-assertions -- the named conversion OQ3 allows.
  projectId as string as WorkingCopyId;

/**
 * Brand a value that a trusted source already read as a project id, such as discovery or an identity record, without
 * checking it again. Use `projectIdSchema` where the value comes from outside.
 *
 * @param value - A project id an identity read produced.
 * @returns The same value, branded.
 * @public
 */
export const assumeProjectId = (value: string): ProjectId =>
  // oxlint-disable-next-line typescript-eslint/consistent-type-assertions -- the caller's source validated it.
  value as ProjectId;
