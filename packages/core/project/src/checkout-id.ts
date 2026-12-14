/*
 * The two ids a checkout comparison names (TypeScript policy § 14; branded ids blueprint, ID3): the checkout it
 * compared and the tree it answered. Declared here, in the shared core both `@taucad/filesystem` and
 * `@taucad/revisions` depend on, because the filesystem's trust table keeps a checkout's answered tree (STO-25 E1b)
 * and cannot depend on the revision layer that names them.
 *
 * Neither is minted by Tau's prefix table, so both are opaque kinds kept apart by their brands:
 * - a **checkout id** is `live`, or one the revision layer derives from a branch (sixteen hex characters);
 * - a **tree id** is a git tree object id, forty or sixty-four hex characters by the repository's object format.
 */
import { gitObjectIdFormat, idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/** One checkout of a project: the live one, or a linked checkout of one branch. @public */
export type CheckoutId = Id<'CheckoutId'>;

/**
 * Validates and brands a checkout id: letters, digits and `. _ : -`, at most 64 characters.
 *
 * @public
 */
export const checkoutIdSchema: IdSchema<CheckoutId> = idSchema(opaqueIdFormat({ noun: 'checkout id', maxLength: 64 }));

/** A git tree object id, as a checkout comparison answers it. @public */
export type TreeId = Id<'TreeId'>;

/**
 * Validates and brands a tree id: 40 or 64 lowercase hex digits, git's object id in a SHA-1 or SHA-256 repository.
 *
 * @public
 */
export const treeIdSchema: IdSchema<TreeId> = idSchema(gitObjectIdFormat({ noun: 'tree id' }));
