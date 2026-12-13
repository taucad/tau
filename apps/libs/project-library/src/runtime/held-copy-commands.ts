/**
 * The library's held-copy commands (project identity W9): **Make a separate project**, **Keep in sync**, the copied
 * folder's choice, and the start's resume of separations a crash cut short. `ProjectCommands` reads this module when
 * one of them runs, so none of it is in the interactive tier of a page that only lists or opens projects.
 *
 * @module
 */
import type { ProjectLocator } from '@taucad/filesystem';
import type { ScopedStorageClient } from '@taucad/fs-client/file-system-client';
import {
  getAllProjectFileSystemConfigs,
  getHeldWorkingCopyKeys,
  getProjectFileSystemConfig,
  getUpgradeDroppedWorkingCopies,
  listWorkspaces,
  settleUpgradeDroppedWorkingCopies,
} from '@taucad/files-ui/filesystem/handle-store';
import {
  abandonWorkingCopySeparation,
  keepWorkingCopyInSync,
  markWorkingCopyRollingBack,
  markWorkingCopySeparating,
  recordHeldChoices,
  separateWorkingCopy,
  settleWorkingCopyRollback,
} from '@taucad/files-ui/filesystem/held-copy-rows';
import type { HeldChoice, SeparatingTo, WorkingCopyRow } from '@taucad/files-ui/filesystem/working-copy-row';
import { parseCloudHold } from '@taucad/revisions';
import { WorkspaceDirectoryRequiredError } from '@taucad/ui-core/filesystem/workspace-errors';
import { withNamedLock } from '@taucad/ui-core/lib/named-lock';
import { generateProjectId, projectIdSchema as projectKeySchema } from '@taucad/project-core/project-id';
import type { ProjectId, WorkingCopyId } from '@taucad/project-core/project-id';
import {
  parseProjectIdentityBytes,
  projectIdentityPath,
  serializeProjectIdentity,
} from '@taucad/project-core/identity';
import {
  isMissingFile,
  readLocatorEvidence,
  resolveRouteKeys,
  routeLocatorOf,
  scopeOfLocator,
} from '#runtime/project-library-storage.js';
import { heldCopiesInFolder } from '#runtime/held-copy-folder.js';
import { copyEvidenceFiles } from '#runtime/working-copy-reconciliation.js';
import type { HeldCopyChoice, ProjectCommandsHost } from '#runtime/project-library-commands.js';

/** What the held-copy commands take from `ProjectCommands`: its host, and its note that a row changed. @internal */
export type HeldCopyContext = Readonly<{
  host: Pick<
    ProjectCommandsHost,
    | 'chatStore'
    | 'facade'
    | 'invalidateListing'
    | 'noteLibraryChanged'
    | 'readiedWorker'
    | 'releaseCopyState'
    | 'sessions'
    | 'whenDiscoveryReady'
  >;
  rowChanged: (key: WorkingCopyId) => void;
}>;

/**
 * Where a separation a crash cut short stands on disk (W9 review H1, M3): whether the row's directory is still there,
 * and the project the hold record in its `.git` names as the one the copy becomes. Read through the authority's scoped
 * reads, as the byte-copy evidence is.
 *
 * @param storage - The authority's physical-scope reads.
 * @param locator - Where the directory is.
 * @returns `gone` when the directory is not there, or its workspace no longer exists (W9 review N5); otherwise the
 *   project a hold record names, `undefined` when there is no record or it names none.
 * @throws Error When the directory's folder is not connected yet (its reads are refused), a read fails otherwise, or
 *   the record is one the revisions cannot parse: nothing is known.
 */
const readSeparationOnDisk = async (
  storage: Pick<ScopedStorageClient, 'readFile' | 'readShallowDirectory'>,
  locator: ProjectLocator,
): Promise<Readonly<{ gone: true }> | Readonly<{ gone: false; separated?: string }>> => {
  const scope = await scopeOfLocator(locator);
  if (scope === undefined) {
    /* Only a webaccess row whose workspace row was removed has no scope: its directory is not anywhere Tau reaches. */
    return { gone: true };
  }
  const directory = `/${locator.relativeDirectory}`;
  try {
    await storage.readShallowDirectory(directory, { scope });
  } catch (error) {
    if (isMissingFile(error)) {
      return { gone: true };
    }
    throw error;
  }
  let text: string;
  try {
    text = await storage.readFile(`${directory}/${copyEvidenceFiles.hold}`, {
      encoding: 'utf8',
      scope,
    });
  } catch (error) {
    if (isMissingFile(error)) {
      return { gone: false };
    }
    throw error;
  }
  /* Read as the revisions read it (W9 review): a record they cannot parse is not known to name anything, so nothing is
   * written over it and the mark stays for a later start. */
  const record = parseCloudHold(text);
  if (record.unreadable === true) {
    throw new Error(`This copy's hold record cannot be read; its separation was not finished: ${directory}`);
  }
  return record.separated === undefined ? { gone: false } : { gone: false, separated: record.separated };
};

/**
 * The project a copy's identity record names, `undefined` when there is none. A record that is there but cannot be
 * read or parsed throws (W9 review): it is never taken for none, which a separation's write would then replace. An
 * undo, which writes only over a record naming the project it undoes, takes one it cannot parse for none
 * (`unparseable-is-none`, W10 review): it never names that project, and a throw would keep the undo, and its row,
 * forever. A read that fails still throws, so the undo is retried.
 */
const namedOnDisk = async (
  context: HeldCopyContext,
  key: string,
  unparseable: 'throw' | 'unparseable-is-none' = 'throw',
): Promise<string | undefined> => {
  const fileManager = await context.host.facade();
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = await fileManager.recordFiles.readFile(`/projects/${key}/${projectIdentityPath}`);
  } catch (error) {
    if (isMissingFile(error)) {
      return undefined;
    }
    throw error;
  }
  try {
    return parseProjectIdentityBytes(bytes).projectId;
  } catch (error) {
    if (unparseable === 'unparseable-is-none') {
      return undefined;
    }
    throw error;
  }
};

/**
 * The lock a separation's identity write and **Keep in sync**'s choice over the mark take, across this origin's tabs
 * (W9 review): a tab never writes the new identity once another dropped the mark, and Keep in sync never drops the mark
 * of a separation whose identity is being written.
 */
const heldCopyLock = (key: string): string => `tau:held-copy:${key}`;

/**
 * Undo steps 3 and 4 of a separation whose mark was cleared after its identity was written (W9 review): the
 * directory's identity, its chats and its library state name the project the row still names, and a library state
 * written under a migrated row's next key is released.
 *
 * Owned or left whole (W10 review): the row records the undo in the transaction that reads it still holds its project
 * with no separation marked, and every reverse write runs under the lock a separation's identity write takes. A row
 * marked again, or separated since, belongs to that separation: nothing of it is undone, and its next key's state is
 * never released. The record is dropped only once identity, chats and state agree, so a start resumes an undo a crash
 * or a failed write cut short (`resumeSeparations`), as an undo, never as a separation. A row that records an undo is
 * never marked (`markWorkingCopySeparating`), so no separation's writes interleave with these.
 *
 * An identity record that is there but cannot be parsed names no project this undo wrote, so it is left as it is and the
 * undo goes on; one that cannot be read keeps the record for a later start (W10 review).
 *
 * @param context - The commands' host and row note.
 * @param row - The row as the caller read it.
 * @param undo - `undone`, the separation to undo (its mark), and `expected`: `recorded` when resumed from the row's
 *   record, `fresh` when the separation itself undoes its writes.
 */
const rollBackSeparation = async (
  context: HeldCopyContext,
  row: WorkingCopyRow,
  { undone, expected }: Readonly<{ undone: SeparatingTo; expected: 'recorded' | 'fresh' }>,
): Promise<void> => {
  const key = row.workingCopyId;
  const becomes = undone.projectId;
  const next = undone.workingCopyId ?? key;
  await withNamedLock(heldCopyLock(key), async () => {
    const owned = await markWorkingCopyRollingBack(key, undone, { from: row.projectId, expected });
    if (owned === undefined) {
      /* Another separation owns the copy (it dropped any record when it finished), the undo finished meanwhile, or the
       * row records another undo, which its own run settles: nothing is written, and no record is dropped. */
      return;
    }
    const fileManager = await context.host.facade();
    if ((await namedOnDisk(context, key, 'unparseable-is-none')) === becomes) {
      await fileManager.recordFiles.writeFile(
        `/projects/${key}/${projectIdentityPath}`,
        serializeProjectIdentity({ version: 1, projectId: row.projectId }),
      );
    }
    const chatStore = context.host.chatStore();
    for (const chat of (await chatStore?.getChatsForResource(key, { includeDeleted: true })) ?? []) {
      if (chat.resourceId === becomes) {
        // oxlint-disable-next-line no-await-in-loop -- one chat record after another, as the store writes them.
        await chatStore?.updateChat(key, chat.id, { resourceId: row.projectId });
      }
    }
    if (next === key) {
      const worker = await context.host.readiedWorker();
      await worker.setProjectLibraryProjectId(key, row.projectId);
    } else {
      await context.host.releaseCopyState(next);
    }
    await settleWorkingCopyRollback(key, becomes);
  });
};

/** Steps 3 to 6 of a separation, from a marked row; see `makeSeparateProject`. `undefined` when it was given up. */
const finishSeparation = async (context: HeldCopyContext, row: WorkingCopyRow): Promise<WorkingCopyRow | undefined> => {
  const separating = row.separating!;
  const becomes = separating.projectId;
  const key = row.workingCopyId;
  const fileManager = await context.host.facade();
  const identityPath = `/projects/${key}/${projectIdentityPath}`;
  const named = await namedOnDisk(context, key);
  if (named !== becomes) {
    if (named !== undefined && named !== row.projectId) {
      throw new Error(`This folder holds another project now; its separation was not finished: ${key}`);
    }
    /* The identity is written only while the copy's own hold record names this separation (W9 review H1): without
     * it, Keep in sync (or another client) released the copy to its original's cloud remote. A directory that is
     * gone is never written into (M3). Either way the separation is given up: the mark goes, the row keeps its
     * project and key, nothing is released, and a drop a pass planned for a gone directory applies. */
    /* A memory row is never held (W9 review N7): no discovery pass reads it, so it is never found a byte copy, and
     * `makeSeparateProject` refuses it, so its revisions never write a hold record. A mark on one is never owed and
     * is given up, as one whose record no longer names it is: nothing is written without the H1 check. */
    /* Under the lock Keep in sync takes, and with the mark read again just before the write (W9 review): a Keep in
     * sync chosen since this separation started dropped the mark, and nothing is written. */
    const written = await withNamedLock(heldCopyLock(key), async () => {
      const onDisk =
        row.backend === 'memory'
          ? undefined
          : await readSeparationOnDisk(fileManager.scopedStorage, routeLocatorOf(row));
      const current = onDisk === undefined ? undefined : await getProjectFileSystemConfig(key);
      if (
        onDisk === undefined ||
        onDisk.gone ||
        onDisk.separated !== becomes ||
        current?.separating?.projectId !== becomes
      ) {
        await abandonWorkingCopySeparation(key, becomes);
        return false;
      }
      await fileManager.recordFiles.writeFile(
        identityPath,
        serializeProjectIdentity({ version: 1, projectId: becomes }),
      );
      return true;
    });
    if (!written) {
      return undefined;
    }
  }
  const chatStore = context.host.chatStore();
  for (const chat of (await chatStore?.getChatsForResource(key, { includeDeleted: true })) ?? []) {
    if (chat.resourceId !== becomes) {
      // oxlint-disable-next-line no-await-in-loop -- one chat record after another, as the store writes them.
      await chatStore?.updateChat(key, chat.id, { resourceId: becomes });
    }
  }
  const worker = await context.host.readiedWorker();
  const next = separating.workingCopyId ?? key;
  /* Written under the next key before the row moves there, so a row never names a key with no library state. A key
   * that stays has its row's project set in place: a create keeps a row its key already has (W9 review). */
  const state = await worker.getProjectLibraryState(key);
  if (state !== undefined) {
    await (next === key
      ? worker.setProjectLibraryProjectId(key, becomes)
      : worker.createProjectLibraryState({ ...state, workingCopyId: next, projectId: becomes }));
  }
  if (next !== key) {
    const layout = await worker.getEditorState(key);
    if (layout !== undefined) {
      await worker.updateEditorState({ ...layout, workingCopyId: next });
    }
  }
  const separated = await separateWorkingCopy(key, separating);
  if (separated === undefined) {
    throw new Error(`Project locator not found: ${key}`);
  }
  /* The mark was cleared meanwhile (another tab chose Keep in sync): the row still names the original, so the
   * separation is not reported done, and what it wrote is undone so the directory, chats and state name the row's
   * project again; no start would finish a separation whose mark is gone (W9 review). */
  if (separated.projectId !== becomes) {
    /* A failed undo stays recorded on the row, and the next start resumes it (W10 review). */
    await rollBackSeparation(context, row, { undone: separating, expected: 'fresh' }).catch((error: unknown) => {
      console.warn('[ProjectManager] a separation kept in sync meanwhile is undone at the next start', error);
    });
    throw new Error(`This copy was kept in sync while it was being separated; open it again to choose: ${key}`);
  }
  if (next !== key) {
    /* The row moved: the old key's cleanup is recorded and retried at the next start, and never stops the handoff to
     * the new key (W9 review). */
    await releaseSeparatedKey(context, key, next).catch((error: unknown) => {
      console.warn('[ProjectManager] the separated copy’s old key could not be released yet', error);
    });
  }
  return separated;
};

/**
 * Step 6 of a separation (OQ22): the old key of a migrated row now names a project this directory left, so nothing
 * of it is kept. Its library state and layout moved before the row did; what it still holds goes as a permanent
 * delete's key goes, and the record of it is settled. A key a row holds again is never released.
 */
const releaseSeparatedKey = async (context: HeldCopyContext, from: WorkingCopyId, to: WorkingCopyId): Promise<void> => {
  const worker = await context.host.readiedWorker();
  const stillHeld = await getHeldWorkingCopyKeys([from]);
  if (stillHeld.has(from)) {
    await settleUpgradeDroppedWorkingCopies([from]);
    return;
  }
  /* A crash between the row's move and this release: the state is still under the old key, so it moves first. */
  const [state, moved] = await Promise.all([worker.getProjectLibraryState(from), worker.getProjectLibraryState(to)]);
  if (state !== undefined && moved === undefined) {
    const row = await getProjectFileSystemConfig(to);
    if (row !== undefined) {
      await worker.createProjectLibraryState({ ...state, workingCopyId: to, projectId: row.projectId });
    }
  }
  await context.host.releaseCopyState(from);
  await settleUpgradeDroppedWorkingCopies([from]);
};

/**
 * **Make a separate project** of one working copy, in place (project identity W9, OQ1, OQ22): the copy keeps its
 * directory, history, files and chats and becomes a new project under a fresh id, so it never syncs into the project
 * it was a copy of. In order, each step safe to stop after, and the whole convergent when run again:
 *
 * 1. `holdRevisions` (the copy's revision client) holds the copy, naming the project it becomes, removes its cloud
 *    remote and rotates its record devices: from here nothing reaches the original's cloud. It answers the project an
 *    earlier, unfinished separation named, so a retry never mints a second one;
 * 2. the row is marked with that project (and, for a migrated row, the minted key it moves to) before anything else
 *    changes: a discovery pass that finds the directory under either id keeps the row and its device state;
 * 3. the directory's identity record names the new project, and its chats' `resourceId` follow;
 * 4. a migrated row's library state and layout are written under its next key;
 * 5. the row takes the new project; a migrated row moves to its next key, its old key recorded (I15);
 * 6. what the old key still holds is released, as a permanent delete releases a key (composer records, disclosure,
 *    the app's route-keyed stores and evidence queues), and the record settled;
 * 7. the project's session closes, so its next open runs under the new id, and that open deletes the hold.
 *
 * A crash after step 2 is finished by the library's next start (`resumeSeparations`); before it, the copy stays held
 * and its choice is offered again. Step 3 runs only while the copy's own hold record still names the separation (or
 * its identity already does): a **Keep in sync** chosen since restored the original's cloud remote, and a directory
 * named for a new project with that remote would sync into the original. Such a separation, or one whose directory
 * is gone, is given up instead: the mark is cleared, and the row keeps its project, its key and its device state.
 * Step 3's check and write run under a lock Keep in sync's drop of the mark also takes; a mark cleared after the write
 * anyway (another client's Keep in sync) undoes steps 3 and 4, so no store names a project the row does not; the undo
 * is recorded on the row until it is done, so a start finishes one cut short (W10 review).
 *
 * @param context - The commands' host and row note.
 * @param routeKey - The copy's route key.
 * @param holdRevisions - The revisions half (`RevisionClient.separateCopy`): given the project to propose, it answers
 *   the project the copy becomes.
 * @returns The copy's keys afterwards.
 */
export const makeSeparateProject = async (
  context: HeldCopyContext,
  routeKey: WorkingCopyId,
  holdRevisions: (proposed: ProjectId) => Promise<ProjectId | void>,
): Promise<Readonly<{ workingCopyId: WorkingCopyId; projectId: ProjectId }>> => {
  await context.host.whenDiscoveryReady();
  const { routeId } = await resolveRouteKeys(routeKey);
  const before = await getProjectFileSystemConfig(routeId);
  if (before === undefined) {
    throw new Error(`Project locator not found: ${routeKey}`);
  }
  /* A memory row is never held (see `#finishSeparation`): nothing offers it this choice. */
  if (before.backend === 'memory') {
    throw new WorkspaceDirectoryRequiredError('unsupported');
  }
  /* An earlier separation's undo still recorded runs first: a row recording one is never marked, so its reverse writes
   * never interleave with this separation's (W10 review). */
  if (before.rollingBack !== undefined) {
    await rollBackSeparation(context, before, { undone: before.rollingBack, expected: 'recorded' });
  }
  const proposed = before.separating?.projectId ?? generateProjectId();
  const becomes = projectKeySchema.parse((await holdRevisions(proposed)) ?? proposed);
  const marked = await markWorkingCopySeparating(routeId, becomes);
  if (marked?.rollingBack !== undefined) {
    throw new Error(`An earlier separation of this copy is still being undone; choose again: ${routeKey}`);
  }
  if (marked?.separating === undefined) {
    throw new Error(`Project locator not found: ${routeKey}`);
  }
  const row = await finishSeparation(context, marked);
  if (row === undefined) {
    throw new Error(`This copy is no longer being separated: ${routeKey}`);
  }
  context.host.sessions()?.send({ type: 'close', routeKey, reason: 'user' });
  const fileManager = await context.host.facade();
  /* The separation is committed: a root pass that fails now (its provider changed under it) never turns it into a
   * failed choice that withholds the key the copy moved to. A new provider configures its roots from the rows, the
   * moved one included (W9 review). */
  await fileManager.workspace.syncProjectRoots().catch((error: unknown) => {
    console.warn('[ProjectManager] the separated copy’s roots are configured by the next root pass', error);
  });
  context.host.noteLibraryChanged();
  context.rowChanged(routeKey);
  return { workingCopyId: row.workingCopyId, projectId: becomes };
};

/**
 * Finish what a crash left of **Make a separate project** (W9): every row still marked is taken through the steps
 * after its mark, and every separated row's old key that still holds device state is released. Run at the library's
 * start; each step is idempotent, so a separation running meanwhile in another tab converges with it. Each row is
 * finished on its own, so one that fails stops no other row or release; the failures are thrown after.
 *
 * @param context - The commands' host and row note.
 */
export const resumeSeparations = async (context: HeldCopyContext): Promise<void> => {
  const rows = await getAllProjectFileSystemConfigs();
  const marked = rows.filter((row) => row.separating !== undefined);
  const undoing = rows.flatMap((row) => (row.rollingBack === undefined ? [] : [{ row, undone: row.rollingBack }]));
  const dropped = await getUpgradeDroppedWorkingCopies();
  const separated = dropped.flatMap((row) =>
    row.reason === 'separated' ? [{ from: row.workingCopyId, to: row.successor }] : [],
  );
  if (marked.length === 0 && separated.length === 0 && undoing.length === 0) {
    return;
  }
  /* Each row on its own: one that fails is left for the next start and stops no other (W9 review M3); the failures
   * are thrown once every row was tried, for the library to report. */
  const failures: unknown[] = [];
  const isolated = async (step: () => Promise<unknown>): Promise<void> => {
    try {
      await step();
    } catch (error) {
      failures.push(error);
    }
  };
  /* An undo first: a row recording one is never marked, so no row read here has both, and an undo that a stale read
   * names is not run again (`markWorkingCopyRollingBack`, W10 review). */
  for (const { row, undone } of undoing) {
    // oxlint-disable-next-line no-await-in-loop -- one unfinished undo after another; there is rarely one.
    await isolated(async () => rollBackSeparation(context, row, { undone, expected: 'recorded' }));
  }
  for (const row of marked) {
    // oxlint-disable-next-line no-await-in-loop -- one unfinished separation after another; there is rarely one.
    await isolated(async () => finishSeparation(context, row));
  }
  for (const { from, to } of separated) {
    // oxlint-disable-next-line no-await-in-loop -- see above.
    await isolated(async () => releaseSeparatedKey(context, from, to));
  }
  const fileManager = await context.host.facade();
  await fileManager.workspace.syncProjectRoots();
  context.host.noteLibraryChanged();
  context.host.invalidateListing();
  if (failures.length > 0) {
    throw failures.length === 1 ? failures[0] : new AggregateError(failures, 'Some separations were not finished.');
  }
};

/**
 * What the line of a held copy offers beyond its own two choices (project identity W9, OQ1 option B): the choice the
 * person recorded for the copy's folder, which the copy applies now that it opened held, and the copied folder it is
 * in when that folder holds at least two held copies, so the line can offer the choice once for all of them. A folder
 * is a connected workspace or a picked desktop folder (`heldCopiesInFolder`): the workspace layer keeps no durable
 * record that a workspace is a copy.
 *
 * @param context - The commands' host and row note.
 * @param routeKey - The held copy's route key; the caller has read that the copy is held.
 * @returns The recorded choice, and the folder's name with its held copies' keys, this copy first.
 */
export const heldCopyChoice = async (context: HeldCopyContext, routeKey: string): Promise<HeldCopyChoice> => {
  await context.host.whenDiscoveryReady();
  const { routeId } = await resolveRouteKeys(routeKey);
  const rows = await getAllProjectFileSystemConfigs();
  const own = rows.find((row) => row.workingCopyId === routeId);
  if (own === undefined) {
    return {};
  }
  /* A row a separation is under way on has no choice to apply: the separation is it (W9 review M1). */
  const choice = own.heldChoice === undefined || own.separating !== undefined ? {} : { choice: own.heldChoice };
  const fileManager = await context.host.facade();
  const copies = await heldCopiesInFolder(rows, routeId, async (row) =>
    row.backend === 'memory'
      ? undefined
      : readLocatorEvidence(fileManager.scopedStorage, row.projectId, routeLocatorOf(row)),
  );
  if (copies.length < 2) {
    return choice;
  }
  /* A copied folder is a connected workspace or a picked desktop folder (`copiedFolderKey`). */
  const path = own.backend === 'node' ? own.path : undefined;
  const workspaces = await listWorkspaces();
  const workspace = workspaces.find((candidate) =>
    own.backend === 'webaccess' ? candidate.workspaceId === own.workspaceId : candidate.path === path,
  );
  const name = workspace?.name ?? path?.split(/[/\\]/u).at(-1);
  const offered = rows.filter((row) => copies.includes(row.workingCopyId));
  const projects = new Set(offered.map((row) => row.projectId)).size;
  /* Read with the rows, before the hold evidence: a hold that ends after its evidence was read moves its token, and
   * the choice is then not recorded on it (W9 review). */
  const observed = Object.fromEntries(offered.map((row) => [row.workingCopyId, row.holdsEnded ?? 0]));
  return {
    ...choice,
    folder: { name: name ?? 'this folder', copies, projects, observed },
  };
};

/**
 * **Keep in sync** for a held copy (project identity W9, OQ1, OQ19): the row first drops any separation mark, so a
 * separation a crash cut short is never finished on a copy that syncs with its original again (W9 review N1), unless
 * the directory's identity already names it: that separation is past the choice, its mark stays for the next start,
 * and the revision client refuses the release; then
 * `releaseHold` (the copy's revision client, `RevisionClient.keepInSync`) restores the copy's cloud remote and deletes
 * its hold record; then the row drops any recorded choice, so none recorded for its folder applies to it later, and
 * any mark set since, which it records as an undo the next start runs (W10 review).
 *
 * Once the hold is released the person's choice is made: a failure of the last row step is logged, not thrown (W9
 * review N6). The row's mark is already gone, and a recorded choice applies only to a copy found held.
 *
 * @param context - The commands' host and row note.
 * @param routeKey - The copy's route key.
 * @param releaseHold - The revisions half.
 */
export const keepInSync = async (
  context: HeldCopyContext,
  routeKey: WorkingCopyId,
  releaseHold: () => Promise<void>,
): Promise<void> => {
  const { routeId } = await resolveRouteKeys(routeKey);
  /* A separation whose identity is written already is past the choice: its mark stays for the next start to finish,
   * and the revision client refuses this release (W9 review). Read and dropped under the lock a separation's identity
   * write takes, so the two never interleave. */
  await withNamedLock(heldCopyLock(routeId), async () => {
    const current = await getProjectFileSystemConfig(routeId);
    const marked = current?.separating;
    if (marked !== undefined && (await namedOnDisk(context, routeId)) !== marked.projectId) {
      await abandonWorkingCopySeparation(routeId, marked.projectId);
    }
  });
  await releaseHold();
  try {
    await keepWorkingCopyInSync(routeId);
  } catch (error) {
    console.warn('[ProjectManager] the copy was kept in sync; its row could not be settled', error);
  }
  context.rowChanged(routeKey);
};

/**
 * Record the person's choice on every held copy of a copied folder, in one transaction (W9).
 *
 * @param copies - The held copies' keys, as `heldCopyChoice` answered them.
 * @param choice - **Keep in sync** or **Make a separate project**.
 * @param observed - The copies' hold tokens as offered; a copy whose hold ended since is skipped.
 * @returns The keys it was recorded on.
 */
export const recordHeldChoice = async (
  copies: readonly WorkingCopyId[],
  choice: HeldChoice,
  observed?: Readonly<Record<string, number>>,
): Promise<WorkingCopyId[]> => recordHeldChoices(copies, choice, observed);
