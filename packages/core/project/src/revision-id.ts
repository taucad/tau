/*
 * The revision id kind (TypeScript policy § 14; branded ids ID3). A revision is one immutable version of a project;
 * chats, runs, jobs and the page name it, so it is declared here, in the shared core they all depend on.
 * `@taucad/revisions/algorithms` re-exports it.
 *
 * A revision id is minted outside Tau: both git ports name a revision by its commit object id, and an older adapter
 * recorded its own id in the commit's trailer. So the format bounds the id rather than requiring git's shape: 1 to 256
 * letters, digits and `. _ : -`, starting with a letter or digit so that it never reads as an option to git.
 */
import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/** Opaque identity of one immutable revision. @public */
export type RevisionId = Id<'RevisionId'>;

/**
 * A revision id: 1 to 256 letters, digits and `. _ : -`, the first a letter or digit.
 *
 * @public
 */
export const revisionIdSchema: IdSchema<RevisionId> = idSchema(
  opaqueIdFormat({ noun: 'revision id', maxLength: 256 }).regex(
    /^[\dA-Za-z]/u,
    'A revision id starts with a letter or digit.',
  ),
);

/**
 * Parse an externally supplied revision id: `revisionIdSchema.parse`, kept as the shorthand its callers use.
 *
 * @param value - Durable opaque revision identifier.
 * @returns The revision id.
 * @throws {z.ZodError} When `value` is not a revision id.
 * @public
 */
export const revisionId = (value: string): RevisionId => revisionIdSchema.parse(value);
