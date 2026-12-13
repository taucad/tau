/**
 * The copied folder a held copy is in, for the choice a person makes once for the whole folder (project identity W9,
 * OQ1 option B). Only the held line's commands read it, when the line asks (`held-copy-commands.ts`).
 *
 * @module
 */
import type { WorkingCopyId } from '@taucad/project-core/project-id';
import { copiedFolderKey } from '@taucad/files-ui/filesystem/working-copy-row';
import type { WorkingCopyRow } from '@taucad/files-ui/filesystem/working-copy-row';
import type { CopyEvidence } from '#runtime/working-copy-reconciliation.js';

/*
 * The copied folder a held copy is in, for the choice a person makes once for the whole folder (project identity W9,
 * OQ1 option B: "for a whole folder that was copied, W9 offers the choice once for the folder").
 *
 * The workspace layer gives a copied folder a new workspace id when it is connected (reconnect blueprint I2), but it
 * keeps no durable record that the workspace is a copy: `minted` is answered once and never stored, and a new folder is
 * minted the same way. So a folder is recognised by what it holds: a connected workspace, or a folder picked on the
 * desktop, holding at least two held copies. Home and the browser's own stores are never a copied folder.
 *
 * A copy is held when its row still carries the byte-copy hold it was registered with (it has not opened here), or
 * when its own `.git` holds a hold record. Evidence that cannot be read is not counted: the choice is recorded only for
 * copies known to be held, and each copy applies it only while its open finds it held.
 */

/**
 * The held copies in the folder of one held copy: that copy first, then every other copy in the same folder that is
 * held. A row a separation is under way on is not offered the choice again.
 *
 * @param rows - Every working-copy row.
 * @param own - The held copy the person is choosing for; the caller knows it is held.
 * @param readEvidence - Reads a copy's own `.git` evidence; `undefined` when it could not be read.
 * @returns The keys, `own` first; empty when `own` is in no copied folder.
 */
export const heldCopiesInFolder = async (
  rows: readonly WorkingCopyRow[],
  own: WorkingCopyId,
  readEvidence: (row: WorkingCopyRow) => Promise<CopyEvidence | undefined>,
): Promise<WorkingCopyId[]> => {
  const self = rows.find((row) => row.workingCopyId === own);
  const folder = self === undefined ? undefined : copiedFolderKey(self);
  if (folder === undefined) {
    return [];
  }
  const others = rows.filter(
    (row) => row.workingCopyId !== own && row.separating === undefined && copiedFolderKey(row) === folder,
  );
  const held = await Promise.all(
    others.map(async (row) => {
      if (row.cloudHeld !== undefined) {
        return true;
      }
      const evidence = await readEvidence(row);
      return evidence?.held === true;
    }),
  );
  return [own, ...others.filter((_, index) => held[index]).map((row) => row.workingCopyId)];
};
