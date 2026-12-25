/*
 * The host device id kind (TypeScript policy § 14; branded ids GI2). The device an agent host says it runs on: a page
 * mints a UUID per browser profile, and a desktop or command-line host names its machine and account
 * (`<hostname>:<user name>`). Both fill one slot, the host's `deviceId`, so it is one kind with two minters. Declared
 * here because the agent host and the revisions engine name it and the page's own libraries mint it.
 *
 * A chat segment written before record devices existed is named by it, so a segment's name is a `RecordDeviceId` or one
 * of these. It is not a paired device's id.
 *
 * It is opaque, with any characters: account names hold spaces and letters outside ASCII. The bound is the longest host
 * name and the longest account name a platform allows, with their separator.
 */
import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/**
 * The device one agent host runs on, as the host names it.
 *
 * @public
 */
export type HostDeviceId = Id<'HostDeviceId'>;

/**
 * A host device id: any characters, 1 to 512 of them.
 *
 * @public
 */
export const hostDeviceIdSchema: IdSchema<HostDeviceId> = idSchema(
  opaqueIdFormat({ noun: 'host device id', maxLength: 512, alphabet: 'any' }),
);
