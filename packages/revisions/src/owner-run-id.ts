/* The kind of the run id a workspace ownership record keeps (TypeScript policy § 14). The native adapter's own. */
import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/**
 * The run a workspace ownership record names, as it was bound: a run name this build binds, or a run an earlier build
 * bound, which then admitted any 1 to 256 characters without a control character, so its record still reads (OQ-B6).
 * It is only compared with the run that asks.
 *
 * @internal
 */
export type OwnerRunId = Id<'OwnerRunId'>;

/** An owner run id: 1 to 256 characters, none of them a control character. @internal */
export const ownerRunIdSchema: IdSchema<OwnerRunId> = idSchema(
  opaqueIdFormat({ noun: 'workspace owner run id', maxLength: 256, alphabet: 'any' }).refine(
    (value) => !/\p{Cc}/u.test(value),
  ),
);
