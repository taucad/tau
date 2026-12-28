/*
 * The record device id kind (TypeScript policy § 14; branded ids GI2). A record device is one working copy's own voice
 * in the records that sync: its operation log and its chat segments are named by it. A copy mints one per person or
 * agent that writes in it and keeps them in `.git/ops-devices.json`, with one marker file each. The revisions engine,
 * which writes that file, mints them. Declared here because the agent host and the page's project library read the names
 * it leaves.
 *
 * It is not the browser's own device id, nor a paired device's: a record device names a copy, not a machine.
 *
 * Every build has minted a lower-case UUID and ignored anything else the device file holds. A chat segment written
 * before record devices existed is named by its host instead, so a segment's name is not always one of these.
 */
import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/**
 * One writer of a working copy's synced records, which names the operation and chat segments it wrote.
 *
 * @public
 */
export type RecordDeviceId = Id<'RecordDeviceId'>;

/**
 * A record device id: a UUID in lower case.
 *
 * @public
 */
export const recordDeviceIdSchema: IdSchema<RecordDeviceId> = idSchema(
  opaqueIdFormat({ noun: 'record device id', maxLength: 36 }).regex(
    /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/u,
    'Expected a record device id: a UUID in lower case.',
  ),
);
