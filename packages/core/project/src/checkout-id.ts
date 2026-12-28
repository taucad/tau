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
import { z } from 'zod';

/** One checkout of a project: the live one, or a linked checkout of one branch. @public */
export type CheckoutId = Id<'CheckoutId'>;

/**
 * Validates and brands a checkout id: letters, digits and `. _ : -`, at most 64 characters.
 *
 * @public
 */
export const checkoutIdSchema: IdSchema<CheckoutId> = idSchema(opaqueIdFormat({ noun: 'checkout id', maxLength: 64 }));

/**
 * A checkout a stored record names by text that is not a {@link CheckoutId}: 1 to 4096 characters of any kind. Chat
 * records held any text here before checkout ids had a kind, and the record is rewritten whole on every save, so such a
 * name is kept as it was written. It names no checkout any device has.
 *
 * @public
 */
export type LegacyCheckoutId = Id<'LegacyCheckoutId'>;

/** Validates and brands a {@link LegacyCheckoutId}. @public */
export const legacyCheckoutIdSchema: IdSchema<LegacyCheckoutId> = idSchema(
  opaqueIdFormat({ noun: 'stored checkout id', maxLength: 4096, alphabet: 'any' }),
);

/** The checkout a stored record names: a checkout id, or a {@link LegacyCheckoutId}. @public */
export type StoredCheckoutId = CheckoutId | LegacyCheckoutId;

/** Reads a {@link StoredCheckoutId}. For a record that is written back after it is read. @public */
export const storedCheckoutIdSchema = z.union([checkoutIdSchema, legacyCheckoutIdSchema]);

/** A git tree object id, as a checkout comparison answers it. @public */
export type TreeId = Id<'TreeId'>;

/**
 * Validates and brands a tree id: 40 or 64 lowercase hex digits, git's object id in a SHA-1 or SHA-256 repository.
 *
 * @public
 */
export const treeIdSchema: IdSchema<TreeId> = idSchema(gitObjectIdFormat({ noun: 'tree id' }));
