/**
 * Settings → Workbench: the person's settings for workbench panes and plugin capabilities, one group per pane, kept on
 * this device in the person record's `workbench-preferences` section and read by the pane through its host. A pane
 * declares each setting next to its own code (`definePaneSetting`). A new pane's setting also needs a group here, an
 * entry in the settings catalogue, and `usePaneSetting` passed by the host mount the pane renders under (in the app,
 * `ProjectWorkbenchPanesHost`'s `sources`).
 */
import { useCallback, useState } from 'react';
import { paneSettingPatch, readPaneSetting } from '@taucad/preferences';
import type { FileExtension } from '@taucad/types';
import { formatConfigurations } from '@taucad/types/constants';
import { commonExportFormats, exportPaneSettings } from '@taucad/workbench-panes/export/export-settings';
import { SettingsGroup, SettingsRow } from '#components/settings/settings-item.js';
import { SettingsChoice } from '#components/settings/settings-choice.js';
import type { SettingsChoiceOption } from '#components/settings/settings-choice.js';
import { usePersonSettings } from '#components/settings/person-settings.js';
import type { PersonSettingsWriteResult } from '#components/settings/person-settings.js';
import { viewerStorageRefused } from '#components/settings/viewer/viewer-settings-copy.js';

/** The choice that keeps no preferred format, so a project starts with the format last used. */
const lastUsed = 'last-used';

type PreferredFormatValue = FileExtension | typeof lastUsed;

const formatName = (format: FileExtension): string =>
  format in formatConfigurations ? formatConfigurations[format].name : format;

const preferredFormatOptions: ReadonlyArray<SettingsChoiceOption<PreferredFormatValue>> = [
  { value: lastUsed, name: 'Last used', description: 'The format you chose most recently' },
  ...commonExportFormats.map((format) => ({
    value: format,
    name: format.toUpperCase(),
    description: formatName(format),
  })),
];

/**
 * The Export group.
 *
 * @param props - Where to report what each write did.
 * @returns The group.
 */
function ExportGroup({
  onWrite,
}: {
  readonly onWrite: (result: PersonSettingsWriteResult) => void;
}): React.JSX.Element {
  const { workbench, writeWorkbench } = usePersonSettings();
  const preferred = readPaneSetting(workbench, exportPaneSettings.preferredFormat);
  const setPreferred = useCallback(
    (next: PreferredFormatValue) => {
      onWrite(
        writeWorkbench(paneSettingPatch(exportPaneSettings.preferredFormat, next === lastUsed ? undefined : next)),
      );
    },
    [onWrite, writeWorkbench],
  );
  return (
    <SettingsGroup title='Export'>
      <SettingsRow
        settingId='export-preferred-format'
        title='Preferred export format'
        description='The format the Export pane starts with in a project'
        info={
          <>
            <p>A format you pick in a project still wins there.</p>
            <p>When a model cannot export this format, the pane starts with the format you last used.</p>
          </>
        }
        control={
          <SettingsChoice
            label='Preferred export format'
            description='The format the Export pane starts with in a project'
            options={preferredFormatOptions}
            value={preferred !== undefined && commonExportFormats.includes(preferred) ? preferred : lastUsed}
            triggerClassName='w-36'
            onValueChange={setPreferred}
          />
        }
      />
    </SettingsGroup>
  );
}

/**
 * The Workbench settings section.
 *
 * @returns The section.
 */
export function WorkbenchSettings(): React.JSX.Element {
  /* A write this device would not store still applies in this tab; the line says so and blocks nothing. */
  const [isRefused, setIsRefused] = useState(false);
  const onWrite = useCallback((result: PersonSettingsWriteResult) => {
    setIsRefused(result !== 'saved');
  }, []);
  return (
    <div className='flex min-w-0 flex-col gap-6 pb-6'>
      <p role='status' className='text-xs empty:hidden' data-testid='workbench-storage-status'>
        {isRefused ? viewerStorageRefused : undefined}
      </p>
      <ExportGroup onWrite={onWrite} />
    </div>
  );
}
