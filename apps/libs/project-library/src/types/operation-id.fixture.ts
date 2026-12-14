/**
 * Well-formed operation ids for tests (testing policy: fixtures parse `examplePrefixedId`). A fixture names an id by a
 * readable seed of letters and digits, such as `testOperationId('create')`: one seed always gives one id.
 */

import { idPrefix } from '@taucad/ids';
import { examplePrefixedId } from '@taucad/ids/testing';
import { operationIdSchema } from '#types/pending-project-operation.types.js';
import type { OperationId } from '#types/pending-project-operation.types.js';

/**
 * An operation id named by `seed`.
 *
 * @param seed - Up to 21 letters or digits, not ending in 0, such as `'create'`.
 * @returns The operation id.
 */
export const testOperationId = (seed: string): OperationId =>
  operationIdSchema.parse(examplePrefixedId(idPrefix.operation, seed));
