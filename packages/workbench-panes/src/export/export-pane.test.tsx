import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import type { FileExtension } from '@taucad/types';
import { WorkbenchPanesHostProvider } from '#host/workbench-host.jsx';
import type { WorkbenchPanesHost } from '#host/workbench-host.jsx';
import { ExportPane } from '#export/export-pane.jsx';
import type {
  ExportEntryState,
  ExportFormatEntry,
  ExportOutcome,
  ExportPreferences,
  ExportPreferencesState,
  ExportRequest,
  ExportSchema,
  ExportSource,
} from '#export/export-source.js';
import { defaultExportPreferences } from '#export/export-source.js';

vi.mock('@taucad/ui/hooks/use-mobile', () => ({
  useIsMobile: (): boolean => false,
}));

// Cmdk scrolls focused items into view; jsdom does not ship `scrollIntoView`.
globalThis.HTMLElement.prototype.scrollIntoView = vi.fn();

const formats: ExportFormatEntry[] = [
  { format: 'glb', fidelity: 'mesh', direct: true, provider: 'replicad' },
  {
    format: 'stl',
    fidelity: 'mesh',
    direct: true,
    provider: 'replicad',
    exportOptions: {
      schema: {
        type: 'object',
        properties: { binary: { type: 'boolean', default: true } },
      },
      defaults: { binary: true },
    },
  },
  { format: 'step', fidelity: 'brep', direct: true, provider: 'replicad' },
  { format: 'ply', fidelity: 'mesh', direct: false, provider: 'replicad+assimp' },
];

type SourceOverrides = Partial<Omit<ExportSource, 'useEntry'>> & {
  readonly entry?: ExportEntryState;
};

const createSource = (overrides: SourceOverrides = {}) => {
  const exported = vi.fn<(request: ExportRequest) => Promise<ExportOutcome>>(async (request) => ({
    succeeded: request.formats,
    failed: [],
  }));
  const entry: ExportEntryState = overrides.entry ?? {
    hasGeometry: true,
    formats,
  };
  const source: ExportSource = {
    destinations: ['project'],
    export: exported,
    ...overrides,
    useEntry: () => entry,
  };
  return { source, exported };
};

const renderPane = (
  source: ExportSource,
  options: {
    readonly units?: readonly string[];
    readonly claimUnits?: WorkbenchPanesHost['claimUnits'];
  } = {},
) => {
  const units = (options.units ?? ['model.ts']).map((entryPath) => ({
    entryPath,
    graphicsRef: undefined,
  }));
  const host: WorkbenchPanesHost = {
    useUnits: () => units,
    ...(options.claimUnits === undefined ? {} : { claimUnits: options.claimUnits }),
    export: source,
  };
  return render(
    <TooltipProvider>
      <WorkbenchPanesHostProvider value={host}>
        <ExportPane />
      </WorkbenchPanesHostProvider>
    </TooltipProvider>,
  );
};

const pickFormat = async (name: RegExp): Promise<void> => {
  fireEvent.click(screen.getByRole('button', { name: 'Export format' }));
  fireEvent.click(await screen.findByRole('option', { name }));
};

describe('ExportPane', () => {
  it('should draw an empty slot when the host offers no export source', () => {
    const { container } = render(
      <WorkbenchPanesHostProvider value={{ useUnits: () => [] }}>
        <ExportPane />
      </WorkbenchPanesHostProvider>,
    );
    expect(container.querySelector('[data-slot="export-pane"]')).toBeEmptyDOMElement();
  });

  it('should name the single entry and list common formats by fidelity, BREP first', async () => {
    const { source } = createSource();
    renderPane(source);

    expect(screen.getByRole('region', { name: 'Source' })).toHaveTextContent('model.ts');
    expect(screen.getByRole('region', { name: 'Source' })).toHaveTextContent('Main');
    fireEvent.click(screen.getByRole('button', { name: 'Export format' }));
    const options = await screen.findAllByRole('option');
    // The formats, then the row that opens the rest.
    expect(options.map((option) => option.textContent)).toEqual([
      expect.stringMatching(/^step/iu),
      expect.stringMatching(/^glb/iu),
      expect.stringMatching(/^stl/iu),
      'More formats',
    ]);
    expect(screen.getAllByText(/^(BREP|Mesh)$/u).map((group) => group.textContent)).toEqual(['BREP', 'Mesh']);
  });

  it('should badge each format with its icon when the host draws none', async () => {
    const { source } = createSource();
    renderPane(source);

    fireEvent.click(screen.getByRole('button', { name: 'Export format' }));
    const option = await screen.findByRole('option', { name: /step/iu });
    expect(option.querySelector('svg[role="img"] text')).toHaveTextContent('step');
  });

  it('should pick a less common format from More formats and export only it', async () => {
    const { source, exported } = createSource();
    renderPane(source);

    fireEvent.click(screen.getByRole('button', { name: 'Export format' }));
    expect(screen.queryByRole('option', { name: /ply/iu })).toBeNull();
    fireEvent.click(await screen.findByRole('option', { name: /More formats/u }));
    fireEvent.click(await screen.findByRole('option', { name: /ply/iu }));
    expect(screen.getByRole('button', { name: 'Export format' })).toMatchTextContent(/ply/iu);

    fireEvent.click(screen.getByRole('button', { name: 'Export PLY' }));
    await waitFor(() => {
      expect(exported).toHaveBeenCalledWith(expect.objectContaining({ formats: ['ply'], zipMultiple: false }));
    });
  });

  it('should open More formats from a row of its own group, below the formats, naming a format chosen there', async () => {
    const { source } = createSource();
    renderPane(source);

    fireEvent.click(screen.getByRole('button', { name: 'Export format' }));
    const moreRow = await screen.findByRole('option', { name: /More formats/u });
    const formatRow = screen.getByRole('option', { name: /step/iu });
    // Its own section: a group of the list, not a row of the formats' groups nor a control outside the list.
    const moreGroup = moreRow.closest('[data-slot="command-group"]');
    expect(moreGroup).not.toBeNull();
    expect(moreGroup).not.toBe(formatRow.closest('[data-slot="command-group"]'));
    expect(moreRow.closest('[data-slot="command-list"]')).toBe(formatRow.closest('[data-slot="command-list"]'));

    fireEvent.click(moreRow);
    fireEvent.click(await screen.findByRole('option', { name: /ply/iu }));
    fireEvent.click(screen.getByRole('button', { name: 'Export format' }));
    expect(await screen.findByRole('option', { name: /More formats/u })).toMatchTextContent(/More formats\s*ply/iu);
  });

  it('should list every format in the first list when none of them is common', async () => {
    const { source } = createSource({
      entry: { hasGeometry: true, formats: [{ format: 'ply', fidelity: 'mesh', direct: true, provider: 'x' }] },
    });
    renderPane(source);

    fireEvent.click(screen.getByRole('button', { name: 'Export format' }));
    expect(await screen.findByRole('option', { name: /ply/iu })).toBeDefined();
    expect(screen.queryByRole('option', { name: /More formats/u })).toBeNull();
  });

  it('should list each export of a shared extension by its title and export it by its ID', async () => {
    const csvOptions: ExportSchema = {
      schema: { type: 'object', properties: { delimiter: { type: 'string', default: ',' } } },
      defaults: { delimiter: ',' },
    };
    const { source, exported } = createSource({
      entry: {
        hasGeometry: true,
        formats: [
          { format: 'glb', fidelity: 'mesh', direct: true, provider: 'tscircuit' },
          { format: 'csv', exportId: 'bom', title: 'Bill of materials', fidelity: 'mesh', direct: true, provider: 'k' },
          {
            format: 'csv',
            exportId: 'pnp',
            title: 'Pick-and-place',
            fidelity: 'mesh',
            direct: true,
            provider: 'k',
            exportOptions: csvOptions,
          },
        ],
      },
    });
    renderPane(source);

    fireEvent.click(screen.getByRole('button', { name: 'Export format' }));
    fireEvent.click(await screen.findByRole('option', { name: /More formats/u }));
    expect(await screen.findByRole('option', { name: /csv\s*Bill of materials/iu })).toBeDefined();
    fireEvent.click(await screen.findByRole('option', { name: /csv\s*Pick-and-place/iu }));
    expect(screen.getByRole('button', { name: 'Export format' })).toMatchTextContent(/csv\s*Pick-and-place/iu);
    // Only the selected export's options show: the bill of materials declares none.
    expect(screen.getByText('Export options')).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: 'Export Pick-and-place (.csv)' }));
    await waitFor(() => {
      expect(exported).toHaveBeenCalledWith(expect.objectContaining({ formats: ['pnp'] }));
    });
    expect(await screen.findByRole('status')).toHaveTextContent('Exported Pick-and-place (.csv)');
  });

  it('should replace the selection rather than add to it', async () => {
    const preferences: ExportPreferences = { ...defaultExportPreferences, selectedFormats: ['glb', 'step'] };
    const persist = vi.fn();
    const { source } = createSource({
      destinations: ['download', 'project'],
      canZip: true,
      usePreferences: (): ExportPreferencesState => [preferences, persist, { retry: vi.fn() }],
    });
    renderPane(source);

    expect(screen.getByRole('button', { name: 'Export GLB' })).toBeDefined();
    expect(screen.queryByRole('checkbox', { name: 'Zip multiple exports' })).toBeNull();
    await pickFormat(/stl/iu);
    expect(persist).toHaveBeenCalledWith(expect.objectContaining({ selectedFormats: ['stl'] }));
  });

  it('should fix the only destination a host offers and export to it', async () => {
    const { source, exported } = createSource({ destinations: ['project'] });
    renderPane(source);

    expect(screen.queryByRole('checkbox', { name: 'Download to disk' })).toBeNull();
    const save = screen.getByRole('checkbox', { name: 'Save to project' });
    expect(save).toBeChecked();
    expect(save).toBeDisabled();

    await pickFormat(/step/iu);
    fireEvent.click(screen.getByRole('button', { name: 'Export STEP' }));

    await waitFor(() => {
      expect(exported).toHaveBeenCalledWith({
        entryPath: 'model.ts',
        formats: ['step'],
        formatOptions: {},
        formatContent: {},
        download: false,
        saveToProject: true,
        zipMultiple: false,
      });
    });
    expect(await screen.findByRole('status')).toHaveTextContent('Exported STEP');
  });

  it('should hand outcomes to host notices instead of the status line', async () => {
    const notices = { success: vi.fn(), error: vi.fn() };
    const { source, exported } = createSource({
      destinations: ['download'],
      notices,
    });
    exported.mockResolvedValueOnce({ succeeded: ['glb'], failed: [] });
    exported.mockResolvedValueOnce({ succeeded: [], failed: ['step'] });
    renderPane(source);

    await pickFormat(/glb/iu);
    fireEvent.click(screen.getByRole('button', { name: 'Export GLB' }));
    await waitFor(() => {
      expect(notices.success).toHaveBeenCalledWith('Exported GLB');
    });
    await pickFormat(/step/iu);
    fireEvent.click(screen.getByRole('button', { name: 'Export STEP' }));
    await waitFor(() => {
      expect(notices.error).toHaveBeenCalledWith('Failed to export STEP');
    });
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('should report a rejected export as an error', async () => {
    const { source, exported } = createSource();
    exported.mockRejectedValueOnce(new Error('radius must be positive'));
    renderPane(source);

    await pickFormat(/glb/iu);
    fireEvent.click(screen.getByRole('button', { name: 'Export GLB' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('radius must be positive');
  });

  it('should show why there is nothing to export yet', () => {
    const loading = createSource({
      entry: { hasGeometry: true, formats: undefined },
    });
    const view = renderPane(loading.source);
    expect(screen.getByRole('status', { name: 'Export formats are still loading' })).toBeDefined();
    view.unmount();

    const empty = createSource({
      entry: { hasGeometry: false, formats: undefined },
    });
    renderPane(empty.source);
    expect(screen.getByText('No geometry to export for this file')).toBeDefined();
  });

  it('should say why the formats could not be loaded, with a retry only when asking again can help', () => {
    const retry = vi.fn();
    const failed = createSource({
      entry: {
        hasGeometry: true,
        formats: undefined,
        unavailable: { code: 'NO_KERNEL', message: 'No kernel exports model.ts.', retry },
      },
    });
    const view = renderPane(failed.source);
    const alert = screen.getByRole('alert', { name: 'Export formats could not be loaded' });
    expect(alert).toHaveTextContent('No kernel exports model.ts.');
    expect(screen.queryByRole('status', { name: 'Export formats are still loading' })).toBeNull();
    expect(screen.queryByText('No geometry to export for this file')).toBeNull();
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(retry).toHaveBeenCalledOnce();
    view.unmount();

    const message =
      'This Tau server has no export formats; plugin 1.2.3 needs the same version: npm install -g @taucad/cli@1.2.3, then restart the Tau server or your agent';
    const mismatched = createSource({
      entry: {
        hasGeometry: true,
        formats: undefined,
        unavailable: { code: 'UNKNOWN_TOOL', message, retry: undefined },
      },
    });
    renderPane(mismatched.source);
    const mismatch = screen.getByRole('alert', { name: 'Export formats could not be loaded' });
    expect(mismatch).toHaveTextContent(message);
    expect(within(mismatch).queryByRole('button')).toBeNull();
  });

  it('should claim the selected entry while it is shown', () => {
    const release = vi.fn();
    const claimUnits = vi.fn(() => release);
    const { source } = createSource();
    const view = renderPane(source, { claimUnits });

    expect(claimUnits).toHaveBeenCalledWith(['model.ts']);
    view.unmount();
    expect(release).toHaveBeenCalledOnce();
  });

  it('should keep option values without a store and pass them to the export', async () => {
    const { source, exported } = createSource();
    renderPane(source);

    await pickFormat(/stl/iu);
    expect(await screen.findByRole('heading', { name: 'Export options' })).toBeDefined();
    expect(screen.queryByRole('switch', { name: /binary/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Export options/u }));
    const binary = await screen.findByRole('switch', { name: /binary/i });
    await act(async () => {
      fireEvent.click(binary);
    });
    await waitFor(() => {
      expect(screen.getByText('Modified')).toBeDefined();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Export STL' }));

    await waitFor(() => {
      expect(exported).toHaveBeenCalledWith(expect.objectContaining({ formatOptions: { stl: { binary: false } } }));
    });
  });

  it('should drop kept options for formats the kernel no longer offers', async () => {
    const persist = vi.fn();
    const preferences: ExportPreferences = {
      ...defaultExportPreferences,
      formatOptions: {
        stl: { binary: false, unknown: 1 },
        ['3mf' as FileExtension]: { color: true },
      },
    };
    const { source } = createSource({
      usePreferences: (): ExportPreferencesState => [preferences, persist, { retry: vi.fn() }],
    });
    renderPane(source);

    await waitFor(() => {
      expect(persist).toHaveBeenCalledWith(expect.objectContaining({ formatOptions: { stl: { binary: false } } }));
    });
  });
});
