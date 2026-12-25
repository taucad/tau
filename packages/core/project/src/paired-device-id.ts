/*
 * The paired device id kind (TypeScript policy § 14; branded ids GI2). One machine a person paired with their account:
 * the API mints the id when the pairing is approved, and the host keeps it with its credential and sends it back on
 * every connection. Declared here because the published host names it and cannot depend on the API that mints it.
 *
 * It is not a host device id, which a host makes up for itself.
 *
 * The API mints `agent_` and 32 hex digits, but a host has always stored whatever non-empty id its credential came
 * with, so the format is opaque and an older credential still reads.
 */
import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/**
 * One machine paired with an account, as the API names it.
 *
 * @public
 */
export type PairedDeviceId = Id<'PairedDeviceId'>;

/**
 * A paired device id: any characters, 1 to 256 of them.
 *
 * @public
 */
export const pairedDeviceIdSchema: IdSchema<PairedDeviceId> = idSchema(
  opaqueIdFormat({ noun: 'paired device id', maxLength: 256, alphabet: 'any' }),
);
