/*
 * The machine profile id kind (TypeScript policy § 14). A person keeps named profiles of a machine type's settings in a
 * project; the page derives a profile's id from its name when it makes one, and `.tau/machines/settings/<type>.json` keys the
 * profile by it. A print job's record and an agent's print call name the profile by the same id. The format is the one
 * the record has always been checked with. It is not a filament's profile, which a printer vendor's catalog names.
 */
import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/** One saved profile of a machine type's settings in a project. @public */
export type MachineProfileId = Id<'MachineProfileId'>;

/** Parses a {@link MachineProfileId}: 1 to 64 lower-case letters and digits, in words joined by `-`. @public */
export const machineProfileIdSchema: IdSchema<MachineProfileId> = idSchema(
  opaqueIdFormat({ noun: 'machine profile id', maxLength: 64, alphabet: 'any' }).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u),
);

/** The profile a machine type's settings start with, and the one a print uses when none is named. @public */
export const defaultMachineProfileId = machineProfileIdSchema.parse('default');
