/**
 * Well-formed workspace ids for tests (testing policy: fixtures parse `examplePrefixedId`). A fixture names a workspace
 * by a readable seed of letters and digits, such as `testWorkspaceId('one')`: one seed always gives one id.
 */

import { idPrefix } from '@taucad/ids';
import { examplePrefixedId } from '@taucad/ids/testing';
import { workspaceIdSchema } from '@taucad/project-core/workspace-id';
import type { WorkspaceId } from '@taucad/project-core/workspace-id';

/**
 * A workspace id named by `seed`: `testWorkspaceId('one')` is `wsp_one000000000000000000`.
 *
 * @param seed - Up to 21 letters or digits, not ending in 0, such as `'one'`.
 * @returns The workspace id.
 */
export const testWorkspaceId = (seed: string): WorkspaceId =>
  workspaceIdSchema.parse(examplePrefixedId(idPrefix.workspace, seed));
