import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { paneSettingPatch, readPaneSetting } from '@taucad/preferences';
import type { PaneSetting, PaneSettingState, PaneSettingValue } from '@taucad/workbench-panes/host/pane-settings';
import { personRecordStores } from '#preferences/person-record.store.js';

const store = personRecordStores.workbench;

/**
 * One workbench pane setting from this device's person record, as the shared panes' host offers it. Any pane or plugin
 * that declares a setting with `definePaneSetting` is stored here without a change to this hook; a change in another
 * tab appears without a reload.
 *
 * @param setting - The pane setting.
 * @returns The value, `undefined` while unset, and its writer.
 */
export function usePaneSetting<T extends PaneSettingValue>(setting: PaneSetting<T>): PaneSettingState<T> {
  const workbench = useSyncExternalStore(store.subscribe, store.read, store.readInitial);
  // Parsed once per stored section, so a setting whose `parse` builds an object keeps its identity across renders.
  const value = useMemo(() => readPaneSetting(workbench, setting), [workbench, setting]);
  const setValue = useCallback(
    (next: T | undefined) => {
      // An equal value is skipped only once it is stored: a write this tab still holds is retried with it.
      if (!store.hasPending() && JSON.stringify(next) === JSON.stringify(readPaneSetting(store.read(), setting))) {
        return;
      }
      // A refused or newer write still applies in this tab (the store keeps it), so the pane needs no status here.
      store.write(paneSettingPatch(setting, next));
    },
    [setting],
  );
  return [value, setValue] as const;
}
