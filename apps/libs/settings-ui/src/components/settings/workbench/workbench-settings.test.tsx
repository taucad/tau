import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useMemo, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  emptyPersonProfile,
  emptyViewerPreferences,
  emptyWorkbenchPreferences,
  workbenchPreferencesSection,
} from '@taucad/preferences';
import type { LeafPatch, WorkbenchPreferences } from '@taucad/preferences';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { PersonSettingsProvider } from '#components/settings/person-settings.js';
import type { PersonSettings, PersonSettingsWriteResult } from '#components/settings/person-settings.js';
import { WorkbenchSettings } from '#components/settings/workbench/workbench-settings.js';

/* The host's workbench section, in memory: each write merges as the stored section does and answers `result`. */
const record: { workbench: WorkbenchPreferences; result: PersonSettingsWriteResult } = {
  workbench: emptyWorkbenchPreferences,
  result: 'saved',
};
const listeners = new Set<() => void>();
const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const writeWorkbench = (patch: LeafPatch<WorkbenchPreferences>): PersonSettingsWriteResult => {
  record.workbench = workbenchPreferencesSection.schema.parse(
    workbenchPreferencesSection.merge(record.workbench, patch),
  );
  for (const listener of listeners) {
    listener();
  }
  return record.result;
};

function Host({ children }: { readonly children: ReactNode }): React.JSX.Element {
  const workbench = useSyncExternalStore(subscribe, () => record.workbench);
  const value = useMemo<PersonSettings>(
    () => ({
      profile: emptyPersonProfile,
      viewer: emptyViewerPreferences,
      workbench,
      writeProfile: () => 'saved',
      writeViewer: () => 'saved',
      writeWorkbench,
      telemetry: {
        viewerPresetSelected: vi.fn(),
        viewerGizmoSelected: vi.fn(),
        viewerDefaultChanged: vi.fn(),
        viewerOverrideReset: vi.fn(),
        setupAnswersCleared: vi.fn(),
      },
      analytics: { capture: vi.fn() },
      osClass: () => 'macos',
    }),
    [workbench],
  );
  return <PersonSettingsProvider value={value}>{children}</PersonSettingsProvider>;
}

const renderSection = (): ReturnType<typeof render> =>
  render(
    <TooltipProvider>
      <Host>
        <WorkbenchSettings />
      </Host>
    </TooltipProvider>,
  );

/* Radix Select opens from the keyboard in jsdom, which models no pointer capture. */
const choose = async (option: string): Promise<void> => {
  preferredFormat().focus();
  await userEvent.keyboard('{Enter}');
  await userEvent.click(await screen.findByRole('option', { name: option }));
};

const preferredFormat = (): HTMLElement =>
  within(screen.getByRole('group', { name: 'Preferred export format' })).getByRole('combobox', {
    name: 'Preferred export format',
  });

describe('WorkbenchSettings', () => {
  beforeEach(() => {
    /* The test DOM has no layout, so Radix Select's scroll to the chosen item is a no-op here. */
    Element.prototype.scrollIntoView = vi.fn();
    record.workbench = emptyWorkbenchPreferences;
    record.result = 'saved';
  });

  it('starts on Last used while no preferred format is stored', () => {
    renderSection();
    expect(preferredFormat()).toHaveTextContent('Last used');
  });

  it('stores the chosen format under the Export pane, and removes it for Last used', async () => {
    renderSection();

    await choose('STEP');
    expect(record.workbench.panes['export']).toEqual({ preferredFormat: 'step' });
    expect(preferredFormat()).toHaveTextContent('STEP');

    await choose('Last used');
    expect(record.workbench.panes['export']).toEqual({});
  });

  it('says so when this device refuses the write', async () => {
    record.result = 'refused';
    renderSection();

    await choose('STL');
    expect(screen.getByTestId('workbench-storage-status')).toHaveTextContent('could not save');
  });
});
