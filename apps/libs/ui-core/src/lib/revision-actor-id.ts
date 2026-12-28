/*
 * Who a page records a project's revisions as (TypeScript policy § 14). Text a page still owes the disk and a close cut
 * it still owes are stored under this id, so only the same person's next page pays them. It is declared here because
 * the editor and the revision library both name it.
 */
import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';
import type { UserId } from '@taucad/types/user-id';

/** A person who records anonymously, or signed out, in one workspace: a hash of a salt no history holds. @public */
export type AnonymousActorId = Id<'AnonymousActorId'>;

/** Parses an {@link AnonymousActorId}: `anon:` and eight hex digits. @public */
export const anonymousActorIdSchema: IdSchema<AnonymousActorId> = idSchema(
  opaqueIdFormat({ noun: 'anonymous actor id', maxLength: 13 }).regex(/^anon:[\da-f]{8}$/u),
);

/**
 * Whoever a project's revisions record as: a signed-in account, or an anonymous stand-in. A value of this kind is made,
 * never read back: a stored entry is found by the whole key it was written under, so an entry an older build wrote is
 * found as it is.
 *
 * @public
 */
export type RevisionActorId = UserId | AnonymousActorId;
