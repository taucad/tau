/**
 * What a working copy's revision status says about it for its device row (project identity blueprint OQ5, OQ7), kept
 * current from the one place the page observes that status: whether the copy's own git config names a cloud repository
 * (`cloudRemote`, which its library row's cloud mark reads), and whether it holds changes the cloud has not taken
 * (`unsyncedAtClose`). Each is written only when it changes, so the last value stored is the one the copy held when its
 * session ended, which is what the open's prompt for an away copy reads.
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
  const { remote, sync } = status as Partial<RevisionStatusProjection>;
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
    /* No remote, or one that is not the cloud: there is nothing the cloud could take. */
    return { cloudRemote: false, unsyncedAtClose: false };
  }
  return sync.state === 'checking'
    ? { cloudRemote: true }
    : { cloudRemote: true, unsyncedAtClose: !isTaken({ sync, projectDirty: status.projectDirty }) };
};

/**
 * Keep each copy's row current with its status: the facts are written when they first become known and again only
 * when one changes. A write that fails is forgotten, so the next status writes it again.
 *
 * @param write - Stores facts on rows (`setWorkingCopyFacts`), each only where it differs from the stored row.
 * @returns Records one status frame of the copy with this key.
 * @public
 */
export const createWorkingCopyFactsRecorder = (
  write: (facts: ReadonlyArray<Readonly<{ workingCopyId: WorkingCopyId } & WorkingCopyStatusFacts>>) => Promise<void>,
): ((workingCopyId: WorkingCopyId, status: RevisionStatusProjection) => void) => {
  const written = new Map<WorkingCopyId, WorkingCopyStatusFacts>();
  return (workingCopyId, status) => {
    const facts = workingCopyFactsOf(status);
    const last = written.get(workingCopyId) ?? {};
    const next = { ...last, ...facts };
    if (next.cloudRemote === last.cloudRemote && next.unsyncedAtClose === last.unsyncedAtClose) {
      return;
    }
    written.set(workingCopyId, next);
    // async-iife: bootstrap -- a status frame waits on no store write; the next frame retries one that failed.
    void (async (): Promise<void> => {
      try {
        await write([{ workingCopyId, ...facts }]);
      } catch (error) {
        if (written.get(workingCopyId) === next) {
          written.set(workingCopyId, last);
        }
        console.warn(
          '[revisions] a working copy’s cloud facts could not be stored; the next status writes them',
          error,
        );
      }
    })();
  };
};
