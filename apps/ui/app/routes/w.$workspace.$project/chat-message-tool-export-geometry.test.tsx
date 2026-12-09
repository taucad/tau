// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToolInvocation } from '@taucad/chat';
import type { toolName } from '@taucad/chat/constants';
import { admittedForTest } from '#routes/w.$workspace.$project/admitted-part.test-utils.js';

const mocks = vi.hoisted(() => {
  const exportToDisk = vi.fn();
  const send = vi.fn();
  const toastError = vi.fn();
  const readRawBytes = vi.fn(async () => new Uint8Array([1]));
  const downloadExportArtifactSet = vi.fn(async () => undefined);
  const cadActor = {
    getSnapshot: () => ({
      context: { kernelClient: { export: vi.fn() }, activeKernelId: 'replicad', document: { export: vi.fn() } },
    }),
  };
  const geometryUnits = new Map([['other.ts', cadActor]]);
  const projectRef = {
    send,
    getSnapshot: () => ({ context: { geometryUnits } }),
  };
  return { exportToDisk, send, toastError, readRawBytes, downloadExportArtifactSet, cadActor, projectRef };
});

vi.mock('@xstate/react', () => ({
  useSelector: (actor: { getSnapshot: () => unknown } | undefined, selector: (state: unknown) => unknown) =>
    selector(actor?.getSnapshot()),
}));
vi.mock('#hooks/use-project.js', () => ({
  useProject: () => ({
    geometryUnits: mocks.projectRef.getSnapshot().context.geometryUnits,
    projectRef: mocks.projectRef,
  }),
}));
vi.mock('#hooks/use-file-manager.js', () => ({ useFileManager: () => ({ readRawBytes: mocks.readRawBytes }) }));
vi.mock('@taucad/ui-core/utils/export-artifact-set.utils', () => ({
  downloadExportArtifactSet: mocks.downloadExportArtifactSet,
}));
vi.mock('#routes/w.$workspace.$project/project-workspace-context.js', () => ({
  useProjectWorkspace: () => ({ openPanel: vi.fn() }),
}));
vi.mock('@taucad/files-ui/components/files/use-export-to-disk', () => ({
  useExportToDisk: () => ({ exportToDisk: mocks.exportToDisk, isExporting: false }),
}));
vi.mock('@taucad/files-ui/components/files/export-selector', () => ({
  ExportFormatComboboxLabel: () => null,
  getExportFormatValue: (item: { format: string }) => item.format,
}));
vi.mock('@taucad/ui/components/combobox-responsive', () => ({
  ComboBoxResponsive: ({
    onSelect,
    children,
    ...properties
  }: {
    onSelect: (value: string) => void;
    children: React.ReactNode;
    isSearchEnabled?: unknown;
    title: string;
    description: string;
  }) => (
    <>
      <output data-testid='format-menu'>
        {properties.title} — {properties.description}
      </output>
      <output data-testid='format-search'>
        {'isSearchEnabled' in properties ? String(properties.isSearchEnabled) : 'auto'}
      </output>
      {children}
      <button
        type='button'
        onClick={() => {
          onSelect('stl');
        }}
      >
        Choose STL
      </button>
    </>
  ),
}));
vi.mock('@taucad/files-ui/components/files/viewer-link', () => ({
  ViewerLink: ({ children, path }: { children: React.ReactNode; path: string }) => (
    <a href={`#viewer:${path}`}>{children}</a>
  ),
}));
vi.mock('#components/chat/chat-tool-error.js', () => ({
  ChatToolError: ({ errorText, action }: { readonly errorText: string; readonly action?: string }) => (
    <div role='alert'>
      {action}: {errorText}
    </div>
  ),
}));
vi.mock('sonner', () => ({ toast: { error: mocks.toastError } }));
vi.mock('@taucad/files-ui/utils/export-formats.utils', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  deriveAvailableFormats: () => [
    { format: 'glb', fidelity: 'mesh', direct: true },
    { format: 'stl', fidelity: 'mesh', direct: true },
  ],
}));

const { ChatMessageToolExportGeometry, exportFormatWords, exportOutcome, exportTarget, groupExportWarnings } =
  await import('#routes/w.$workspace.$project/chat-message-tool-export-geometry.js');

type ExportInvocation = ToolInvocation<typeof toolName.exportModel>;
type ExportOutput = Extract<ExportInvocation, { state: 'output-available' }>['output'];

const part: ExportInvocation = {
  toolCallId: 'export-1',
  state: 'output-available',
  input: { targetFile: 'other.ts', to: 'glb' },
  output: {
    to: 'glb',
    exportId: 'model',
    files: [
      { name: 'other.glb', artifactPath: '.tau/artifacts/other.glb', mimeType: 'model/gltf-binary', byteLength: 4 },
    ],
  },
};

const warning = (message: string): NonNullable<ExportOutput['warnings']>[number] => ({
  code: 'UNKNOWN',
  severity: 'warning',
  message,
});

/** The staging case (M11): the circuit kernel's netlist of an LED board, one 1.0 KB file, 29 warnings of 3 kinds. */
const netlistWarnings = [
  ...Array.from({ length: 12 }, (_, index) =>
    warning(`Port pin${String((index % 2) + 1)} on LED${String(Math.floor(index / 2) + 1)} is missing a trace`),
  ),
  ...Array.from({ length: 12 }, (_, index) =>
    warning(`Port pin${String((index % 2) + 1)} on R${String(Math.floor(index / 2) + 1)} is missing a trace`),
  ),
  ...Array.from({ length: 5 }, (_, index) => warning(`Port pin${String(index + 1)} on J1 is not connected`)),
];

const netlist = (overrides: Partial<ExportOutput> = {}): ExportInvocation => ({
  toolCallId: 'export-netlist',
  state: 'output-available',
  input: { targetFile: 'boards/main.tsx', to: 'netlist' },
  output: {
    to: 'netlist',
    exportId: 'netlist',
    files: [
      { name: 'netlist.txt', artifactPath: '.tau/artifacts/netlist.txt', mimeType: 'text/plain', byteLength: 1024 },
    ],
    warnings: netlistWarnings,
    ...overrides,
  },
});

const stagingName = 'Exported netlist.txt from main.tsx · 1.0 KB · 29 warnings';

describe('chat export geometry download', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  /* OP91: the format picker takes the picker's one search threshold, the `'auto'` default, not its own count. */
  it('leaves the format picker search on the default threshold', () => {
    render(<ChatMessageToolExportGeometry part={admittedForTest(admittedForTest(part))} />);
    expect(screen.getByTestId('format-search')).toHaveTextContent('auto');
  });

  it('allows an alternate document export without requiring a successful view render', async () => {
    const user = userEvent.setup();
    render(<ChatMessageToolExportGeometry part={admittedForTest(admittedForTest(part))} />);
    await user.click(screen.getByRole('button', { name: 'Choose STL' }));

    await waitFor(() => {
      expect(mocks.exportToDisk).toHaveBeenCalledWith(mocks.cadActor, 'stl');
    });
    /* One choice, one export and one download, remembered nowhere: Download still saves what this step made. */
    expect(mocks.exportToDisk).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Download other.glb' })).toBeInTheDocument();
    expect(mocks.toastError).not.toHaveBeenCalled();
    const claim = mocks.send.mock.calls.find(([event]) => event.type === 'claimGeometryUnit')?.[0] as
      | { claimId: string; entryPath: string }
      | undefined;
    expect(claim?.entryPath).toBe('other.ts');
    expect(mocks.send).toHaveBeenCalledWith({ type: 'releaseGeometryUnit', claimId: claim?.claimId });
  });

  it('titles the format list for what it does', () => {
    render(<ChatMessageToolExportGeometry part={admittedForTest(netlist())} />);
    expect(screen.getByRole('button', { name: 'Export in another format' })).toBeInTheDocument();
    expect(screen.getByTestId('format-menu')).toHaveTextContent(
      'Export in another format — Makes a new file from main.tsx and downloads it.',
    );
  });

  it('downloads what the step made from beside the row, without opening it', async () => {
    const user = userEvent.setup();
    render(<ChatMessageToolExportGeometry part={admittedForTest(netlist())} />);
    const trigger = screen.getByRole('button', { name: stagingName });
    const download = screen.getByRole('button', { name: 'Download netlist.txt' });

    expect(trigger).not.toContainElement(download);
    expect(download.closest('[data-slot="tool-card-actions"]')).not.toBeNull();
    expect(download).toHaveTextContent('Download');
    expect(download).toHaveClass('touch-target');

    await user.click(download);
    await waitFor(() => {
      expect(mocks.downloadExportArtifactSet).toHaveBeenCalledTimes(1);
    });
    expect(mocks.readRawBytes).toHaveBeenCalledWith('.tau/artifacts/netlist.txt', expect.anything());
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });

  it('names a set by how many files it downloads', () => {
    const file = { name: 'a.stl', artifactPath: '.tau/artifacts/a.stl', mimeType: 'model/stl', byteLength: 1 };
    render(
      <ChatMessageToolExportGeometry
        part={admittedForTest({
          ...part,
          output: {
            to: 'stl',
            exportId: 'stl',
            files: Array.from({ length: 12 }, (_, index) => ({ ...file, name: `part-${String(index)}.stl` })),
          },
        })}
      />,
    );
    expect(screen.getByRole('button', { name: 'Download 12 files' })).toBeInTheDocument();
  });

  it('says it could not read the exported file', async () => {
    const user = userEvent.setup();
    mocks.readRawBytes.mockRejectedValueOnce(new Error('gone'));
    render(<ChatMessageToolExportGeometry part={admittedForTest(netlist())} />);
    await user.click(screen.getByRole('button', { name: 'Download netlist.txt' }));
    await waitFor(() => {
      expect(mocks.toastError).toHaveBeenCalledWith('Couldn’t read the exported file. Export it again.');
    });
  });

  it('says which export it could not make in another format', async () => {
    const user = userEvent.setup();
    mocks.exportToDisk.mockRejectedValueOnce(new Error('no route'));
    render(<ChatMessageToolExportGeometry part={admittedForTest(admittedForTest(part))} />);
    await user.click(screen.getByRole('button', { name: 'Choose STL' }));
    await waitFor(() => {
      expect(mocks.toastError).toHaveBeenCalledWith('Couldn’t export other.ts as STL. Try again.');
    });
  });
});

describe('chat export geometry row', () => {
  it('reads the staging netlist as one closed row naming the file made, its size and the warning count', () => {
    render(<ChatMessageToolExportGeometry part={admittedForTest(netlist())} />);
    const trigger = screen.getByRole('button', { name: stagingName });

    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    /* One glyph, the step's own, with no tone; no link and no format in capitals. */
    const glyphs = trigger.querySelectorAll('svg:not(.lucide-chevron-right)');
    expect(glyphs).toHaveLength(1);
    expect(glyphs[0]).not.toHaveAttribute('data-tone');
    expect(within(trigger).queryByRole('link')).toBeNull();
    expect(document.body.textContent).not.toMatch(/\bTXT\b|NETLIST/u);
    /* Nothing of the warnings until the row is opened. */
    expect(screen.queryByText(/missing a trace/u)).toBeNull();
  });

  it('groups the warnings by kind once opened, and the groups add up to the line’s count', async () => {
    const user = userEvent.setup();
    render(<ChatMessageToolExportGeometry part={admittedForTest(netlist())} />);
    await user.click(screen.getByRole('button', { name: stagingName }));

    expect(screen.getByRole('link', { name: 'main.tsx' }).parentElement).toHaveTextContent('From main.tsx');
    const rows = [...document.querySelectorAll('[data-slot="tool-capped-list"] > div > div')].map(
      (row) => row.textContent,
    );
    expect(rows).toEqual([
      'Port pin1 on LED1 is missing a trace · and 11 similar',
      'Port pin1 on R1 is missing a trace · and 11 similar',
      'Port pin1 on J1 is not connected · and 4 similar',
    ]);
    const total = rows.reduce((sum, row) => sum + 1 + Number(/and (\d+) similar/u.exec(row ?? '')?.[1] ?? 0), 0);
    expect(total).toBe(29);
    expect(document.body.textContent).not.toContain('more warnings');
  });

  it('opens more than eight kinds of warning behind a working control', async () => {
    const user = userEvent.setup();
    render(
      <ChatMessageToolExportGeometry
        part={admittedForTest(
          netlist({ warnings: Array.from({ length: 10 }, (_, index) => warning(`Kind ${'x'.repeat(index)}`)) }),
        )}
      />,
    );
    await user.click(screen.getByRole('button', { name: /^Exported netlist\.txt/u }));
    expect(screen.queryByText('Kind xxxxxxxxx')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Show 2 more' }));
    expect(screen.getByText('Kind xxxxxxxxx')).toBeInTheDocument();
  });

  it('takes the warning triangle and says so only when the mesh is not watertight', async () => {
    const user = userEvent.setup();
    render(
      <ChatMessageToolExportGeometry
        part={admittedForTest({
          ...part,
          output: { ...part.output, validation: { watertight: false } },
        })}
      />,
    );
    const trigger = screen.getByRole('button', { name: 'Exported other.glb from other.ts · 4 B · not watertight' });
    expect(trigger.querySelector('svg[data-tone="warning"]')).not.toBeNull();
    await user.click(trigger);
    expect(
      screen.getByText('The mesh isn’t watertight: some edges aren’t shared by exactly two triangles.'),
    ).toBeInTheDocument();
  });

  it('lists the files of a set with their sizes once opened', async () => {
    const user = userEvent.setup();
    const file = {
      name: 'a.stl',
      artifactPath: '.tau/artifacts/a.stl',
      mimeType: 'model/stl',
      byteLength: 7 * 1024 * 1024,
    };
    render(
      <ChatMessageToolExportGeometry
        part={admittedForTest({
          ...part,
          input: { targetFile: 'main.tsx', to: 'stl' },
          output: { to: 'stl', exportId: 'stl', files: [file, { ...file, name: 'b.stl', artifactPath: '.tau/b.stl' }] },
        })}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Exported a.stl and 1 more from main.tsx · 14.0 MB' }));
    expect(screen.getByText('b.stl').parentElement).toHaveTextContent('b.stl · 7.0 MB');
  });
});

describe('chat export geometry record', () => {
  it('names the file made and the file it came from', () => {
    const file = { name: 'netlist.txt' };
    expect(exportTarget([file], 'boards/main.tsx')).toBe('netlist.txt from main.tsx');
    expect(exportTarget([{ name: 'part-1.stl' }, ...Array.from({ length: 11 }, () => file)], 'main.tsx')).toBe(
      'part-1.stl and 11 more from main.tsx',
    );
  });

  it('says a catalogue format in capitals and an export id in its own words', () => {
    expect(exportFormatWords('stl')).toBe('STL');
    expect(exportFormatWords('netlist')).toBe('netlist');
  });

  it('says the size, then a mesh that is not closed, then the warnings', () => {
    const files = [{ name: 'a.stl', artifactPath: '.tau/a.stl', mimeType: 'model/stl', byteLength: 1024 }];
    expect(exportOutcome({ files })).toBe('1.0 KB');
    expect(exportOutcome({ files, validation: { watertight: false }, warnings: [warning('x'), warning('y')] })).toBe(
      '1.0 KB · not watertight · 2 warnings',
    );
  });

  describe('groupExportWarnings', () => {
    it('folds equal messages and messages that differ only in digits, in first-seen order', () => {
      expect(
        groupExportWarnings([
          warning('Port pin1 on LED1 is missing a trace'),
          warning('Trace too thin'),
          warning('Port pin2 on LED12 is missing a trace'),
          warning('Trace too thin'),
        ]),
      ).toEqual([
        { message: 'Port pin1 on LED1 is missing a trace', count: 2 },
        { message: 'Trace too thin', count: 2 },
      ]);
    });

    it('keeps messages that differ in words apart', () => {
      expect(groupExportWarnings([warning('Pad 1 is open'), warning('Pad 1 is shorted')])).toHaveLength(2);
    });

    it('shows a single warning with no suffix', async () => {
      const user = userEvent.setup();
      render(
        <ChatMessageToolExportGeometry part={admittedForTest(netlist({ warnings: [warning('Pad 1 is open')] }))} />,
      );
      await user.click(screen.getByRole('button', { name: 'Exported netlist.txt from main.tsx · 1.0 KB · 1 warning' }));
      expect(screen.getByText('Pad 1 is open').closest('[data-slot="tool-capped-list"]')).toHaveTextContent(
        /^Pad 1 is open$/u,
      );
    });
  });

  it('should read the file it exports while it exports, in the format asked, with one ellipsis', () => {
    const { rerender } = render(
      <ChatMessageToolExportGeometry
        part={admittedForTest({
          toolCallId: 'export-1',
          state: 'input-available',
          input: { targetFile: 'other.ts', to: 'stl' },
        })}
      />,
    );
    expect(screen.getByText('Exporting').parentElement).toHaveTextContent('Exporting other.ts as STL…');
    rerender(
      <ChatMessageToolExportGeometry
        part={admittedForTest({
          toolCallId: 'export-1',
          state: 'input-available',
          input: { targetFile: 'boards/main.tsx', to: 'netlist' },
        })}
      />,
    );
    expect(screen.getByText('Exporting').parentElement).toHaveTextContent('Exporting main.tsx as netlist…');
  });

  it.each([
    ['models/other.ts', 'stl', 'export other.ts as STL: No kernel.'],
    ['boards/main.tsx', 'netlist', 'export main.tsx as netlist: No kernel.'],
  ])('should name the export it could not do when the call fails (%s as %s)', (targetFile, to, expected) => {
    render(
      <ChatMessageToolExportGeometry
        part={admittedForTest({
          toolCallId: 'export-1',
          state: 'output-error',
          input: { targetFile, to },
          errorText: 'No kernel.',
        })}
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent(expected);
  });
});
