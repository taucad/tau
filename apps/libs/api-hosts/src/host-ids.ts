/*
 * The id kinds of paired hosts that only the API names (TypeScript policy § 14; branded ids GI5). A paired device and a
 * relayed session have theirs in `@taucad/project-core`, where the published host reaches them.
 */
import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/**
 * One control connection of a paired device. The API mints one for every socket and files it in Redis as the device's
 * presence, so a replica addresses the device's current connection and an old socket's close leaves the new one alone.
 */
export type HostConnectionId = Id<'HostConnectionId'>;
/** Validates and brands a host connection id: any characters, 1 to 256 of them. The API mints a UUID. */
export const hostConnectionIdSchema: IdSchema<HostConnectionId> = idSchema(
  opaqueIdFormat({ noun: 'host connection id', maxLength: 256, alphabet: 'any' }),
);

/**
 * The name a host gives a run or a chat in a run frame when it is not a run or chat id of this build's shape. A host may
 * be older than the API and may hold records older than itself, so the run directory files the name as it was sent.
 */
export type ReportedHostId = Id<'ReportedHostId'>;
/** Validates and brands a reported host name: any 1 to 128 characters, what a run frame has always admitted. */
export const reportedHostIdSchema: IdSchema<ReportedHostId> = idSchema(
  opaqueIdFormat({ noun: 'reported host name', maxLength: 128, alphabet: 'any' }),
);
