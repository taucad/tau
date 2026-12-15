/*
 * Well-formed ids for this package's tests (testing policy: a fixture parses its kind, never casts). A tree id is a
 * git object id, so a test names one by a readable seed and gets forty hex digits that stay the same every run.
 */
import { checkoutIdSchema, treeIdSchema } from '@taucad/project-core/checkout-id';
import type { CheckoutId, TreeId } from '@taucad/project-core/checkout-id';

/**
 * A tree id named by `seed`: the seed's bytes in hex, padded to a SHA-1 object id. Two seeds give two ids, up to 20
 * characters of seed.
 *
 * @param seed - A readable name for the tree (`'tree-main-1'`).
 * @returns The tree id.
 */
export const exampleTreeId = (seed: string): TreeId =>
  treeIdSchema.parse(
    [...new TextEncoder().encode(seed)]
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('')
      .padEnd(40, '0')
      .slice(0, 40),
  );

/**
 * A checkout id: `live`, or any other word a test names a linked checkout by (the format is opaque, at most 64
 * letters, digits and `. _ : -`).
 *
 * @param value - The checkout's name in the test (`'checkout-1'`).
 * @returns The checkout id.
 */
export const exampleCheckoutId = (value: string): CheckoutId => checkoutIdSchema.parse(value);
