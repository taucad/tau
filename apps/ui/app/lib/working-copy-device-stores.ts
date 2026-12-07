/**
 * What this app keeps on the device by a working copy's key outside the library's worker (project identity W5, audit
 * row 19), and its release. The library releases a key when its copy goes for good: a permanent delete, a row a
 * discovery pass drops, and the key a migrated row leaves on **Make a separate project** (W9, OQ22). A minted key is
 * never reused, and a migrated key names a project the directory left, so nothing here is kept for it.
 *
 * @module
 */
import { githubProjectBinding } from '@taucad/ui-core/lib/github-project-binding';

/** The workbench's *Switch* pin, by the route's key (`chat-revisions-pin.ts`). @public */
export const revisionPinStorageKey = (workingCopyId: string): string => `tau:revisions-pin:${workingCopyId}`;

/** The Print pane's selected machine, by the route's key (`use-machines-selection.ts`). @public */
export const machineSelectionStorageKey = (workingCopyId: string): string =>
  `tau:print:selected-machine:${workingCopyId}`;

/**
 * The copy's agent-evidence queues, one IndexedDB database each (`@taucad/agent-host-ui`'s `agent-host-evidence.ts`,
 * whose `defaultStore` names them so). @public
 */
export const evidenceDatabaseNames = (workingCopyId: string): readonly string[] => [
  `tau-agent-evidence:${workingCopyId}`,
  `tau-agent-evidence-feedback:${workingCopyId}`,
];

/**
 * Release everything this app keeps by one working copy's key: its GitHub binding, revisions pin and machine selection,
 * and its agent-evidence databases. Storage that is absent or refuses releases nothing and throws nothing; a database a
 * worker still holds open is deleted once it closes.
 *
 * @param workingCopyId - The key.
 * @public
 */
export const releaseWorkingCopyDeviceStores = (workingCopyId: string): void => {
  try {
    githubProjectBinding.remove(workingCopyId);
    globalThis.localStorage.removeItem(revisionPinStorageKey(workingCopyId));
    globalThis.localStorage.removeItem(machineSelectionStorageKey(workingCopyId));
  } catch {
    /* A private window or cleared site data: nothing was kept. */
  }
  if (typeof indexedDB === 'undefined') {
    return;
  }
  for (const name of evidenceDatabaseNames(workingCopyId)) {
    try {
      indexedDB.deleteDatabase(name);
    } catch {
      /* A refused delete leaves an unsent queue the next release asks for again. */
    }
  }
};
