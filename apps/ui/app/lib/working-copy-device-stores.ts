/**
 * What this app keeps on the device by a working copy's key outside the library's worker (project identity W5, audit
 * row 19), and its release. The library releases a key when its copy goes for good: a permanent delete, a row a
 * discovery pass drops, and the key a migrated row leaves on **Make a separate project** (W9, OQ22). A minted key is
 * never reused, and a migrated key names a project the directory left, so nothing here is kept for it.
 *
 * @module
 */
import type { WorkingCopyId } from '@taucad/project-core/project-id';
import { githubProjectBinding } from '@taucad/ui-core/lib/github-project-binding';
import { loadCode } from '@taucad/ui-core/lib/code-loading';

/** The workbench's *Switch* pin is stored at this prefix and the route's key (`chat-revisions-pin.ts`). @public */
export const revisionPinStoragePrefix = 'tau:revisions-pin:';

/**
 * The Print pane's selected machine is stored at this prefix and the JSON pair of the host authority and the route's
 * key (`use-machines-selection.ts`). @public
 */
export const machineSelectionStoragePrefix = 'tau:print:selected-machine:';

/* Every machine selection stored for this key, on any host authority. */
const machineSelectionKeysOf = (storage: Storage, workingCopyId: WorkingCopyId): readonly string[] => {
  const keys: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const stored = storage.key(index);
    if (stored?.startsWith(machineSelectionStoragePrefix) !== true) {
      continue;
    }
    try {
      const pair: unknown = JSON.parse(stored.slice(machineSelectionStoragePrefix.length));
      if (Array.isArray(pair) && pair[1] === workingCopyId) {
        keys.push(stored);
      }
    } catch {
      /* Not a key this pane wrote. */
    }
  }
  return keys;
};

/**
 * The copy's agent-evidence queues, one IndexedDB database each (`@taucad/agent-host-ui`'s `agent-host-evidence.ts`,
 * whose `defaultStore` names them so). @public
 */
export const evidenceDatabaseNames = (workingCopyId: WorkingCopyId): readonly string[] => [
  `tau-agent-evidence:${workingCopyId}`,
  `tau-agent-evidence-feedback:${workingCopyId}`,
];

/**
 * Release everything this app keeps by one working copy's key: its GitHub binding, revisions pin and machine selection,
 * and its agent-evidence databases, through the evidence queue's own store module (read only when a key is released).
 * Storage that is absent or refuses releases nothing and rejects nothing; a worker's store that still holds a database
 * open closes it on the delete, so the delete lands, and never opens (so never creates) it again.
 *
 * @param workingCopyId - The key.
 * @returns Settles once every release was asked for.
 * @public
 */
export const releaseWorkingCopyDeviceStores = async (workingCopyId: WorkingCopyId): Promise<void> => {
  try {
    githubProjectBinding.remove(workingCopyId);
    const storage = globalThis.localStorage;
    storage.removeItem(`${revisionPinStoragePrefix}${workingCopyId}`);
    for (const stored of machineSelectionKeysOf(storage, workingCopyId)) {
      storage.removeItem(stored);
    }
  } catch {
    /* A private window or cleared site data: nothing was kept. */
  }
  if (typeof indexedDB === 'undefined') {
    return;
  }
  let deleteDatabase: (name: string) => void;
  try {
    ({ deleteIndexedDbPendingStore: deleteDatabase } = await loadCode(
      async () => import('@taucad/agent-observability/pending-stores'),
      { optional: true },
    ));
  } catch {
    /* A module that could not be read leaves the unsent queues, which the next release asks for again. */
    return;
  }
  for (const name of evidenceDatabaseNames(workingCopyId)) {
    try {
      deleteDatabase(name);
    } catch {
      /* A refused delete leaves an unsent queue the next release asks for again. */
    }
  }
};
