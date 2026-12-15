/**
 * Well-formed revision kinds for tests: a fixture names a checkout by a readable seed, such as
 * `testCheckoutId('checkout-1')`, which the checkout id kind parses as it is.
 */

import { checkoutIdSchema } from '@taucad/project-core/checkout-id';
import type { CheckoutId } from '@taucad/project-core/checkout-id';

/**
 * A checkout id. A checkout id is an opaque word, so a readable name such as `'live'` or `'checkout-1'` is itself
 * well formed; this parses it.
 *
 * @param name - The checkout's id, such as `'checkout-1'`.
 * @returns The checkout id.
 */
export const testCheckoutId = (name: string): CheckoutId => checkoutIdSchema.parse(name);
