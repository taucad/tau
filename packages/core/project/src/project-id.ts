/*
 * The two keys of a project directory (project identity blueprint, Vocabulary, Data model and Branded ids from
 * schemas).
 *
 * - A **project id** names a project: one line of history on every device and in the cloud. It is what a directory's
 *   `.tau/project.json` carries.
 * - A **working-copy id** keys this device's row for one project directory. The device assigns it; it is never written
 *   into the directory, never sent to the cloud and never compared across devices.
 *
 * Each kind has one schema that validates and brands it, and a value gets a kind only by parsing or by a mint, which
 * parses. The two never assign to each other: a project id becomes a working-copy id only through
 * `migratedWorkingCopyId`, `workingCopyKeysSchema` or `routeIdSchema` (OQ3).
 */
import { generatePrefixedId, idPrefix, idSchema, prefixedIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';
import { z } from 'zod';
import { projectIdSchema } from '#project-id-schema.js';
import type { ProjectId } from '#project-id-schema.js';

/* oxlint-disable no-barrel-files/no-barrel-files -- the subpath keeps both kinds; the root loads only the project id's module. */
export { projectIdSchema } from '#project-id-schema.js';
export type { ProjectId } from '#project-id-schema.js';
/* oxlint-enable no-barrel-files/no-barrel-files */

/** The device-local key of one working copy; a message or route that carries one reads it with `routeIdSchema`. @public */
export type WorkingCopyId = Id<'WorkingCopyId'>;

/**
 * Validates and brands a minted working-copy key: `wc_` followed by 21 letters or digits. A project id is refused; the
 * key of a migrated row is made with `migratedWorkingCopyId` or read with `workingCopyKeysSchema`. A field that carries
 * a copy's key between surfaces holds either shape and is read with `routeIdSchema`, never with this schema.
 *
 * @public
 */
export const workingCopyIdSchema: IdSchema<WorkingCopyId> = idSchema(
  prefixedIdFormat({ prefix: idPrefix.workingCopy, noun: 'working-copy id' }),
);

/**
 * Mint a fresh project id, by parse of a newly generated value: a project born on this device.
 *
 * @returns A new project id.
 * @public
 */
export const generateProjectId = (): ProjectId => projectIdSchema.parse(generatePrefixedId(idPrefix.project));

/**
 * Mint a fresh working-copy key, by parse of a newly generated value: the key of every row the working-copies store
 * adds after its upgrade (OQ3). A key is never reassigned.
 *
 * @returns A new working-copy key.
 * @public
 */
export const generateWorkingCopyId = (): WorkingCopyId =>
  workingCopyIdSchema.parse(generatePrefixedId(idPrefix.workingCopy));

/*
 * Module-private: the only schema that brands a project-id-shaped string as a key. Its format is the project id's own
 * schema rather than a second `prefixedIdFormat` over `proj`, so the working-copy kind claims only its own prefix
 * (`scripts:check-id-kinds`) and a migrated key is exactly what `projectIdSchema` accepts.
 */
// oxlint-disable-next-line tau-lint/id-declaration -- OQ3: the one working-copy schema over the project id's own format.
const migratedWorkingCopyIdSchema: IdSchema<WorkingCopyId> = idSchema(projectIdSchema);

/*
 * None of this conversion, `routeIdSchema` and `workingCopyKeysSchema` knows a row's origin: the `workingCopies` store's row read
 * (`@taucad/files-ui/filesystem/working-copy-row`) allows a key shaped like a project id only on a row whose origin is
 * 'migrated' (OQ3).
 */
/**
 * The key of a migrated row: a row the device store's upgrade carried over keeps its project id as its key, so no
 * existing database, lock name or stored entry moves (OQ3). The one conversion between the two kinds.
 *
 * @param projectId - The project id the row held before the upgrade.
 * @returns The same value, as the row's working-copy id.
 * @public
 */
export const migratedWorkingCopyId = (projectId: ProjectId): WorkingCopyId =>
  migratedWorkingCopyIdSchema.parse(projectId);

/**
 * Reads a working copy's key where it travels alone, as a route or a message carries it: a minted `wc_` key, or a
 * migrated row's project id (OQ3). A device's own row is read with `workingCopyKeysSchema`, which also checks a
 * migrated key against the row's project id.
 *
 * @public
 */
export const routeIdSchema: IdSchema<WorkingCopyId> = z.union([workingCopyIdSchema, migratedWorkingCopyIdSchema], {
  error: "Expected a working copy's key: wc_ or, for a migrated copy, proj_, followed by 21 letters or digits.",
});

const mintedKeyPrefix = `${idPrefix.workingCopy}_`;

/**
 * Re-validates a stored row's two keys together: a minted key, or on a migrated row the row's own project id (OQ3,
 * I15). Any other key fails at `workingCopyId`.
 *
 * @public
 */
export const workingCopyKeysSchema = z
  /* The key is read as a string here, not by either kind's schema: which kind it is depends on the project id beside
   * it, and `routeIdSchema` would accept a project id other than the row's own. */
  // oxlint-disable-next-line tau-lint/branded-id-field -- the transform below parses the key into its kind.
  .object({ workingCopyId: z.string(), projectId: projectIdSchema })
  .transform(({ workingCopyId, projectId }, context) => {
    /* Only a key with the working-copy prefix is parsed as one: a failing parse builds an error, about a hundred times
     * the cost of the prefix test. A key that has the prefix but fails the format falls through to the issue below. */
    if (workingCopyId.startsWith(mintedKeyPrefix)) {
      const minted = workingCopyIdSchema.safeParse(workingCopyId);
      if (minted.success) {
        return { workingCopyId: minted.data, projectId };
      }
    }
    if (workingCopyId === projectId) {
      return { workingCopyId: migratedWorkingCopyId(projectId), projectId };
    }
    context.issues.push({
      code: 'custom',
      input: workingCopyId,
      path: ['workingCopyId'],
      message:
        "A working-copy id is a minted wc_ key, or on a migrated row the row's own project id; this row holds neither.",
    });
    return z.NEVER;
  });
