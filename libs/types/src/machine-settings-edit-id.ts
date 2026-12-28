/*
 * The machine settings edit id kind (TypeScript policy § 14). A page names each save of a machine's settings before it
 * sends it, and asks for that save's outcome by the same id when the reply is lost. The owner of the settings applies an
 * id once and keeps its outcome for its own lifetime; nothing stores the id. The format is the bound the filesystem
 * bridge has always held.
 */
import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/** One captured save of a machine's settings. It is not a physical machine operation. @public */
export type MachineSettingsEditId = Id<'MachineSettingsEditId'>;

/** Parses a {@link MachineSettingsEditId}: 1 to 128 characters. @public */
export const machineSettingsEditIdSchema: IdSchema<MachineSettingsEditId> = idSchema(
  opaqueIdFormat({ noun: 'machine settings edit id', maxLength: 128, alphabet: 'any' }),
);
