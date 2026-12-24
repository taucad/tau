import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useCallback, useState, useSyncExternalStore } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import type { FileExtension } from '@taucad/types';
import { WorkbenchPanesHostProvider } from '#host/workbench-host.jsx';
import type { WorkbenchPanesHost } from '#host/workbench-host.jsx';
import type { PaneSetting, PaneSettingState, PaneSettingValue } from '#host/pane-settings.js';
import { ExportPane } from '#export/export-pane.jsx';
import { exportPaneSettings, resolveInitialExportFormat } from '#export/export-settings.js';
import type {
  ExportFormatEntry,
  ExportPreferences,
  ExportPreferencesState,
  ExportSource,
} from '#export/export-source.js';
import { defaultExportPreferences } from '#export/export-source.js';

vi.mock('@taucad/ui/hooks/use-mobile', () => ({ useIsMobile: (): boolean => false }));

// Cmdk scrolls focused items into view; jsdom does not ship `scrollIntoView`.
globalThis.HTMLElement.prototype.scrollIntoView = vi.fn();

const formats: ExportFormatEntry[] = [
  { format: 'glb', fidelity: 'mesh', direct: true, provider: 'replicad' },
  { format: 'stl', fidelity: 'mesh', direct: true, provider: 'replicad' },
  { format: 'step', fidelity: 'brep', direct: true, provider: 'replicad' },
];

/** The person's pane settings, as a host keeps them across projects. */
const createSettingsStore = (initial: Record<string, unknown> = {}) => {
  let values: Record<string, unknown> = { ...initial };
  const listeners = new Set<() => void>();
  const keyOf = (setting: PaneSetting<PaneSettingValue>): string => `${setting.pane}.${setting.key}`;
  const usePaneSetting = <T extends PaneSettingValue>(setting: PaneSetting<T>): PaneSettingState<T> => {
    const all = useSyncExternalStore(
      (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      () => values,
    );
    const setValue = useCallback(
      (next: T | undefined) => {
        values = { ...values, [keyOf(setting)]: next };
        for (const listener of listeners) {
          listener();
        }
      },
      [setting],
    );
    return [setting.parse(all[keyOf(setting)]), setValue] as const;
  };
  /** Change a setting as another tab would. */
  const change = (key: string, value: unknown): void => {
    values = { ...values, [key]: value };
    for (const listener of listeners) {
      listener();
    }
  };
  return { usePaneSetting, read: (key: string) => values[key], change };
};

const renderPane = (
  settings: ReturnType<typeof createSettingsStore>,
  project: Partial<ExportPreferences> = {},
  options: Readonly<{ isLoading?: boolean }> = {},
): { load: () => void } => {
  /* The project's kept choices, which a host may still be loading: until `load`, the defaults stand in for them. */
  let isLoading = options.isLoading ?? false;
  const loadListeners = new Set<() => void>();
  function useProjectPreferences(): ExportPreferencesState {
    const loading = useSyncExternalStore(
      (listener) => {
        loadListeners.add(listener);
        return () => loadListeners.delete(listener);
      },
      () => isLoading,
    );
    const [preferences, setPreferences] = useState<ExportPreferences>({ ...defaultExportPreferences, ...project });
    return [
      loading ? defaultExportPreferences : preferences,
      setPreferences,
      { isLoading: loading, retry: () => undefined },
    ] as const;
  }
  const source: ExportSource = {
    destinations: ['download'],
    export: async (request) => ({ succeeded: request.formats, failed: [] }),
    usePreferences: useProjectPreferences,
    useEntry: () => ({ hasGeometry: true, formats }),
  };
  const host: WorkbenchPanesHost = {
    useUnits: () => [{ entryPath: 'model.ts', graphicsRef: undefined }],
    export: source,
    usePaneSetting: settings.usePaneSetting,
  };
  render(
    <TooltipProvider>
      <WorkbenchPanesHostProvider value={host}>
        <ExportPane />
      </WorkbenchPanesHostProvider>
    </TooltipProvider>,
  );
  return {
    load: () => {
      act(() => {
        isLoading = false;
        for (const listener of loadListeners) {
          listener();
        }
      });
    },
  };
};

const exportButton = (): HTMLElement => {
  const button = document.querySelector<HTMLElement>('[data-slot="export-action-footer"] button');
  if (button === null) {
    throw new Error('The export action is missing');
  }
  return button;
};

describe('ExportPane person settings', () => {
  it('starts a project with no choice of its own on the preferred format', () => {
    renderPane(createSettingsStore({ 'export.preferredFormat': 'step', 'export.lastFormat': 'stl' }));
    expect(exportButton()).toHaveTextContent('Export STEP');
  });

  it('falls back to the last used format when the entry does not offer the preferred one', () => {
    renderPane(createSettingsStore({ 'export.preferredFormat': 'usdz', 'export.lastFormat': 'stl' }));
    expect(exportButton()).toHaveTextContent('Export STL');
  });

  it("keeps the project's own choice over the person's settings", () => {
    renderPane(createSettingsStore({ 'export.preferredFormat': 'step', 'export.lastFormat': 'stl' }), {
      selectedFormats: ['glb'],
    });
    expect(exportButton()).toHaveTextContent('Export GLB');
  });

  it('remembers a chosen format as the last used across projects', async () => {
    const settings = createSettingsStore();
    renderPane(settings);
    expect(exportButton()).toHaveTextContent('Select a format to export');

    fireEvent.click(screen.getByRole('button', { name: 'Export format' }));
    fireEvent.click(await screen.findByRole('option', { name: /^stl/iu }));
    expect(settings.read('export.lastFormat')).toBe('stl');
    expect(exportButton()).toHaveTextContent('Export STL');
  });

  it('should keep the format it started with when another tab changes the last used format', () => {
    const settings = createSettingsStore({ 'export.lastFormat': 'stl' });
    renderPane(settings);
    expect(exportButton()).toHaveTextContent('Export STL');

    act(() => {
      settings.change('export.lastFormat', 'step');
    });
    expect(exportButton()).toHaveTextContent('Export STL');
  });

  it('should follow a change to the preferred format while mounted', () => {
    const settings = createSettingsStore({ 'export.lastFormat': 'stl' });
    renderPane(settings);

    act(() => {
      settings.change('export.preferredFormat', 'glb');
    });
    expect(exportButton()).toHaveTextContent('Export GLB');
  });

  it("should select no person-level format until the project's own choice has loaded", () => {
    const settings = createSettingsStore({ 'export.preferredFormat': 'step', 'export.lastFormat': 'stl' });
    const { load } = renderPane(settings, { selectedFormats: ['glb'] }, { isLoading: true });
    expect(exportButton()).toHaveTextContent('Select a format to export');

    load();
    expect(exportButton()).toHaveTextContent('Export GLB');
  });

  it('should start on the last used format read when the project loads, not at mount', () => {
    const settings = createSettingsStore();
    const { load } = renderPane(settings, {}, { isLoading: true });
    act(() => {
      settings.change('export.lastFormat', 'stl');
    });

    load();
    expect(exportButton()).toHaveTextContent('Export STL');
    act(() => {
      settings.change('export.lastFormat', 'step');
    });
    expect(exportButton()).toHaveTextContent('Export STL');
  });

  it('should remember an exported format as the last used even when it was not picked', async () => {
    const settings = createSettingsStore({ 'export.lastFormat': 'stl' });
    renderPane(settings, { selectedFormats: ['step'] });
    expect(exportButton()).toHaveTextContent('Export STEP');

    fireEvent.click(exportButton());
    await waitFor(() => {
      expect(settings.read('export.lastFormat')).toBe('step');
    });
  });
});

describe('resolveInitialExportFormat', () => {
  const entry = (format: FileExtension, exportId?: string): Pick<ExportFormatEntry, 'format' | 'exportId'> =>
    exportId === undefined ? { format } : { format, exportId };
  const offered = [entry('stl'), entry('step')];

  it('takes the first candidate the entry offers, in precedence order', () => {
    expect(resolveInitialExportFormat({ project: ['obj', 'step'], preferred: 'stl', last: undefined }, offered)).toBe(
      'step',
    );
    expect(resolveInitialExportFormat({ project: [], preferred: 'usdz', last: 'stl' }, offered)).toBe('stl');
    expect(resolveInitialExportFormat({ project: [], preferred: undefined, last: undefined }, offered)).toBeUndefined();
  });

  it("should resolve a kept list from before in the entry's offered order", () => {
    expect(
      resolveInitialExportFormat({ project: ['step', 'stl'], preferred: undefined, last: undefined }, offered),
    ).toBe('stl');
  });

  it("should keep a project's export ID choice and match the person's formats only to plain extensions", () => {
    const board = [entry('svg'), entry('csv', 'bill-of-materials'), entry('csv', 'pick-and-place')];
    expect(resolveInitialExportFormat({ project: ['pick-and-place'], preferred: 'svg', last: undefined }, board)).toBe(
      'pick-and-place',
    );
    expect(resolveInitialExportFormat({ project: [], preferred: 'csv', last: 'svg' }, board)).toBe('svg');
    // An export ID that reads like an extension is still not the person's format.
    expect(
      resolveInitialExportFormat({ project: [], preferred: 'stl', last: undefined }, [entry('csv', 'stl')]),
    ).toBeUndefined();
  });

  it('ignores stored values that are not formats', () => {
    expect(exportPaneSettings.preferredFormat.parse('not-a-format')).toBeUndefined();
    expect(exportPaneSettings.preferredFormat.parse(3)).toBeUndefined();
    expect(exportPaneSettings.preferredFormat.parse('step')).toBe('step');
  });
});
