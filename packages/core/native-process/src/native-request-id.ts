import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/**
 * One request on a native worker's line protocol. The session that writes the request mints it, and the worker echoes
 * it on every event and on the response, so an answer is only ever matched to the request it belongs to.
 *
 * It means nothing outside that session: a new worker process starts the count again.
 *
 * @public
 */
export type NativeRequestId = Id<'NativeRequestId'>;

/**
 * The schema of a {@link NativeRequestId}: any text but the empty string, since the worker returns what it was sent.
 * Use it for the `requestId` of a kernel's response frame.
 *
 * @public
 */
export const nativeRequestIdSchema: IdSchema<NativeRequestId> = idSchema(
  opaqueIdFormat({ noun: 'native request id', maxLength: 256, alphabet: 'any' }),
);
