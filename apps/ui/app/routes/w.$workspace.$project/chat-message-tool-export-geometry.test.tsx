// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToolInvocation } from '@taucad/chat';
import type { toolName } from '@taucad/chat/constants';
import { admittedForTest } from '#routes/w.$workspace.$project/admitted-part.test-utils.js';

const mocks = vi.hoisted(() => {
  const exportToDisk = vi.fn();
  const send = vi.fn();
  const toastError = vi.fn();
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
  return { exportToDisk, send, toastError, cadActor, projectRef };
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
vi.mock('#hooks/use-file-manager.js', () => ({ useFileManager: () => ({ readFile: vi.fn() }) }));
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
  }) => (
    <>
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
  ViewerLink: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
}));
vi.mock('@taucad/ui/components/tooltip', () => ({
  Tooltip: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  TooltipTrigger: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  TooltipContent: () => null,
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

const { ChatMessageToolExportGeometry, exportFacts, exportNotes } =
  await import('#routes/w.$workspace.$project/chat-message-tool-export-geometry.js');

const part: ToolInvocation<typeof toolName.exportModel> = {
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
    await user.click(screen.getByRole('button', { name: 'Download STL' }));

    await waitFor(() => {
      expect(mocks.exportToDisk).toHaveBeenCalledWith(mocks.cadActor, 'stl');
    });
    expect(mocks.toastError).not.toHaveBeenCalled();
    const claim = mocks.send.mock.calls.find(([event]) => event.type === 'claimGeometryUnit')?.[0] as
      | { claimId: string; entryPath: string }
      | undefined;
    expect(claim?.entryPath).toBe('other.ts');
    expect(mocks.send).toHaveBeenCalledWith({ type: 'releaseGeometryUnit', claimId: claim?.claimId });
  });
});

describe('chat export geometry record', () => {
  it('should say the format, how many files and their size', () => {
    const file = {
      name: 'a.stl',
      artifactPath: '.tau/artifacts/a.stl',
      mimeType: 'model/stl',
      byteLength: 7 * 1024 * 1024,
    };
    expect(exportFacts({ to: 'stl', files: [file, { ...file, name: 'b.stl' }] }, 'stl')).toBe(
      'as STL · 2 files · 14.0 MB',
    );
    expect(exportFacts({ to: 'glb', files: [{ ...file, byteLength: 4 }] }, undefined)).toMatch(/^as GLB · 4 B$/u);
  });

  it('should note a mesh that is not closed, and count the warnings past the first few', () => {
    expect(exportNotes({ validation: { watertight: false } })).toEqual([
      'The mesh isn’t watertight: some edges aren’t shared by exactly two triangles.',
    ]);
    const warnings = Array.from(
      { length: 4 },
      (_, index) =>
        ({
          code: 'UNKNOWN',
          severity: 'warning',
          message: `Warning ${String(index)}`,
        }) as const,
    );
    expect(exportNotes({ warnings })).toEqual(['Warning 0', 'Warning 1', '2 more warnings']);
    expect(exportNotes({ validation: { watertight: true } })).toEqual([]);
  });

  it('should read the file it exports while it exports, with one ellipsis', () => {
    render(
      <ChatMessageToolExportGeometry
        part={admittedForTest({
          toolCallId: 'export-1',
          state: 'input-available',
          input: { targetFile: 'other.ts', to: 'stl' },
        })}
      />,
    );
    expect(screen.getByText('Exporting').parentElement).toHaveTextContent('Exporting other.ts…');
  });

  it('should name the export it could not do when the call fails', () => {
    render(
      <ChatMessageToolExportGeometry
        part={admittedForTest({
          toolCallId: 'export-1',
          state: 'output-error',
          input: { targetFile: 'models/other.ts', to: 'stl' },
          errorText: 'No kernel.',
        })}
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('export other.ts as STL: No kernel.');
  });
});
