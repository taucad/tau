/**
 * The id a revision verb is asked under (RM-R1): its answer and its toasts echo it, so a caller correlates the one
 * answer that is its own.
 *
 * A host's channel takes it from the caller and echoes it back over the same channel, so it crosses a process
 * boundary and is a kind (branded ids ID3, F2): an opaque word of at most 128 characters, which a host parses where
 * the request arrives and mints the same way. The machines' own correlation tokens (`restore-1`, a turn's
 * `<id>/cut`) never leave the actor system and stay text.
 */

import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';
import { randomUuid } from '@taucad/utils/id';

/** A revision verb's request id. @public */
export type RevisionRequestId = Id<'RevisionRequestId'>;

/**
 * A revision request id: 1 to 128 letters, digits, `.`, `_`, `:` or `-`, as a caller chose it or a host minted it.
 *
 * @public
 */
export const revisionRequestIdSchema: IdSchema<RevisionRequestId> = idSchema(
  opaqueIdFormat({ noun: 'revision request id', maxLength: 128 }),
);

/**
 * Mints the id a verb is asked under, for a caller that waits for its own answer.
 *
 * @returns A fresh id.
 * @public
 */
export const generateRevisionRequestId = (): RevisionRequestId => revisionRequestIdSchema.parse(randomUuid());
