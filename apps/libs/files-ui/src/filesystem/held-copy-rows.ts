/**
 * The writes of a held copy's row (project identity W9): **Make a separate project**'s mark and row move, the choice
 * recorded once for a copied folder, **Keep in sync**'s settle and a separation given up. Only the held-copy commands
 * write them, read when one runs, so none of it is in the interactive tier of a page that only lists or opens projects.
 * They write the `tau-fs-handles` database through `handle-store.ts`, which owns it.
 *
 * @module
 */
import { generateWorkingCopyId } from '@taucad/project-core/project-id';
import type { ProjectId, WorkingCopyId } from '@taucad/project-core/project-id';
import {
  metaStoreName,
  readRequest,
  readWorkingCopyRow,
  upgradeDroppedMetaKey,
  waitForTransaction,
  withDb,
  withProjectRootConfigurationMutation,
  workingCopiesStoreName,
} from '#filesystem/handle-store.js';
import {
  copiedFolderKey,
  forgetWorkingCopies,
  nextHoldsEnded,
  rememberWorkingCopies,
} from '#filesystem/working-copy-row.js';
import type { HeldChoice, SeparatingTo, WorkingCopyRow } from '#filesystem/working-copy-row.js';

/**
 * Mark **Make a separate project** under way on one row (project identity W9, OQ22, I15), before the directory's
 * identity names the new project: the row keeps its project id and key, and records the project it becomes and, for a
 * migrated row whose key is the project id it leaves, the minted key it moves to. A discovery pass that then finds the
 * directory holding either id keeps the row and its device state (`reconcileWorkingCopies`), and a pass that planned a
 * drop before the mark applies none to a row it finds marked (`applyDiscovery`). A choice recorded for the copy's
 * folder is dropped in the same write, so a recorded **Keep in sync** never applies under a separation. Idempotent: a row already marked
 * keeps the key it was given, so a retried separation moves the row to one key. A row recording the undo of an earlier
 * separation (`rollingBack`) is never marked: that undo is run first, so its reverse writes never interleave with a new
 * separation's into the same project (W10 review).
 *
 * @param workingCopyId - The row's key.
 * @param becomes - The project the copy becomes.
 * @returns The row as stored, unmarked when it records an undo, or `undefined` when no row has the key.
 * @public
 */
export async function markWorkingCopySeparating(
  workingCopyId: WorkingCopyId,
  becomes: ProjectId,
): Promise<WorkingCopyRow | undefined> {
  const marked = await withProjectRootConfigurationMutation(async () =>
    withDb(async (db) => {
      const tx = db.transaction(workingCopiesStoreName, 'readwrite');
      const done = waitForTransaction(tx);
      const store = tx.objectStore(workingCopiesStoreName);
      const stored: unknown = await readRequest(store.get(workingCopyId));
      const row = readWorkingCopyRow(stored);
      if (row?.rollingBack !== undefined) {
        await done;
        return row;
      }
      if (row === undefined) {
        await done;
        return undefined;
      }
      const rekeyed = (row.workingCopyId as string) === row.projectId;
      const successor = row.separating?.workingCopyId ?? (rekeyed ? generateWorkingCopyId() : undefined);
      /* A choice recorded for the copy's folder no longer applies: the separation is the choice now (W9 review M1). */
      const { heldChoice: _choice, ...kept } = stored as Record<string, unknown>;
      const next = {
        ...kept,
        separating: { projectId: becomes, ...(successor === undefined ? {} : { workingCopyId: successor }) },
      };
      store.put(next);
      await done;
      return readWorkingCopyRow(next);
    }),
  );
  if (marked !== undefined) {
    rememberWorkingCopies([marked]);
  }
  return marked;
}

/**
 * Finish **Make a separate project** on one marked row (project identity W9, OQ22): the row takes the project it was
 * marked to become, and keeps its directory. A row keyed by its own key keeps it, so the device state its key names
 * stays with it. A migrated row's key is the project id it is leaving, so it moves to the key the mark gave it in the
 * same transaction (I15); it stays a `discovered` row, as a copy found on this device, and its old key is recorded,
 * marked `reason: 'separated'`, until the library releases what is still stored under it, so a crash before that
 * release leaves it reachable (`getUpgradeDroppedWorkingCopies`). The row's byte-copy hold and cloud facts are dropped:
 * the copy's own hold record decides, and it has no cloud remote now. So is a choice recorded for its folder: the
 * separation applied it, or the person chose for this copy alone. A row that is not marked, or no longer holds the
 * key, is answered as it is stored (a retry after the move finds the moved row by the mark's key).
 *
 * @param workingCopyId - The row's key when it was marked.
 * @param separating - The mark.
 * @returns The row as stored afterwards, or `undefined` when neither key holds a row.
 * @public
 */
export async function separateWorkingCopy(
  workingCopyId: WorkingCopyId,
  separating: SeparatingTo,
): Promise<WorkingCopyRow | undefined> {
  const separated = await withProjectRootConfigurationMutation(async () =>
    withDb(async (db) => {
      const tx = db.transaction([workingCopiesStoreName, metaStoreName], 'readwrite');
      const done = waitForTransaction(tx);
      const store = tx.objectStore(workingCopiesStoreName);
      const stored: unknown = await readRequest(store.get(workingCopyId));
      const row = readWorkingCopyRow(stored);
      if (row?.separating === undefined || row.separating.projectId !== separating.projectId) {
        const moved =
          row ??
          (separating.workingCopyId === undefined
            ? undefined
            : readWorkingCopyRow(await readRequest(store.get(separating.workingCopyId))));
        await done;
        return moved;
      }
      const successor = row.separating.workingCopyId;
      const {
        cloudHeld: _held,
        unsyncedAtClose: _unsynced,
        separating: _separating,
        heldChoice: _choice,
        /* This separation owns the copy now: an earlier one's undo no longer applies (W10 review). */
        rollingBack: _undo,
        ...kept
      } = stored as Record<string, unknown>;
      const next = {
        ...kept,
        projectId: separating.projectId,
        cloudRemote: false,
        holdsEnded: nextHoldsEnded(stored as Record<string, unknown>),
        ...(successor === undefined ? {} : { workingCopyId: successor, origin: 'discovered' }),
      };
      if (successor !== undefined) {
        store.delete(workingCopyId);
        const meta = tx.objectStore(metaStoreName);
        const recorded: unknown = await readRequest(meta.get(upgradeDroppedMetaKey));
        const rows: unknown =
          typeof recorded === 'object' && recorded !== null ? Reflect.get(recorded, 'rows') : undefined;
        const earlier: unknown[] = Array.isArray(rows) ? rows : [];
        const { separating: _mark, ...left } = row;
        meta.put({
          key: upgradeDroppedMetaKey,
          rows: [...earlier, { ...left, reason: 'separated', successor }],
        });
      }
      store.put(next);
      await done;
      return readWorkingCopyRow(next);
    }),
  );
  if (separated !== undefined) {
    if ((separated.workingCopyId as string) !== workingCopyId) {
      forgetWorkingCopies([workingCopyId]);
    }
    rememberWorkingCopies([separated]);
  }
  return separated;
}

/**
 * Record the person's choice for held copies, once for a whole copied folder (project identity W9, OQ1 option B): every
 * row in one transaction, each stored value spread so a field this build does not know stays (FW7 review R1). A key
 * with no row, a row a separation is already under way on, or a row no longer in the folder of the first copy (the
 * open copy the line offered the choice on, W9 review) is skipped. Each copy applies the choice at its next
 * open, only while it is held (`keepWorkingCopyInSync` or the separation clears it then; `recordWorkingCopyOpened`
 * clears it on a copy found not held). With the hold tokens the copies were offered with, a row whose hold ended since
 * (its `holdsEnded` moved on) is skipped too, so a choice made for that hold never applies to a later one (W9 review).
 *
 * @param workingCopyIds - The held copies' keys.
 * @param choice - **Keep in sync** or **Make a separate project**.
 * @param observed - Each copy's `holdsEnded` when it was offered (absent is none); omitted, no token is compared.
 * @returns The keys the choice was recorded on.
 * @public
 */
export async function recordHeldChoices(
  workingCopyIds: readonly WorkingCopyId[],
  choice: HeldChoice,
  observed?: Readonly<Record<string, number>>,
): Promise<WorkingCopyId[]> {
  if (workingCopyIds.length === 0) {
    return [];
  }
  const recorded = await withDb(async (db) => {
    const tx = db.transaction(workingCopiesStoreName, 'readwrite');
    const done = waitForTransaction(tx);
    const store = tx.objectStore(workingCopiesStoreName);
    const rows: WorkingCopyRow[] = [];
    /* The folder the line offered the choice for: the open copy's, read in this transaction. */
    let folder: string | undefined;
    for (const [index, workingCopyId] of [...new Set(workingCopyIds)].entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one transaction: each row is read before it is rewritten.
      const stored: unknown = await readRequest(store.get(workingCopyId));
      const row = readWorkingCopyRow(stored);
      if (index === 0 && row !== undefined) {
        folder = copiedFolderKey(row);
      }
      if (
        row === undefined ||
        row.separating !== undefined ||
        copiedFolderKey(row) !== folder ||
        (observed !== undefined && (row.holdsEnded ?? 0) !== (observed[workingCopyId] ?? 0))
      ) {
        continue;
      }
      const next = {
        ...(stored as Record<string, unknown>),
        heldChoice: choice,
      };
      store.put(next);
      const read = readWorkingCopyRow(next);
      if (read !== undefined) {
        rows.push(read);
      }
    }
    await done;
    return rows;
  });
  rememberWorkingCopies(recorded);
  return recorded.map((row) => row.workingCopyId);
}

/* Rewrite one stored row in one transaction, the stored value spread so a field this build does not know stays. */
const rewriteWorkingCopyRow = async (
  workingCopyId: WorkingCopyId,
  change: (stored: Record<string, unknown>, row: WorkingCopyRow) => Record<string, unknown> | undefined,
): Promise<WorkingCopyRow | undefined> => {
  const rewritten = await withProjectRootConfigurationMutation(async () =>
    withDb(async (db) => {
      const tx = db.transaction(workingCopiesStoreName, 'readwrite');
      const done = waitForTransaction(tx);
      const store = tx.objectStore(workingCopiesStoreName);
      const stored: unknown = await readRequest(store.get(workingCopyId));
      const row = readWorkingCopyRow(stored);
      const next = row === undefined ? undefined : change(stored as Record<string, unknown>, row);
      if (next !== undefined) {
        store.put(next);
      }
      await done;
      return next === undefined ? undefined : readWorkingCopyRow(next);
    }),
  );
  if (rewritten !== undefined) {
    rememberWorkingCopies([rewritten]);
  }
  return rewritten;
};

/**
 * **Keep in sync** was applied to a held copy (W9): the row drops any separation mark and any recorded choice. The
 * copy is its original's again, so a separation a crash cut short must never be finished on it (the library's next
 * start would otherwise name a new project in a directory whose cloud remote is the original's), and no recorded
 * choice may apply to it later. Its hold token moves on (`holdsEnded`), so a folder's choice offered while it was held
 * is not recorded on it after (W9 review).
 *
 * A mark still there is dropped as an undo to run (`rollingBack`), in the same write (W10 review): the separation may
 * have written the new identity already, and a crash of its tab before its own undo records anything would leave the
 * directory naming a project the row does not, with the original's cloud remote restored. The undo rewrites only what
 * names the separated project, so one recorded for a separation that wrote nothing changes nothing; the library's next
 * start runs it and drops the record (`resumeSeparations`).
 *
 * @param workingCopyId - The copy's key.
 * @returns The row as stored, or `undefined` when no row has the key.
 * @public
 */
export async function keepWorkingCopyInSync(workingCopyId: WorkingCopyId): Promise<WorkingCopyRow | undefined> {
  /* Always written: the hold ended, so a folder's choice offered for it is never recorded after (W9 review). */
  return rewriteWorkingCopyRow(workingCopyId, (stored, row) => {
    const { separating: _mark, heldChoice: _choice, ...kept } = stored;
    /* A row recording an undo is never marked (`markWorkingCopySeparating`), so a mark never overwrites one. */
    const undo = row.separating === undefined ? {} : { rollingBack: row.separating };
    return { ...kept, ...undo, holdsEnded: nextHoldsEnded(stored) };
  });
}

/**
 * Give up a separation that can no longer be finished (W9): the row drops its mark when the mark names `becomes`, and
 * keeps its key, its project id and every device state its key holds. Nothing is released.
 *
 * @param workingCopyId - The row's key.
 * @param becomes - The project the mark names.
 * @returns The row as stored, or `undefined` when no row carries that mark.
 * @public
 */
export async function abandonWorkingCopySeparation(
  workingCopyId: WorkingCopyId,
  becomes: ProjectId,
): Promise<WorkingCopyRow | undefined> {
  return rewriteWorkingCopyRow(workingCopyId, (stored, row) => {
    if (row.separating?.projectId !== becomes) {
      return undefined;
    }
    const { separating: _mark, ...kept } = stored;
    return kept;
  });
}

/**
 * Record that a separation whose mark was cleared after it wrote is being undone (W10 review), in the transaction that
 * reads who owns the copy: only while the row still holds the project it held before (`from`) and no separation is
 * marked on it. A row marked again, or separated since, belongs to that separation, whose state is never undone.
 * Idempotent: a row already recording this undo keeps it, so a start resumes it.
 *
 * Checked against what the caller read (W10 review): an undo a start resumes from its snapshot of the rows (`recorded`)
 * runs only while the row still records it, so one finished meanwhile is not recorded again; a fresh undo (`fresh`)
 * runs only while the row records no undo or this one (Keep in sync records it when it drops the mark), so it never
 * overwrites a different, earlier one.
 *
 * @param workingCopyId - The row's key.
 * @param undone - The separation's mark: the project it named and a migrated row's next key.
 * @param owner - What the caller read: `from`, the project the row holds, and `expected`, `recorded` for an undo read
 *   from the row's record or `fresh` for one its separation starts.
 * @returns The row as stored, or `undefined` when another separation owns the copy, the record is not as expected, or no
 *   row has the key.
 * @public
 */
export async function markWorkingCopyRollingBack(
  workingCopyId: WorkingCopyId,
  undone: SeparatingTo,
  { from, expected }: Readonly<{ from: ProjectId; expected: 'recorded' | 'fresh' }>,
): Promise<WorkingCopyRow | undefined> {
  return rewriteWorkingCopyRow(workingCopyId, (stored, row) => {
    const recorded = row.rollingBack;
    const asExpected = recorded?.projectId === undone.projectId || (expected === 'fresh' && recorded === undefined);
    if (row.separating !== undefined || row.projectId !== from || !asExpected) {
      return undefined;
    }
    return { ...stored, rollingBack: recorded ?? undone };
  });
}

/**
 * Drop the record of an undone separation (W10 review) once the directory's identity, its chats and its library state
 * name the row's project again, or once another separation owns the copy. Only a record naming `undone` is dropped.
 *
 * @param workingCopyId - The row's key.
 * @param undone - The project the undone separation named.
 * @returns The row as stored, or `undefined` when no row carries that record.
 * @public
 */
export async function settleWorkingCopyRollback(
  workingCopyId: WorkingCopyId,
  undone: ProjectId,
): Promise<WorkingCopyRow | undefined> {
  return rewriteWorkingCopyRow(workingCopyId, (stored, row) => {
    if (row.rollingBack?.projectId !== undone) {
      return undefined;
    }
    const { rollingBack: _undo, ...kept } = stored;
    return kept;
  });
}
