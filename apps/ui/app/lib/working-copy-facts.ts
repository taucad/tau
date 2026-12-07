/**
 * What a working copy's revision status says about it for its device row (project identity blueprint OQ5, OQ7), kept
 * current from the one place the page observes that status: whether the copy's own git config names a cloud repository
 * (`cloudRemote`, which its library row's cloud mark reads), and whether it holds changes the cloud has not taken
 * (`unsyncedAtClose`). The store writes a fact only where it differs from the stored row, so the last value stored is
 * the one the copy held when its session ended, which is what the open's prompt for an away copy reads.
 *
 * @module
 */
import type { RevisionStatusProjection } from '@taucad/revisions';
import type { WorkingCopyId } from '@taucad/project-core/project-id';

/** A copy's facts as its status tells them; a field the status cannot tell yet is absent. @public */
export type WorkingCopyStatusFacts = Readonly<{ cloudRemote?: boolean; unsyncedAtClose?: boolean }>;

/**
 * Whether the cloud has taken every change of a copy that has a cloud remote. A refused credential with nothing waiting
 * has lost no work (D68, `isRefusedWhileBackedUp`); a deleted repository has, so it is not taken.
 */
const isTaken = ({ sync, projectDirty }: Pick<RevisionStatusProjection, 'sync' | 'projectDirty'>): boolean =>
  !projectDirty &&
  sync.pendingCount === 0 &&
  (sync.state === 'backedUp' ||
    (sync.state === 'failed' && (sync.reason === 'unauthorized' || sync.reason === 'forbidden')));

/**
 * Read a copy's facts from its status. Nothing is read while its remotes are still being read or a connection is
 * changing, since `none` is not yet "no remote" then; what the cloud has taken is not read while the open still checks.
 *
 * @param status - The copy's revision status.
 * @returns The facts it tells.
 * @public
 */
export const workingCopyFactsOf = (status: RevisionStatusProjection): WorkingCopyStatusFacts => {
  /* A host's frame is read as it arrived: one without both facets tells nothing. */
  const { remote, sync, registrySettled } = status as Partial<RevisionStatusProjection>;
  if (remote === undefined || sync === undefined || remote.reading === true) {
    return {};
  }
  const settled =
    remote.phase === 'connected' ||
    remote.phase === 'reconnectRequired' ||
    (remote.phase === 'none' && remote.kind === 'none');
  if (!settled) {
    return {};
  }
  if (remote.kind !== 'tau') {
    /* No cloud remote, as on a held byte copy whose remote was removed: the cloud has taken nothing from this copy, so
     * any work it holds — unrecorded changes, or any recorded version — is untaken. With neither known yet, it is not
     * read. */
    const holdsWork = status.projectDirty || sync.pendingCount > 0 || status.headRevisionId !== undefined;
    if (holdsWork) {
      return { cloudRemote: false, unsyncedAtClose: true };
    }
    return registrySettled === true ? { cloudRemote: false, unsyncedAtClose: false } : { cloudRemote: false };
  }
  return sync.state === 'checking'
    ? { cloudRemote: true }
    : { cloudRemote: true, unsyncedAtClose: !isTaken({ sync, projectDirty: status.projectDirty }) };
};

/** Whether two frames tell the same facts. */
const sameFacts = (left: WorkingCopyStatusFacts, right: WorkingCopyStatusFacts): boolean =>
  left.cloudRemote === right.cloudRemote && left.unsyncedAtClose === right.unsyncedAtClose;

/**
 * Keep each copy's row current with its status. Every frame that tells a fact is handed to the store, which compares it
 * with the stored row and writes only what differs: another tab, or a later session of the copy, may have stored other
 * facts since this tab last wrote, so this tab never assumes the store still holds what it wrote. The only frames
 * dropped are identical consecutive ones within this tab: the same frame again, or facts equal to a write still in
 * flight. One write per copy is in flight at a time; a frame that arrives during it is written once it settles. A write
 * that fails is reported, and the next frame writes again.
 *
 * @param write - Stores facts on rows (`setWorkingCopyFacts`), each only where it differs from the stored row.
 * @returns Records one status frame of the copy with this key.
 * @public
 */
export const createWorkingCopyFactsRecorder = (
  write: (facts: ReadonlyArray<Readonly<{ workingCopyId: WorkingCopyId } & WorkingCopyStatusFacts>>) => Promise<void>,
): ((workingCopyId: WorkingCopyId, status: RevisionStatusProjection) => void) => {
  type Copy = {
    lastFrame?: RevisionStatusProjection;
    inFlight?: WorkingCopyStatusFacts;
    next?: WorkingCopyStatusFacts;
  };
  const copies = new Map<WorkingCopyId, Copy>();
  const send = (workingCopyId: WorkingCopyId, copy: Copy, facts: WorkingCopyStatusFacts): void => {
    copy.inFlight = facts;
    // async-iife: bootstrap -- a status frame waits on no store write; the next frame retries one that failed.
    void (async (): Promise<void> => {
      try {
        await write([{ workingCopyId, ...facts }]);
      } catch (error) {
        console.warn(
          '[revisions] a working copy’s cloud facts could not be stored; the next status writes them',
          error,
        );
      }
      copy.inFlight = undefined;
      const { next } = copy;
      if (next !== undefined) {
        copy.next = undefined;
        send(workingCopyId, copy, next);
      }
    })();
  };
  return (workingCopyId, status) => {
    const copy = copies.get(workingCopyId) ?? {};
    copies.set(workingCopyId, copy);
    if (copy.lastFrame === status) {
      return;
    }
    copy.lastFrame = status;
    const facts = workingCopyFactsOf(status);
    if (facts.cloudRemote === undefined && facts.unsyncedAtClose === undefined) {
      return;
    }
    if (copy.inFlight === undefined) {
      send(workingCopyId, copy, facts);
    } else if (copy.next !== undefined || !sameFacts(facts, copy.inFlight)) {
      copy.next = facts;
    }
  };
};
