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
              inset: {
                type: 'object',
                title: 'Inset',
                properties: {
                  top: { type: 'number', default: 1 },
                  corner: {
                    type: 'object',
                    title: 'Corner',
                    properties: {
                      radius: { type: 'number', default: 0.5 },
                      rounding: {
                        type: 'object',
                        title: 'Rounding',
                        properties: { segments: { type: 'integer' } },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
      defaults: {
        lane: 'exact',
        region: {
          margin: 2,
          clip: false,
          inset: { top: 1, corner: { radius: 0.5 } },
        },
      },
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

  it('should open the options page with its top-level groups as labelled sections and push nested groups, recursively', async () => {
    render(<DockedDrawer />);
    fireEvent.click(screen.getByRole('button', { name: 'Export format' }));
    fireEvent.click(
      within(await screen.findByRole('region', { name: 'Export format' })).getByRole('option', { name: /stl/iu }),
    );

    const optionsRow = await screen.findByRole('button', { name: 'Export options Defaults' });
    fireEvent.click(optionsRow);
    const optionsPage = page('Export options');
    // The plain options are rows of an unlabelled card, not an inline select.
    const lane = await within(optionsPage).findByRole('button', {
      name: 'Select for Lane',
    });
    expect(lane.closest('[data-slot=parameter-page-card]')).not.toBeNull();
    expect(within(optionsPage).queryByRole('combobox')).not.toBeInTheDocument();
    // Nothing on a phone page is a disclosure.
    expect(optionsPage.querySelector('[data-slot=parameter-group]')).toBeNull();

    // A choice pushes its options page and steps back to the options on a pick.
    fireEvent.click(lane);
    fireEvent.click(within(page('Lane')).getByRole('option', { name: 'fast' }));
    await waitFor(() => {
      expect(within(page('Export options')).getByRole('button', { name: 'Select for Lane' })).toHaveTextContent('fast');
    });

    // A top-level group is a labelled section with its fields open: no tap to reach them.
    const region = within(page('Export options')).getByRole('region', {
      name: 'Region',
    });
    expect(region).toHaveAttribute('data-slot', 'parameter-section');
    expect(within(region).getByRole('group', { name: 'Parameter: Margin' })).toBeInTheDocument();
    expect(within(region).getByRole('switch', { name: 'Toggle for Clip' })).toBeInTheDocument();
    // A group inside it is a row with a chevron that pushes its own page.
    expect(within(region).queryByRole('group', { name: 'Parameter: Top' })).not.toBeInTheDocument();
    fireEvent.click(within(region).getByRole('button', { name: /^Inset/u }));

    // The pushed page lays out the same way: its fields in a card, its own groups as sections, deeper groups as rows.
    const insetPage = page('Inset');
    expect(within(insetPage).getByRole('group', { name: 'Parameter: Top' })).toBeInTheDocument();
    const corner = within(insetPage).getByRole('region', { name: 'Corner' });
    expect(within(corner).getByRole('group', { name: 'Parameter: Radius' })).toBeInTheDocument();
    fireEvent.click(within(corner).getByRole('button', { name: /^Rounding/u }));
    expect(
      within(page('Rounding')).getByRole('group', {
        name: 'Parameter: Segments',
      }),
    ).toBeInTheDocument();
    fireEvent.click(within(page('Rounding')).getByRole('button', { name: 'Back' }));
    fireEvent.click(within(page('Inset')).getByRole('button', { name: 'Back' }));

    // A top-level choice between schemas is a section too: the choice and the chosen schema's fields, open.
    const quality = within(page('Export options')).getByRole('region', {
      name: 'Quality',
    });
    expect(within(quality).getByText('Type')).toBeInTheDocument();
    expect(within(quality).getByRole('button', { name: 'Select for Quality type' })).toHaveTextContent('Preset');
    expect(within(quality).getByRole('button', { name: 'Select for Preset' })).toBeInTheDocument();

    // Back returns to the pane.
    fireEvent.click(within(page('Export options')).getByRole('button', { name: 'Back' }));
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: 'Export options' })).not.toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: 'Export options Modified' })).toBeInTheDocument();
  });
});
