import { render, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type { RevisionRow } from '@taucad/revisions';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExportFile } from '@taucad/types';
import type { CommandPaletteItem } from '#components/layout/command-palette.js';
import { toast } from '@taucad/ui/components/sonner';
import { revisionStatusHarness } from '#hooks/use-revision-status.test-harness.js';
import { consumeBranchControl, getBranchControlRequest } from '@taucad/revisions-ui/lib/revision-pane-requests';
import { zipDownloadCeiling } from '@taucad/ui-core/utils/zip-download.utils';
import { revisionId } from '@taucad/revisions/algorithms';
import { testCheckoutId } from '#services/revision-ids.fixture.js';
import { revisionBranchName } from '@taucad/revisions';
import { exampleId } from '@taucad/ids/testing';
import { workingCopyIdSchema } from '@taucad/project-core/project-id';

let registeredItems: CommandPaletteItem[] = [];
let isTauDebugEnabled = false;
let geometryFormat: 'gltf' | 'svg' | undefined;
let cameraState: Record<string, unknown> | undefined;
let cameraPresented = false;
let hasProjectContext = true;
const openPanel = vi.fn();
const captureCadImages =
  vi.fn<(options: unknown) => Promise<{ files: ExportFile[]; omittedSectionCutIds: readonly string[] }>>();
const omittedSectionCutsNotice = 'Section cutaways narrower than 180° are not shown in captures.';
const downloadBlob = vi.fn<(blob: Blob, filename: string) => void>();
const getZippedDirectory = vi.fn<(path: string, options?: { versionedOnly?: boolean }) => Promise<Blob>>();
const runtimeFileSystem = {};
const imageService = { export: vi.fn() };
const saveRequest = vi.fn(async () => undefined);
/** Whatever the failure branch of a `toast.promise` rendered. */
const toastFailures: unknown[] = [];

const cadActor = {
  getSnapshot: () => ({
    context: {
      rendering: geometryFormat
        ? {
            success: true,
            artifact: {
              mimeType: geometryFormat === 'svg' ? 'image/svg+xml' : 'model/gltf-binary',
              content: geometryFormat === 'svg' ? '<svg xmlns="http://www.w3.org/2000/svg" />' : new Uint8Array([1]),
            },
          }
        : undefined,
    },
  }),
  on: () => ({ unsubscribe: vi.fn() }),
};
const graphicsActor = {
  // A canvas presents the camera once it attaches its controls adapter, and the flag outlives that canvas.
  getSnapshot: () => ({ context: { cameraState, cameraPresented: cameraPresented || cameraState !== undefined } }),
};

vi.mock('#hooks/use-project-availability.js', () => ({
  useProjectAvailability: () => 'ready',
  useModelAvailability: () => 'ready',
  useLargeObjectPending: () => false,
}));
vi.mock('#hooks/use-publish-cloud-project-preview.js', () => ({ usePublishCloudProjectPreview: () => vi.fn() }));
vi.mock('@xstate/react', () => ({
  useSelector: (actor: { getSnapshot: () => unknown } | undefined, selector: (state: unknown) => unknown) =>
    selector(actor?.getSnapshot()),
  useActorRef: () => ({ send: vi.fn() }),
}));

vi.mock('#hooks/use-project.js', () => ({
  useProject: (options?: { readonly enableNoContext?: boolean }) => {
    if (!hasProjectContext) {
      if (options?.enableNoContext) {
        return undefined;
      }
      throw new Error('useProject must be used within a ProjectProvider');
    }
    const geometryUnits = new Map([['main.ts', cadActor]]);
    return {
      routeKey: exampleId(workingCopyIdSchema, 'project-1'),
      geometryUnits,
      mainEntryPath: 'main.ts',
      projectRef: {
        send: vi.fn(),
        getSnapshot: () => ({
          context: {
            project: { id: 'test-project', name: 'test-project' },
            geometryUnits,
          },
        }),
      },
    };
  },
  useMainGraphics: () => graphicsActor,
}));

vi.mock('#services/headless-capture.js', () => ({ captureCadImages, omittedSectionCutsNotice }));

vi.mock('@taucad/viewer/graphics/graphics-camera', () => ({
  getGraphicsCameraState: () => cameraState,
}));

vi.mock('@taucad/utils/file', () => ({ downloadBlob }));

vi.mock('@taucad/ui/components/sonner', () => ({
  toast: {
    promise: vi.fn(
      async (
        work: Promise<unknown> | (() => Promise<unknown>),
        messages: { success?: (value: unknown) => unknown; error?: string | ((error: unknown) => unknown) },
      ) => {
        try {
          const value = await (typeof work === 'function' ? work() : work);
          messages.success?.(value);
        } catch (error) {
          toastFailures.push(typeof messages.error === 'function' ? messages.error(error) : messages.error);
        }
      },
    ),
    success: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock('#hooks/use-file-manager.js', () => ({
  useFileManager: () => ({
    getZippedDirectory,
    writeFile: vi.fn(),
    runtimeFileSystem,
  }),
}));

vi.mock('#providers/headless-image-provider.js', () => ({
  useHeadlessImageService: () => imageService,
}));

vi.mock('@taucad/files-ui/hooks/use-file-tree', () => ({
  useFileTreeMap: () => new Map([['main.ts', {}]]),
}));

/* Every revision surface's suite scripts the one client through this harness,
 * so two surfaces cannot assert different shapes of the same projection. */
vi.mock('#hooks/use-revision-status.js', async () => {
  const harness = await import('#hooks/use-revision-status.test-harness.js');
  return harness.revisionStatusMock();
});

vi.mock('#routes/w.$workspace.$project/revision-save-shortcut.js', () => ({
  useSaveRevisionRequest: () => saveRequest,
}));

vi.mock('#hooks/use-thumbnail-generator.js', () => ({
  useThumbnailGenerator: () => ({ regenerate: vi.fn() }),
}));

vi.mock('#routes/w.$workspace.$project/project-workspace-context.js', () => ({
  useProjectWorkspace: () => ({ openPanel }),
}));

vi.mock('#flags/use-feature.js', () => ({
  useFeature: () => isTauDebugEnabled,
}));

vi.mock('#hooks/chat-session-store-provider.js', () => ({
  useChatSessionStore: () => ({ observedChatIdsOf: () => [], subscribeMembership: () => () => undefined }),
}));

vi.mock('#components/layout/command-palette.js', () => ({
  useCommandPaletteItems: (_matchId: string, factory: () => CommandPaletteItem[]) => {
    registeredItems = factory();
  },
}));

const { ProjectCommandPaletteItems } = await import('./project-command-items.js');

/* The palette reads the History the strip reads (`useRevisions`), which is a query. */
const wrapper = ({ children }: { readonly children: ReactNode }): React.JSX.Element => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    {children}
  </QueryClientProvider>
);

const revisionRow = (over: Partial<RevisionRow> & Pick<RevisionRow, 'revisionId'>): RevisionRow => ({
  revisionNumber: undefined,
  who: { kind: 'recorded', identity: { kind: 'user', id: 'user-1' } },
  source: 'user',
  createdAt: 1_788_220_800_000,
  summary: 'Saved changes',
  conflicted: false,
  turnId: undefined,
  tags: [],
  ...over,
});

describe('ProjectCommandPaletteItems', () => {
  beforeEach(() => {
    registeredItems = [];
    isTauDebugEnabled = false;
    geometryFormat = undefined;
    cameraState = undefined;
    cameraPresented = false;
    hasProjectContext = true;
    openPanel.mockClear();
    captureCadImages.mockReset();
    downloadBlob.mockReset();
    saveRequest.mockReset();
    getZippedDirectory.mockReset();
    toastFailures.length = 0;
    vi.mocked(toast.warning).mockClear();
    vi.mocked(toast.success).mockClear();
    vi.mocked(toast.error).mockClear();
    revisionStatusHarness.reset();
  });

  /* D2, M1: Undo restore is offered where the strip offers it — on the line whose head a restore minted,
     while nothing has landed after it — so the palette never sends an undo the machine would refuse. */
  it('offers Undo restore only where the restore machine holds an undo target and nothing landed after it', async () => {
    revisionStatusHarness.rows = [
      revisionRow({
        revisionId: revisionId('rev-3'),
        revisionNumber: 3,
        capture: 'restore',
        restoredFrom: revisionId('rev-1'),
      }),
      revisionRow({ revisionId: revisionId('rev-2'), revisionNumber: 2 }),
      revisionRow({ revisionId: revisionId('rev-1'), revisionNumber: 1 }),
    ];
    /* A reload, or a restore another device made: the head is a restore row, but the machine holds no undo target. */
    revisionStatusHarness.status = { ...revisionStatusHarness.status, headRevisionId: revisionId('rev-3') };
    const { rerender } = render(<ProjectCommandPaletteItems paletteId='focused-project' />, { wrapper });
    await waitFor(() => {
      expect(registeredItems.find((item) => item.id === 'undo-restore')).toBeDefined();
    });
    expect(registeredItems.find((item) => item.id === 'undo-restore')?.visible).toBe(false);

    /* This device's restore minted the head: the machine's own undo target. */
    revisionStatusHarness.status = {
      ...revisionStatusHarness.status,
      restore: { ...revisionStatusHarness.status.restore, undoable: true },
    };
    rerender(<ProjectCommandPaletteItems paletteId='focused-project' />);
    await waitFor(() => {
      expect(registeredItems.find((item) => item.id === 'undo-restore')?.visible).toBe(true);
    });
    const undo = registeredItems.find((item) => item.id === 'undo-restore');
    expect(undo?.group).toBe('History');
    /* C8, M11: no palette item calls a save a revision or numbers one; History's are named as the copy table says. */
    for (const item of registeredItems) {
      expect(`${item.label} ${item.group}`).not.toMatch(/\bRev \d|\brevisions?\b/iu);
    }
    expect(registeredItems.find((item) => item.id === 'save-revision')?.label).toBe('Save');
    expect(registeredItems.find((item) => item.id === 'revision-history')?.label).toBe('Open history');
    undo?.action?.();
    expect(revisionStatusHarness.commands.undo).toHaveBeenCalledOnce();

    revisionStatusHarness.status = { ...revisionStatusHarness.status, dirty: true };
    rerender(<ProjectCommandPaletteItems paletteId='focused-project' />);
    expect(registeredItems.find((item) => item.id === 'undo-restore')?.visible).toBe(false);

    /* A save landed on top: the projection says the restore row is no longer undoable. */
    revisionStatusHarness.status = {
      ...revisionStatusHarness.status,
      dirty: false,
      restore: { ...revisionStatusHarness.status.restore, undoable: false },
    };
    rerender(<ProjectCommandPaletteItems paletteId='focused-project' />);
    expect(registeredItems.find((item) => item.id === 'undo-restore')?.visible).toBe(false);

    revisionStatusHarness.role = 'read';
    revisionStatusHarness.status = {
      ...revisionStatusHarness.status,
      restore: { ...revisionStatusHarness.status.restore, undoable: true },
    };
    rerender(<ProjectCommandPaletteItems paletteId='focused-project' />);
    expect(registeredItems.find((item) => item.id === 'undo-restore')?.visible).toBe(false);
  });

  /* D15: Undo where the operation log has something of this device's to reverse, on the strip's condition;
     Undo restore takes over when both apply, since on an unmoved line they make the same files. */
  it('offers Undo where the log can answer it, and yields to Undo restore', async () => {
    const { rerender } = render(<ProjectCommandPaletteItems paletteId='focused-project' />, { wrapper });
    await waitFor(() => {
      expect(registeredItems.find((item) => item.id === 'undo-operation')).toBeDefined();
    });
    expect(registeredItems.find((item) => item.id === 'undo-operation')?.visible).toBe(false);

    revisionStatusHarness.status = {
      ...revisionStatusHarness.status,
      headRevisionId: revisionId('rev-2'),
      restore: { ...revisionStatusHarness.status.restore, canUndo: true },
    };
    rerender(<ProjectCommandPaletteItems paletteId='focused-project' />);
    await waitFor(() => {
      expect(registeredItems.find((item) => item.id === 'undo-operation')?.visible).toBe(true);
    });
    const undo = registeredItems.find((item) => item.id === 'undo-operation');
    expect(undo).toMatchObject({ label: 'Undo', group: 'History' });
    undo?.action?.();
    expect(revisionStatusHarness.commands.undoOperation).toHaveBeenCalledOnce();

    revisionStatusHarness.status = {
      ...revisionStatusHarness.status,
      restore: { ...revisionStatusHarness.status.restore, canUndo: true, undoable: true },
    };
    rerender(<ProjectCommandPaletteItems paletteId='focused-project' />);
    expect(registeredItems.find((item) => item.id === 'undo-operation')?.visible).toBe(false);
    expect(registeredItems.find((item) => item.id === 'undo-restore')?.visible).toBe(true);
  });

  it('should defer command registration until project context exists', () => {
    hasProjectContext = false;
    const view = render(<ProjectCommandPaletteItems paletteId='focused-project' />, { wrapper });
    expect(registeredItems).toEqual([]);

    hasProjectContext = true;
    view.rerender(<ProjectCommandPaletteItems paletteId='focused-project' />);
    expect(registeredItems.find((item) => item.id === 'share-project')).toBeDefined();
  });

  it('keeps Export navigation available while geometry is pending', () => {
    render(<ProjectCommandPaletteItems paletteId='focused-project' />, { wrapper });

    const exportItem = registeredItems.find((item) => item.id === 'export');
    expect(exportItem?.disabled).toBeUndefined();
    exportItem?.action?.();
    expect(openPanel).toHaveBeenCalledWith('export');
  });

  it('registers Share with the shared Workbench owner', () => {
    render(<ProjectCommandPaletteItems paletteId='focused-project' />, { wrapper });
    registeredItems.find((item) => item.id === 'share-project')?.action?.();
    expect(openPanel).toHaveBeenCalledWith('share');
  });

  it('routes every Workbench command through the shared workspace owner', () => {
    render(<ProjectCommandPaletteItems paletteId='focused-project' />, { wrapper });

    const expectedPanels = new Map([
      ['open-parameters', 'parameters'],
      ['open-files', 'files'],
      ['open-model', 'model'],
      ['open-motion', 'motion'],
      ['open-details', 'details'],
      ['revision-history', 'revisions'],
    ]);
    for (const [commandId, panelId] of expectedPanels) {
      registeredItems.find((item) => item.id === commandId)?.action?.();
      expect(openPanel).toHaveBeenLastCalledWith(panelId);
    }
    expect(openPanel).toHaveBeenCalledTimes(expectedPanels.size);
  });

  /* C2: the palette names History's verbs in the copy table's words and opens the control History owns. */
  it('offers Create version…, Switch branch and New branch… for the entry the files are at', () => {
    revisionStatusHarness.status = {
      ...revisionStatusHarness.status,
      headRevisionId: revisionId('rev-4'),
      branches: [
        ...revisionStatusHarness.status.branches,
        {
          name: revisionBranchName('enclosure-v2'),
          head: 'rev-4',
          checkoutId: testCheckoutId('co-2'),
          checkoutRoot: '/checkouts/co-2',
          leaseChatIds: [],
        },
      ],
    };
    render(<ProjectCommandPaletteItems paletteId='focused-project' />, { wrapper });
    const item = (id: string): CommandPaletteItem | undefined => registeredItems.find((entry) => entry.id === id);

    expect(['create-version', 'switch-branch', 'new-branch'].map((id) => [item(id)?.label, item(id)?.visible])).toEqual(
      [
        ['Create version…', true],
        ['Switch branch', true],
        ['New branch…', true],
      ],
    );
    expect(item('connect-tau-cloud')?.label).toBe('Back up to the cloud');
    item('switch-branch')?.action?.();
    expect(openPanel).toHaveBeenLastCalledWith('revisions');
    expect(getBranchControlRequest(exampleId(workingCopyIdSchema, 'project-1'))).toBe('switch-branch');
    item('new-branch')?.action?.();
    expect(getBranchControlRequest(exampleId(workingCopyIdSchema, 'project-1'))).toBe('new-branch');
    consumeBranchControl(exampleId(workingCopyIdSchema, 'project-1'));
  });

  /* D3: a conflict line is a decision in flight, never a branch, so it does not make Switch branch appear. */
  it('offers no Switch branch when the only other line holds a conflict', () => {
    revisionStatusHarness.status = {
      ...revisionStatusHarness.status,
      headRevisionId: revisionId('rev-4'),
      branches: [
        ...revisionStatusHarness.status.branches,
        {
          name: revisionBranchName('conflicts/main/device-b'),
          head: 'rev-c',
          checkoutId: undefined,
          checkoutRoot: undefined,
          leaseChatIds: [],
        },
      ],
      conflicts: [
        {
          revisionId: revisionId('rev-c'),
          branch: 'conflicts/main/device-b',
          into: 'main',
          foreign: true,
          labels: undefined,
          paths: [],
          busy: false,
          ready: false,
        },
      ],
    };
    render(<ProjectCommandPaletteItems paletteId='focused-project' />, { wrapper });

    expect(registeredItems.find((item) => item.id === 'switch-branch')?.visible).toBe(false);
    expect(registeredItems.find((item) => item.id === 'new-branch')?.visible).toBe(true);
  });

  it('offers no branch or version verb before anything is saved, or to a viewer', () => {
    revisionStatusHarness.role = 'read';
    revisionStatusHarness.status = { ...revisionStatusHarness.status, headRevisionId: revisionId('rev-4') };
    render(<ProjectCommandPaletteItems paletteId='focused-project' />, { wrapper });

    expect(registeredItems.find((item) => item.id === 'create-version')?.visible).toBe(false);
    expect(registeredItems.find((item) => item.id === 'new-branch')?.visible).toBe(false);
    expect(registeredItems.find((item) => item.id === 'switch-branch')?.visible).toBe(false);
  });

  it('routes backup choices through Revisions and uses the shared save request', () => {
    render(<ProjectCommandPaletteItems paletteId='focused-project' />, { wrapper });

    registeredItems.find((item) => item.id === 'connect-tau-cloud')?.action?.();
    expect(openPanel).toHaveBeenLastCalledWith('revisions');
    registeredItems.find((item) => item.id === 'save-revision')?.action?.();
    expect(saveRequest).toHaveBeenCalledOnce();
    expect(registeredItems.find((item) => item.id === 'sync-now')?.visible).toBe(false);
  });

  /*
   * F1: the palette offers exactly what the Sync region offers.
   *
   * `fetchOnly` alone left *Sync now* enabled for a read collaborator, whose
   * push `PUT /v1/projects/:id` refuses — a command that cannot work is worse
   * than one that is not there, because it fails after the person has committed
   * to it.
   */
  it('disables Sync now for a read collaborator and for a revoked one', () => {
    revisionStatusHarness.status = {
      ...revisionStatusHarness.status,
      remote: { ...revisionStatusHarness.status.remote, kind: 'tau', phase: 'connected', fetchOnly: false },
    };

    revisionStatusHarness.role = 'write';
    const { rerender } = render(<ProjectCommandPaletteItems paletteId='focused-project' />, { wrapper });
    expect(registeredItems.find((item) => item.id === 'sync-now')?.disabled).toBe(false);

    revisionStatusHarness.role = 'read';
    rerender(<ProjectCommandPaletteItems paletteId='focused-project' />);
    expect(registeredItems.find((item) => item.id === 'sync-now')?.disabled).toBe(true);

    revisionStatusHarness.role = 'revoked';
    rerender(<ProjectCommandPaletteItems paletteId='focused-project' />);
    expect(registeredItems.find((item) => item.id === 'sync-now')?.disabled).toBe(true);
  });

  /* RA3/HQ7: one Revisions group, and backup verbs wait until the line is known. */
  it('keeps every revision verb in one group, deferring Change backup and Disconnect until the line is known', () => {
    revisionStatusHarness.status = {
      ...revisionStatusHarness.status,
      line: { kind: 'unknown' },
      remote: { ...revisionStatusHarness.status.remote, kind: 'tau', phase: 'connected' },
    };
    const { rerender } = render(<ProjectCommandPaletteItems paletteId='focused-project' />, { wrapper });
    const revisionIds = ['change-backup', 'disconnect-remote', 'sync-now', 'save-revision', 'revision-history'];
    for (const id of revisionIds) {
      expect(registeredItems.find((item) => item.id === id)?.group).toBe('History');
    }
    expect(registeredItems.find((item) => item.id === 'change-backup')?.visible).toBe(false);
    expect(registeredItems.find((item) => item.id === 'disconnect-remote')?.visible).toBe(false);

    revisionStatusHarness.status = {
      ...revisionStatusHarness.status,
      line: { kind: 'branch', name: revisionBranchName('main') },
    };
    rerender(<ProjectCommandPaletteItems paletteId='focused-project' />);
    expect(registeredItems.find((item) => item.id === 'change-backup')?.visible).toBe(true);
  });

  it('keeps Kernel hidden unless tauDebug is enabled', () => {
    const { rerender } = render(<ProjectCommandPaletteItems paletteId='focused-project' />, { wrapper });
    expect(registeredItems.find((item) => item.id === 'open-kernel')?.visible).toBe(false);

    isTauDebugEnabled = true;
    rerender(<ProjectCommandPaletteItems paletteId='focused-project' />);
    const kernel = registeredItems.find((item) => item.id === 'open-kernel');
    expect(kernel?.visible).toBe(true);
    kernel?.action?.();
    expect(openPanel).toHaveBeenCalledWith('kernel');
  });

  it.each([
    ['gltf', { position: [1, 2, 3] }],
    ['svg', undefined],
  ] as const)('downloads settled %s PNG bytes through the shared headless capture path', async (format, state) => {
    geometryFormat = format;
    cameraState = state;
    captureCadImages.mockResolvedValue({
      files: [{ name: 'render.png', mimeType: 'image/png', bytes: new Uint8Array([1, 2, 3]) }],
      omittedSectionCutIds: [],
    });
    render(<ProjectCommandPaletteItems paletteId='focused-project' />, { wrapper });

    const download = registeredItems.find((item) => item.id === 'download-png');
    expect(download?.disabled).toBe(false);
    download?.action?.();
    await vi.waitFor(() => {
      expect(downloadBlob).toHaveBeenCalledOnce();
    });

    expect(captureCadImages).toHaveBeenCalledWith({
      cadRef: cadActor,
      graphicsRef: graphicsActor,
      cameraState: state,
      imageService,
      recipe: { purpose: 'utility', mode: 'current' },
    });
    const [blob, filename] = downloadBlob.mock.calls[0]!;
    expect(blob).toBeInstanceOf(Blob);
    expect(blob.type).toBe('image/png');
    expect(filename).toBe('test-project.png');
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it('should say when the downloaded PNG leaves a cut out', async () => {
    geometryFormat = 'gltf';
    cameraState = { position: [1, 2, 3] };
    captureCadImages.mockResolvedValue({
      files: [{ name: 'render.png', mimeType: 'image/png', bytes: new Uint8Array([1, 2, 3]) }],
      omittedSectionCutIds: ['cutaway'],
    });
    render(<ProjectCommandPaletteItems paletteId='focused-project' />, { wrapper });

    registeredItems.find((item) => item.id === 'download-png')?.action?.();
    await vi.waitFor(() => {
      expect(downloadBlob).toHaveBeenCalledOnce();
    });

    expect(toast.warning).toHaveBeenCalledWith(omittedSectionCutsNotice);
  });

  it('should archive the file manager root, not an absolute project path', async () => {
    getZippedDirectory.mockResolvedValue(new Blob(['zip']));
    render(<ProjectCommandPaletteItems paletteId='focused-project' />, { wrapper });

    registeredItems.find((item) => item.id === 'download-zip')?.action?.();

    await vi.waitFor(() => {
      expect(downloadBlob).toHaveBeenCalledOnce();
    });
    /* `''` is this provider's root. An absolute spelling is a foreign key to
     * the workspace-relative facade and never reaches the authority. */
    /* The archive's own ceiling is gone; the download passes the one this browser can hold. */
    expect(getZippedDirectory).toHaveBeenCalledWith('', { versionedOnly: true, ...zipDownloadCeiling() });
    expect(downloadBlob.mock.calls[0]?.[1]).toBe('test-project.zip');
  });

  it('should name the cause when the archive cannot be built', async () => {
    getZippedDirectory.mockRejectedValue(new Error('EACCES: workspace folder is unreadable'));
    render(<ProjectCommandPaletteItems paletteId='focused-project' />, { wrapper });

    registeredItems.find((item) => item.id === 'download-zip')?.action?.();

    await vi.waitFor(() => {
      expect(toastFailures).toEqual(['Failed to create ZIP archive: EACCES: workspace folder is unreadable']);
    });
    expect(downloadBlob).not.toHaveBeenCalled();
  });

  /* A hidden viewer tab detaches its canvas, but the camera keeps its pose, so capture stays available. */
  it('enables PNG capture once a canvas presents the camera, and keeps it after that canvas detaches', () => {
    geometryFormat = 'gltf';
    cameraPresented = false;
    const view = render(<ProjectCommandPaletteItems paletteId='focused-project' />, { wrapper });
    expect(registeredItems.find((item) => item.id === 'download-png')?.disabled).toBe(true);

    cameraPresented = true;
    view.rerender(<ProjectCommandPaletteItems paletteId='focused-project' />);
    expect(registeredItems.find((item) => item.id === 'download-png')?.disabled).toBe(false);
  });

  /* Project identity W9 (OQ6): Reconnect asks for the linked checkouts this copy keeps unlisted, and a viewer has none. */
  it('offers Reconnect linked checkouts to a writer, asking the revision client for them', async () => {
    revisionStatusHarness.role = 'write';
    revisionStatusHarness.status = { ...revisionStatusHarness.status, unavailableCheckouts: 1 };
    const { rerender } = render(<ProjectCommandPaletteItems paletteId='focused-project' />, { wrapper });
    const reconnect = registeredItems.find((item) => item.id === 'reconnect-checkouts');
    expect(reconnect?.visible).toBe(true);
    expect(reconnect?.group).toBe('History');

    reconnect?.action?.();

    await waitFor(() => {
      expect(revisionStatusHarness.choices.reconnectCheckouts).toHaveBeenCalledOnce();
    });
    revisionStatusHarness.role = 'read';
    rerender(<ProjectCommandPaletteItems paletteId='focused-project' />);
    expect(registeredItems.find((item) => item.id === 'reconnect-checkouts')?.visible).toBe(false);
  });

  /* W9 review: the toast says what the Reconnect came to, never success for one that took nothing back. */
  it.each([
    {
      name: 'all',
      outcome: { reconnected: 2, remaining: 0 },
      kind: 'success',
      title: 'Branches reconnected',
      description: undefined,
    },
    {
      name: 'none',
      outcome: { reconnected: 0, remaining: 2 },
      kind: 'warning',
      title: 'No branches reconnected',
      description: 'Another copy of this project still uses them.',
    },
    {
      name: 'some',
      outcome: { reconnected: 1, remaining: 1 },
      kind: 'warning',
      title: '1 of 2 branches reconnected',
      description: 'Another copy of this project still uses the rest.',
    },
    /* W10 review: the records went before the click, so nothing came back and nothing is left. */
    {
      name: 'nothing left',
      outcome: { reconnected: 0, remaining: 0 },
      kind: 'warning',
      title: 'No branches reconnected',
      description: undefined,
    },
  ] as const)(
    'reports a Reconnect that restored $name of the branches as it did',
    async ({ outcome, kind, title, description }) => {
      revisionStatusHarness.role = 'write';
      revisionStatusHarness.status = { ...revisionStatusHarness.status, unavailableCheckouts: 2 };
      revisionStatusHarness.choices.reconnectCheckouts.mockResolvedValueOnce(outcome);
      render(<ProjectCommandPaletteItems paletteId='focused-project' />, { wrapper });

      registeredItems.find((item) => item.id === 'reconnect-checkouts')?.action?.();

      await waitFor(() => {
        expect(vi.mocked(toast[kind]).mock.calls.at(0)?.[0]).toBe(title);
      });
      expect(vi.mocked(toast[kind]).mock.calls.at(0)?.[1]?.description).toBe(description);
      expect(toast[kind === 'success' ? 'warning' : 'success']).not.toHaveBeenCalled();
    },
  );

  it('hides Reconnect linked checkouts while no record is unavailable, and while the copy is held (W9)', () => {
    revisionStatusHarness.role = 'write';
    const { rerender } = render(<ProjectCommandPaletteItems paletteId='focused-project' />, { wrapper });
    expect(registeredItems.find((item) => item.id === 'reconnect-checkouts')?.visible).toBe(false);

    revisionStatusHarness.status = { ...revisionStatusHarness.status, unavailableCheckouts: 2, held: true };
    rerender(<ProjectCommandPaletteItems paletteId='focused-project' />);
    expect(registeredItems.find((item) => item.id === 'reconnect-checkouts')?.visible).toBe(false);

    revisionStatusHarness.status = { ...revisionStatusHarness.status, held: undefined };
    rerender(<ProjectCommandPaletteItems paletteId='focused-project' />);
    expect(registeredItems.find((item) => item.id === 'reconnect-checkouts')?.visible).toBe(true);
  });
});
