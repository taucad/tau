/*
 * The change id kind (TypeScript policy § 14; branded ids GI2, charter D-G14). A change id names one change across the
 * revisions that rewrite it. Tau derives it from what the first revision of the change carries (`deriveChangeId`) and
 * writes it in the commit's `change-id` header, as Jujutsu does.
 *
 * A header is read on its own: a commit another git client made has none, and one that holds something else is another
 * tool's text. Both read as no change id, and the revision still lists.
 */
import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/**
 * One change, across the revisions that rewrite it: a Jujutsu change id, in the reverse hex its commit header holds.
 *
 * @public
 */
export type ChangeId = Id<'ChangeId'>;

/**
 * A change id: 32 letters, each `k` to `z`.
 *
 * @public
 */
export const changeIdSchema: IdSchema<ChangeId> = idSchema(
  opaqueIdFormat({ noun: 'change id', maxLength: 32 }).regex(
    /^[k-z]{32}$/u,
    'Expected a change id: 32 letters, k to z.',
  ),
);
