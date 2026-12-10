import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { PushPageHostProvider, pushPageHostClass, usePushPageHostState } from '@taucad/ui/components/view-stack';
import { ResponsiveSurfaceProvider } from '@taucad/ui/hooks/use-mobile';
import { WorkbenchPanesHostProvider } from '#host/workbench-host.jsx';
import type { WorkbenchPanesHost } from '#host/workbench-host.jsx';
import { ExportPane } from '#export/export-pane.jsx';
import type { ExportFormatEntry, ExportSource } from '#export/export-source.js';

beforeAll(() => {
  // Cmdk scrolls focused items into view; jsdom does not ship `scrollIntoView`.
  globalThis.HTMLElement.prototype.scrollIntoView = vi.fn();
});

beforeEach(() => {
  vi.stubGlobal(
    'matchMedia',
    (query: string): MediaQueryList =>
      ({
        matches: false,
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }) as unknown as MediaQueryList,
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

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
        properties: {
          lane: { type: 'string', enum: ['exact', 'fast'], default: 'exact', description: 'How the model replays.' },
          quality: {
            title: 'Quality',
            oneOf: [
              { title: 'Preset', type: 'object', properties: { preset: { type: 'string', enum: ['low', 'high'] } } },
              { title: 'Explicit', type: 'object', properties: { tolerance: { type: 'number' } } },
            ],
          },
          region: {
            type: 'object',
            title: 'Region',
            properties: {
              margin: { type: 'number', default: 2 },
              clip: { type: 'boolean', default: false },
            },
          },
        },
      },
      defaults: { lane: 'exact', region: { margin: 2, clip: false } },
    },
  },
];

const source: ExportSource = {
  destinations: ['project'],
  export: async (request) => ({ succeeded: request.formats, failed: [] }),
  useEntry: () => ({ hasGeometry: true, formats }),
};

/** A phone's docked pane drawer: the push host the pane's pickers and options push their pages into (OP19). */
function DockedDrawer({ exportSource = source }: { readonly exportSource?: ExportSource }): React.JSX.Element {
  const pages = usePushPageHostState();
  const host: WorkbenchPanesHost = {
    useUnits: () => [{ entryPath: 'model.ts', graphicsRef: undefined }],
    export: exportSource,
  };
  return (
    <ResponsiveSurfaceProvider isMobile container={undefined}>
      <PushPageHostProvider value={pages.host}>
        <div data-pushed={pages.isPushed ? '' : undefined} className={pushPageHostClass}>
          <TooltipProvider>
            <WorkbenchPanesHostProvider value={host}>
              <ExportPane />
            </WorkbenchPanesHostProvider>
          </TooltipProvider>
          <div ref={pages.layerRef} data-slot='push-page-layer' className='contents' />
        </div>
      </PushPageHostProvider>
    </ResponsiveSurfaceProvider>
  );
}

const page = (title: string): HTMLElement => screen.getByRole('region', { name: title });

describe('ExportPane on a phone inside a docked drawer', () => {
  it('should draw the file, format and options as card rows and push the format list as a page', async () => {
    render(<DockedDrawer />);

    const card = screen.getByRole('group', { name: 'Export' });
    expect(card).toHaveAttribute('data-slot', 'drawer-group');
    expect(within(card).getByRole('group', { name: 'File to export' })).toHaveTextContent('model.ts');

    fireEvent.click(within(card).getByRole('button', { name: 'Export format' }));
    const formatPage = await screen.findByRole('region', { name: 'Export format' });
    fireEvent.click(within(formatPage).getByRole('option', { name: /stl/iu }));

    await waitFor(() => {
      expect(screen.queryByRole('region', { name: 'Export format' })).not.toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: 'Export format, STL' })).toBeInTheDocument();
  });

  it('should draw the destinations as the shared drawer checkbox rows, each row toggling its checkbox', () => {
    render(<DockedDrawer exportSource={{ ...source, destinations: ['download', 'project'] }} />);

    const destination = screen.getByRole('region', { name: 'Destination' });
    const save = within(destination).getByRole('checkbox', { name: 'Save to project' });
    const row = save.closest('[data-slot=drawer-checkbox-row]');
    expect(row).not.toBeNull();
    expect(row!.parentElement).toHaveAttribute('data-slot', 'drawer-group');
    expect(within(destination).getByRole('checkbox', { name: 'Download to disk' })).toBeEnabled();
    const wasChecked = save.getAttribute('aria-checked') === 'true';

    fireEvent.click(row!);

    expect(save).toHaveAttribute('aria-checked', String(!wasChecked));
    /* The Export action stands under the card, never inside it as a row. */
    expect(within(row!.parentElement!).queryByRole('button', { name: /export/iu })).toBeNull();
  });

  it('should push the options, then each choice and each nested group, as their own pages', async () => {
    render(<DockedDrawer />);
    fireEvent.click(screen.getByRole('button', { name: 'Export format' }));
    fireEvent.click(
      within(await screen.findByRole('region', { name: 'Export format' })).getByRole('option', { name: /stl/iu }),
    );

    const optionsRow = await screen.findByRole('button', { name: 'Export options Defaults' });
    fireEvent.click(optionsRow);
    const optionsPage = page('Export options');
    // The fields are rows of one drawer card, not an inline select.
    await within(optionsPage).findByRole('button', { name: 'Select for Lane' });
    expect(optionsPage.querySelector('[data-slot=export-options-card]')).not.toBeNull();
    expect(within(optionsPage).queryByRole('combobox')).not.toBeInTheDocument();

    // A choice pushes its options page and steps back to the options on a pick.
    fireEvent.click(within(optionsPage).getByRole('button', { name: 'Select for Lane' }));
    fireEvent.click(within(page('Lane')).getByRole('option', { name: 'fast' }));
    await waitFor(() => {
      expect(within(page('Export options')).getByRole('button', { name: 'Select for Lane' })).toHaveTextContent('fast');
    });

    // A nested group is a row that pushes its fields as a page.
    expect(within(page('Export options')).queryByRole('button', { name: /^Group: Region/u })).not.toBeInTheDocument();
    fireEvent.click(within(page('Export options')).getByRole('button', { name: /^Region/u }));
    const regionPage = page('Region');
    expect(within(regionPage).getByRole('group', { name: 'Parameter: Margin' })).toBeInTheDocument();
    expect(within(regionPage).getByRole('switch', { name: 'Toggle for Clip' })).toBeInTheDocument();

    // A choice between schemas is a group too: its page holds the choice and the chosen schema's fields.
    fireEvent.click(within(regionPage).getByRole('button', { name: 'Back' }));
    fireEvent.click(within(page('Export options')).getByRole('button', { name: /^Quality/u }));
    expect(within(page('Quality')).getByText('Type')).toBeInTheDocument();
    expect(within(page('Quality')).getByRole('button', { name: 'Select for Quality type' })).toHaveTextContent(
      'Preset',
    );
    // The chosen schema's fields are rows of the same page, not one more group to open.
    expect(within(page('Quality')).getByRole('button', { name: 'Select for Preset' })).toBeInTheDocument();

    // Back returns to the options page, and Back again to the pane.
    fireEvent.click(within(page('Quality')).getByRole('button', { name: 'Back' }));
    fireEvent.click(within(page('Export options')).getByRole('button', { name: 'Back' }));
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: 'Export options' })).not.toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: 'Export options Modified' })).toBeInTheDocument();
  });
});
