/* oxlint-disable @typescript-eslint/consistent-type-assertions -- Dockview structural test doubles cover only exercised fields */
import { describe, it, expect, vi, beforeEach, onTestFinished } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { isValidElement, useEffect, useRef, useState, StrictMode, Fragment } from 'react';
import { MemoryRouter } from 'react-router';
import { KeyboardProvider } from '@taucad/ui/components/keyboard';
import { createPortal } from 'react-dom';
import type {
  filePaneAvailability as FilePaneAvailabilityOf,
  ProjectAvailability,
} from '#hooks/use-project-availability.js';
import { Printer } from 'lucide-react';
import type {
  DockviewApi,
  DockviewReadyEvent,
  DockviewDidDropEvent,
  DockviewGroupPanel,
  DockviewPanelApi,
  IDockviewHeaderActionsProps,
  IDockviewPanel,
  IDockviewPanelHeaderProps,
  IDockviewPanelProps,
  IWatermarkPanelProps,
  SerializedDockview,
} from 'dockview-react';
import type { FileContentResult } from '@taucad/fs-client/file-content-service';
import { tauFileDragMime, tauViewerPanelDragMime } from '@taucad/types/constants';
import type { WorkbenchLaneNode } from '@taucad/workbench';
import { fromDockview, toDockview } from '#workbench-records/converters.js';
import { EditorDocument } from '@taucad/editor-ui/lib/editor-document';
import type { DocumentChange, DocumentTransaction } from '@taucad/editor-ui/lib/editor-document';
import type * as ProjectWorkspaceContext from '#routes/w.$workspace.$project/project-workspace-context.js';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { createActor } from 'xstate';
import type { Actor } from 'xstate';
import { dockAdapterId, workbenchAdapterLogic } from '#workbench-records/workbench-adapter.js';
import type {
  PendingFilePlacement,
  WorkbenchDockReady,
  WorkbenchDockReleased,
} from '#workbench-records/workbench-adapter.js';
import { editorPaneIdSchema } from '@taucad/ui-core/types/editor-pane-id';
import { exampleId } from '@taucad/ids/testing';

const testPane = exampleId(editorPaneIdSchema, 'test-pane');
const hiddenPane = exampleId(editorPaneIdSchema, 'hidden-pane');
const sourcePane = exampleId(editorPaneIdSchema, 'source-pane');
const waitPane = exampleId(editorPaneIdSchema, 'wait-pane');
const pane1 = exampleId(editorPaneIdSchema, 'pane-1');
const otherPane = exampleId(editorPaneIdSchema, 'other-pane');

const { featureState, mobileState, mockOpenPanel, mockProjectSend, mockToastError, mockPrintBody, mockExportBody } =
  vi.hoisted(() => ({
    featureState: { value: false, machines: true },
    mobileState: { value: false },
    mockOpenPanel: vi.fn(),
    mockProjectSend: vi.fn(),
    mockToastError: vi.fn(),
    mockPrintBody: vi.fn(),
    mockExportBody: vi.fn(),
  }));

const mockEditorRuntimeImported = vi.hoisted(() => vi.fn());
const mockEditorViewMounted = vi.hoisted(() => vi.fn());
const mockLoadEditorSyntax = vi.hoisted(() => vi.fn(async () => []));
/* Counts each time a pane takes the editor runtime from its module, not the module's one evaluation: the module cache
 * outlives a test, so a factory call would only count for whichever test imports it first. */
vi.mock('@taucad/editor-ui/components/code/code-editor-view.client', () => {
  function CodeEditorView(): React.JSX.Element {
    mockEditorViewMounted();
    return <div role='textbox' aria-label='Code editor' />;
  }
  return {
    get CodeEditorView() {
      mockEditorRuntimeImported();
      return CodeEditorView;
    },
  };
});
vi.mock('@taucad/editor-ui/lib/editor-syntax', () => ({ loadEditorSyntax: mockLoadEditorSyntax }));

const largeObjectState = vi.hoisted(() => ({ pending: new Set<string>(), opened: [] as string[] }));
vi.mock('#routes/w.$workspace.$project/project-wait-skeleton.js', () => ({
  ProjectWaitSkeleton: ({ state }: { readonly state: string }) => <div data-testid={`project-wait-${state}`} />,
  PaneWaitSkeleton: ({ label }: { readonly label: string }) => <div data-testid={`pane-wait-${label}`} />,
}));
/* What each surface shows; a surface not named here is ready. */
const surfaceAvailability = vi.hoisted(() => ({ current: new Map<string | undefined, string>() }));
/* The paths this tab's open has landed, as the revision host names them (STO-25). */
const landedState = vi.hoisted(() => ({ paths: new Set<string>() }));
vi.mock('#hooks/use-project-availability.js', async (importOriginal) => {
  const { filePaneAvailability } = await importOriginal<{
    filePaneAvailability: typeof FilePaneAvailabilityOf;
  }>();
  const availabilityOf = (surface?: string): ProjectAvailability =>
    (surfaceAvailability.current.get(surface) ?? 'ready') as ProjectAvailability;
  return {
    useProjectAvailability: availabilityOf,
    useFilePaneAvailability: (path: string, inClosure: boolean) =>
      filePaneAvailability({
        inClosure,
        firstView: availabilityOf('editor'),
        absence: availabilityOf('absence'),
        landed: landedState.paths.has(path),
      }),
    useCloudOpenPending: () => false,
    useModelAvailability: () => 'ready',
    useLargeObjectPending: (path: string | undefined) => path !== undefined && largeObjectState.pending.has(path),
    useOpenedLargeObjectPending(path: string | undefined) {
      if (path !== undefined) {
        largeObjectState.opened.push(path);
      }
      return path !== undefined && largeObjectState.pending.has(path);
    },
  };
});

vi.mock('#routes/w.$workspace.$project/chat-print.js', () => ({
  PrintPanelBody: ({ isShown }: { readonly isShown?: boolean }) => {
    mockPrintBody(isShown);
    return <div data-testid='print-body' />;
  },
}));
vi.mock('#routes/w.$workspace.$project/chat-converter.js', () => ({
  ConverterPanelBody: ({ isShown }: { readonly isShown?: boolean }) => {
    mockExportBody(isShown);
    return <div data-testid='export-body' />;
  },
}));

vi.mock('sonner', () => ({ toast: { error: mockToastError } }));
vi.mock('#components/panes/use-is-top-right-group.js', () => ({
  useIsTopRightGroup: () => true,
}));
vi.mock('@taucad/ui/hooks/use-mobile', () => ({ useIsMobile: () => mobileState.value }));
vi.mock('#components/panes/dockview-split-action.js', () => ({
  DockviewSplitAction: ({
    containerApi,
    group,
    onDidSplit,
  }: IDockviewHeaderActionsProps & { onDidSplit?: (group: DockviewGroupPanel) => void }) => (
    <button
      type='button'
      onClick={() => {
        onDidSplit?.(containerApi.addGroup({ referenceGroup: group, direction: 'right' }));
      }}
    >
      Split view
    </button>
  ),
}));
const mockConnectWorkbench = vi.fn<
  (openPanel: (id: string) => unknown, activateFile?: (path: string) => unknown) => () => void
>(() => () => undefined);
const mockLayoutController = { registerWorkbench: vi.fn(() => () => undefined), personWorkbenchChanged: vi.fn() };
const mockSetWorkbenchOpen = vi.fn();
let readyDockviewApi: DockviewApi | undefined;
/* The live project's layout a row gives the workspace: absent, as on a share or preview page. */
const workspaceLayout: { value: { send: (event: { type: string }) => void } | undefined } = { value: undefined };
vi.mock('#components/panes/dockview.js', () => ({
  Dockview: ({ onReady }: { onReady: (event: DockviewReadyEvent) => void }) => {
    // As Dockview (`useKeptInstance`): `onReady` once per mounted instance, whatever the later renders pass.
    const announced = useRef(false);
    useEffect(() => {
      if (readyDockviewApi && !announced.current) {
        announced.current = true;
        onReady({ api: readyDockviewApi });
      }
    }, [onReady]);
    return <div data-testid='mounted-dockview' />;
  },
}));

vi.mock('#routes/w.$workspace.$project/project-workspace-context.js', async (importOriginal) => ({
  ...(await importOriginal<typeof ProjectWorkspaceContext>()),
  useProjectWorkspace: () => ({
    openPanel: mockOpenPanel,
    connectWorkbench: mockConnectWorkbench,
    layoutController: mockLayoutController,
    setWorkbenchOpen: mockSetWorkbenchOpen,
    layout: workspaceLayout.value,
  }),
}));

vi.mock('#routes/w.$workspace.$project/chat-file-tree.js', () => ({
  FileTreePanelBody: ({ actionsContainer }: { readonly actionsContainer?: Element | DocumentFragment }) => (
    <>
      {actionsContainer
        ? createPortal(
            <>
              <button type='button' aria-label='Create new file' />
              <button type='button' aria-label='Create new folder' />
              <button type='button' aria-label='Collapse all folders' />
            </>,
            actionsContainer,
          )
        : null}
      <div data-testid='file-tree' />
    </>
  ),
}));
vi.mock('@taucad/workbench-panes/components/pane-button', () => ({
  PaneButton: ({
    tooltip: _tooltip,
    tooltipSide: _tooltipSide,
    size: _size,
    ...properties
  }: React.ComponentProps<'button'> & {
    tooltip?: React.ReactNode;
    tooltipSide?: 'left' | 'right' | 'top' | 'bottom';
    size?: 'icon' | 'label';
  }) => <button type='button' {...properties} />,
}));

const mockResolve = vi.fn();
const mockReadRawBytes = vi.fn();
const mockWriteFile = vi.fn();
const mockDocuments = new Map<string, EditorDocument>();
const mockSessionApply = vi.fn((path: string, transaction: DocumentTransaction): DocumentChange | undefined =>
  mockDocuments.get(path)?.apply(transaction),
);
const mockSessionSave = vi.fn(async (_path: string): Promise<void> => undefined);
const mockSessionGet = vi.fn((path: string): EditorDocument | undefined => mockDocuments.get(path));
const mockSessionFlush = vi.fn((_path?: string): void => undefined);
/* Typing schedules a debounced save (D17); `mockSessionSave` stands for that schedule. */
const mockSession = {
  apply: mockSessionApply,
  scheduleSave: mockSessionSave,
  flushSaves: mockSessionFlush,
  get: mockSessionGet,
};

vi.mock('#hooks/use-editor-document-session.js', () => ({
  useEditorDocumentSession: () => mockSession,
}));

const mockUseFileContent =
  vi.fn<
    (
      path: string | undefined,
    ) => FileContentResult & { observation?: { status: string; error?: string }; retry?: () => void }
  >();

/* Paths whose fresh read after opening has not settled yet (STO-25, I7). */
const freshState = vi.hoisted(() => ({
  held: new Set<string>(),
  failed: new Map<string, unknown>(),
  readAfresh: new Set<string>(),
  retainValue: undefined as boolean | undefined,
  retry: (() => undefined) as () => void,
  settled: (() => undefined) as (path: string | undefined) => void,
}));
vi.mock('@taucad/files-ui/hooks/use-file-content', () => ({
  useFreshContent: (path: string | undefined, open: boolean) => ({
    state: open
      ? path !== undefined && freshState.failed.has(path)
        ? 'failed'
        : path !== undefined && freshState.held.has(path)
          ? 'waiting'
          : 'open'
      : 'waiting',
    cause: path === undefined ? undefined : freshState.failed.get(path),
    readAfresh: path !== undefined && freshState.readAfresh.has(path),
    retry: () => {
      freshState.retry();
    },
    settled: () => {
      freshState.settled(path);
    },
  }),
  useFileContent: (path: string | undefined, options?: Readonly<{ retainValue?: boolean }>) => {
    freshState.retainValue = options?.retainValue;
    const result = mockUseFileContent(path);
    return {
      ...result,
      observation: result.observation ?? { status: 'ready' },
      retry: result.retry ?? (() => undefined),
    };
  },
}));

const mockFileManager = {
  contentService: { resolve: mockResolve, readRawBytes: mockReadRawBytes },
  writeFile: mockWriteFile,
};

vi.mock('#hooks/use-file-manager.js', () => ({
  useFileManager: () => mockFileManager,
  /* The pane's read-only answer reads the file tree's provenance, and the tree
   * reader takes the *optional* manager so presentation-only surfaces can render
   * outside a provider. */
  useOptionalFileManager: () => mockFileManager,
}));

const editorMachineSnapshot = {
  context: {
    openFiles: [] as Array<{ paneId: string; path: string; readOnly?: boolean }>,
    fileSidebars: {} as Record<string, number>,
    panelState: { desktopLayout: { workbenchOpen: true } },
    pendingOpenFile: undefined as { path: string } | undefined,
  },
  matches: (_value: unknown) => true,
  status: 'active',
  output: undefined,
  error: undefined,
};

let currentEditorSnapshot = editorMachineSnapshot;
type EditorListener =
  | ((snapshot: typeof editorMachineSnapshot) => void)
  | { next: (snapshot: typeof editorMachineSnapshot) => void };
const editorListeners = new Set<EditorListener>();
const publishOpenFiles = (openFiles: typeof editorMachineSnapshot.context.openFiles): void => {
  currentEditorSnapshot = { ...editorMachineSnapshot, context: { ...editorMachineSnapshot.context, openFiles } };
  for (const listener of editorListeners) {
    if (typeof listener === 'function') {
      listener(currentEditorSnapshot);
    } else {
      listener.next(currentEditorSnapshot);
    }
  }
};

/* The editor's emitted events, by type: a row emits one with `emitEditor`. */
const editorEventListeners = new Map<string, Set<(event: { type: string }) => void>>();
const emitEditor = (event: { type: string; path?: string; error?: Error }): void => {
  for (const listener of editorEventListeners.get(event.type) ?? []) {
    listener(event);
  }
};

/* A shared page's editor runs the workbench's adapter (A8c): the mock hosts it the way the editor does. */
const dockAdapters = new Map<string, Actor<typeof workbenchAdapterLogic>>();
const hostDock = (event: { type: string }): void => {
  if (event.type === 'dockReady') {
    const ready = event as WorkbenchDockReady;
    for (const [id, adapter] of dockAdapters) {
      adapter.stop();
      dockAdapters.delete(id);
    }
    const adapter = createActor(workbenchAdapterLogic, { input: { api: ready.api, ports: ready.ports } });
    dockAdapters.set(dockAdapterId('workbench', ready.dockId), adapter);
    adapter.start();
  } else if (event.type === 'dockReleased') {
    const id = dockAdapterId('workbench', (event as WorkbenchDockReleased).dockId);
    dockAdapters.get(id)?.stop();
    dockAdapters.delete(id);
  }
};

const mockEditorRef = {
  on: (type: string, listener: (event: { type: string }) => void) => {
    const listeners = editorEventListeners.get(type) ?? new Set();
    listeners.add(listener);
    editorEventListeners.set(type, listeners);
    return { unsubscribe: () => listeners.delete(listener) };
  },
  send: vi.fn(hostDock),
  getSnapshot: () => ({ ...currentEditorSnapshot, children: Object.fromEntries(dockAdapters) }),
  subscribe: (listener: EditorListener) => {
    editorListeners.add(listener);
    return { unsubscribe: () => editorListeners.delete(listener) };
  },
};

vi.mock('#hooks/use-project.js', () => ({
  useProject: () => ({
    editorRef: mockEditorRef,
    geometryUnits: new Map(),
    mainEntryPath: 'main.ts',
    /* A shared project's runtime has no layout; the shell port is all the workspace asks of it here. */
    projectRuntime: { layout: undefined, shell: { set: () => undefined, release: () => undefined } },
    projectRef: {
      send: mockProjectSend,
      getSnapshot: () => ({ context: { project: undefined } }),
      subscribe: () => ({ unsubscribe: () => undefined }),
    },
  }),
}));

vi.mock('#hooks/use-kernel-diagnostics.js', () => ({
  useKernelDiagnostics: () => ({ handleValidate: vi.fn() }),
}));

vi.mock('#flags/feature-flags.js', () => ({ isFeatureEnabled: () => featureState.machines }));
vi.mock('#flags/use-feature.js', () => ({
  useFeature: () => featureState.value,
}));

const defaultViewer = ({
  filePath,
  content,
  isEditorReady,
}: {
  filePath: string;
  content: string;
  onChange?: (value: string) => void;
  isEditorReady?: boolean;
  textEditor?: {
    readonly language: string;
    readonly onApply: (document: EditorDocument, transaction: DocumentTransaction) => DocumentChange | undefined;
    readonly onHistory: (document: EditorDocument, kind: 'undo' | 'redo') => DocumentChange | undefined;
  };
}) => (
  <div data-testid='viewer' data-editor-ready={isEditorReady}>
    <div data-testid='viewer-path'>{filePath}</div>
    <div data-testid='viewer-content'>{content}</div>
  </div>
);
const mockResolveViewer = vi.fn().mockReturnValue(defaultViewer);

vi.mock('#routes/w.$workspace.$project/file-viewers/built-in-viewers.js', () => ({
  fileViewerRouter: {
    resolve: (probe: { readonly path: string; readonly content: { readonly kind: 'text' | 'binary' } }) => {
      if (probe.content.kind === 'binary') {
        return {
          id: 'binary-warning',
          requestsFiles: false,
          render: (request: {
            readonly binaryFallback?: { readonly onForceOpen: () => void };
            readonly renderPane: (content: { readonly body: React.ReactNode }) => React.ReactNode;
          }): React.ReactNode =>
            request.renderPane({
              body: (
                <div>
                  <p>The file is binary or uses an unsupported text encoding.</p>
                  <button type='button' onClick={request.binaryFallback?.onForceOpen}>
                    Open Anyway
                  </button>
                </div>
              ),
            }),
        };
      }
      const Viewer = mockResolveViewer(probe) as typeof defaultViewer;
      return {
        id: 'viewer',
        requestsFiles: true,
        presentation: probe.path.toLowerCase().endsWith('.md')
          ? {
              defaultViewId: 'preview',
              views: [
                { id: 'preview', label: 'Preview' },
                { id: 'source', label: 'Source' },
              ],
            }
          : undefined,
        render: (request: {
          readonly path: string;
          readonly resource: { readonly outcome: FileContentResult };
          readonly textEditor?: {
            readonly language: string;
            readonly onApply: (
              document: EditorDocument,
              transaction: DocumentTransaction,
            ) => DocumentChange | undefined;
            readonly onHistory: (document: EditorDocument, kind: 'undo' | 'redo') => DocumentChange | undefined;
          };
          readonly renderPane: (content: {
            readonly actions?: React.ReactNode;
            readonly body: React.ReactNode;
          }) => React.ReactNode;
        }): React.ReactNode => {
          const { outcome } = request.resource;
          const content = outcome.kind === 'text' ? new TextDecoder().decode(outcome.content) : '';
          return request.renderPane({
            actions:
              probe.path === 'README.md' ? (
                <button type='button' aria-label='Viewer action'>
                  Viewer
                </button>
              ) : undefined,
            body: <Viewer filePath={request.path} content={content} textEditor={request.textEditor} />,
          });
        },
      };
    },
  },
}));

vi.mock('@taucad/files-ui/components/files/file-selector', () => ({
  FileSelector: ({
    onSelect,
    placeholder,
  }: {
    readonly onSelect?: (path: string) => void;
    readonly placeholder?: string;
  }) => (
    <div data-testid='file-selector'>
      <button type='button' aria-label={placeholder} onClick={() => onSelect?.('src/peer.ts')}>
        Select peer file
      </button>
    </div>
  ),
}));

const {
  FileEditor,
  WorkbenchDockview,
  handleWorkbenchDrop,
  handleWorkbenchPanelRemoved,
  isWorkbenchPanelFilesContext,
  openWorkbenchUtility,
  isWorkbenchSurfaceAllowed,
  openWorkbenchFiles,
  openFilesFromPlaceholder,
  createWorkbenchNewTab,
  replaceWorkbenchPlaceholderWithUtility,
  reconcileWorkbenchFiles,
  normalizeFilePaneState,
  restoreWorkbenchLayout,
  seedFreshWorkbench,
  WorkbenchEmptyGroupWatermark,
  WorkbenchDockviewTab,
  WorkbenchLeftActions,
  getWorkbenchTabIcon,
  WorkbenchPlaceholderPanel,
  WorkbenchRightHeaderActions,
  workbenchSurfaces,
  workbenchPanels,
  PrintWorkbenchPanel,
  ExportWorkbenchPanel,
} = await import('#routes/w.$workspace.$project/chat-workbench-dockview.js');

const actualWorkspace = await vi.importActual<typeof ProjectWorkspaceContext>(
  '#routes/w.$workspace.$project/project-workspace-context.js',
);
const { ProjectWorkspaceProvider } = await import('#routes/w.$workspace.$project/project-workspace-provider.js');

/* Every case starts from the same fixtures: a wide screen, no workspace layout, the default flags, no open files and
 * no file, read or large-object state. A case that set one must not decide what a later one sees, whatever order the
 * cases run in: a phone left set, for one, sends a Files request to the phone's tabs instead of the connected
 * workbench. Cases that restore their own fixtures in `finally` keep doing so; this covers the ones that did not. */
beforeEach(() => {
  mobileState.value = false;
  workspaceLayout.value = undefined;
  featureState.value = false;
  featureState.machines = true;
  largeObjectState.pending.clear();
  largeObjectState.opened.length = 0;
  surfaceAvailability.current = new Map();
  landedState.paths.clear();
  freshState.held.clear();
  freshState.failed.clear();
  freshState.readAfresh.clear();
  freshState.retainValue = undefined;
  freshState.retry = () => undefined;
  freshState.settled = () => undefined;
  editorMachineSnapshot.context.openFiles = [];
  editorMachineSnapshot.context.pendingOpenFile = undefined;
  currentEditorSnapshot = editorMachineSnapshot;
  readyDockviewApi = undefined;
  mockDocuments.clear();
});

describe('hidden workbench operation panels', () => {
  it.each([
    ['Print', PrintWorkbenchPanel, mockPrintBody],
    ['Export', ExportWorkbenchPanel, mockExportBody],
  ] as const)('passes hidden visibility to mounted %s body and wakes it on reveal', async (_name, Panel, body) => {
    let onVisibilityChange: (() => void) | undefined;
    const api = {
      isVisible: false,
      onDidVisibilityChange: (listener: () => void) => {
        onVisibilityChange = listener;
        return { dispose: vi.fn() };
      },
    } as unknown as IDockviewPanelProps['api'];
    const properties = { api } as IDockviewPanelProps;

    render(<Panel {...properties} />);
    // The body is its own chunk (PL5): it mounts once the lazy import settles.
    await waitFor(() => {
      expect(body).toHaveBeenLastCalledWith(false);
    });

    act(() => {
      Object.assign(api, { isVisible: true });
      onVisibilityChange?.();
    });
    expect(body).toHaveBeenLastCalledWith(true);
  });
});

const createTabProperties = ({
  id,
  title,
  params = {},
}: {
  readonly id: string;
  readonly title: string;
  readonly params?: Record<string, unknown>;
}): IDockviewPanelHeaderProps => {
  const group = { panels: [] } as unknown as DockviewGroupPanel;
  const api = {
    id,
    title,
    group,
    close: vi.fn(),
    setActive: vi.fn(),
    updateParameters: vi.fn(),
    onDidTitleChange: vi.fn(() => ({ dispose: vi.fn() })),
    onDidGroupChange: vi.fn(() => ({ dispose: vi.fn() })),
  } as unknown as DockviewPanelApi;
  group.panels.push({ id, api } as unknown as IDockviewPanel);

  return {
    api,
    containerApi: { addGroup: vi.fn() } as unknown as DockviewApi,
    params,
    tabLocation: 'header',
  };
};

describe('WorkbenchDockviewTab', () => {
  it('uses one custom menu for utility and file tabs while keeping file-only actions contextual', async () => {
    const utility = createTabProperties({ id: 'workbench:parameters', title: 'Parameters' });
    const { unmount } = render(
      <TooltipProvider>
        <WorkbenchDockviewTab {...utility} />
      </TooltipProvider>,
    );

    fireEvent.contextMenu(screen.getByText('Parameters'));

    expect(await screen.findByRole('menuitem', { name: 'Close' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Copy Path' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('menuitem', { name: 'Split Right' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Open in Viewer' })).not.toBeInTheDocument();

    unmount();

    const file = createTabProperties({ id: 'file-1', title: 'main.ts', params: { filePath: 'src/main.ts' } });
    render(
      <TooltipProvider>
        <WorkbenchDockviewTab {...file} />
      </TooltipProvider>,
    );

    fireEvent.contextMenu(screen.getByText('main.ts'));

    expect(await screen.findByRole('menuitem', { name: 'Open in Viewer' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('menuitem', { name: 'Reveal in File Tree' }));
    expect(file.api.updateParameters).toHaveBeenCalledWith({ filesOpen: true });
    expect(file.api.setActive).toHaveBeenCalledOnce();
  });
});

const mockPanelApi = {
  updateParameters: vi.fn(),
  setTitle: vi.fn(),
  isVisible: true,
  onDidVisibilityChange: () => ({ dispose: vi.fn() }),
} as unknown as IDockviewPanelProps['api'];

describe('getWorkbenchTabIcon', () => {
  it('should mark printer files with the printer icon, as the viewer tab does, and leave other files to their extension', () => {
    const icon = (id: string, params: Record<string, unknown>): React.ReactNode =>
      getWorkbenchTabIcon(createTabProperties({ id, title: id, params }));
    for (const filePath of ['exports/main.gcode.3mf', 'prints/bracket.gcode']) {
      const element = icon('file-1', { filePath });
      expect(isValidElement(element) && element.type).toBe(Printer);
    }
    expect(icon('file-2', { filePath: 'main.scad' })).toBeUndefined();
    expect(icon('file-3', { filePath: 'exports/main.3mf' })).toBeUndefined();
  });
});

describe('WorkbenchRightHeaderActions', () => {
  beforeEach(() => {
    mobileState.value = false;
  });

  it('keeps an exact slot for the persistent toggle', () => {
    const properties = { group: {}, containerApi: {} } as unknown as IDockviewHeaderActionsProps;
    render(<WorkbenchRightHeaderActions {...properties} />);

    const slot = screen.getByTestId('workbench-toggle-slot');
    expect(slot).toHaveClass('size-7');
    expect(screen.queryByRole('button', { name: /Split/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Toggle Workbench lane' })).not.toBeInTheDocument();
  });

  it('does not reserve the desktop toggle slot in the mobile workbench', () => {
    mobileState.value = true;
    const properties = { group: {}, containerApi: {} } as unknown as IDockviewHeaderActionsProps;
    render(<WorkbenchRightHeaderActions {...properties} />);

    expect(screen.queryByRole('button', { name: /Split/ })).not.toBeInTheDocument();
    expect(screen.queryByTestId('workbench-toggle-slot')).not.toBeInTheDocument();
  });

  it('keeps the reserved top-right rail above the body-scoped Files sidecar', () => {
    const properties = { group: {}, containerApi: {} } as unknown as IDockviewHeaderActionsProps;
    render(<WorkbenchRightHeaderActions {...properties} />);

    expect(screen.getByTestId('workbench-toggle-slot')).toBeInTheDocument();
  });
});

describe('FileEditor routing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    editorMachineSnapshot.context.openFiles = [];
    currentEditorSnapshot = editorMachineSnapshot;
    editorListeners.clear();
    mockDocuments.clear();
    mockSessionSave.mockResolvedValue(undefined);
    mockResolveViewer.mockReturnValue(defaultViewer);
  });

  it('should render the pane placeholder when outcome is loading', () => {
    mockUseFileContent.mockReturnValue({ kind: 'loading' });

    render(<FileEditor paneId={testPane} filePath='mystery.dat' panelApi={mockPanelApi} />);

    const placeholder = screen.getByRole('group', { name: 'Loading mystery.dat' });
    expect(placeholder).toHaveAttribute('data-slot', 'editor-pane-placeholder');
    expect(placeholder).toHaveAttribute('aria-busy', 'true');
    expect(screen.getAllByRole('group', { name: 'File actions for mystery.dat' })).toHaveLength(1);
  });

  it('does not load the editor runtime or syntax for a hidden source pane', async () => {
    const api = { ...mockPanelApi, isVisible: false } as unknown as IDockviewPanelProps['api'];
    mockUseFileContent.mockReturnValue({ kind: 'loading' });
    render(<FileEditor paneId={hiddenPane} filePath='main.ts' panelApi={api} />);

    await act(async () => undefined);
    expect(screen.getByRole('group', { name: 'Loading main.ts' })).toHaveAttribute('aria-busy', 'true');
    expect(mockEditorRuntimeImported).not.toHaveBeenCalled();
    expect(mockLoadEditorSyntax).not.toHaveBeenCalled();
    expect(mockEditorViewMounted).not.toHaveBeenCalled();
  });

  it('loads the visible source editor runtime while file content is still pending', async () => {
    let content: FileContentResult = { kind: 'loading' };
    mockUseFileContent.mockImplementation(() => content);
    const pane = render(<FileEditor paneId={sourcePane} filePath='main.ts' panelApi={mockPanelApi} />);

    expect(screen.getByRole('group', { name: 'Loading main.ts' })).toHaveAttribute('aria-busy', 'true');
    await waitFor(() => {
      expect(mockEditorRuntimeImported).toHaveBeenCalledOnce();
      expect(mockLoadEditorSyntax).toHaveBeenCalledWith('typescript', expect.any(AbortSignal));
    });
    expect(mockEditorViewMounted).not.toHaveBeenCalled();
    expect(mockResolveViewer).not.toHaveBeenCalled();

    content = { kind: 'text', content: new TextEncoder().encode('let ready = true;') };
    pane.rerender(
      <FileEditor
        paneId={sourcePane}
        filePath='main.ts'
        panelApi={mockPanelApi}
        parameters={{ filePath: 'main.ts' }}
      />,
    );
    expect(screen.getByTestId('viewer-content')).toHaveTextContent('let ready = true;');
  });

  /* Loading states UX blueprint P-i: the pane owns one "Opening file" wait, in its header's slot (the first child of
     its file actions), which survives the body's move from the loading branch to the routed viewer and keeps its
     500 ms minimum there. */
  it('keeps one Opening file wait in the header slot across the move from loading to the file’s text', () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(100);
    onTestFinished(() => {
      now.mockRestore();
    });
    let content: FileContentResult = { kind: 'loading' };
    mockUseFileContent.mockImplementation(() => content);
    const pane = render(<FileEditor paneId={waitPane} filePath='main.ts' panelApi={mockPanelApi} />);
    const slot = pane.container.querySelector('[data-slot="wait-indicator"]');
    expect(slot).toHaveAttribute('data-state', 'waiting');
    expect(slot).toHaveTextContent('Opening file…');
    // In the header's actions group, first, as the inline skin: nothing overlays the code area.
    const actions = screen.getByRole('group', { name: 'File actions for main.ts' });
    expect(actions.firstElementChild).toContainElement(slot as HTMLElement);
    expect(screen.getByRole('group', { name: 'Loading main.ts' })).not.toContainElement(slot as HTMLElement);
    expect(slot?.closest('.absolute')).toBeNull();

    now.mockReturnValue(600);
    content = { kind: 'text', content: new TextEncoder().encode('let ready = true;') };
    pane.rerender(
      <FileEditor paneId={waitPane} filePath='main.ts' panelApi={mockPanelApi} parameters={{ filePath: 'main.ts' }} />,
    );
    expect(screen.getByTestId('viewer-content')).toHaveTextContent('let ready = true;');
    // The same node, still first in the actions: shown at 400 ms, it holds until 900 ms, 300 ms after the text.
    expect(pane.container.querySelector('[data-slot="wait-indicator"]')).toBe(slot);
    expect(screen.getByRole('group', { name: 'File actions for main.ts' }).firstElementChild).toContainElement(
      slot as HTMLElement,
    );
    expect(slot).toHaveAttribute('data-state', 'holding');
    expect(
      slot
        ?.querySelector<HTMLElement>('[data-slot="wait-indicator-body"]')
        ?.style.getPropertyValue('--wait-hide-delay'),
    ).toBe('300ms');
  });

  it('reads the file again on Retry, times a new wait from it, and keeps focus in the pane', async () => {
    const user = userEvent.setup();
    const now = vi.spyOn(performance, 'now').mockReturnValue(100);
    onTestFinished(() => {
      now.mockRestore();
    });
    const retry = vi.fn();
    mockUseFileContent.mockReturnValue({ kind: 'loading', retry });
    const pane = render(
      <FileEditor paneId={exampleId(editorPaneIdSchema, 'retry-pane')} filePath='main.ts' panelApi={mockPanelApi} />,
    );

    now.mockReturnValue(20_000);
    // The slow words and Retry are laid out from the wait's start; CSS shows them at 10,000 ms.
    await user.click(screen.getByRole('button', { name: 'Try again' }));

    expect(retry).toHaveBeenCalledOnce();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toContainElement(pane.container.querySelector('[data-slot="wait-indicator"]'));
    const body = pane.container.querySelector<HTMLElement>('[data-slot="wait-indicator-body"]');
    expect(body?.style.getPropertyValue('--wait-reveal-delay')).toBe('300ms');
  });

  /* A wait that starts late in an untouched page (a record apply opening a file) starts now, never at navigation. */
  it('times a pane wait that starts late without a gesture from its own start, and does not announce it', () => {
    vi.stubGlobal(
      'navigator',
      Object.assign(Object.create(navigator) as Navigator, {
        userActivation: { isActive: false, hasBeenActive: false },
      }),
    );
    const now = vi.spyOn(performance, 'now').mockReturnValue(30_000);
    onTestFinished(() => {
      now.mockRestore();
      vi.unstubAllGlobals();
    });
    mockUseFileContent.mockReturnValue({ kind: 'loading' });
    const pane = render(
      <FileEditor paneId={exampleId(editorPaneIdSchema, 'late-pane')} filePath='main.ts' panelApi={mockPanelApi} />,
    );

    const slot = pane.container.querySelector('[data-slot="wait-indicator"]');
    const revealDelay = slot
      ?.querySelector<HTMLElement>('[data-slot="wait-indicator-body"]')
      ?.style.getPropertyValue('--wait-reveal-delay');
    expect(Number.parseFloat(revealDelay ?? '')).toBeGreaterThanOrEqual(300);
    expect(slot).not.toHaveAttribute('role');
  });

  /* A Retry is a gesture: the new wait is its own announcement group even in a pane restored without one. */
  it('announces the wait a Retry starts in a pane restored without a gesture', async () => {
    const user = userEvent.setup();
    const activation = { isActive: false, hasBeenActive: false };
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator) as Navigator, { userActivation: activation }));
    const now = vi.spyOn(performance, 'now').mockReturnValue(100);
    onTestFinished(() => {
      now.mockRestore();
      vi.unstubAllGlobals();
    });
    const retry = vi.fn();
    mockUseFileContent.mockReturnValue({ kind: 'loading', retry });
    const pane = render(
      <FileEditor paneId={exampleId(editorPaneIdSchema, 'restored-pane')} filePath='main.ts' panelApi={mockPanelApi} />,
    );
    const slot = pane.container.querySelector('[data-slot="wait-indicator"]');
    expect(slot).not.toHaveAttribute('role');

    now.mockReturnValue(10_100);
    await user.click(screen.getByRole('button', { name: 'Try again' }));

    expect(retry).toHaveBeenCalledOnce();
    expect(pane.container.querySelector('[data-slot="wait-indicator"]')).toBe(slot);
    expect(slot).toHaveAttribute('role', 'status');
  });

  it('announces the wait of a pane a person opened', () => {
    vi.stubGlobal(
      'navigator',
      Object.assign(Object.create(navigator) as Navigator, {
        userActivation: { isActive: true, hasBeenActive: true },
      }),
    );
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    mockUseFileContent.mockReturnValue({ kind: 'loading' });
    const pane = render(
      <FileEditor paneId={exampleId(editorPaneIdSchema, 'opened-pane')} filePath='main.ts' panelApi={mockPanelApi} />,
    );

    expect(pane.container.querySelector('[data-slot="wait-indicator"]')).toHaveAttribute('role', 'status');
  });

  it('does not rerender for unrelated or unchanged open file entries', () => {
    mockUseFileContent.mockReturnValue({ kind: 'loading' });
    editorMachineSnapshot.context.openFiles = [{ paneId: editorPaneIdSchema.parse('pane-1'), path: 'image.png' }];
    render(<FileEditor paneId={pane1} filePath='image.png' panelApi={mockPanelApi} />);
    const renders = mockUseFileContent.mock.calls.length;

    act(() => {
      publishOpenFiles([
        { paneId: editorPaneIdSchema.parse('pane-1'), path: 'image.png' },
        { paneId: editorPaneIdSchema.parse('other-pane'), path: 'other.txt' },
      ]);
    });
    expect(mockUseFileContent).toHaveBeenCalledTimes(renders);

    act(() => {
      publishOpenFiles([{ paneId: editorPaneIdSchema.parse('pane-1'), path: 'image.png', readOnly: true }]);
    });
    expect(mockUseFileContent).toHaveBeenCalledTimes(renders + 1);

    act(() => {
      publishOpenFiles([{ paneId: editorPaneIdSchema.parse('pane-1'), path: 'renamed.png', readOnly: true }]);
    });
    expect(mockUseFileContent).toHaveBeenLastCalledWith('renamed.png');
  });

  it('offers text editing without a language service readiness gate', () => {
    mockUseFileContent.mockReturnValue({ kind: 'text', content: new TextEncoder().encode('x') });
    render(<FileEditor paneId={testPane} filePath='main.ts' panelApi={mockPanelApi} />);
    expect(screen.getByTestId('viewer')).toBeInTheDocument();
    expect(mockResolveViewer).toHaveBeenCalled();
  });

  it('holds a hidden code pane at the placeholder until Dockview shows it', () => {
    let onVisibilityChange: (() => void) | undefined;
    const api = {
      ...mockPanelApi,
      isVisible: false,
      onDidVisibilityChange: (listener: () => void) => {
        onVisibilityChange = listener;
        return { dispose: vi.fn() };
      },
    } as unknown as IDockviewPanelProps['api'];
    mockUseFileContent.mockReturnValue({ kind: 'text', content: new TextEncoder().encode('x') });
    render(<FileEditor paneId={hiddenPane} filePath='main.ts' panelApi={api} />);
    expect(screen.queryByTestId('viewer')).not.toBeInTheDocument();
    act(() => {
      Object.assign(api, { isVisible: true });
      onVisibilityChange?.();
    });
    expect(screen.getByTestId('viewer')).toBeInTheDocument();
  });

  it('should render the binary warning when outcome is binary, regardless of filename', () => {
    mockUseFileContent.mockReturnValue({
      kind: 'binary',
      size: 5 * 1024 * 1024,
      head: new Uint8Array([0x00, 0x01, 0x02]),
      revision: 1,
    });

    render(<FileEditor paneId={testPane} filePath='mystery.dat' panelApi={mockPanelApi} />);

    expect(screen.getByText(/binary or uses an unsupported text encoding/i)).toBeInTheDocument();
    expect(screen.getAllByRole('group', { name: 'File actions for mystery.dat' })).toHaveLength(1);
  });

  it('should re-resolve with forceText and large sizeLimit when Open Anyway is clicked on a binary file', async () => {
    const user = userEvent.setup();
    mockUseFileContent.mockReturnValue({
      kind: 'binary',
      size: 5 * 1024 * 1024,
      head: new Uint8Array([0x00, 0x01, 0x02]),
      revision: 1,
    });

    render(<FileEditor paneId={testPane} filePath='mystery.dat' panelApi={mockPanelApi} />);

    await user.click(screen.getByRole('button', { name: /open anyway/i }));

    expect(mockResolve).toHaveBeenCalledWith('mystery.dat', {
      forceText: true,
      sizeLimit: Number.MAX_SAFE_INTEGER,
    });
  });

  it('should render the too-large warning with size and limit when outcome is too-large', () => {
    mockUseFileContent.mockReturnValue({
      kind: 'too-large',
      size: 5 * 1024 * 1024,
      limit: 2 * 1024 * 1024,
    });

    render(<FileEditor paneId={testPane} filePath='mystery.dat' panelApi={mockPanelApi} />);

    expect(screen.getByText(/5\.0 MB/)).toBeInTheDocument();
    expect(screen.getByText(/2\.0 MB/)).toBeInTheDocument();
    expect(screen.getAllByRole('group', { name: 'File actions for mystery.dat' })).toHaveLength(1);
  });

  it('should re-resolve with large sizeLimit when Open Anyway is clicked on a too-large file', async () => {
    const user = userEvent.setup();
    mockUseFileContent.mockReturnValue({
      kind: 'too-large',
      size: 5 * 1024 * 1024,
      limit: 2 * 1024 * 1024,
    });

    render(<FileEditor paneId={testPane} filePath='mystery.dat' panelApi={mockPanelApi} />);

    await user.click(screen.getByRole('button', { name: /open anyway/i }));

    expect(mockResolve).toHaveBeenCalledWith('mystery.dat', {
      sizeLimit: Number.MAX_SAFE_INTEGER,
    });
  });

  it('should render the error placeholder with the cause when outcome is error', () => {
    mockUseFileContent.mockReturnValue({ kind: 'error', cause: new Error('disk on fire') });

    render(<FileEditor paneId={testPane} filePath='mystery.dat' panelApi={mockPanelApi} />);

    expect(screen.getByText(/failed to load file/i)).toBeInTheDocument();
    expect(screen.getByText(/disk on fire/)).toBeInTheDocument();
    expect(screen.getAllByRole('group', { name: 'File actions for mystery.dat' })).toHaveLength(1);
  });

  it('should render the file-not-found placeholder with the file selector when outcome is orphaned', () => {
    mockUseFileContent.mockReturnValue({ kind: 'orphaned' });

    render(<FileEditor paneId={testPane} filePath='mystery.dat' panelApi={mockPanelApi} />);

    expect(screen.getByText(/file not found/i)).toBeInTheDocument();
    expect(screen.getAllByTestId('file-selector')).toHaveLength(2);
    expect(screen.getAllByRole('group', { name: 'File actions for mystery.dat' })).toHaveLength(1);
  });

  /* STO-25, I7: a pane opened before the open's apply has landed every file never calls an arriving file missing. */
  it('should show a file still to land as waiting, not as not found, while the apply writes the rest', () => {
    surfaceAvailability.current = new Map([['absence', 'preparing']]);
    mockUseFileContent.mockReturnValue({ kind: 'orphaned' });
    try {
      render(<FileEditor paneId={testPane} filePath='lib/gear.scad' panelApi={mockPanelApi} />);

      expect(screen.queryByText(/file not found/i)).not.toBeInTheDocument();
      expect(screen.getByRole('group', { name: 'Waiting for gear.scad' })).toBeInTheDocument();
    } finally {
      surfaceAvailability.current = new Map();
    }
  });

  /*
   * A file outside the entry closure may still hold the previous revision's bytes while the open's apply writes it
   * (D9: an unlanded path is what is on disk). Its pane waits for every authored file; the closure opens at once.
   */
  it('should keep a pane outside the entry closure waiting while the open applies, never showing its old bytes', () => {
    surfaceAvailability.current = new Map([['absence', 'preparing']]);
    mockUseFileContent.mockReturnValue({ kind: 'text', content: new TextEncoder().encode('old') });
    try {
      render(<FileEditor paneId={otherPane} filePath='lib/gear.ts' panelApi={mockPanelApi} />);
      expect(screen.getByRole('group', { name: 'Waiting for gear.ts' })).toBeInTheDocument();
      expect(screen.queryByTestId('viewer')).not.toBeInTheDocument();
    } finally {
      surfaceAvailability.current = new Map();
    }
  });

  /* STO-25 gap 3: a file outside the closure opens on its own landing, and waits on it alone until then (I7). */
  it('should wait on a file outside the entry closure alone until the open lands it, then open it', () => {
    surfaceAvailability.current = new Map([['absence', 'preparing']]);
    mockUseFileContent.mockReturnValue({ kind: 'text', content: new TextEncoder().encode('new') });
    try {
      const { unmount } = render(<FileEditor paneId={otherPane} filePath='lib/gear.ts' panelApi={mockPanelApi} />);
      expect(screen.getByRole('group', { name: 'Waiting for gear.ts' })).toBeInTheDocument();
      expect(screen.queryByTestId('viewer')).not.toBeInTheDocument();
      unmount();

      /* The host names it landed: the same pane opens on its new bytes. */
      landedState.paths.add('lib/gear.ts');
      render(<FileEditor paneId={otherPane} filePath='lib/gear.ts' panelApi={mockPanelApi} />);
      expect(screen.getByTestId('viewer')).toBeInTheDocument();
    } finally {
      surfaceAvailability.current = new Map();
      landedState.paths.clear();
    }
  });

  /* STO-25, I7: a landed file's pane shows only a read begun after it opened, never what was cached before. */
  it('should never render bytes read before the pane opened, nor read anything while it waits', () => {
    mockUseFileContent.mockClear();
    surfaceAvailability.current = new Map([['absence', 'preparing']]);
    mockUseFileContent.mockReturnValue({ kind: 'text', content: new TextEncoder().encode('old') });
    try {
      const waiting = render(<FileEditor paneId={otherPane} filePath='lib/gear.ts' panelApi={mockPanelApi} />);
      expect(screen.getByRole('group', { name: 'Waiting for gear.ts' })).toBeInTheDocument();
      expect(mockUseFileContent).not.toHaveBeenCalledWith('lib/gear.ts');
      waiting.unmount();

      /* Landed, but the fresh read has not settled: still waiting, still nothing read for the pane. */
      landedState.paths.add('lib/gear.ts');
      freshState.held.add('lib/gear.ts');
      const landed = render(<FileEditor paneId={otherPane} filePath='lib/gear.ts' panelApi={mockPanelApi} />);
      expect(screen.getByRole('group', { name: 'Waiting for gear.ts' })).toBeInTheDocument();
      expect(screen.queryByTestId('viewer')).not.toBeInTheDocument();
      expect(mockUseFileContent).not.toHaveBeenCalledWith('lib/gear.ts');
      landed.unmount();

      freshState.held.clear();
      render(<FileEditor paneId={otherPane} filePath='lib/gear.ts' panelApi={mockPanelApi} />);
      expect(screen.getByTestId('viewer')).toBeInTheDocument();
      expect(mockUseFileContent).toHaveBeenCalledWith('lib/gear.ts');
    } finally {
      surfaceAvailability.current = new Map();
      landedState.paths.clear();
      freshState.held.clear();
    }
  });

  /* A fresh read that failed is shown failed with a way to try again, never as the bytes held before (I7). */
  it('should show a failed fresh read with Try again, not the content held before', async () => {
    const user = userEvent.setup();
    const retry = vi.fn();
    freshState.retry = retry;
    freshState.failed.set('lib/gear.ts', new Error('disk on fire'));
    mockUseFileContent.mockReturnValue({ kind: 'text', content: new TextEncoder().encode('old') });
    try {
      render(<FileEditor paneId={otherPane} filePath='lib/gear.ts' panelApi={mockPanelApi} />);
      expect(screen.getByText(/disk on fire/)).toBeInTheDocument();
      expect(screen.queryByTestId('viewer')).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Try again' }));
      expect(retry).toHaveBeenCalledOnce();
    } finally {
      freshState.failed.clear();
      freshState.retry = () => undefined;
    }
  });

  /* A pane that read afresh retains nothing from before it opened, until its own observation is ready. */
  it('should settle a fresh pane once its own observation is ready, not before', () => {
    const settled = vi.fn();
    freshState.settled = settled;
    freshState.readAfresh.add('lib/gear.ts');
    const content = new TextEncoder().encode('landed');
    mockUseFileContent.mockReturnValue({ kind: 'text', content, observation: { status: 'pending' } });
    try {
      const pending = render(<FileEditor paneId={otherPane} filePath='lib/gear.ts' panelApi={mockPanelApi} />);
      expect(mockUseFileContent).toHaveBeenLastCalledWith('lib/gear.ts');
      expect(freshState.retainValue).toBe(false);
      expect(settled).not.toHaveBeenCalled();
      pending.unmount();

      mockUseFileContent.mockReturnValue({ kind: 'text', content, observation: { status: 'ready' } });
      render(<FileEditor paneId={otherPane} filePath='lib/gear.ts' panelApi={mockPanelApi} />);
      expect(settled).toHaveBeenCalledExactlyOnceWith('lib/gear.ts');
    } finally {
      freshState.readAfresh.clear();
      freshState.settled = () => undefined;
    }
  });

  it('should never call a landed path missing before every authored file has landed', () => {
    surfaceAvailability.current = new Map([['absence', 'preparing']]);
    landedState.paths.add('lib/gone.ts');
    mockUseFileContent.mockReturnValue({ kind: 'orphaned' });
    try {
      render(<FileEditor paneId={otherPane} filePath='lib/gone.ts' panelApi={mockPanelApi} />);
      expect(screen.queryByText(/file not found/i)).not.toBeInTheDocument();
      expect(screen.getByTestId('project-wait-preparing')).toBeInTheDocument();
    } finally {
      surfaceAvailability.current = new Map();
      landedState.paths.clear();
    }
  });

  it('should let a failed open win over a file the open had landed', () => {
    surfaceAvailability.current = new Map([
      ['absence', 'failed'],
      ['editor', 'failed'],
    ]);
    landedState.paths.add('lib/gear.ts');
    mockUseFileContent.mockReturnValue({ kind: 'text', content: new TextEncoder().encode('partial') });
    try {
      render(<FileEditor paneId={otherPane} filePath='lib/gear.ts' panelApi={mockPanelApi} />);
      expect(screen.getByTestId('project-wait-failed')).toBeInTheDocument();
      expect(screen.queryByTestId('viewer')).not.toBeInTheDocument();
    } finally {
      surfaceAvailability.current = new Map();
      landedState.paths.clear();
    }
  });

  it('should open the entry closure’s own pane while the open applies the rest', () => {
    surfaceAvailability.current = new Map([['absence', 'preparing']]);
    mockUseFileContent.mockReturnValue({ kind: 'text', content: new TextEncoder().encode('x') });
    try {
      render(
        <FileEditor paneId={exampleId(editorPaneIdSchema, 'main-pane')} filePath='main.ts' panelApi={mockPanelApi} />,
      );
      expect(screen.getByTestId('viewer')).toBeInTheDocument();
    } finally {
      surfaceAvailability.current = new Map();
    }
  });

  it.each(['Select peer file', 'Select file to edit…'])(
    'keeps the original pane identity until a picker selection is materialized (%s)',
    async (selector) => {
      const original = panel('pane-original', {
        filePath: 'src/original.ts',
        paneId: editorPaneIdSchema.parse('pane-original'),
      });
      const dockview = createTestDockview([original]);
      original.api.updateParameters.mockImplementation((parameters: Record<string, unknown>) => {
        Object.assign(original.params, parameters);
      });
      editorMachineSnapshot.context.openFiles = [openFile('pane-original', 'src/original.ts')];
      mockUseFileContent.mockReturnValue({ kind: 'orphaned' });
      render(
        <FileEditor
          paneId={exampleId(editorPaneIdSchema, 'pane-original')}
          filePath='src/original.ts'
          panelApi={original.api as unknown as IDockviewPanelProps['api']}
        />,
      );

      const picker = screen.getAllByRole('button', { name: selector });
      expect(picker).toHaveLength(selector === 'Select peer file' ? 2 : 1);
      await userEvent.click(picker[0]!);
      expect(mockEditorRef.send).toHaveBeenCalledWith({ type: 'openFile', path: 'src/peer.ts', source: 'user' });
      // The machine has not published the selected file while its model acquisition is pending.
      expect(original.params['filePath']).toBe('src/original.ts');
      expect(original.api.setTitle).not.toHaveBeenCalled();
      expect(dockview.panels).toHaveLength(1);

      const materialized = [openFile('pane-original', 'src/original.ts'), openFile('pane-peer', 'src/peer.ts')];
      act(() => {
        publishOpenFiles(materialized);
      });
      const pending = reconcileWorkbenchFiles({
        api: dockview.api,
        openFiles: materialized,
        activePaneId: editorPaneIdSchema.parse('pane-peer'),
        isMobile: false,
        pendingUserFilePath: 'src/peer.ts',
        pendingFilePlacements: new Map(),
      });
      expect(pending).toBeUndefined();
      expect(dockview.panels.find((candidate) => candidate.id === 'pane-peer')?.api.setActive).toHaveBeenCalledOnce();
      expect(original.params['filePath']).toBe('src/original.ts');
    },
  );

  it('should keep the same editor body while unavailable observation offers Retry', async () => {
    const content = new TextEncoder().encode('unsaved edit');
    const retry = vi.fn();
    mockUseFileContent.mockReturnValue({ kind: 'text', content, observation: { status: 'ready' }, retry });
    const pane = render(<FileEditor paneId={testPane} filePath='main.ts' panelApi={mockPanelApi} />);
    const editor = screen.getByTestId('viewer');
    mockUseFileContent.mockReturnValue({
      kind: 'text',
      content,
      observation: { status: 'closed', error: 'watch closed' },
      retry,
    });
    pane.rerender(
      <FileEditor paneId={testPane} filePath='main.ts' panelApi={mockPanelApi} parameters={{ filePath: 'main.ts' }} />,
    );
    expect(screen.getByTestId('viewer')).toBe(editor);
    expect(screen.getByRole('status')).toHaveTextContent('File updates unavailable');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Retry file updates' }));
    expect(retry).toHaveBeenCalledOnce();
  });

  /* Open the UI, model waits: a file whose object has not arrived holds its pointer, which is never shown or edited. */
  it('shows a downloading file as loading, never as its pointer text, and opens it when it lands', () => {
    const pointer = 'version https://git-lfs.github.com/spec/v1\noid sha256:' + 'a'.repeat(64) + '\nsize 9\n';
    mockUseFileContent.mockReturnValue({ kind: 'text', content: new TextEncoder().encode(pointer) });
    largeObjectState.pending.add('models/part.step');
    try {
      const { unmount } = render(<FileEditor paneId={testPane} filePath='models/part.step' panelApi={mockPanelApi} />);
      const placeholder = screen.getByRole('status');
      expect(placeholder).toHaveAttribute('data-slot', 'large-object-pending');
      expect(placeholder).toHaveTextContent('Downloading part.step');
      expect(screen.queryByTestId('viewer')).not.toBeInTheDocument();
      expect(screen.queryByText(/git-lfs/u)).not.toBeInTheDocument();
      /* Open, so its object jumps the fill queue (D10). */
      expect(largeObjectState.opened).toContain('models/part.step');

      largeObjectState.pending.delete('models/part.step');
      mockUseFileContent.mockReturnValue({ kind: 'text', content: new TextEncoder().encode('solid part') });
      /* The real hook repaints on the projection; the mock is re-read by a fresh mount. */
      unmount();
      render(<FileEditor paneId={testPane} filePath='models/part.step' panelApi={mockPanelApi} />);
      expect(screen.getByTestId('viewer-content').textContent).toBe('solid part');
    } finally {
      largeObjectState.pending.clear();
      largeObjectState.opened.length = 0;
    }
  });

  it('should render the resolved viewer with decoded text content when outcome is text', () => {
    const content = new TextEncoder().encode('hello world');
    mockUseFileContent.mockReturnValue({ kind: 'text', content });

    render(<FileEditor paneId={testPane} filePath='main.ts' panelApi={mockPanelApi} />);

    expect(screen.getByTestId('viewer')).toBeInTheDocument();
    expect(screen.getByTestId('viewer-content').textContent).toBe('hello world');
    expect(screen.getByTestId('viewer-path').textContent).toBe('main.ts');
  });

  it('should own an accessible Files control, region, and width in the file pane', async () => {
    mockUseFileContent.mockReturnValue({ kind: 'text', content: new TextEncoder().encode('hello') });

    render(
      <FileEditor
        paneId={testPane}
        filePath='main.ts'
        parameters={{ filePath: 'main.ts', filesOpen: true, filesWidth: 312 }}
        panelApi={mockPanelApi}
      />,
    );

    const toggle = screen.getByRole('button', { name: 'Hide files for main.ts' });
    const region = screen.getByRole('region', { name: 'Files for main.ts' });
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(toggle).toHaveAttribute('aria-controls', region.id);
    expect(region).toHaveStyle({ width: '312px' });
    expect(screen.getByTestId('file-tree')).toBeInTheDocument();

    fireEvent.keyDown(screen.getByRole('separator', { name: 'Resize Files pane' }), { key: 'ArrowLeft' });
    expect(mockPanelApi.updateParameters).toHaveBeenCalledWith({ filesWidth: 320 });

    await userEvent.click(toggle);
    expect(mockPanelApi.updateParameters).toHaveBeenCalledWith({ filesOpen: false });
  });

  it('should apply restored Files widths in the same render without replacing the viewer', () => {
    mockUseFileContent.mockReturnValue({ kind: 'text', content: new TextEncoder().encode('hello') });
    const { rerender } = render(
      <FileEditor
        paneId={testPane}
        filePath='main.ts'
        parameters={{ filePath: 'main.ts', filesOpen: true, filesWidth: 200 }}
        panelApi={mockPanelApi}
      />,
    );
    const region = screen.getByRole('region', { name: 'Files for main.ts' });
    const toggle = screen.getByRole('button', { name: 'Hide files for main.ts' });
    toggle.focus();

    rerender(
      <FileEditor
        paneId={testPane}
        filePath='main.ts'
        parameters={{ filePath: 'main.ts', filesOpen: true, filesWidth: 344 }}
        panelApi={mockPanelApi}
      />,
    );

    expect(region).toHaveStyle({ width: '344px' });
    expect(toggle).toHaveFocus();
    expect(screen.getByRole('region', { name: 'Files for main.ts' })).toBe(region);
  });

  it.each([
    ['re-reads its file', { kind: 'loading' }],
    ['loses its file', { kind: 'orphaned' }],
  ] as const)('should keep the same open Files region while the pane %s', (_label, interim) => {
    let content: FileContentResult = { kind: 'text', content: new TextEncoder().encode('hello') };
    mockUseFileContent.mockImplementation(() => content);
    const parameters = { filePath: 'main.ts', filesOpen: true, filesWidth: 240 };
    const { rerender } = render(
      <FileEditor paneId={testPane} filePath='main.ts' parameters={parameters} panelApi={mockPanelApi} />,
    );
    const region = screen.getByRole('region', { name: 'Files for main.ts' });
    const tree = screen.getByTestId('file-tree');

    /* A move, rename or delete of the open file re-reads it: the tree beside it, and the folders open in it, stay. */
    content = interim;
    rerender(
      <FileEditor paneId={testPane} filePath='main.ts' parameters={{ ...parameters }} panelApi={mockPanelApi} />,
    );

    expect(screen.getByRole('region', { name: 'Files for main.ts' })).toBe(region);
    expect(screen.getByTestId('file-tree')).toBe(tree);
  });

  it('should keep drag widths local and discard cancelled gestures before the next resize', () => {
    mockUseFileContent.mockReturnValue({ kind: 'text', content: new TextEncoder().encode('hello') });
    render(
      <FileEditor
        paneId={testPane}
        filePath='main.ts'
        parameters={{ filePath: 'main.ts', filesOpen: true, filesWidth: 240 }}
        panelApi={mockPanelApi}
      />,
    );
    // The jsdom environment has no PointerEvent; pointer capture only needs the native event's id.
    const pointer = (type: string, clientX = 0): MouseEvent => {
      const event = new MouseEvent(type, { bubbles: true, button: 0, clientX });
      Object.defineProperty(event, 'pointerId', { value: 1 });
      return event;
    };
    const region = screen.getByRole('region', { name: 'Files for main.ts' });
    const sash = screen.getByRole('separator', { name: 'Resize Files pane' });
    vi.mocked(mockPanelApi.updateParameters).mockClear();
    mockEditorRef.send.mockClear();

    fireEvent(sash, pointer('pointerdown', 500));
    fireEvent(sash, pointer('pointermove', 440));
    expect(region).toHaveStyle({ width: '300px' });
    expect(mockPanelApi.updateParameters).not.toHaveBeenCalled();
    expect(mockEditorRef.send).not.toHaveBeenCalled();

    fireEvent(sash, pointer('pointercancel'));
    expect(region).toHaveStyle({ width: '240px' });
    fireEvent(sash, pointer('pointermove', 400));
    fireEvent(sash, pointer('pointerup'));
    expect(mockPanelApi.updateParameters).not.toHaveBeenCalled();

    fireEvent(sash, pointer('pointerdown', 500));
    fireEvent(sash, pointer('pointermove', 460));
    fireEvent(sash, pointer('pointerup'));
    expect(mockPanelApi.updateParameters).toHaveBeenCalledExactlyOnceWith({ filesWidth: 280 });
    expect(mockEditorRef.send).toHaveBeenCalledExactlyOnceWith({
      type: 'setFileSidebarWidth',
      path: 'main.ts',
      width: 280,
    });
  });

  it('should show file-tree actions before the Files toggle only while the pane is open', () => {
    mockUseFileContent.mockReturnValue({ kind: 'text', content: new TextEncoder().encode('hello') });
    const { rerender } = render(
      <FileEditor
        paneId={testPane}
        filePath='main.ts'
        parameters={{ filePath: 'main.ts', filesOpen: true }}
        panelApi={mockPanelApi}
      />,
    );

    const actions = screen.getByRole('group', { name: 'File actions for main.ts' });
    expect(
      within(actions)
        .getAllByRole('button')
        .map((button) => button.getAttribute('aria-label')),
    ).toEqual(['Create new file', 'Create new folder', 'Collapse all folders', 'Hide files for main.ts']);

    rerender(
      <FileEditor
        paneId={testPane}
        filePath='main.ts'
        parameters={{ filePath: 'main.ts', filesOpen: false }}
        panelApi={mockPanelApi}
      />,
    );

    expect(within(actions).queryByRole('button', { name: 'Create new file' })).not.toBeInTheDocument();
  });

  it('should omit Files controls for an ineligible viewer despite stale pane state', () => {
    mockUseFileContent.mockReturnValue({
      kind: 'binary',
      size: 3,
      head: new Uint8Array([0, 1, 2]),
      revision: 1,
    });

    render(
      <FileEditor
        paneId={exampleId(editorPaneIdSchema, 'image-pane')}
        filePath='image.bin'
        parameters={{ filePath: 'image.bin', filesOpen: true }}
        panelApi={mockPanelApi}
      />,
    );

    expect(screen.queryByRole('button', { name: /files for image\.bin/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Files for image.bin' })).not.toBeInTheDocument();
  });

  it('should expose the inverse Markdown view action through pane parameters', async () => {
    mockUseFileContent.mockReturnValue({ kind: 'text', content: new TextEncoder().encode('# Hello') });

    render(
      <FileEditor
        paneId={exampleId(editorPaneIdSchema, 'markdown-pane')}
        filePath='README.md'
        parameters={{ filePath: 'README.md', filesOpen: false, viewId: 'preview' }}
        panelApi={mockPanelApi}
      />,
    );

    const actions = screen.getByRole('group', { name: 'File actions for README.md' });
    const orderedActions = within(actions).getAllByRole('button');
    expect(orderedActions.map((action) => action.getAttribute('aria-label') ?? action.textContent)).toEqual([
      'Viewer action',
      'View source',
      'Show files for README.md',
    ]);
    expect(
      within(screen.getByTestId('viewer')).queryByRole('button', { name: 'Viewer action' }),
    ).not.toBeInTheDocument();

    await userEvent.click(within(actions).getByRole('button', { name: 'View source' }));
    expect(mockPanelApi.updateParameters).toHaveBeenCalledWith({ viewId: 'source' });
    expect(screen.getByRole('button', { name: 'Show files for README.md' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('should keep simultaneous file-pane owners independent', async () => {
    mockUseFileContent.mockReturnValue({ kind: 'text', content: new TextEncoder().encode('hello') });
    const firstApi = {
      ...mockPanelApi,
      updateParameters: vi.fn(),
      setTitle: vi.fn(),
    } as unknown as IDockviewPanelProps['api'];
    const secondApi = {
      ...mockPanelApi,
      updateParameters: vi.fn(),
      setTitle: vi.fn(),
    } as unknown as IDockviewPanelProps['api'];

    render(
      <>
        <FileEditor
          paneId={exampleId(editorPaneIdSchema, 'first-pane')}
          filePath='first.ts'
          parameters={{ filePath: 'first.ts', filesOpen: true, filesWidth: 200 }}
          panelApi={firstApi}
        />
        <FileEditor
          paneId={exampleId(editorPaneIdSchema, 'second-pane')}
          filePath='second.ts'
          parameters={{ filePath: 'second.ts', filesOpen: true, filesWidth: 344 }}
          panelApi={secondApi}
        />
      </>,
    );

    expect(screen.getByRole('region', { name: 'Files for first.ts' })).toHaveStyle({ width: '200px' });
    expect(screen.getByRole('region', { name: 'Files for second.ts' })).toHaveStyle({ width: '344px' });

    await userEvent.click(screen.getByRole('button', { name: 'Hide files for first.ts' }));
    expect(firstApi.updateParameters).toHaveBeenCalledWith({ filesOpen: false });
    expect(secondApi.updateParameters).not.toHaveBeenCalled();
  });

  it('should replace viewer actions atomically with the selected viewer', () => {
    mockUseFileContent.mockReturnValue({ kind: 'text', content: new TextEncoder().encode('# Hello') });
    const { rerender } = render(
      <FileEditor
        paneId={testPane}
        filePath='README.md'
        parameters={{ filePath: 'README.md', filesOpen: false, viewId: 'preview' }}
        panelApi={mockPanelApi}
      />,
    );
    expect(screen.getByRole('button', { name: 'Viewer action' })).toBeInTheDocument();

    rerender(
      <FileEditor
        paneId={testPane}
        filePath='main.ts'
        parameters={{ filePath: 'main.ts', filesOpen: false }}
        panelApi={mockPanelApi}
      />,
    );

    expect(screen.queryByRole('button', { name: 'Viewer action' })).not.toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'File actions for main.ts' })).toBeInTheDocument();
  });

  describe('content-driven routing for neutral filenames', () => {
    it('should route a neutral-named file with NUL byte to the binary warning', () => {
      const head = new Uint8Array(512);
      head[0] = 0x00;
      mockUseFileContent.mockReturnValue({ kind: 'binary', size: 5 * 1024 * 1024, head, revision: 1 });

      render(<FileEditor paneId={testPane} filePath='mystery.dat' panelApi={mockPanelApi} />);

      expect(screen.getByText(/binary or uses an unsupported text encoding/i)).toBeInTheDocument();
    });

    it('should route a neutral-named ASCII file over the open limit to the too-large warning', () => {
      mockUseFileContent.mockReturnValue({
        kind: 'too-large',
        size: 5 * 1024 * 1024,
        limit: 2 * 1024 * 1024,
      });

      render(<FileEditor paneId={testPane} filePath='mystery.dat' panelApi={mockPanelApi} />);

      expect(screen.getByText(/exceeds the .* editor limit/)).toBeInTheDocument();
    });

    it('should route small text content to the viewer regardless of filename', () => {
      mockUseFileContent.mockReturnValue({
        kind: 'text',
        content: new TextEncoder().encode('plain text'),
      });

      render(<FileEditor paneId={testPane} filePath='mystery.dat' panelApi={mockPanelApi} />);

      expect(screen.getByTestId('viewer')).toBeInTheDocument();
      expect(screen.getByTestId('viewer-content').textContent).toBe('plain text');
    });
  });

  describe('document transaction paneId resolution', () => {
    type EditorCallbacks = {
      readonly textEditor?: {
        readonly onApply: (document: EditorDocument, transaction: DocumentTransaction) => DocumentChange | undefined;
        readonly onHistory: (document: EditorDocument, kind: 'undo' | 'redo') => DocumentChange | undefined;
      };
    };
    const showEditButton = (document: EditorDocument, text: string): void => {
      mockResolveViewer.mockReturnValue(({ textEditor }: EditorCallbacks) => (
        <button
          type='button'
          data-testid='trigger-change'
          onClick={() => {
            textEditor?.onApply(document, {
              changes: [{ from: 0, to: document.text.length, insert: text }],
              origin: 'view',
              expectedVersion: document.version,
              viewId: 'pane-1',
            });
          }}
        >
          change
        </button>
      ));
    };

    it('saves the live renamed path using an accepted document transaction', async () => {
      const document = new EditorDocument('src/renamed.ts', 'hello');
      mockDocuments.set(document.path, document);
      editorMachineSnapshot.context.openFiles = [{ paneId: editorPaneIdSchema.parse('pane-1'), path: document.path }];
      mockUseFileContent.mockReturnValue({ kind: 'text', content: new TextEncoder().encode('hello') });
      showEditButton(document, 'new content');
      render(<FileEditor paneId={pane1} filePath='src/original.ts' panelApi={mockPanelApi} />);
      await userEvent.click(screen.getByTestId('trigger-change'));
      expect(document.text).toBe('new content');
      expect(mockSessionApply).toHaveBeenCalledWith('src/renamed.ts', expect.objectContaining({ origin: 'view' }));
      expect(mockSessionSave).toHaveBeenCalledWith('src/renamed.ts');
      expect(mockWriteFile).not.toHaveBeenCalled();
    });

    it('rejects edits after a pane closes', async () => {
      const document = new EditorDocument('src/ghost.ts', 'hello');
      mockDocuments.set(document.path, document);
      editorMachineSnapshot.context.openFiles = [];
      mockUseFileContent.mockReturnValue({ kind: 'text', content: new TextEncoder().encode('hello') });
      showEditButton(document, 'orphan write');
      render(<FileEditor paneId={pane1} filePath={document.path} panelApi={mockPanelApi} />);
      await userEvent.click(screen.getByTestId('trigger-change'));
      expect(mockSessionApply).not.toHaveBeenCalled();
      expect(mockSessionSave).not.toHaveBeenCalled();
    });

    it('rejects edits from a read-only pane', async () => {
      const document = new EditorDocument('src/read-only.ts', 'hello');
      mockDocuments.set(document.path, document);
      editorMachineSnapshot.context.openFiles = [{ paneId: editorPaneIdSchema.parse('pane-1'), path: document.path }];
      mockUseFileContent.mockReturnValue({ kind: 'text', content: new TextEncoder().encode('hello') });
      showEditButton(document, 'changed');
      render(<FileEditor paneId={pane1} filePath={document.path} readOnly panelApi={mockPanelApi} />);
      await userEvent.click(screen.getByTestId('trigger-change'));
      expect(mockSessionApply).not.toHaveBeenCalled();
      expect(mockSessionSave).not.toHaveBeenCalled();
    });

    it('reports a failed checked save once', async () => {
      const document = new EditorDocument('src/main.ts', 'hello');
      mockDocuments.set(document.path, document);
      editorMachineSnapshot.context.openFiles = [{ paneId: editorPaneIdSchema.parse('pane-1'), path: document.path }];
      mockSessionSave.mockRejectedValueOnce(new Error('disk full'));
      mockUseFileContent.mockReturnValue({ kind: 'text', content: new TextEncoder().encode('hello') });
      showEditButton(document, 'changed');
      render(<FileEditor paneId={pane1} filePath={document.path} panelApi={mockPanelApi} />);
      await userEvent.click(screen.getByTestId('trigger-change'));
      await vi.waitFor(() => {
        expect(mockToastError).toHaveBeenCalledWith("Couldn't save 'main.ts'");
      });
      expect(mockSessionSave).toHaveBeenCalledOnce();
    });

    it('undoes through the held document and saves the resulting text', async () => {
      const document = new EditorDocument('src/main.ts', 'hello');
      document.apply({
        changes: [{ from: 5, to: 5, insert: ' world' }],
        origin: 'view',
        expectedVersion: document.version,
        viewId: 'pane-1',
      });
      mockDocuments.set(document.path, document);
      editorMachineSnapshot.context.openFiles = [{ paneId: editorPaneIdSchema.parse('pane-1'), path: document.path }];
      mockUseFileContent.mockReturnValue({ kind: 'text', content: new TextEncoder().encode('hello world') });
      mockResolveViewer.mockReturnValue(({ textEditor }: EditorCallbacks) => (
        <button type='button' data-testid='trigger-undo' onClick={() => textEditor?.onHistory(document, 'undo')}>
          undo
        </button>
      ));
      render(<FileEditor paneId={pane1} filePath={document.path} panelApi={mockPanelApi} />);
      await userEvent.click(screen.getByTestId('trigger-undo'));
      expect(document.text).toBe('hello');
      expect(mockSessionSave).toHaveBeenCalledWith(document.path);
    });
  });

  describe('save flush points (D17)', () => {
    const textPane = (path: string): void => {
      editorMachineSnapshot.context.openFiles = [{ paneId: editorPaneIdSchema.parse('pane-1'), path }];
      mockUseFileContent.mockReturnValue({ kind: 'text', content: new TextEncoder().encode('hello') });
      mockResolveViewer.mockReturnValue(() => <input data-testid='pane-input' />);
    };

    it('flushes the live path when focus leaves the pane', async () => {
      textPane('src/renamed.ts');
      render(<FileEditor paneId={pane1} filePath='src/original.ts' panelApi={mockPanelApi} />);
      await userEvent.click(screen.getByTestId('pane-input'));
      mockSessionFlush.mockClear();
      await userEvent.tab();
      await userEvent.click(document.body);
      expect(mockSessionFlush).toHaveBeenCalledWith('src/renamed.ts');
    });

    it('flushes when the pane is hidden by a tab switch', () => {
      textPane('src/main.ts');
      const hidden = { ...mockPanelApi, isVisible: false } as unknown as IDockviewPanelProps['api'];
      render(<FileEditor paneId={pane1} filePath='src/main.ts' panelApi={hidden} />);
      expect(mockSessionFlush).toHaveBeenCalledWith('src/main.ts');
    });

    it('flushes when the pane closes', () => {
      textPane('src/main.ts');
      const { unmount } = render(<FileEditor paneId={pane1} filePath='src/main.ts' panelApi={mockPanelApi} />);
      expect(mockSessionFlush).not.toHaveBeenCalled();
      unmount();
      expect(mockSessionFlush).toHaveBeenCalledWith('src/main.ts');
    });
  });
});

type TestPanel = {
  readonly id: string;
  params: Record<string, unknown>;
  readonly api: {
    readonly setActive: ReturnType<typeof vi.fn>;
    readonly updateParameters: ReturnType<typeof vi.fn>;
    readonly setTitle: ReturnType<typeof vi.fn>;
    readonly isVisible: boolean;
    readonly onDidVisibilityChange: ReturnType<typeof vi.fn>;
  };
  /** The group a placeholder sits in, which a record landing keeps it in (WP7). */
  group?: { readonly id: string; activePanel?: unknown };
};

type TestAddPanelOptions = {
  readonly component?: string;
  readonly id: string;
  readonly params?: Record<string, unknown>;
  readonly position?: { readonly direction: string; readonly referenceGroup: DockviewGroupPanel };
  readonly title?: string;
};

const createTestDockview = (initialPanels: TestPanel[] = []) => {
  const panels = [...initialPanels];
  const group = { id: 'group-1' } as DockviewGroupPanel;
  const clear = vi.fn(() => {
    panels.splice(0);
  });
  const restoreJson = vi.fn();
  const addPanel = vi.fn((options: TestAddPanelOptions) => {
    const panel: TestPanel = {
      id: options.id,
      params: options.params ?? {},
      group,
      api: {
        setActive: vi.fn(),
        updateParameters: vi.fn(),
        setTitle: vi.fn(),
        isVisible: true,
        onDidVisibilityChange: vi.fn(() => ({ dispose: vi.fn() })),
      },
    };
    panels.push(panel);
    return panel;
  });
  const removePanel = vi.fn((panel: TestPanel) => {
    panels.splice(panels.indexOf(panel), 1);
  });
  return {
    api: {
      panels,
      groups: [group],
      activeGroup: group,
      addPanel,
      clear,
      // eslint-disable-next-line @typescript-eslint/naming-convention -- Dockview API spelling
      fromJSON: restoreJson,
      removePanel,
    } as unknown as DockviewApi,
    addPanel,
    clear,
    restoreJson,
    group,
    panels,
    removePanel,
  };
};

const panel = (id: string, params: Record<string, unknown> = {}): TestPanel => ({
  id,
  params,
  group: { id: 'group-1' },
  api: {
    setActive: vi.fn(),
    updateParameters: vi.fn(),
    setTitle: vi.fn(),
    isVisible: true,
    onDidVisibilityChange: vi.fn(() => ({ dispose: vi.fn() })),
  },
});

const openFile = (paneId: string, path: string) => ({
  paneId: editorPaneIdSchema.parse(paneId),
  path,
  name: path.split('/').pop() ?? path,
  lastAccessedAt: 1,
});

describe('mounted Workbench user activation handoff', () => {
  it.each([false, true])('activates a late connected file without a new actor snapshot (mobile=%s)', (isMobile) => {
    const dockview = createTestDockview([panel('utility')]);
    const subscribe = () => ({ dispose: vi.fn() });
    Object.assign(dockview.api, {
      onDidLayoutChange: subscribe,
      onDidActivePanelChange: subscribe,
      onDidRemovePanel: subscribe,
      onWillDragPanel: subscribe,
      onUnhandledDragOver: subscribe,
      onDidAddPanel: subscribe,
      onDidAddGroup: subscribe,
      onDidRemoveGroup: subscribe,
      // eslint-disable-next-line @typescript-eslint/naming-convention -- Dockview's own event name.
      onDidLayoutFromJSON: subscribe,
      groups: [],
      hasMaximizedGroup: () => false,
      exitMaximizedGroup: vi.fn(),
    });
    readyDockviewApi = dockview.api;
    mobileState.value = isMobile;
    currentEditorSnapshot = {
      ...editorMachineSnapshot,
      context: { ...editorMachineSnapshot.context, openFiles: [openFile('chosen', 'chosen-folder.md')] },
    };
    let activateFile: ((path: string) => void) | undefined;
    mockConnectWorkbench.mockImplementation((_openPanel, activate) => {
      activateFile = activate;
      return () => undefined;
    });
    onTestFinished(() => {
      readyDockviewApi = undefined;
      mobileState.value = false;
      currentEditorSnapshot = editorMachineSnapshot;
      mockConnectWorkbench.mockReset();
    });

    render(<WorkbenchDockview />);
    const chosen = dockview.panels.find((entry) => entry.id === 'chosen');
    expect(chosen).toBeDefined();
    // A phone's Editor shows its one file at once (its projection); a desktop dock waits for the activation.
    const shownAtMount = isMobile ? 1 : 0;
    expect(chosen?.api.setActive).toHaveBeenCalledTimes(shownAtMount);
    expect(activateFile).toBeTypeOf('function');
    const snapshot = currentEditorSnapshot;

    act(() => activateFile?.('chosen-folder.md'));

    expect(currentEditorSnapshot).toBe(snapshot);
    expect(chosen?.api.setActive).toHaveBeenCalledTimes(shownAtMount + 1);
  });
});

describe('workbench adapter record apply (A0.3)', () => {
  // A0.3 row 2, Y6/I12: unmounting Dockview detaches the workbench adapter (the host then reads the applied revision
  // as unknown), and a remounted Dockview attaches again.
  it('should detach the workbench adapter on unmount and attach again on remount', () => {
    const dockview = createTestDockview([panel('utility')]);
    const subscribe = () => ({ dispose: vi.fn() });
    Object.assign(dockview.api, {
      onDidLayoutChange: subscribe,
      onDidActivePanelChange: subscribe,
      onDidRemovePanel: subscribe,
      onWillDragPanel: subscribe,
      onUnhandledDragOver: subscribe,
      onDidAddPanel: subscribe,
    });
    readyDockviewApi = dockview.api;
    const detach = vi.fn();
    mockLayoutController.registerWorkbench.mockClear();
    mockLayoutController.registerWorkbench.mockImplementation(() => detach);
    onTestFinished(() => {
      readyDockviewApi = undefined;
      mockLayoutController.registerWorkbench.mockReset();
      mockLayoutController.registerWorkbench.mockImplementation(() => () => undefined);
    });

    const view = render(<WorkbenchDockview />);
    expect(mockLayoutController.registerWorkbench).toHaveBeenCalledOnce();
    expect(detach).not.toHaveBeenCalled();
    view.unmount();
    expect(detach).toHaveBeenCalledOnce();
    render(<WorkbenchDockview />);
    expect(mockLayoutController.registerWorkbench).toHaveBeenCalledTimes(2);
    expect(detach).toHaveBeenCalledOnce();
  });

  // A8c, I1: the Dockview hands its adapter to the project's layout, or on a page without one (share and preview) to
  // the editor, and takes it back when it unmounts.
  it.each([
    ['the layout', true],
    ['the editor, on a page without a layout', false],
  ])('should hand the workbench adapter to %s and release it on unmount', (_host, withLayout) => {
    const dockview = createTestDockview([panel('utility')]);
    const subscribe = () => ({ dispose: vi.fn() });
    Object.assign(dockview.api, {
      onDidLayoutChange: subscribe,
      onDidActivePanelChange: subscribe,
      onDidRemovePanel: subscribe,
      onWillDragPanel: subscribe,
      onUnhandledDragOver: subscribe,
      onDidAddPanel: subscribe,
    });
    readyDockviewApi = dockview.api;
    // The layout spawns the adapter on `dockReady`; the Dockview then attaches it, once the layout's step is over.
    const spawned = { send: vi.fn() };
    let spawnedId: string | undefined;
    const layout = {
      send: vi.fn((event: { type: string; dockId?: string }) => {
        if (event.type === 'dockReady') {
          spawnedId = dockAdapterId('workbench', event.dockId!);
        }
      }),
      getSnapshot: () => ({ children: spawnedId === undefined ? {} : { [spawnedId]: spawned } }),
    };
    workspaceLayout.value = withLayout ? layout : undefined;
    onTestFinished(() => {
      readyDockviewApi = undefined;
      workspaceLayout.value = undefined;
    });
    mockEditorRef.send.mockClear();
    const dockEvents = () =>
      (withLayout ? layout.send : mockEditorRef.send).mock.calls
        .map(([event]) => event as { type: string; api?: unknown })
        .filter((event) => event.type === 'dockReady' || event.type === 'dockReleased');

    const view = render(<WorkbenchDockview />);
    expect(dockEvents()).toEqual([
      expect.objectContaining({ type: 'dockReady', adapter: 'workbench', api: dockview.api }),
    ]);
    if (withLayout) {
      expect(spawned.send.mock.calls).toEqual([[{ type: 'attach' }]]);
    }
    view.unmount();
    expect(dockEvents().map((event) => event.type)).toEqual(['dockReady', 'dockReleased']);
    if (withLayout) {
      expect(mockEditorRef.send.mock.calls.some(([event]) => event.type === 'dockReady')).toBe(false);
    }
  });

  // D21 round 3: a runtime replaced under a mounted Dockview (a lease renewed after its grace) is started by its
  // provider's passive effect, after the Dockview's commit. Handed over in that commit, the adapter was spawned only
  // when its host started, and nothing attached it: the Dockview hands over to a host only once that host has started.
  it('should attach the workbench adapter to a runtime that starts after the commit that replaced it', () => {
    const dockview = createTestDockview([panel('utility')]);
    const subscribe = () => ({ dispose: vi.fn() });
    Object.assign(dockview.api, {
      onDidLayoutChange: subscribe,
      onDidActivePanelChange: subscribe,
      onDidRemovePanel: subscribe,
      onWillDragPanel: subscribe,
      onUnhandledDragOver: subscribe,
      onDidAddPanel: subscribe,
    });
    readyDockviewApi = dockview.api;
    onTestFinished(() => {
      readyDockviewApi = undefined;
      workspaceLayout.value = undefined;
    });
    /* A layout that queues what it is sent until it starts, as an unstarted actor does, and spawns an adapter on
     * `dockReady`. */
    const runtimeLayout = () => {
      let started = false;
      const queued: Array<{ type: string; dockId?: string }> = [];
      const children = new Map<string, { send: (event: { type: string }) => void }>();
      const attached = vi.fn();
      const handle = (event: { type: string; dockId?: string }): void => {
        const id = dockAdapterId('workbench', event.dockId ?? '');
        if (event.type === 'dockReady') {
          children.set(id, { send: attached });
        } else if (event.type === 'dockReleased') {
          children.delete(id);
        }
      };
      return {
        send: (event: { type: string; dockId?: string }) => {
          if (started) {
            handle(event);
          } else {
            queued.push(event);
          }
        },
        getSnapshot: () => ({ children: Object.fromEntries(children) }),
        start: () => {
          started = true;
          for (const event of queued.splice(0)) {
            handle(event);
          }
        },
        attached,
      };
    };
    /* The project provider: its runtime starts in its passive effect, after its children's. */
    function Runtime({ layout }: { readonly layout: ReturnType<typeof runtimeLayout> }) {
      useEffect(() => {
        layout.start();
      }, [layout]);
      // The workspace context re-renders the Dockview with the new runtime; the mocked hook needs a new prop for it.
      return <WorkbenchDockview onApiChange={() => layout} />;
    }
    const first = runtimeLayout();
    workspaceLayout.value = first;
    const view = render(<Runtime layout={first} />);
    expect(first.attached.mock.calls).toEqual([[{ type: 'attach' }]]);

    const second = runtimeLayout();
    workspaceLayout.value = second;
    view.rerender(<Runtime layout={second} />);

    expect(second.attached.mock.calls).toEqual([[{ type: 'attach' }]]);
    view.unmount();
  });

  // A8b review: a record apply waits for its files to open, and the layout holds every pane intent until the apply
  // lands. A file that fails to open (deleted since) would hold them forever: the apply lands without its tab.
  it('should land a held record apply without the tab of a file that failed to open', () => {
    const dockview = createTestDockview([panel('utility')]);
    const subscribe = () => ({ dispose: vi.fn() });
    let shown: SerializedDockview | undefined;
    Object.assign(dockview.api, {
      width: 900,
      height: 600,
      // eslint-disable-next-line @typescript-eslint/naming-convention -- Dockview API spelling
      toJSON: () => shown,
      onDidLayoutChange: subscribe,
      onDidActivePanelChange: subscribe,
      onDidRemovePanel: subscribe,
      onWillDragPanel: subscribe,
      onUnhandledDragOver: subscribe,
      onDidAddPanel: subscribe,
    });
    dockview.restoreJson.mockImplementation((json: SerializedDockview) => {
      shown = json;
    });
    readyDockviewApi = dockview.api;
    type ApplyRecord = (node: WorkbenchLaneNode, applied: () => void) => void;
    let applyRecord: ApplyRecord | undefined;
    mockLayoutController.registerWorkbench.mockImplementation((...registered: unknown[]) => {
      applyRecord = registered[0] as ApplyRecord;
      return () => undefined;
    });
    onTestFinished(() => {
      readyDockviewApi = undefined;
      editorEventListeners.clear();
      mockLayoutController.registerWorkbench.mockReset();
      mockLayoutController.registerWorkbench.mockImplementation(() => () => undefined);
    });

    render(<WorkbenchDockview />);
    const applied = vi.fn();
    act(() => {
      applyRecord!(
        {
          kind: 'group',
          tabs: [
            { kind: 'pane', pane: 'parameters' },
            { kind: 'file', path: 'gone.ts' },
          ],
        },
        applied,
      );
    });
    expect(dockview.restoreJson).not.toHaveBeenCalled();
    act(() => {
      emitEditor({ type: 'fileOpenFailed', path: 'gone.ts', error: new Error('not found') });
    });
    // It reports what it shows, which is less than it was handed: the layout takes that as an edit (I12).
    expect(applied).toHaveBeenCalledExactlyOnceWith({ kind: 'group', tabs: [{ kind: 'pane', pane: 'parameters' }] });
    expect(fromDockview('workbench', shown!)).toEqual({ kind: 'group', tabs: [{ kind: 'pane', pane: 'parameters' }] });
  });

  /* A Dockview whose record apply a row drives: it shows what `fromJSON` hands it, and the adapter's apply and its
   * connected file activation are captured. */
  const mountRecordApply = (initialPanels: TestPanel[] = [panel('utility')]) => {
    const dockview = createTestDockview(initialPanels);
    const subscribe = () => ({ dispose: vi.fn() });
    let shown: SerializedDockview | undefined;
    Object.assign(dockview.api, {
      width: 900,
      height: 600,
      // eslint-disable-next-line @typescript-eslint/naming-convention -- Dockview API spelling
      toJSON: () => shown,
      onDidLayoutChange: subscribe,
      onDidActivePanelChange: subscribe,
      onDidRemovePanel: subscribe,
      onWillDragPanel: subscribe,
      onUnhandledDragOver: subscribe,
      onDidAddPanel: subscribe,
    });
    dockview.restoreJson.mockImplementation((json: SerializedDockview) => {
      shown = json;
    });
    readyDockviewApi = dockview.api;
    type ApplyRecord = (node: WorkbenchLaneNode, applied: (landed?: WorkbenchLaneNode) => void) => void;
    let applyRecord: ApplyRecord | undefined;
    mockLayoutController.registerWorkbench.mockImplementation((...registered: unknown[]) => {
      applyRecord = registered[0] as ApplyRecord;
      return () => undefined;
    });
    let activateFile: ((path: string) => unknown) | undefined;
    mockConnectWorkbench.mockImplementation((_openPanel, activate) => {
      activateFile = activate;
      return () => undefined;
    });
    onTestFinished(() => {
      readyDockviewApi = undefined;
      currentEditorSnapshot = editorMachineSnapshot;
      mockConnectWorkbench.mockReset();
      mockConnectWorkbench.mockImplementation(() => () => undefined);
      mockLayoutController.registerWorkbench.mockReset();
      mockLayoutController.registerWorkbench.mockImplementation(() => () => undefined);
    });
    render(<WorkbenchDockview />);
    return {
      dockview,
      apply: (node: WorkbenchLaneNode, applied: (landed?: WorkbenchLaneNode) => void) => {
        applyRecord!(node, applied);
      },
      activate: (path: string) => activateFile!(path),
      get shown() {
        return shown === undefined ? undefined : fromDockview('workbench', shown);
      },
      /** What `fromJSON` was handed, window-local panels included. */
      get json() {
        return shown;
      },
    };
  };

  /** Window-local placeholders in the dock's one group, as a landed record names it; `active` is its active tab. */
  const placeholders = (active: number, ...entries: Array<[id: string, params: Record<string, unknown>]>) => {
    const group: NonNullable<TestPanel['group']> = { id: 'workbench-group-root' };
    const panels = entries.map(([id, params]) => ({ ...panel(id, params), group }));
    group.activePanel = panels[active];
    return panels;
  };

  // WP7: a recorded layout replaces the dock. Files the person opened before the focused chat's record landed is a
  // window-local panel no record carries, and it must survive the landing in place, still the active tab.
  it('should keep Files the person opened when a recorded layout without it lands', () => {
    const host = mountRecordApply(placeholders(0, ['pane_files', { mode: 'open-file', filesOpen: true }]));
    const recorded: WorkbenchLaneNode = { kind: 'group', tabs: [{ kind: 'pane', pane: 'parameters' }] };
    const applied = vi.fn();

    act(() => {
      host.apply(recorded, applied);
    });

    const kept = host.json?.panels['pane_files'];
    expect(kept).toMatchObject({ contentComponent: 'newTab', params: { mode: 'open-file', filesOpen: true } });
    expect(host.json?.grid.root).toMatchObject({ data: [{ data: { activeView: 'pane_files' } }] });
    expect(host.shown).toEqual({ kind: 'group', tabs: [{ kind: 'pane', pane: 'parameters' }] });
    expect(applied).toHaveBeenCalledExactlyOnceWith(undefined);
  });

  // WP7: every window-local placeholder survives, not one of them.
  it.each([
    {
      name: 'a New tab launcher beside Files the person opened',
      entries: [
        ['pane_launcher', { mode: 'launcher' }],
        ['pane_files', { mode: 'open-file', filesOpen: true }],
      ] as Array<[string, Record<string, unknown>]>,
    },
    {
      name: 'two Files tabs the person opened',
      entries: [
        ['pane_files_a', { mode: 'open-file', filesOpen: true }],
        ['pane_files', { mode: 'open-file', filesOpen: false }],
      ] as Array<[string, Record<string, unknown>]>,
    },
  ])('should keep every placeholder when a recorded layout lands: $name', ({ entries }) => {
    const opened = placeholders(1, ...entries);
    const host = mountRecordApply(opened);
    // Opened after the mount, whose restore keeps no launcher beside other tabs.
    host.dockview.panels.splice(0, host.dockview.panels.length, ...opened);

    act(() => {
      host.apply({ kind: 'group', tabs: [{ kind: 'pane', pane: 'parameters' }] }, vi.fn());
    });

    for (const [id, params] of entries) {
      expect(host.json?.panels[id]).toMatchObject({ contentComponent: 'newTab', params });
    }
    expect(host.json?.grid.root).toMatchObject({
      data: [{ data: { views: ['workbench:parameters', ...entries.map(([id]) => id)], activeView: 'pane_files' } }],
    });
  });

  // A8b's carried risk (A8c): a chat switch (`setRequestedChatId`, `focusKnownChat`, `retryEnsureFocusedChat`) leaves
  // the editor's materialisation of a held apply's file with neither `fileOpened` nor `fileOpenFailed`, and the layout
  // holds every pane intent until the apply lands. The apply asks for the file again, so it lands with the file's tab.
  it('should ask again for a held record apply file whose materialisation the editor dropped, and land the apply', () => {
    const host = mountRecordApply();
    const applied = vi.fn();
    const recorded: WorkbenchLaneNode = {
      kind: 'group',
      tabs: [
        { kind: 'pane', pane: 'parameters' },
        { kind: 'file', path: 'part.ts' },
      ],
    };
    const publish = (phase: 'materialising' | 'dropped' | 'opened'): void => {
      const isMaterialising = phase === 'materialising';
      currentEditorSnapshot = {
        ...editorMachineSnapshot,
        context: {
          ...editorMachineSnapshot.context,
          openFiles: phase === 'opened' ? [{ paneId: editorPaneIdSchema.parse('pane-part'), path: 'part.ts' }] : [],
          // A cancelled materialisation leaves the request behind, as the editor does today.
          pendingOpenFile: phase === 'opened' ? undefined : { path: 'part.ts' },
        },
        matches: (value: unknown) =>
          JSON.stringify(value) === JSON.stringify({ ready: { operation: 'materializingOpenFile' } })
            ? isMaterialising
            : true,
      };
      for (const listener of editorListeners) {
        if (typeof listener === 'function') {
          listener(currentEditorSnapshot);
        } else {
          listener.next(currentEditorSnapshot);
        }
      }
    };
    const opens = (): number =>
      mockEditorRef.send.mock.calls.filter(
        ([event]) => event.type === 'openFile' && (event as { path?: string }).path === 'part.ts',
      ).length;
    const before = opens();
    act(() => {
      host.apply(recorded, applied);
    });
    expect(opens() - before).toBe(1);
    act(() => {
      publish('materialising');
    });
    act(() => {
      publish('dropped');
    });
    expect(opens() - before, 'the file whose materialisation was dropped is asked for again').toBe(2);
    act(() => {
      publish('opened');
    });
    expect(applied).toHaveBeenCalledExactlyOnceWith(undefined);
    expect(host.shown).toEqual(recorded);
  });

  // A8b review: a landed apply releases the pane and file intents held behind it. They open once the restore is over,
  // so a file activation answers with what the Dockview shows, not as a step of the restore.
  it('should answer a file activation made as a record apply lands with what the Dockview shows', () => {
    const host = mountRecordApply();
    const recorded: WorkbenchLaneNode = { kind: 'group', tabs: [{ kind: 'pane', pane: 'parameters' }] };
    let answer: unknown = 'not activated';
    act(() => {
      host.apply(recorded, () => {
        answer = host.activate('a.ts');
      });
    });
    expect(answer).toEqual(recorded);
  });

  // A8b review: a file that failed to open loses its tab in the group that held it, and nowhere else. The groups that
  // never held it keep their active tab, and the group that did keeps its active tab where it moves.
  it("should keep every active tab but the failed file's when a held record apply drops its tab", () => {
    const host = mountRecordApply();
    const applied = vi.fn();
    act(() => {
      host.apply(
        {
          kind: 'split',
          direction: 'row',
          children: [
            {
              kind: 'group',
              tabs: [
                { kind: 'pane', pane: 'parameters' },
                { kind: 'pane', pane: 'details' },
              ],
              active: 0,
            },
            {
              kind: 'group',
              tabs: [
                { kind: 'file', path: 'gone.ts' },
                { kind: 'pane', pane: 'share' },
                { kind: 'pane', pane: 'export' },
              ],
              active: 1,
            },
          ],
        },
        applied,
      );
    });
    act(() => {
      emitEditor({ type: 'fileOpenFailed', path: 'gone.ts', error: new Error('not found') });
    });
    expect(applied).toHaveBeenCalledOnce();
    expect(host.shown).toMatchObject({
      kind: 'split',
      children: [
        { kind: 'group', active: 0 },
        {
          kind: 'group',
          tabs: [
            { kind: 'pane', pane: 'share' },
            { kind: 'pane', pane: 'export' },
          ],
          active: 0,
        },
      ],
    });
  });

  // A8b review: an apply that lost a tab reports what the Dockview shows, not what it was handed: a pane this build does
  // not ship is pruned from what it shows as well, and is not written back as part of the arrangement.
  it("should report what the Dockview shows when a held record apply drops a failed file's tab", () => {
    const host = mountRecordApply();
    const applied = vi.fn();
    act(() => {
      host.apply(
        {
          kind: 'group',
          tabs: [
            { kind: 'pane', pane: 'parameters' },
            { kind: 'pane', pane: 'jobs' },
            { kind: 'file', path: 'gone.ts' },
          ],
        },
        applied,
      );
    });
    act(() => {
      emitEditor({ type: 'fileOpenFailed', path: 'gone.ts', error: new Error('not found') });
    });
    expect(host.shown).toEqual({ kind: 'group', tabs: [{ kind: 'pane', pane: 'parameters' }] });
    expect(applied).toHaveBeenCalledExactlyOnceWith(host.shown);
  });

  // A8b review: a held apply waits for its files to open. A file the person opened for it and then closed is no longer
  // wanted: the apply lands without its tab once the rest are open, and reports that it shows less.
  it('should land a held record apply without the tab of a file the person closed meanwhile', () => {
    const host = mountRecordApply();
    const applied = vi.fn();
    act(() => {
      host.apply(
        {
          kind: 'group',
          tabs: [
            { kind: 'pane', pane: 'parameters' },
            { kind: 'file', path: 'a.ts' },
            { kind: 'file', path: 'b.ts' },
          ],
        },
        applied,
      );
    });
    act(() => {
      publishOpenFiles([openFile('pane-a', 'a.ts')]);
    });
    act(() => {
      publishOpenFiles([]);
    });
    expect(host.dockview.restoreJson).not.toHaveBeenCalled();
    act(() => {
      publishOpenFiles([openFile('pane-b', 'b.ts')]);
    });
    const landed: WorkbenchLaneNode = {
      kind: 'group',
      tabs: [
        { kind: 'pane', pane: 'parameters' },
        { kind: 'file', path: 'b.ts' },
      ],
    };
    expect(applied).toHaveBeenCalledExactlyOnceWith(landed);
    expect(host.shown).toEqual(landed);
  });

  // A0.3 row 3, Y7/I10: a record apply waits in `pendingRecordNodeRef` for its file to open. The person rearranges
  // the panes before it lands; when the file opens, the late apply must not revert the person's arrangement.
  // Expected-failure: @rifont until 2026-12-15
  it.fails("I10: should not land a record apply computed before the person's edit over that edit", () => {
    const dockview = createTestDockview([panel('utility')]);
    const subscribe = () => ({ dispose: vi.fn() });
    const layoutChanged = new Set<() => void>();
    let shown: SerializedDockview | undefined;
    Object.assign(dockview.api, {
      width: 900,
      height: 600,
      // eslint-disable-next-line @typescript-eslint/naming-convention -- Dockview API spelling
      toJSON: () => shown,
      onDidLayoutChange: (listener: () => void) => {
        layoutChanged.add(listener);
        return { dispose: () => layoutChanged.delete(listener) };
      },
      onDidActivePanelChange: subscribe,
      onDidRemovePanel: subscribe,
      onWillDragPanel: subscribe,
      onUnhandledDragOver: subscribe,
      onDidAddPanel: subscribe,
    });
    dockview.restoreJson.mockImplementation((json: SerializedDockview) => {
      shown = json;
    });
    readyDockviewApi = dockview.api;
    type ApplyRecord = (node: WorkbenchLaneNode, applied: () => void) => void;
    let applyRecord: ApplyRecord | undefined;
    // The shared double declares its spy without parameters; the adapter registers its apply as the first argument.
    mockLayoutController.registerWorkbench.mockImplementation((...registered: unknown[]) => {
      applyRecord = registered[0] as ApplyRecord;
      return () => undefined;
    });
    onTestFinished(() => {
      readyDockviewApi = undefined;
      currentEditorSnapshot = editorMachineSnapshot;
      mockLayoutController.registerWorkbench.mockReset();
      mockLayoutController.registerWorkbench.mockImplementation(() => () => undefined);
      mockLayoutController.personWorkbenchChanged.mockClear();
    });

    render(<WorkbenchDockview />);
    expect(applyRecord).toBeTypeOf('function');
    const recorded: WorkbenchLaneNode = {
      kind: 'group',
      tabs: [
        { kind: 'pane', pane: 'parameters' },
        { kind: 'file', path: 'a.ts' },
      ],
    };
    act(() => {
      applyRecord!(recorded, vi.fn());
    });
    // The file is not open yet: the apply is held and the editor is asked to open it.
    expect(dockview.restoreJson).not.toHaveBeenCalled();
    const person: WorkbenchLaneNode = { kind: 'group', tabs: [{ kind: 'pane', pane: 'details' }] };
    shown = toDockview('workbench', person, { dimensions: { width: 900, height: 600 }, files: {} });
    act(() => {
      for (const listener of layoutChanged) {
        listener();
      }
    });
    expect(mockLayoutController.personWorkbenchChanged).toHaveBeenCalledWith(person);
    act(() => {
      publishOpenFiles([openFile('pane-a', 'a.ts')]);
    });
    expect(fromDockview('workbench', shown)).toEqual(person);
  });
});

describe('normalizeFilePaneState', () => {
  const markdownPresentation = {
    defaultViewId: 'preview',
    views: [
      { id: 'preview', label: 'Preview' },
      { id: 'source', label: 'Source' },
    ],
  } as const;

  it('should apply eligible-pane and viewer defaults to legacy parameters', () => {
    expect(normalizeFilePaneState({ parameters: {}, requestsFiles: true, presentation: markdownPresentation })).toEqual(
      { filesOpen: true, filesWidth: 176, viewId: 'preview' },
    );
  });

  it('should clamp width, retain valid views, and suppress Files for ineligible viewers', () => {
    expect(
      normalizeFilePaneState({
        parameters: { filesOpen: true, filesWidth: 999, viewId: 'source' },
        requestsFiles: false,
        presentation: markdownPresentation,
      }),
    ).toEqual({ filesOpen: false, filesWidth: 360, viewId: 'source' });
    expect(
      normalizeFilePaneState({
        parameters: { filesWidth: 100, viewId: 'removed' },
        requestsFiles: true,
        presentation: markdownPresentation,
      }),
    ).toEqual({ filesOpen: true, filesWidth: 176, viewId: 'preview' });
  });
});

describe('Workbench file reconciliation', () => {
  beforeEach(() => {
    featureState.value = false;
    featureState.machines = true;
  });

  it('creates a real New tab panel in the invoking group', () => {
    const dockview = createTestDockview();

    createWorkbenchNewTab({ api: dockview.api, group: dockview.group, id: 'workbench-tab-test' });

    expect(dockview.addPanel).toHaveBeenCalledExactlyOnceWith({
      id: 'workbench-tab-test',
      component: 'newTab',
      title: 'New tab',
      params: { mode: 'launcher' },
      position: { direction: 'within', referenceGroup: dockview.group },
    });
  });

  it('replaces a launcher with a utility at the same group index', () => {
    const launcher = panel('workbench-tab-test', { mode: 'launcher' });
    const dockview = createTestDockview([panel('before'), launcher, panel('after')]);
    const group = { ...dockview.group, panels: dockview.panels } as unknown as DockviewGroupPanel;
    Object.assign(launcher.api, { group, close: vi.fn() });

    replaceWorkbenchPlaceholderWithUtility({
      api: dockview.api,
      placeholder: launcher as unknown as IDockviewPanel,
      panelId: 'parameters',
    });

    expect(dockview.addPanel).toHaveBeenCalledWith(
      expect.objectContaining({
        id: workbenchPanels.parameters.id,
        position: { direction: 'within', referenceGroup: group, index: 1 },
      }),
    );
    expect((launcher.api as unknown as { close: ReturnType<typeof vi.fn> }).close).toHaveBeenCalledOnce();
  });

  it('turns the launcher into Open file and opens the Files sidecar', () => {
    const launcher = panel('workbench-tab-test', { mode: 'launcher' });

    openFilesFromPlaceholder({ placeholder: launcher as unknown as IDockviewPanel });

    expect(launcher.api.updateParameters).toHaveBeenCalledExactlyOnceWith({ mode: 'open-file', filesOpen: true });
    expect(launcher.api.setTitle).toHaveBeenCalledExactlyOnceWith('Open file');
  });

  it('replaces Open file at the same group index after the selected file opens', () => {
    const launcher = panel('workbench-tab-test', { mode: 'open-file' });
    const dockview = createTestDockview([panel('before'), launcher, panel('after')]);
    const close = vi.fn();
    const group = { ...dockview.group, panels: dockview.panels } as unknown as DockviewGroupPanel;
    Object.assign(launcher.api, { group, close });
    const placements = new Map<string, PendingFilePlacement>([
      [
        'src/part.ts',
        { group, index: 1, placeholderId: launcher.id, paneState: { filesOpen: false, filesWidth: 312 } },
      ],
    ]);

    reconcileWorkbenchFiles({
      api: dockview.api,
      openFiles: [openFile('pane-part', 'src/part.ts')],
      activePaneId: editorPaneIdSchema.parse('pane-part'),
      isMobile: false,
      pendingUserFilePath: 'src/part.ts',
      pendingFilePlacements: placements,
    });

    expect(dockview.addPanel).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'pane-part',
        position: { direction: 'within', referenceGroup: group, index: 1 },
      }),
    );
    expect(dockview.addPanel.mock.calls[0]?.[0].params).toMatchObject({ filesOpen: false, filesWidth: 312 });
    expect(close).toHaveBeenCalledOnce();
    expect(placements.size).toBe(0);
  });

  it('seeds exactly one guided New tab launcher', () => {
    const dockview = createTestDockview();

    seedFreshWorkbench({ api: dockview.api });

    expect(dockview.addPanel).toHaveBeenCalledOnce();
    expect(dockview.addPanel).toHaveBeenCalledWith(
      expect.objectContaining({ component: 'newTab', title: 'New tab', params: { mode: 'launcher' } }),
    );
  });

  it('seeds the shared profile directly into Parameters', () => {
    const dockview = createTestDockview();

    seedFreshWorkbench({ api: dockview.api, profile: 'shared' });

    expect(dockview.addPanel).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: 'workbench:parameters', component: 'parameters', title: 'Parameters' }),
    );
  });

  it('offers the guided selector only in the seeded launcher', async () => {
    const user = userEvent.setup();
    const launcher = panel('workbench-tab-test', { mode: 'launcher' });
    const dockview = createTestDockview([launcher]);
    const close = vi.fn();
    const group = { ...dockview.group, panels: dockview.panels } as unknown as DockviewGroupPanel;
    Object.assign(launcher.api, { close, group, id: launcher.id });

    render(
      <WorkbenchPlaceholderPanel
        api={launcher.api as unknown as IDockviewPanelProps['api']}
        containerApi={dockview.api}
        params={{ mode: 'launcher' }}
      />,
    );

    const parametersButton = screen.getByRole('button', { name: /Parameters/ });
    expect(parametersButton).toHaveClass('h-7', 'text-[13px]');
    expect(parametersButton.parentElement).toHaveAttribute('aria-label', 'Design');
    expect(parametersButton.parentElement?.parentElement).toHaveClass('mx-auto', 'py-6');
    expect(parametersButton.parentElement?.parentElement?.parentElement).toHaveClass(
      'scroll-shadows-y',
      'overflow-y-auto',
    );
    expect(screen.getAllByRole('group').map((group) => group.getAttribute('aria-label'))).toEqual([
      'Design',
      'Activity',
      'Project',
    ]);
    expect(within(screen.getByRole('group', { name: 'Design' })).getByRole('button', { name: /Model/ })).toBeVisible();
    expect(
      within(screen.getByRole('group', { name: 'Activity' })).getByRole('button', { name: /History/ }),
    ).toBeVisible();
    expect(
      within(screen.getByRole('group', { name: 'Activity' })).getByRole('button', { name: /Agents/ }),
    ).toBeVisible();
    // Jobs is unfinished, and Browser drives the desktop app's guest view.
    expect(within(screen.getByRole('group', { name: 'Activity' })).queryByRole('button', { name: /Jobs/ })).toBeNull();
    expect(
      within(screen.getByRole('group', { name: 'Activity' })).queryByRole('button', { name: /Browser/ }),
    ).toBeNull();
    expect(
      within(screen.getByRole('group', { name: 'Project' })).getByRole('button', { name: /Export/ }),
    ).toBeVisible();
    expect(within(screen.getByRole('group', { name: 'Project' })).getByRole('button', { name: /Share/ })).toBeVisible();
    expect(
      within(screen.getByRole('group', { name: 'Project' })).getByRole('button', { name: /Details/ }),
    ).toBeVisible();
    expect(within(screen.getByRole('group', { name: 'Project' })).getByRole('button', { name: /Files/ })).toBeVisible();
    expect(screen.queryByRole('group', { name: 'Diagnostics' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('separator')).toHaveLength(3);
    expect(screen.getByRole('button', { name: 'Close tab' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Telemetry' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Parameters/ }));
    expect(dockview.addPanel).toHaveBeenCalledWith(
      expect.objectContaining({
        id: workbenchPanels.parameters.id,
        position: { direction: 'within', referenceGroup: group, index: 0 },
      }),
    );
    expect(close).toHaveBeenCalledOnce();
  });

  it.each([
    [false, false],
    [true, false],
    [false, true],
    [true, true],
  ])(
    'opens the real Files shell from one context command across delayed connection (connected=%s, strict=%s)',
    async (connected, strict) => {
      const launcher = panel('delayed-files-launcher', { mode: 'launcher' });
      const dockview = createTestDockview([launcher]);
      Object.assign(dockview.api, { activePanel: launcher });
      Object.assign(launcher.api, { id: launcher.id, group: dockview.group });

      function MountedWorkbench(): React.JSX.Element {
        const workspace = actualWorkspace.useProjectWorkspace();
        const [mounted, setMounted] = useState(connected);
        const [parameters, setParameters] = useState({
          mode: 'launcher' as 'launcher' | 'open-file',
          filesOpen: false,
        });
        launcher.api.updateParameters.mockImplementation((patch: typeof parameters) => {
          Object.assign(launcher.params, patch);
          setParameters((current) => ({ ...current, ...patch }));
        });
        useEffect(() => {
          if (!mounted) {
            return;
          }
          return workspace.connectWorkbench((id) => {
            if (id === 'files') {
              openWorkbenchFiles({ api: dockview.api });
            }
            return undefined;
          });
        }, [mounted, workspace]);
        return (
          <>
            <button
              type='button'
              onClick={() => {
                workspace.openPanel('files');
              }}
            >
              Request Files once
            </button>
            <button
              type='button'
              onClick={() => {
                setMounted(true);
              }}
            >
              Mount workbench
            </button>
            {mounted ? (
              <WorkbenchPlaceholderPanel
                api={launcher.api as unknown as IDockviewPanelProps['api']}
                containerApi={dockview.api}
                params={parameters}
              />
            ) : undefined}
          </>
        );
      }

      const Lifecycle = strict ? StrictMode : Fragment;
      render(
        <Lifecycle>
          <MemoryRouter>
            <KeyboardProvider>
              <ProjectWorkspaceProvider>
                <MountedWorkbench />
              </ProjectWorkspaceProvider>
            </KeyboardProvider>
          </MemoryRouter>
        </Lifecycle>,
      );
      fireEvent.click(screen.getByRole('button', { name: 'Request Files once' }));
      if (!connected) {
        expect(screen.queryByRole('region', { name: 'Files for Open file' })).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Mount workbench' }));
      }
      expect(await screen.findByRole('region', { name: 'Files for Open file' })).toBeVisible();
      expect(screen.getByTestId('file-tree')).toBeInTheDocument();
      expect(launcher.api.setTitle).toHaveBeenCalledWith('Open file');
    },
  );

  it('should render Open file inside the same pane-owned Files shell', () => {
    const placeholder = panel('open-file-pane', { mode: 'open-file', filesOpen: true, filesWidth: 280 });
    const dockview = createTestDockview([placeholder]);
    const group = { ...dockview.group, panels: dockview.panels } as unknown as DockviewGroupPanel;
    Object.assign(placeholder.api, { group, id: placeholder.id });

    render(
      <WorkbenchPlaceholderPanel
        api={placeholder.api as unknown as IDockviewPanelProps['api']}
        containerApi={dockview.api}
        params={{ mode: 'open-file', filesOpen: true, filesWidth: 280 }}
      />,
    );

    expect(screen.getByRole('button', { name: 'Hide files for Open file' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('region', { name: 'Files for Open file' })).toHaveStyle({ width: '280px' });
    expect(screen.getByTestId('file-tree')).toBeInTheDocument();
  });

  it('opens the plus-button picker without adding a placeholder tab', async () => {
    const user = userEvent.setup();
    const dockview = createTestDockview([panel(workbenchPanels.model.id)]);
    const properties = { group: dockview.group, containerApi: dockview.api } as IDockviewHeaderActionsProps;

    render(<WorkbenchLeftActions {...properties} />);
    await user.click(screen.getByRole('button', { name: 'Open workbench tab' }));

    expect(screen.getAllByRole('group').map((group) => group.getAttribute('aria-label'))).toEqual([
      'Design',
      'Activity',
      'Project',
    ]);
    expect(
      within(screen.getByRole('group', { name: 'Design' })).getByRole('menuitem', { name: /Model/ }),
    ).toBeVisible();
    expect(
      within(screen.getByRole('group', { name: 'Activity' })).getByRole('menuitem', { name: /History/ }),
    ).toBeVisible();
    expect(
      within(screen.getByRole('group', { name: 'Activity' })).getByRole('menuitem', { name: /Agents/ }),
    ).toBeVisible();
    expect(
      within(screen.getByRole('group', { name: 'Activity' })).queryByRole('menuitem', { name: /Jobs/ }),
    ).toBeNull();
    expect(
      within(screen.getByRole('group', { name: 'Activity' })).queryByRole('menuitem', { name: /Browser/ }),
    ).toBeNull();
    expect(
      within(screen.getByRole('group', { name: 'Project' })).getByRole('menuitem', { name: /Export/ }),
    ).toBeVisible();
    expect(
      within(screen.getByRole('group', { name: 'Project' })).getByRole('menuitem', { name: /Share/ }),
    ).toBeVisible();
    expect(
      within(screen.getByRole('group', { name: 'Project' })).getByRole('menuitem', { name: /Details/ }),
    ).toBeVisible();
    expect(
      within(screen.getByRole('group', { name: 'Project' })).getByRole('menuitem', { name: /Files/ }),
    ).toBeVisible();
    expect(screen.queryByRole('group', { name: 'Diagnostics' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('separator')).toHaveLength(2);
    expect(screen.getByRole('menuitem', { name: /Parameters/ })).toHaveClass('py-1', 'text-[13px]');
    expect(screen.queryByRole('menuitem', { name: /Close tab/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /Telemetry/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('menuitem', { name: /Parameters/ }));
    expect(dockview.addPanel).toHaveBeenCalledWith(
      expect.objectContaining({
        id: workbenchPanels.parameters.id,
        position: { direction: 'within', referenceGroup: dockview.group },
      }),
    );
    expect(dockview.addPanel).not.toHaveBeenCalledWith(expect.objectContaining({ component: 'newTab' }));
  });

  it('adds one Diagnostics group when debug surfaces are enabled', async () => {
    const user = userEvent.setup();
    const dockview = createTestDockview([panel(workbenchPanels.model.id)]);
    const properties = { group: dockview.group, containerApi: dockview.api } as IDockviewHeaderActionsProps;
    featureState.value = true;

    render(<WorkbenchLeftActions {...properties} />);
    await user.click(screen.getByRole('button', { name: 'Open workbench tab' }));

    expect(screen.getAllByRole('group').map((group) => group.getAttribute('aria-label'))).toEqual([
      'Design',
      'Activity',
      'Project',
      'Diagnostics',
    ]);
    const diagnostics = screen.getByRole('group', { name: 'Diagnostics' });
    expect(within(diagnostics).getByRole('menuitem', { name: 'Telemetry' })).toBeVisible();
    expect(within(diagnostics).getByRole('menuitem', { name: 'Console' })).toBeVisible();
    expect(screen.getAllByRole('separator')).toHaveLength(3);
  });

  it('opens a closable New tab launcher in a newly split group', async () => {
    const user = userEvent.setup();
    const dockview = createTestDockview([panel(workbenchPanels.model.id)]);
    const splitGroup = { id: 'split-group' } as DockviewGroupPanel;
    const addGroup = vi.fn(() => splitGroup);
    Object.assign(dockview.api, { addGroup });
    const properties = { group: dockview.group, containerApi: dockview.api } as IDockviewHeaderActionsProps;

    render(<WorkbenchLeftActions {...properties} />);
    await user.click(screen.getByRole('button', { name: 'Split view' }));

    expect(addGroup).toHaveBeenCalledExactlyOnceWith({ referenceGroup: dockview.group, direction: 'right' });
    const createdPanel = dockview.addPanel.mock.calls[0]?.[0];
    expect(createdPanel?.id).toBeTruthy();
    expect(createdPanel).toEqual({
      id: createdPanel?.id,
      component: 'newTab',
      title: 'New tab',
      params: { mode: 'launcher' },
      position: { direction: 'within', referenceGroup: splitGroup },
    });
  });

  it('limits Files command targeting to Open file and resolved eligible viewers', () => {
    expect(isWorkbenchPanelFilesContext(panel('editor', { filePath: 'main.ts' }))).toBe(false);
    expect(isWorkbenchPanelFilesContext(panel('editor', { filePath: 'main.ts', filesOpen: false }))).toBe(true);
    expect(isWorkbenchPanelFilesContext(panel('open-file', { mode: 'open-file' }))).toBe(true);
    expect(isWorkbenchPanelFilesContext(panel(workbenchPanels.parameters.id))).toBe(false);
  });

  it('renders the New tab selector in a native empty split group', async () => {
    const user = userEvent.setup();
    const dockview = createTestDockview([panel(workbenchPanels.model.id)]);
    const close = vi.fn();
    const group = {
      ...dockview.group,
      panels: [],
      activePanel: undefined,
      api: { close },
    } as unknown as NonNullable<IWatermarkPanelProps['group']>;
    const secondGroup = { id: 'group-2' } as DockviewGroupPanel;
    Object.assign(dockview.api, { groups: [group, secondGroup] });

    render(<WorkbenchEmptyGroupWatermark containerApi={dockview.api} group={group} />);

    expect(screen.getByRole('button', { name: /Parameters/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Share/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Close split' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Parameters/ }));
    expect(dockview.addPanel).toHaveBeenCalledWith(
      expect.objectContaining({
        id: workbenchPanels.parameters.id,
        position: { direction: 'within', referenceGroup: group },
      }),
    );
    await user.click(screen.getByRole('button', { name: 'Close split' }));
    expect(close).toHaveBeenCalledOnce();
  });

  it('creates one Open file target when Files is requested from an ineligible tab', () => {
    const utility = panel(workbenchPanels.parameters.id);
    const dockview = createTestDockview([utility]);
    Object.assign(dockview.api, { activePanel: utility });
    openWorkbenchFiles({ api: dockview.api, group: dockview.group });

    expect(dockview.addPanel).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        component: 'newTab',
        title: 'Open file',
        params: { mode: 'open-file', filesOpen: true },
      }),
    );
  });

  it('should open only the active eligible pane without creating a placeholder', () => {
    const file = panel('file-pane', { filePath: 'main.ts', filesOpen: false });
    const dockview = createTestDockview([file]);
    Object.assign(dockview.api, { activePanel: file });

    openWorkbenchFiles({ api: dockview.api });

    expect(file.api.updateParameters).toHaveBeenCalledExactlyOnceWith({ filesOpen: true });
    expect(file.api.setActive).toHaveBeenCalledOnce();
    expect(dockview.addPanel).not.toHaveBeenCalled();
  });

  it('keeps the surface catalog ordered and debug tools gated', () => {
    expect(workbenchSurfaces.map(({ id }) => id)).toEqual([
      'parameters',
      'model',
      'print',
      'motion',
      'browser',
      'revisions',
      'agents',
      'jobs',
      'export',
      'share',
      'details',
      'files',
      'kernel',
      'console',
      'terminal',
    ]);
    expect(workbenchSurfaces.find(({ id }) => id === 'share')?.shortcut).toBeUndefined();
  });

  it('offers Terminal after Console in the desktop editor only, with debug mode off (A13)', () => {
    const terminal = workbenchSurfaces.find(({ id }) => id === 'terminal');
    expect(terminal?.debugOnly).toBeUndefined();
    expect(terminal?.panel).toEqual({ id: 'workbench:terminal', component: 'terminal', title: 'Terminal' });
    const dockview = createTestDockview();
    expect(isWorkbenchSurfaceAllowed('terminal', 'editor')).toBe(false);
    openWorkbenchUtility(dockview.api, 'terminal');
    expect(dockview.addPanel).not.toHaveBeenCalled();

    vi.stubEnv('TAU_TARGET', 'desktop');
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    expect(isWorkbenchSurfaceAllowed('terminal', 'editor')).toBe(true);
    expect(isWorkbenchSurfaceAllowed('terminal', 'shared')).toBe(false);
    openWorkbenchUtility(dockview.api, 'terminal');
    expect(dockview.addPanel).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: 'workbench:terminal', component: 'terminal' }),
    );
  });

  it('drops a restored Terminal tab from a build that does not offer it, and keeps it on desktop (A13)', () => {
    const terminal = panel(workbenchPanels.terminal.id);
    const web = createTestDockview([terminal]);
    restoreWorkbenchLayout({ api: web.api, layout: {} as SerializedDockview, isTauDebugEnabled: false });
    expect(web.removePanel).toHaveBeenCalledWith(terminal);

    vi.stubEnv('TAU_TARGET', 'desktop');
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const desktop = createTestDockview([terminal]);
    restoreWorkbenchLayout({ api: desktop.api, layout: {} as SerializedDockview, isTauDebugEnabled: false });
    expect(desktop.removePanel).not.toHaveBeenCalledWith(terminal);
  });

  it('hides Print and refuses a direct utility open when machines are disabled', () => {
    featureState.machines = false;
    const dockview = createTestDockview();
    expect(isWorkbenchSurfaceAllowed('print', 'editor')).toBe(false);
    openWorkbenchUtility(dockview.api, 'print');
    expect(dockview.addPanel).not.toHaveBeenCalled();
    featureState.machines = true;
  });

  it('keeps Share editor-only while retaining shared viewer utilities', () => {
    expect(isWorkbenchSurfaceAllowed('share', 'editor')).toBe(true);
    expect(isWorkbenchSurfaceAllowed('share', 'shared')).toBe(false);
    expect(isWorkbenchSurfaceAllowed('agents', 'editor')).toBe(true);
    expect(isWorkbenchSurfaceAllowed('agents', 'shared')).toBe(false);
    expect(isWorkbenchSurfaceAllowed('export', 'shared')).toBe(true);
    // Posing is transient view state, so shared and builtin example pages offer it too.
    expect(isWorkbenchSurfaceAllowed('motion', 'shared')).toBe(true);
  });

  it('clears corrupt layouts and removes restored debug panels when the flag is off', () => {
    const kernel = panel(workbenchPanels.kernel.id);
    const consolePanel = panel(workbenchPanels.console.id);
    const dockview = createTestDockview([kernel, consolePanel]);
    const layout = {} as SerializedDockview;

    restoreWorkbenchLayout({ api: dockview.api, layout, isTauDebugEnabled: false });
    expect(dockview.restoreJson).toHaveBeenCalledExactlyOnceWith(layout);
    expect(dockview.removePanel).toHaveBeenCalledWith(kernel);
    expect(dockview.removePanel).toHaveBeenCalledWith(consolePanel);

    dockview.restoreJson.mockImplementationOnce(() => {
      throw new Error('corrupt');
    });
    restoreWorkbenchLayout({ api: dockview.api, layout, isTauDebugEnabled: true });
    expect(dockview.clear).toHaveBeenCalledOnce();
  });

  it('drops a legacy Files utility from restored layouts', () => {
    const legacyFiles = panel('workbench:files');
    const dockview = createTestDockview([legacyFiles]);

    restoreWorkbenchLayout({ api: dockview.api, layout: {} as SerializedDockview, isTauDebugEnabled: true });

    expect(dockview.removePanel).toHaveBeenCalledExactlyOnceWith(legacyFiles);
  });

  it('replaces a legacy Machines utility with the Print pane in its group', () => {
    const legacyMachines = panel('workbench:machines');
    const dockview = createTestDockview([legacyMachines]);

    restoreWorkbenchLayout({ api: dockview.api, layout: {} as SerializedDockview, isTauDebugEnabled: true });

    expect(dockview.addPanel).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: workbenchPanels.print.id, component: 'print', title: 'Print' }),
    );
    expect(dockview.removePanel).toHaveBeenCalledExactlyOnceWith(legacyMachines);
    expect(dockview.panels.map(({ id }) => id)).toEqual([workbenchPanels.print.id]);
  });

  it('keeps Share in a restored editor layout', () => {
    const share = panel(workbenchPanels.share.id);
    const dockview = createTestDockview([share]);

    restoreWorkbenchLayout({ api: dockview.api, layout: {} as SerializedDockview, isTauDebugEnabled: true });

    expect(dockview.restoreJson).toHaveBeenCalledOnce();
    expect(dockview.removePanel).not.toHaveBeenCalledWith(share);
  });

  it('removes stale launchers when a restored layout already has substantive tabs', () => {
    const launcher = panel('workbench-tab-test', { mode: 'launcher' });
    const utility = panel(workbenchPanels.parameters.id);
    const dockview = createTestDockview([launcher, utility]);

    restoreWorkbenchLayout({ api: dockview.api, layout: {} as SerializedDockview, isTauDebugEnabled: true });

    expect(dockview.removePanel).toHaveBeenCalledExactlyOnceWith(launcher);
  });

  it('keeps only the first launcher in an otherwise empty restored layout', () => {
    const first = panel('workbench-tab-first', { mode: 'launcher' });
    const second = panel('workbench-tab-second', { mode: 'launcher' });
    const dockview = createTestDockview([first, second]);

    restoreWorkbenchLayout({ api: dockview.api, layout: {} as SerializedDockview, isTauDebugEnabled: true });

    expect(dockview.removePanel).toHaveBeenCalledExactlyOnceWith(second);
    expect(dockview.panels).toEqual([first]);
  });

  it('reconciles only file panels and leaves utilities under Dockview control', () => {
    const utility = panel(workbenchPanels.parameters.id);
    const staleFile = panel('pane-stale', { filePath: 'stale.ts', paneId: editorPaneIdSchema.parse('pane-stale') });
    const dockview = createTestDockview([utility, staleFile]);

    reconcileWorkbenchFiles({
      api: dockview.api,
      openFiles: [openFile('pane-main', 'main.ts')],
      activePaneId: editorPaneIdSchema.parse('pane-main'),
      isMobile: false,
      pendingUserFilePath: undefined,
      pendingFilePlacements: new Map(),
    });

    expect(dockview.removePanel).toHaveBeenCalledExactlyOnceWith(staleFile);
    expect(dockview.panels).toContain(utility);
    expect(dockview.addPanel).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'pane-main', component: 'editor', inactive: true }),
    );
    expect(utility.api.setActive).not.toHaveBeenCalled();
  });

  it('updates a renamed file in place without disturbing a utility tab', () => {
    const utility = panel(workbenchPanels.parameters.id);
    const file = panel('pane-main', { filePath: 'before.ts', paneId: editorPaneIdSchema.parse('pane-main') });
    const dockview = createTestDockview([utility, file]);

    reconcileWorkbenchFiles({
      api: dockview.api,
      openFiles: [openFile('pane-main', 'src/after.ts')],
      activePaneId: editorPaneIdSchema.parse('pane-main'),
      isMobile: false,
      pendingUserFilePath: undefined,
      pendingFilePlacements: new Map(),
    });

    expect(file.api.updateParameters).toHaveBeenCalledWith({
      filePath: 'src/after.ts',
      paneId: editorPaneIdSchema.parse('pane-main'),
      readOnly: undefined,
    });
    expect(file.api.setTitle).toHaveBeenCalledWith('after.ts');
    expect(dockview.removePanel).not.toHaveBeenCalledWith(utility);
  });

  it.each([false, true])('activates the retained user file after cold panel creation on mobile=%s once', (isMobile) => {
    const launcher = panel('launcher');
    const dockview = createTestDockview([launcher]);
    const files = [openFile('pane-old', 'alpha.ts'), openFile('pane-chosen', 'chosen-folder.md')];
    const pending = reconcileWorkbenchFiles({
      api: dockview.api,
      openFiles: files,
      activePaneId: editorPaneIdSchema.parse('pane-chosen'),
      isMobile,
      pendingUserFilePath: 'chosen-folder.md',
      pendingFilePlacements: new Map(),
    });
    const chosen = dockview.panels.find((item) => item.id === 'pane-chosen')!;
    expect(chosen.api.setActive).toHaveBeenCalledOnce();
    expect(launcher.api.setActive).not.toHaveBeenCalled();
    expect(pending).toBeUndefined();
    reconcileWorkbenchFiles({
      api: dockview.api,
      openFiles: files,
      activePaneId: editorPaneIdSchema.parse('pane-chosen'),
      isMobile,
      pendingUserFilePath: pending,
      pendingFilePlacements: new Map(),
    });
    expect(chosen.api.setActive).toHaveBeenCalledOnce();
  });

  it('activates a user-opened file while machine-origin reconciliation stays inactive', () => {
    const file = panel('pane-main', { filePath: 'main.ts', paneId: editorPaneIdSchema.parse('pane-main') });
    const dockview = createTestDockview([panel(workbenchPanels.parameters.id), file]);

    expect(
      reconcileWorkbenchFiles({
        api: dockview.api,
        openFiles: [openFile('pane-main', 'main.ts')],
        activePaneId: editorPaneIdSchema.parse('pane-main'),
        isMobile: false,
        pendingUserFilePath: undefined,
        pendingFilePlacements: new Map(),
      }),
    ).toBeUndefined();
    expect(file.api.setActive).not.toHaveBeenCalled();

    reconcileWorkbenchFiles({
      api: dockview.api,
      openFiles: [openFile('pane-main', 'main.ts')],
      activePaneId: editorPaneIdSchema.parse('pane-main'),
      isMobile: false,
      pendingUserFilePath: 'main.ts',
      pendingFilePlacements: new Map(),
    });
    expect(file.api.setActive).toHaveBeenCalledOnce();
  });

  it('preserves an external drop split target when the machine creates the file pane', () => {
    const dockview = createTestDockview([panel(workbenchPanels.parameters.id)]);
    const placements = new Map<string, PendingFilePlacement>([
      ['src/part.ts', { position: 'right', group: dockview.group }],
    ]);

    reconcileWorkbenchFiles({
      api: dockview.api,
      openFiles: [openFile('pane-part', 'src/part.ts')],
      activePaneId: editorPaneIdSchema.parse('pane-part'),
      isMobile: false,
      pendingUserFilePath: 'src/part.ts',
      pendingFilePlacements: placements,
    });

    expect(dockview.addPanel).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'pane-part',
        position: { direction: 'right', referenceGroup: dockview.group },
      }),
    );
    expect(placements.size).toBe(0);
  });

  it('opens each concrete utility by fixed ID and reuses an existing panel', () => {
    const dockview = createTestDockview();
    openWorkbenchUtility(dockview.api, 'parameters');
    expect(dockview.addPanel).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'workbench:parameters', component: 'parameters', title: 'Parameters' }),
    );

    const existing = dockview.panels[0]!;
    dockview.addPanel.mockClear();
    openWorkbenchUtility(dockview.api, 'parameters');
    expect(existing.api.setActive).toHaveBeenCalledOnce();
    expect(dockview.addPanel).not.toHaveBeenCalled();
  });

  it('offers Browser only in the desktop app and Jobs in no build', () => {
    expect(isWorkbenchSurfaceAllowed('browser', 'editor')).toBe(false);
    expect(isWorkbenchSurfaceAllowed('jobs', 'editor')).toBe(false);
    const dockview = createTestDockview();
    openWorkbenchUtility(dockview.api, 'browser');
    openWorkbenchUtility(dockview.api, 'jobs');
    expect(dockview.addPanel).not.toHaveBeenCalled();

    vi.stubEnv('TAU_TARGET', 'desktop');
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    expect(isWorkbenchSurfaceAllowed('browser', 'editor')).toBe(true);
    expect(isWorkbenchSurfaceAllowed('browser', 'shared')).toBe(false);
    expect(isWorkbenchSurfaceAllowed('jobs', 'editor')).toBe(false);
    openWorkbenchUtility(dockview.api, 'jobs');
    expect(dockview.addPanel).not.toHaveBeenCalled();
  });

  it('opens browser pages as separate workbench tabs in the desktop app', () => {
    vi.stubEnv('TAU_TARGET', 'desktop');
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const dockview = createTestDockview();
    openWorkbenchUtility(dockview.api, 'browser');
    openWorkbenchUtility(dockview.api, 'browser');

    expect(dockview.addPanel).toHaveBeenCalledTimes(2);
    expect(dockview.panels).toHaveLength(2);
    expect(dockview.panels[0]!.id).not.toBe(dockview.panels[1]!.id);
    expect(dockview.addPanel).toHaveBeenCalledWith(expect.objectContaining({ component: 'browser', title: 'Browser' }));
  });

  it('opens Share as a fixed-ID singleton', () => {
    const dockview = createTestDockview();
    openWorkbenchUtility(dockview.api, 'share');
    expect(dockview.addPanel).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'workbench:share', component: 'share', title: 'Share' }),
    );

    const existing = dockview.panels[0]!;
    dockview.addPanel.mockClear();
    openWorkbenchUtility(dockview.api, 'share');
    expect(existing.api.setActive).toHaveBeenCalledOnce();
    expect(dockview.addPanel).not.toHaveBeenCalled();
  });

  it('closes the Workbench when its last tab is removed and closes only file-backed machine state', () => {
    const closeFile = vi.fn();
    const closeWorkbench = vi.fn();

    handleWorkbenchPanelRemoved({
      panel: panel('pane-main', { filePath: 'main.ts', paneId: editorPaneIdSchema.parse('pane-main') }),
      remainingPanelCount: 1,
      isRestoringLayout: false,
      closeFile,
      closeWorkbench,
    });
    expect(closeFile).toHaveBeenCalledExactlyOnceWith('main.ts');
    expect(closeWorkbench).not.toHaveBeenCalled();

    handleWorkbenchPanelRemoved({
      panel: panel(workbenchPanels.parameters.id),
      remainingPanelCount: 0,
      isRestoringLayout: false,
      closeFile,
      closeWorkbench,
    });
    expect(closeFile).toHaveBeenCalledOnce();
    expect(closeWorkbench).toHaveBeenCalledOnce();
  });

  it('does not close the Workbench while a persisted layout is being restored', () => {
    const closeWorkbench = vi.fn();
    handleWorkbenchPanelRemoved({
      panel: panel(workbenchPanels.parameters.id),
      remainingPanelCount: 0,
      isRestoringLayout: true,
      closeFile: vi.fn(),
      closeWorkbench,
    });
    expect(closeWorkbench).not.toHaveBeenCalled();
  });

  it('opens a Viewer tab drop as a user file at the retained split target', () => {
    const placements = new Map<string, { position: 'right'; group: DockviewGroupPanel | undefined }>();
    const openFile = vi.fn();
    const group = { id: 'drop-group' } as DockviewGroupPanel;
    const dataTransfer = {
      getData: (type: string) =>
        type === tauViewerPanelDragMime ? JSON.stringify({ entryPath: 'src/from-viewer.ts' }) : '',
    } as unknown as DataTransfer;

    handleWorkbenchDrop({
      event: { nativeEvent: { dataTransfer } as DragEvent, position: 'right', group } as DockviewDidDropEvent,
      pendingFilePlacements: placements,
      openFile,
    });

    expect(openFile).toHaveBeenCalledExactlyOnceWith('src/from-viewer.ts');
    expect(placements.get('src/from-viewer.ts')).toEqual({ position: 'right', group });
  });

  it('opens every file-tree drop but assigns the split target only to the first file', () => {
    const placements = new Map<string, PendingFilePlacement>();
    const openFile = vi.fn();
    const dataTransfer = {
      getData: (type: string) => (type === tauFileDragMime ? JSON.stringify(['src/first.ts', 'src/second.ts']) : ''),
    } as unknown as DataTransfer;

    handleWorkbenchDrop({
      event: { nativeEvent: { dataTransfer } as DragEvent, position: 'left' } as DockviewDidDropEvent,
      pendingFilePlacements: placements,
      openFile,
    });

    expect(openFile.mock.calls).toEqual([['src/first.ts'], ['src/second.ts']]);
    expect([...placements.keys()]).toEqual(['src/first.ts']);
  });

  it('ignores corrupt external drop payloads', () => {
    const openFile = vi.fn();
    handleWorkbenchDrop({
      event: {
        nativeEvent: {
          dataTransfer: { getData: () => '{not-json' } as unknown as DataTransfer,
        } as DragEvent,
        position: 'center',
      } as DockviewDidDropEvent,
      pendingFilePlacements: new Map(),
      openFile,
    });
    expect(openFile).not.toHaveBeenCalled();
  });
});
