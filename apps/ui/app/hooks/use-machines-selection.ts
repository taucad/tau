import { useCallback, useEffect, useState } from 'react';
import { Topic } from '@taucad/events';
import type { MachineDirectoryEntry, MachineId } from '@taucad/runtime/machine';
import { machineSelectionStoragePrefix } from '#lib/working-copy-device-stores.js';
import type { WorkingCopyId } from '@taucad/project-core/project-id';
import { readStored } from '@taucad/ids';
import { machineIdSchema } from '@taucad/runtime/machine';

const selectionChanges = new Topic<Readonly<{ selectionKey: string; machineId: MachineId }>>({
  name: 'print-machine-selection',
});

/* Keyed by the route's key, its working copy's (project identity W5, audit row 19): a migrated key is its project id. */
const storageKey = (hostId: string, projectId: WorkingCopyId): string =>
  `${machineSelectionStoragePrefix}${JSON.stringify([hostId, projectId])}`;

const readSelection = (hostId: string, projectId: WorkingCopyId): MachineId | undefined => {
  try {
    return readStored(machineIdSchema, globalThis.localStorage.getItem(storageKey(hostId, projectId)));
  } catch {
    return undefined;
  }
};

const writeSelection = (hostId: string, projectId: WorkingCopyId, machineId: MachineId): void => {
  try {
    globalThis.localStorage.setItem(storageKey(hostId, projectId), machineId);
  } catch {
    /* A private window or SSR pass has no storage; the selection lives for this mount. */
  }
};

/** The machine the Print pane works with and how to change it. @public */
export type MachineSelection = Readonly<{
  selected: MachineDirectoryEntry | undefined;
  select: (machineId: MachineId) => void;
}>;

/**
 * Remember which machine this project prints on.
 *
 * The stored id is a logical machine id, never a credential (api-spec §3). A
 * stored id that no longer exists in the directory falls back to the first
 * entry, so a removed machine never leaves the pane empty.
 *
 * @param sourceProjectId - The project the selection belongs to.
 * @param entries - The current directory entries.
 * @param hostId - Host authority that qualifies persisted selection.
 * @returns The selected entry and the selector.
 * @public
 */
export const useMachinesSelection = (
  sourceProjectId: WorkingCopyId,
  entries: readonly MachineDirectoryEntry[],
  hostId = '',
): MachineSelection => {
  const selectionKey = storageKey(hostId, sourceProjectId);
  // ponytail: per-project browser storage behind this one seam; move to `PanelState.printMachineId` once the panel-state types admit it.
  const [state, setState] = useState(() => ({ selectionKey, machineId: readSelection(hostId, sourceProjectId) }));
  if (state.selectionKey !== selectionKey) {
    setState({ selectionKey, machineId: readSelection(hostId, sourceProjectId) });
  }
  useEffect(
    () =>
      selectionChanges.subscribe({
        interestedIn: (change) => change.selectionKey === selectionKey,
        handler: (change) => {
          setState(change);
        },
      }),
    [selectionKey],
  );
  const select = useCallback(
    (machineId: MachineId) => {
      writeSelection(hostId, sourceProjectId, machineId);
      setState({ selectionKey, machineId });
      selectionChanges.emit({ selectionKey, machineId });
    },
    [hostId, sourceProjectId, selectionKey],
  );
  const selected = entries.find((entry) => entry.machineId === state.machineId) ?? entries[0];
  return { selected, select };
};
