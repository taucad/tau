/**
 * Well-formed filesystem kinds for tests (testing policy: fixtures parse an owner's kind). A fixture names a workspace
 * or a tab by a readable seed of letters and digits, such as `exampleWorkspaceId('alpha')`, and a checkout by its own
 * name, such as `exampleCheckoutId('candidate')`: one seed always gives one id.
 */

import { operationIdSchema } from '@taucad/project-core/operation-id';
import type { OperationId } from '@taucad/project-core/operation-id';
import { idPrefix } from '@taucad/ids';
import { examplePrefixedId } from '@taucad/ids/testing';
import { checkoutIdSchema } from '@taucad/project-core/checkout-id';
import type { CheckoutId } from '@taucad/project-core/checkout-id';
import { workspaceIdSchema } from '@taucad/project-core/workspace-id';
import type { WorkspaceId } from '@taucad/project-core/workspace-id';
import { tabIdSchema } from '#tab-id.js';
import type { TabId } from '#tab-id.js';

/**
 * A workspace id named by `seed`: `exampleWorkspaceId('alpha')` is `wsp_alpha0000000000000000`.
 *
 * @param seed - Up to 21 letters or digits, not ending in 0.
 * @returns The workspace id.
 */
export const exampleWorkspaceId = (seed: string): WorkspaceId =>
  workspaceIdSchema.parse(examplePrefixedId(idPrefix.workspace, seed));

/**
 * A tab id named by `seed`: `exampleTabId('a')` is `tab_a00000000000000000000`.
 *
 * @param seed - Up to 21 letters or digits, not ending in 0.
 * @returns The tab id.
 */
export const exampleTabId = (seed: string): TabId => tabIdSchema.parse(examplePrefixedId(idPrefix.tab, seed));

/**
 * A checkout id. A checkout id is an opaque word, so a readable name such as `'candidate'` is itself well formed.
 *
 * @param name - The checkout's id.
 * @returns The checkout id.
 */
export const exampleCheckoutId = (name: string): CheckoutId => checkoutIdSchema.parse(name);

/**
 * An operation id for a test: `op_` and the seed's letters and digits, padded.
 *
 * @param seed - Up to 21 letters or digits, not ending in 0; other characters are dropped.
 * @returns The operation id.
 */
export const exampleOperationId = (seed: string): OperationId =>
  operationIdSchema.parse(examplePrefixedId(idPrefix.operation, seed.replaceAll(/[^\dA-Za-z]/gu, '')));
