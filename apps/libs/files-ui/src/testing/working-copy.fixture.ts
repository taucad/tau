/**
 * A working copy whose route key and cloud project differ, as every copy created since working copies does (route-key
 * cloud identity D5). Tests of a Tau Cloud call site mint one, so a site that sends the route key where the cloud
 * project belongs fails: a fixture that gives both one value cannot tell them apart.
 *
 * @module
 */
import { generateProjectId, generateWorkingCopyId } from '@taucad/project-core/project-id';
import type { ProjectId, WorkingCopyId } from '@taucad/project-core/project-id';
import { forgetWorkingCopies, rememberWorkingCopies } from '#filesystem/working-copy-row.js';

/** A minted working copy: its route key (`wc_` and 21 letters or digits) and its project (`proj_` and 21). @public */
export type WorkingCopyFixture = Readonly<{
  /** The `$project` route segment, the copy's device-local key. Never sent to the cloud. */
  routeKey: WorkingCopyId;
  /** The cloud project the copy holds. */
  projectId: ProjectId;
  /** Forget the copy's row again, so a later test resolves its key to nothing. */
  forget: () => void;
}>;

/**
 * Mint a working copy and remember its row in this realm, as a row read does: `cloudProjectOf(routeKey)` then names
 * `projectId`.
 *
 * @param options - `remember: false` mints the pair without remembering the row: the key's project is not known yet.
 * @returns The copy's two keys.
 * @public
 */
export const mintWorkingCopyFixture = (options: Readonly<{ remember?: boolean }> = {}): WorkingCopyFixture => {
  const routeKey = generateWorkingCopyId();
  const projectId = generateProjectId();
  if (options.remember !== false) {
    rememberWorkingCopies([
      {
        workingCopyId: routeKey,
        projectId,
        origin: 'created',
        backend: 'indexeddb',
        providerBasePath: `/projects/${routeKey}`,
      },
    ]);
  }
  return {
    routeKey,
    projectId,
    forget: () => {
      forgetWorkingCopies([routeKey]);
    },
  };
};
