/**
 * Well-formed revision kinds for tests: a fixture names a checkout by a readable seed, such as
 * `testCheckoutId('checkout-1')`, which the checkout id kind parses as it is, and a project by a seed it pads.
 */

import { checkoutIdSchema } from '@taucad/project-core/checkout-id';
import type { CheckoutId } from '@taucad/project-core/checkout-id';
import { projectIdSchema } from '@taucad/project-core/project-id';
import type { ProjectId } from '@taucad/project-core/project-id';

/**
 * A checkout id. A checkout id is an opaque word, so a readable name such as `'live'` or `'checkout-1'` is itself
 * well formed; this parses it.
 *
 * @param name - The checkout's id, such as `'checkout-1'`.
 * @returns The checkout id.
 */
export const testCheckoutId = (name: string): CheckoutId => checkoutIdSchema.parse(name);

/**
 * A project id: `proj_` and the seed's letters and digits, padded to the kind's length with `0` and ending in `1`, so
 * `testProjectId('p')` reads as `proj_p00000000000000000001`. A seed that already is a project id is kept.
 *
 * @param seed - A project id, or up to 20 letters or digits, such as `'p'`; other characters are dropped.
 * @returns The project id.
 */
export const testProjectId = (seed: string): ProjectId => {
  const project = projectIdSchema.safeParse(seed);
  return project.success
    ? project.data
    : projectIdSchema.parse(`proj_${seed.replaceAll(/[^\dA-Za-z]/gu, '').padEnd(20, '0')}1`);
};
