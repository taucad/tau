import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id } from '@taucad/ids';
import type { z } from 'zod';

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
 * Its type is zod's own rather than the `IdSchema` alias, which a published package bundles: a package that builds its
 * response schema from this one can then name the type in its declarations.
 *
 * @public
 */
export const nativeRequestIdSchema: z.ZodType<NativeRequestId, string> = idSchema(
  opaqueIdFormat({ noun: 'native request id', maxLength: 256, alphabet: 'any' }),
);
