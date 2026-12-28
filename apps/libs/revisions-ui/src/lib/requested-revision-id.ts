/**
 * The revision id a read of a project's history names, parsed where the request arrives (branded ids ID3).
 *
 * @module
 */
import { revisionIdSchema } from '@taucad/project-core/revision-id';
import type { RevisionId } from '@taucad/project-core/revision-id';

/**
 * Parse the revision id a read names (`divergence`, `diff`, `compare`, `tag`). A read answers, so a value that is not
 * one is refused with the host's `INVALID_REVISION_REQUEST`, which the request frame carries back as its error code,
 * never thrown as a bare parse error.
 *
 * @param value - The id as it was asked with.
 * @param key - The request field it came in, for the message.
 * @returns The revision id.
 * @throws {Error} With code `INVALID_REVISION_REQUEST` when `value` is not a revision id.
 * @public
 */
export const requestedRevisionId = (value: string, key: string): RevisionId => {
  const parsed = revisionIdSchema.safeParse(value);
  if (!parsed.success) {
    throw Object.assign(new Error(`Revision request ${key} is not a revision id.`), {
      code: 'INVALID_REVISION_REQUEST',
    });
  }
  return parsed.data;
};
