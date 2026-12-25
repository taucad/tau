/*
 * The host session id kind (TypeScript policy § 14; branded ids GI3). One connection the API relays between a browser and
 * a paired device: the API mints the id when it offers the session, both sides connect to its routes by it, and the
 * device accepts or rejects it by it. Declared here because the published host names it and cannot depend on the API that
 * mints it.
 *
 * It is not an agent's session (`AcpSessionId`), nor a person's sign-in (`AuthSessionId`).
 *
 * The API mints `as_` and 32 hex digits. A host may be older or newer than the API it pairs with and has always taken
 * any non-empty id, so the format is opaque.
 */
import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/**
 * One relayed session between a browser and a paired device, as the API names it.
 *
 * @public
 */
export type HostSessionId = Id<'HostSessionId'>;

/**
 * A host session id: any characters, 1 to 256 of them.
 *
 * @public
 */
export const hostSessionIdSchema: IdSchema<HostSessionId> = idSchema(
  opaqueIdFormat({ noun: 'host session id', maxLength: 256, alphabet: 'any' }),
);
