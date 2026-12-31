import { isFeatureEnabled } from '#flags/feature-flags.js';
import {
  useCloudOpenPending,
  useFilePaneAvailability,
  useOpenedLargeObjectPending,
  useProjectAvailability,
} from '#hooks/use-project-availability.js';
import { kernelClosure } from '@taucad/ui-core/lib/kernel-closure';
import { PaneWaitSkeleton, ProjectWaitSkeleton } from '#routes/w.$workspace.$project/project-wait-skeleton.js';
import type { ProjectWaitShape } from '#routes/w.$workspace.$project/project-wait-skeleton.js';
import { getBrowserBridge } from '#components/browser/browser-bridge.js';
import { connectBrowserWorkbench } from '#components/browser/browser-workbench.js';
import { selectDockAdapter } from '#workbench-records/workbench-adapter.js';
import type {
  PendingFilePlacement,
  WorkbenchAdapterPorts,
  WorkbenchDockOperations,
} from '#workbench-records/workbench-adapter.js';
import type { BrowserPanelParameters } from '#components/browser/browser-workbench.js';
import {
  createContext,
  Fragment,
  memo,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { ReactNode } from 'react';
import { useSelector } from '@xstate/react';
import {
  Activity,
  Globe,
  Bot,
  Box,
  BriefcaseBusiness,
  Download,
  FileX,
  FolderOpen,
  History,
  Info,
  KeyRound,
  Plus,
  Printer,
  Rotate3d,
  Share2,
  SlidersHorizontal,
  SquareTerminal,
  Terminal,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type {
  DockviewApi,
  AddPanelPositionOptions,
  DockviewGroupPanel,
  IDockviewPanel,
  DockviewReadyEvent,
  DockviewDidDropEvent,
  IDockviewHeaderActionsProps,
  IDockviewPanelProps,
  IWatermarkPanelProps,
  SerializedDockview,
} from 'dockview-react';
import { positionToDirection } from 'dockview-react';
import { toast } from 'sonner';
import { generateEditorPaneId, editorPaneIdSchema } from '@taucad/ui-core/types/editor-pane-id';
import { fromDockview, toDockview } from '#workbench-records/converters.js';
import { paneTitle } from '#workbench-records/pane-titles.js';
import { isSurfaceShipped, withoutUnshippedPanes } from '#workbench-records/surface-availability.js';
import { tauFileDragMime, tauEditorPanelDragMime, tauViewerPanelDragMime } from '@taucad/types/constants';
import { FileSelector } from '@taucad/files-ui/components/files/file-selector';
import { useProject } from '#hooks/use-project.js';
import { Dockview } from '#components/panes/dockview.js';
import { keepPhoneArrangement } from '#components/panes/phone-arrangement.js';
import type { WorkbenchLaneNode, WorkbenchLaneTab } from '@taucad/workbench';
import { changeQuietly } from '#components/panes/dockview-announcements.js';
import type { DockviewTabIconRenderer } from '#components/panes/dockview-tab.js';
import { DockviewPaneAction } from '#components/panes/dockview-pane-action.js';
import { DockviewSplitAction } from '#components/panes/dockview-split-action.js';
import { DockviewEmptyAction, DockviewEmptyCloseAction } from '#components/panes/dockview-empty-action.js';
import { PanelEmptyState } from '@taucad/ui/components/panel-empty-state';
import { isPrinterFileName } from '#components/printer/printer-file-kind.js';
import { WorkbenchTabContextMenu } from '#components/panes/editor-tab-context-menu.js';
import { withTabContextMenu } from '#components/panes/with-tab-context-menu.js';
import { DockviewFileActionProvider } from '#components/panes/dockview-open-file-action.js';
import { useIsTopRightGroup } from '#components/panes/use-is-top-right-group.js';
import { getEditorLanguage } from '@taucad/editor-ui/lib/editor-languages';
import { ChatEditorTooLargeWarning } from '@taucad/project-workspace/components/chat-editor-too-large-warning';
import { ChatEditorErrorPlaceholder } from '@taucad/project-workspace/components/chat-editor-error-placeholder';
import { useFileManager } from '#hooks/use-file-manager.js';
import { useFileContent, useFreshContent } from '@taucad/files-ui/hooks/use-file-content';
import type { FileContentSelection } from '@taucad/files-ui/hooks/use-file-content';
import { useVirtualDeclarationContent } from '#hooks/use-virtual-declaration-content.js';
import { isVirtualDeclarationPath } from '@taucad/editor-ui/lib/virtual-declarations';
import { useFileTreeEntry } from '@taucad/files-ui/hooks/use-file-tree';
import type { FileProvenance } from '@taucad/types';
import { useEditorDocumentSession } from '#hooks/use-editor-document-session.js';
import type { EditorDocument, DocumentChange, DocumentTransaction } from '@taucad/editor-ui/lib/editor-document';
import { requestEditorNavigation } from '@taucad/editor-ui/lib/editor-navigation-service';
import { Loader } from '@taucad/ui/components/loader';
import { WaitIndicator } from '@taucad/ui/components/wait-indicator';
import { useWaitStart } from '#hooks/use-wait-start.js';
import { EditorPanePlaceholder } from '@taucad/editor-ui/components/code/editor-pane-placeholder';
import { CodeEditor } from '@taucad/editor-ui/components/code/code-editor.client';
import { useKernelDiagnostics } from '#hooks/use-kernel-diagnostics.js';
import { useFeature } from '#flags/use-feature.js';
import { fileViewerRouter } from '#routes/w.$workspace.$project/file-viewers/built-in-viewers.js';
import { isWorkspaceMutationErrorLike, workspaceMutationErrorCopy } from '@taucad/ui-core/filesystem/workspace-errors';
import { FileTreePanelBody } from '#routes/w.$workspace.$project/chat-file-tree.js';
import { ChatEditorBreadcrumbs } from '#routes/w.$workspace.$project/chat-editor-breadcrumbs.js';
import { EditorSymbolPathProvider } from '#routes/w.$workspace.$project/editor-symbol-path.js';
import type { EditorSymbolCrumb } from '@taucad/editor-ui/components/code/editor-language-features';
import { useReportHistoryPaneShown } from '@taucad/revisions-ui/lib/revision-pane-requests';
import { agentTerminalTaskOf, desktopAgentSignInBridge } from '#components/terminal/agent-sign-ins.js';
import { agentSignInComponent, connectAgentSignInWorkbench } from '#components/terminal/agent-sign-in-workbench.js';
import type { AgentSignInPanelParameters } from '#components/terminal/agent-sign-in-workbench.js';
import { isTerminalSurfaceOffered } from '#components/terminal/terminal-availability.js';
import { isDesktopTarget } from '#lib/build-target.js';
import { WorkbenchToggleSlot } from '#routes/w.$workspace.$project/project-workspace-actions.js';
import {
  projectWorkspaceKeyCombinations,
  useProjectWorkspace,
  WorkspaceLanesContext,
} from '#routes/w.$workspace.$project/project-workspace-context.js';
import type {
  WorkbenchPanelId,
  WorkbenchUtilityPanelId,
} from '#routes/w.$workspace.$project/project-workspace-context.panels.js';
import { Button } from '@taucad/ui/components/button';
import { useIsMobile } from '@taucad/ui/hooks/use-mobile';
import type { OpenFile } from '@taucad/ui-core/types/editor.types';
import { PaneButton } from '@taucad/workbench-panes/components/pane-button';
import { PaneHeaderFill, useIsPaneHeaderHosted } from '@taucad/workbench-panes/paneview/pane-header-slots';
import { offerFilePaneAlternateView } from '#routes/w.$workspace.$project/file-pane-alternate-view.js';
import { KeyShortcut } from '@taucad/ui/components/key-shortcut';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@taucad/ui/components/dropdown-menu';
import { Separator } from '@taucad/ui/components/separator';
import { formatKeyCombination } from '@taucad/ui/utils/keys';
import { usePlatform } from '@taucad/ui/hooks/use-platform';
import { capturePointer, releasePointer } from '@taucad/ui/utils/pointer-capture';
import type {
  FileViewerPaneContent,
  FileViewerPresentation,
  FileViewerRenderRequest,
  ResolvedFileViewer,
} from '#routes/w.$workspace.$project/file-viewers/file-viewer.types.js';
import { useTourAnchor } from '#components/tour/tour-anchors.js';
import { lazyCode } from '@taucad/ui-core/lib/lazy-code';
import type { EditorPaneId } from '@taucad/ui-core/types/editor-pane-id';

/*
 * Each Workbench pane's body is its own chunk, loaded when its pane first mounts (progressive loading PL5), as the
 * phone's sheets already load theirs: the project route's interactive tier carries the dock's frame and its file
 * tree, never the explorer's part visuals (three.js), the print preparation (the agent-tool registry), the
 * configuration forms, the exporter or the debug panes. A body draws inside its pane's frame when it arrives.
 */
const BrowserPane = lazyCode(async () => {
  const module = await import('#components/browser/browser-pane.js');
  return { default: module.BrowserPane };
});
const ParametersPanelBody = lazyCode(async () => {
  const module = await import('#routes/w.$workspace.$project/chat-parameters.js');
  return { default: module.ParametersPanelBody };
});
const MotionPanelBody = lazyCode(async () => {
  const module = await import('#routes/w.$workspace.$project/chat-motion.js');
  return { default: module.MotionPanelBody };
});
const ModelPanelBody = lazyCode(async () => {
  const module = await import('#routes/w.$workspace.$project/chat-explorer.js');
  return { default: module.ModelPanelBody };
});
const RevisionsPanelBody = lazyCode(async () => {
  const module = await import('#routes/w.$workspace.$project/chat-revisions.js');
  return { default: module.RevisionsPanelBody };
});
const AgentsPanelBody = lazyCode(async () => {
  const module = await import('#routes/w.$workspace.$project/chat-agents.js');
  return { default: module.AgentsPanelBody };
});
const JobsPanelBody = lazyCode(async () => {
  const module = await import('#routes/w.$workspace.$project/chat-jobs.js');
  return { default: module.JobsPanelBody };
});
const PrintPanelBody = lazyCode(async () => {
  const module = await import('#routes/w.$workspace.$project/chat-print.js');
  return { default: module.PrintPanelBody };
});
const ConverterPanelBody = lazyCode(async () => {
  const module = await import('#routes/w.$workspace.$project/chat-converter.js');
  return { default: module.ConverterPanelBody };
});
const DetailsPanelBody = lazyCode(async () => {
  const module = await import('#routes/w.$workspace.$project/chat-details.js');
  return { default: module.DetailsPanelBody };
});
const TelemetryPanelContent = lazyCode(async () => {
  const module = await import('#routes/w.$workspace.$project/chat-kernel.js');
  return { default: module.TelemetryPanelContent };
});
const ChatConsole = lazyCode(async () => {
  const module = await import('#routes/w.$workspace.$project/chat-console.js');
  return { default: module.ChatConsole };
});
const ProjectTerminalPane = lazyCode(async () => {
  const module = await import('#components/terminal/terminal-pane.js');
  return { default: module.ProjectTerminalPane };
});
const AgentSignInTab = lazyCode(async () => {
  const module = await import('#components/terminal/agent-sign-in-tab.js');
  return { default: module.AgentSignInTab };
});
const ProjectShareWorkbenchPanel = lazyCode(async () => {
  const module = await import('#routes/w.$workspace.$project/project-share-action.js');
  return { default: module.ProjectShareWorkbenchPanel };
});

const reportEditorSaveFailure = async (completion: Promise<void>, path: string): Promise<void> => {
  try {
    await completion;
  } catch (error) {
    const fallback = `Couldn't save '${path.split('/').pop() ?? path}'`;
    let message = fallback;
    if (isWorkspaceMutationErrorLike(error)) {
      const copy = workspaceMutationErrorCopy[error.code];
      message = typeof copy === 'function' ? copy({ path: error.path, target: error.target }) : fallback;
    }
    toast.error(message);
  }
};

/**
 * Params passed to each editor panel via Dockview.
 *
 * `paneId` is the stable identity of the editor pane and matches both
 * `OpenFile.paneId` in the editor machine and the Dockview panel id. The
 * `filePath` is the *current* path of the file the pane is showing —
 * mutated in place by the rename participant without disturbing
 * `paneId`, which is what lets the `FileEditor` survive a rename.
 */
export type FilePaneState = {
  filesOpen?: boolean;
  filesWidth?: number;
  viewId?: string;
};

export type EditorPanelParameters = FilePaneState & {
  filePath: string;
  paneId?: EditorPaneId;
  readOnly?: boolean;
};

type WorkbenchPlaceholderParameters = FilePaneState & { mode: 'launcher' | 'open-file' };

const minimumFilesWidth = 176;
const defaultFilesWidth = minimumFilesWidth;
const maximumFilesWidth = 360;

export type NormalizedFilePaneState = {
  readonly filesOpen: boolean;
  readonly filesWidth: number;
  readonly viewId: string | undefined;
};

export function normalizeFilePaneState({
  parameters,
  requestsFiles,
  presentation,
  defaultFilesOpen = true,
}: {
  readonly parameters: FilePaneState;
  readonly requestsFiles: boolean;
  readonly presentation?: FileViewerPresentation;
  readonly defaultFilesOpen?: boolean;
}): NormalizedFilePaneState {
  const requestedWidth = Number.isFinite(parameters.filesWidth) ? parameters.filesWidth : defaultFilesWidth;
  const viewId = presentation?.views.some((view) => view.id === parameters.viewId)
    ? parameters.viewId
    : presentation?.defaultViewId;
  return {
    filesOpen: requestsFiles && (parameters.filesOpen ?? defaultFilesOpen),
    filesWidth: Math.min(maximumFilesWidth, Math.max(minimumFilesWidth, requestedWidth ?? defaultFilesWidth)),
    viewId,
  };
}

const getFileParameters = (panel: { readonly params: unknown }): EditorPanelParameters | undefined => {
  const params = panel.params as Partial<EditorPanelParameters> | undefined;
  return typeof params?.filePath === 'string' ? (params as EditorPanelParameters) : undefined;
};

const getPlaceholderParameters = (
  panel: { readonly params: unknown } | undefined,
): Partial<WorkbenchPlaceholderParameters> | undefined =>
  panel?.params as Partial<WorkbenchPlaceholderParameters> | undefined;

export function isWorkbenchPanelFilesContext(
  panel: { readonly id?: string; readonly params: unknown } | undefined,
): boolean {
  if (!panel) {
    return false;
  }
  if (getPlaceholderParameters(panel)?.mode === 'open-file') {
    return true;
  }
  return getFileParameters(panel)?.filesOpen !== undefined;
}

type OpenPlaceholderFile = (path: string, readOnly: boolean | undefined, placeholder: IDockviewPanel) => void;
const WorkbenchOpenPlaceholderFileContext = createContext<OpenPlaceholderFile | undefined>(undefined);

export type WorkbenchProfile = 'editor' | 'shared';
const WorkbenchProfileContext = createContext<WorkbenchProfile>('editor');

function getDragDataTransfer(event: DragEvent | PointerEvent): DataTransfer | undefined {
  return 'dataTransfer' in event ? (event.dataTransfer ?? undefined) : undefined;
}

/**
 * Single file editor panel rendered inside each Dockview panel.
 */
function EditorPanel(properties: IDockviewPanelProps<EditorPanelParameters>): React.JSX.Element {
  const profile = useContext(WorkbenchProfileContext);
  const { filePath, readOnly, paneId } = properties.params;
  return (
    <FileEditor
      paneId={paneId ?? editorPaneIdSchema.parse(properties.api.id)}
      filePath={filePath}
      readOnly={profile === 'shared' || readOnly}
      parameters={properties.params}
      panelApi={properties.api}
      containerApi={properties.containerApi}
    />
  );
}

/**
 * A lazy pane body inside its pane: the pane's frame shows until the body's chunk is in, with the body's shape where it
 * has one (Progressive Loading Policy rule 15), on the open's clock for a pane the open restored.
 */
function PaneBody({
  children,
  shape,
  label,
}: {
  readonly children: ReactNode;
  readonly shape?: ProjectWaitShape;
  readonly label?: string;
}): React.JSX.Element {
  return (
    <Suspense
      fallback={shape === undefined || label === undefined ? null : <PaneWaitSkeleton shape={shape} label={label} />}
    >
      {children}
    </Suspense>
  );
}

function BrowserWorkbenchPanel({ params }: IDockviewPanelProps<BrowserPanelParameters>): React.JSX.Element {
  return (
    <PaneBody>
      <BrowserPane tabId={params.browserTabId} />
    </PaneBody>
  );
}

function ParametersWorkbenchPanel(): React.JSX.Element {
  return (
    <PaneBody shape='fields' label='Parameters'>
      <ParametersPanelBody />
    </PaneBody>
  );
}

function MotionWorkbenchPanel({ api }: IDockviewPanelProps): React.JSX.Element {
  return (
    <PaneBody shape='list' label='Motion'>
      <MotionPanelBody panelApi={api} />
    </PaneBody>
  );
}

function ModelWorkbenchPanel(): React.JSX.Element {
  return (
    <PaneBody shape='tree' label='Model'>
      <ModelPanelBody />
    </PaneBody>
  );
}

function RevisionsWorkbenchPanel({ api }: IDockviewPanelProps): React.JSX.Element {
  const { routeKey } = useProject();
  /* The toolbar chip reads as pressed while History is on screen (C2). */
  useReportHistoryPaneShown(routeKey, useWorkbenchPanelShown(api));
  return (
    <PaneBody shape='list' label='History'>
      <RevisionsPanelBody />
    </PaneBody>
  );
}

/** Dockview retains hidden panels; their transcript queries wait until this panel and lane are shown. */
function useWorkbenchPanelShown(panelApi: IDockviewPanelProps['api']): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const subscription = panelApi.onDidVisibilityChange(onChange);
      return () => {
        subscription.dispose();
      };
    },
    [panelApi],
  );
  const isPanelShown = useSyncExternalStore(
    subscribe,
    () => panelApi.isVisible,
    () => true,
  );
  const lanes = useContext(WorkspaceLanesContext);
  return isPanelShown && (lanes?.workbench ?? true);
}

function AgentsWorkbenchPanel({ api }: IDockviewPanelProps): React.JSX.Element {
  const isShown = useWorkbenchPanelShown(api);
  return (
    <PaneBody shape='list' label='Agents'>
      <AgentsPanelBody enableHistory={isShown} />
    </PaneBody>
  );
}

function JobsWorkbenchPanel(): React.JSX.Element {
  return (
    <PaneBody shape='list' label='Jobs'>
      <JobsPanelBody />
    </PaneBody>
  );
}

export function PrintWorkbenchPanel({ api }: IDockviewPanelProps): React.JSX.Element {
  const isShown = useWorkbenchPanelShown(api);
  return (
    <PaneBody shape='fields' label='Print'>
      <PrintPanelBody isShown={isShown} />
    </PaneBody>
  );
}

export function ExportWorkbenchPanel({ api }: IDockviewPanelProps): React.JSX.Element {
  const profile = useContext(WorkbenchProfileContext);
  const isShown = useWorkbenchPanelShown(api);
  return (
    <PaneBody shape='fields' label='Export'>
      <ConverterPanelBody downloadOnly={profile === 'shared'} isShown={isShown} />
    </PaneBody>
  );
}

function ShareWorkbenchPanel(): React.JSX.Element {
  return (
    <PaneBody shape='list' label='Share'>
      <ProjectShareWorkbenchPanel />
    </PaneBody>
  );
}

function DetailsWorkbenchPanel({ api }: IDockviewPanelProps): React.JSX.Element {
  const profile = useContext(WorkbenchProfileContext);
  const isShown = useWorkbenchPanelShown(api);
  return (
    <PaneBody shape='fields' label='Details'>
      <DetailsPanelBody readOnly={profile === 'shared'} enableHistory={isShown} />
    </PaneBody>
  );
}

function TelemetryWorkbenchPanel(): React.JSX.Element {
  const enabled = useFeature('tauDebug');
  return enabled ? (
    <PaneBody>
      <TelemetryPanelContent />
    </PaneBody>
  ) : (
    <p className='p-4 text-muted-foreground'>Kernel diagnostics require debug mode.</p>
  );
}

function ConsoleWorkbenchPanel(): React.JSX.Element {
  const enabled = useFeature('tauDebug');
  return enabled ? (
    <PaneBody>
      <ChatConsole />
    </PaneBody>
  ) : (
    <p className='p-4 text-muted-foreground'>Console requires debug mode.</p>
  );
}

/* Closing the Terminal's tab unmounts the pane, which ends its session. */
function TerminalWorkbenchPanel(): React.JSX.Element {
  const profile = useContext(WorkbenchProfileContext);
  return (
    <PaneBody>
      <ProjectTerminalPane profile={profile} />
    </PaneBody>
  );
}

/** One external agent's sign-in, a top-level tab of its own beside the Terminal (ACP agent policy rule 10). */
function AgentSignInWorkbenchPanel({
  api,
  params,
}: IDockviewPanelProps<AgentSignInPanelParameters>): React.JSX.Element | undefined {
  const bridge = desktopAgentSignInBridge(agentTerminalTaskOf(params.agentId).kind);
  if (bridge === undefined) {
    return undefined;
  }
  return (
    <PaneBody>
      <AgentSignInTab
        agentId={params.agentId}
        bridge={bridge}
        onClose={() => {
          api.close();
        }}
      />
    </PaneBody>
  );
}

type WorkbenchSurface = {
  readonly id: WorkbenchPanelId;
  readonly label: string;
  readonly icon: LucideIcon;
  readonly shortcut?: (typeof projectWorkspaceKeyCombinations)[keyof typeof projectWorkspaceKeyCombinations];
  readonly debugOnly?: boolean;
  readonly panel?: { readonly id: string; readonly component: string; readonly title: string };
};

type WorkbenchSurfaceGroup = {
  readonly id: 'design' | 'activity' | 'project' | 'diagnostics';
  readonly label: string;
  readonly surfaces: readonly WorkbenchSurface[];
};

const workbenchSurfaceGroups: readonly WorkbenchSurfaceGroup[] = [
  {
    id: 'design',
    label: 'Design',
    surfaces: [
      {
        id: 'parameters',
        label: paneTitle('parameters'),
        icon: SlidersHorizontal,
        shortcut: projectWorkspaceKeyCombinations.parameters,
        panel: { id: 'workbench:parameters', component: 'parameters', title: paneTitle('parameters') },
      },
      {
        id: 'model',
        label: paneTitle('model'),
        icon: Box,
        shortcut: projectWorkspaceKeyCombinations.model,
        panel: { id: 'workbench:model', component: 'model', title: paneTitle('model') },
      },
      {
        id: 'print',
        label: paneTitle('print'),
        icon: Printer,
        panel: { id: 'workbench:print', component: 'print', title: paneTitle('print') },
      },
      {
        id: 'motion',
        label: paneTitle('motion'),
        icon: Rotate3d,
        shortcut: projectWorkspaceKeyCombinations.motion,
        panel: { id: 'workbench:motion', component: 'motion', title: paneTitle('motion') },
      },
    ],
  },
  {
    id: 'activity',
    label: 'Activity',
    surfaces: [
      {
        id: 'browser',
        label: paneTitle('browser'),
        icon: Globe,
        panel: { id: 'workbench:browser', component: 'browser', title: paneTitle('browser') },
      },
      {
        id: 'revisions',
        label: paneTitle('revisions'),
        icon: History,
        panel: { id: 'workbench:revisions', component: 'revisions', title: paneTitle('revisions') },
      },
      {
        id: 'agents',
        label: paneTitle('agents'),
        icon: Bot,
        panel: { id: 'workbench:agents', component: 'agents', title: paneTitle('agents') },
      },
      {
        id: 'jobs',
        label: paneTitle('jobs'),
        icon: BriefcaseBusiness,
        panel: { id: 'workbench:jobs', component: 'jobs', title: paneTitle('jobs') },
      },
    ],
  },
  {
    id: 'project',
    label: 'Project',
    surfaces: [
      {
        id: 'export',
        label: paneTitle('export'),
        icon: Download,
        shortcut: projectWorkspaceKeyCombinations.export,
        panel: { id: 'workbench:export', component: 'export', title: paneTitle('export') },
      },
      {
        id: 'share',
        label: paneTitle('share'),
        icon: Share2,
        panel: { id: 'workbench:share', component: 'share', title: paneTitle('share') },
      },
      {
        id: 'details',
        label: paneTitle('details'),
        icon: Info,
        shortcut: projectWorkspaceKeyCombinations.details,
        panel: { id: 'workbench:details', component: 'details', title: paneTitle('details') },
      },
      {
        id: 'files',
        label: 'Files',
        icon: FolderOpen,
        shortcut: projectWorkspaceKeyCombinations.files,
      },
    ],
  },
  {
    id: 'diagnostics',
    label: 'Diagnostics',
    surfaces: [
      {
        id: 'kernel',
        label: paneTitle('kernel'),
        icon: Activity,
        debugOnly: true,
        panel: { id: 'workbench:kernel', component: 'kernel', title: paneTitle('kernel') },
      },
      {
        id: 'console',
        label: paneTitle('console'),
        icon: Terminal,
        debugOnly: true,
        panel: { id: 'workbench:console', component: 'console', title: paneTitle('console') },
      },
      {
        id: 'terminal',
        label: paneTitle('terminal'),
        icon: SquareTerminal,
        panel: { id: 'workbench:terminal', component: 'terminal', title: paneTitle('terminal') },
      },
    ],
  },
];

export const workbenchSurfaces: readonly WorkbenchSurface[] = workbenchSurfaceGroups.flatMap(
  ({ surfaces }) => surfaces,
);

const getWorkbenchSurface = (id: WorkbenchPanelId): WorkbenchSurface =>
  workbenchSurfaces.find((surface) => surface.id === id)!;

const sharedWorkbenchSurfaceIds = new Set<WorkbenchPanelId>([
  'parameters',
  'model',
  'motion',
  'files',
  'export',
  'details',
]);

export const isWorkbenchSurfaceAllowed = (id: WorkbenchPanelId, profile: WorkbenchProfile): boolean =>
  isSurfaceShipped(id) &&
  (id !== 'print' || isFeatureEnabled('machines')) &&
  (id !== 'terminal' || isTerminalSurfaceOffered({ desktop: isDesktopTarget(), profile })) &&
  (profile === 'editor' || sharedWorkbenchSurfaceIds.has(id));

const visibleWorkbenchSurfaceGroups = (
  isTauDebugEnabled: boolean,
  profile: WorkbenchProfile = 'editor',
): readonly WorkbenchSurfaceGroup[] =>
  workbenchSurfaceGroups.flatMap((group) => {
    const surfaces = group.surfaces.filter(
      (surface) => isWorkbenchSurfaceAllowed(surface.id, profile) && (!surface.debugOnly || isTauDebugEnabled),
    );
    return surfaces.length === 0 ? [] : [{ ...group, surfaces }];
  });

export function createWorkbenchNewTab({
  api,
  group,
  id = generateEditorPaneId(),
}: {
  readonly api: DockviewApi;
  readonly group?: DockviewGroupPanel;
  readonly id?: string;
}): void {
  api.addPanel({
    id,
    component: 'newTab',
    title: 'New tab',
    params: { mode: 'launcher' },
    ...(group ? { position: { direction: 'within', referenceGroup: group } } : {}),
  });
}

export function replaceWorkbenchPlaceholderWithUtility({
  api,
  placeholder,
  panelId,
}: {
  readonly api: DockviewApi;
  readonly placeholder: IDockviewPanel;
  readonly panelId: WorkbenchUtilityPanelId;
}): void {
  if (!isSurfaceShipped(panelId) || (panelId === 'print' && !isFeatureEnabled('machines'))) {
    return;
  }
  const definition = workbenchPanels[panelId];
  const existing = panelId === 'browser' ? undefined : api.panels.find((panel) => panel.id === definition.id);
  if (existing) {
    existing.api.setActive();
    placeholder.api.close();
    return;
  }

  const { group } = placeholder.api;
  const index = group.panels.findIndex((panel) => panel.id === placeholder.id);
  api.addPanel({
    ...definition,
    ...(panelId === 'browser' ? { id: `browser:${generateEditorPaneId()}` } : {}),
    position: { direction: 'within', referenceGroup: group, ...(index === -1 ? {} : { index }) },
  });
  placeholder.api.close();
}

export function openFilesFromPlaceholder({ placeholder }: { readonly placeholder: IDockviewPanel }): void {
  placeholder.api.updateParameters({ mode: 'open-file', filesOpen: true });
  placeholder.api.setTitle('Open file');
}

export function openWorkbenchFiles({
  api,
  group,
  panelRequestsFiles = isWorkbenchPanelFilesContext,
}: {
  readonly api: DockviewApi;
  readonly group?: DockviewGroupPanel;
  readonly panelRequestsFiles?: (panel: IDockviewPanel | undefined) => boolean;
}): void {
  const target = group?.activePanel ?? api.activePanel;
  const targetMode = getPlaceholderParameters(target)?.mode;
  if (target && targetMode === 'launcher') {
    openFilesFromPlaceholder({ placeholder: target });
    return;
  }

  if (panelRequestsFiles(target)) {
    target?.api.updateParameters({ filesOpen: true });
    target?.api.setActive();
    return;
  }

  const existing = api.panels.find((panel) => getPlaceholderParameters(panel)?.mode === 'open-file');
  if (existing) {
    existing.api.setActive();
    existing.api.updateParameters({ filesOpen: true });
    return;
  }

  const referenceGroup = group ?? api.activeGroup ?? api.groups[0];
  api.addPanel({
    id: generateEditorPaneId(),
    component: 'newTab',
    title: 'Open file',
    params: { mode: 'open-file', filesOpen: true },
    ...(referenceGroup ? { position: { direction: 'within', referenceGroup } } : {}),
  });
}

function WorkbenchSurfaceShortcut({ surface }: { readonly surface: WorkbenchSurface }): React.JSX.Element | undefined {
  const platform = usePlatform();
  if (!surface.shortcut) {
    return undefined;
  }
  return <KeyShortcut className='ml-auto'>{formatKeyCombination(surface.shortcut, platform)}</KeyShortcut>;
}

function WorkbenchSurfaceSelector({
  onSelect,
  terminal,
}: {
  readonly onSelect: (surface: WorkbenchSurface) => void;
  readonly terminal: { readonly label: string; readonly onSelect: () => void } | undefined;
}): React.JSX.Element {
  const isTauDebugEnabled = useFeature('tauDebug');
  const profile = useContext(WorkbenchProfileContext);
  const groups = visibleWorkbenchSurfaceGroups(isTauDebugEnabled, profile);

  return (
    <div className='size-full scroll-shadows-y overflow-y-auto px-4 [--scroll-fade-end:transparent] [--scroll-fade-size:28px]'>
      <div className='mx-auto flex w-full max-w-lg flex-col gap-2 py-6'>
        {groups.map((group, index) => (
          <Fragment key={group.id}>
            {index === 0 ? null : <Separator decorative={false} />}
            <div role='group' aria-label={group.label} className='flex flex-col gap-2'>
              {group.surfaces.map((surface) => {
                const Icon = surface.icon;
                return (
                  <DockviewEmptyAction
                    key={surface.id}
                    onClick={() => {
                      onSelect(surface);
                    }}
                  >
                    <Icon aria-hidden className='size-3.5 shrink-0' />
                    <span>{surface.label}</span>
                    <WorkbenchSurfaceShortcut surface={surface} />
                  </DockviewEmptyAction>
                );
              })}
            </div>
          </Fragment>
        ))}
        {terminal ? (
          <>
            <Separator decorative={false} />
            <DockviewEmptyCloseAction onClick={terminal.onSelect}>{terminal.label}</DockviewEmptyCloseAction>
          </>
        ) : null}
      </div>
    </div>
  );
}

export function WorkbenchEmptyGroupWatermark({ containerApi, group }: IWatermarkPanelProps): React.JSX.Element {
  return (
    <WorkbenchSurfaceSelector
      onSelect={(surface) => {
        if (surface.id === 'files') {
          openWorkbenchFiles({ api: containerApi, group: group as DockviewGroupPanel | undefined });
          return;
        }
        openWorkbenchUtility(containerApi, surface.id, group as DockviewGroupPanel | undefined);
      }}
      terminal={
        group && containerApi.groups.length > 1
          ? {
              label: 'Close split',
              onSelect: () => {
                group.api.close();
              },
            }
          : undefined
      }
    />
  );
}

export function WorkbenchPlaceholderPanel(
  properties: IDockviewPanelProps<WorkbenchPlaceholderParameters>,
): React.JSX.Element {
  const openPlaceholderFile = useContext(WorkbenchOpenPlaceholderFileContext);
  const profile = useContext(WorkbenchProfileContext);
  const placeholder = properties.containerApi.panels.find((panel) => panel.id === properties.api.id);

  if (!placeholder) {
    return <div className='size-full' />;
  }

  if (properties.params.mode === 'open-file') {
    return (
      <FileWorkbenchPane
        paneId={editorPaneIdSchema.parse(properties.api.id)}
        title='Open file'
        parameters={properties.params}
        panelApi={properties.api}
        shouldRenderFiles
        shouldHandleReveal={() => properties.containerApi.activePanel?.id === properties.api.id}
        onOpenFile={(path, readOnly) => {
          openPlaceholderFile?.(path, profile === 'shared' || readOnly, placeholder);
        }}
      >
        <PanelEmptyState
          icon={FolderOpen}
          title='Open file'
          description={
            <>
              Select a file from the{' '}
              <Button
                variant='link'
                size='inline'
                tone='foreground'
                onClick={() => {
                  properties.api.updateParameters({ filesOpen: true });
                }}
              >
                workspace tree
              </Button>
            </>
          }
        />
      </FileWorkbenchPane>
    );
  }

  return (
    <WorkbenchSurfaceSelector
      onSelect={(surface) => {
        if (surface.id === 'files') {
          openFilesFromPlaceholder({ placeholder });
          return;
        }
        replaceWorkbenchPlaceholderWithUtility({
          api: properties.containerApi,
          placeholder,
          panelId: surface.id,
        });
      }}
      terminal={{
        label: 'Close tab',
        onSelect: () => {
          properties.api.close();
        },
      }}
    />
  );
}

export function WorkbenchLeftActions(properties: IDockviewHeaderActionsProps): React.JSX.Element {
  const isTauDebugEnabled = useFeature('tauDebug');
  const profile = useContext(WorkbenchProfileContext);
  const groups = visibleWorkbenchSurfaceGroups(isTauDebugEnabled, profile);
  /* Opens the Parameters and Export panes, so the product tour places those tips here while the pane is closed. */
  const openTabAnchor = useTourAnchor('workbench-open-tab');

  return (
    <div className='flex h-full items-center gap-1'>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <DockviewPaneAction ref={openTabAnchor} aria-label='Open workbench tab'>
            <Plus className='size-3.5' />
          </DockviewPaneAction>
        </DropdownMenuTrigger>
        <DropdownMenuContent align='start' side='bottom' sideOffset={4} className='w-64'>
          {groups.map((group, index) => (
            <Fragment key={group.id}>
              {index === 0 ? null : <DropdownMenuSeparator />}
              <DropdownMenuGroup aria-label={group.label}>
                {group.surfaces.map((surface) => {
                  const Icon = surface.icon;
                  return (
                    <DropdownMenuItem
                      key={surface.id}
                      onSelect={() => {
                        if (surface.id === 'files') {
                          openWorkbenchFiles({ api: properties.containerApi, group: properties.group });
                          return;
                        }
                        openWorkbenchUtility(properties.containerApi, surface.id, properties.group);
                      }}
                    >
                      <Icon aria-hidden />
                      <span>{surface.label}</span>
                      <WorkbenchSurfaceShortcut surface={surface} />
                    </DropdownMenuItem>
                  );
                })}
              </DropdownMenuGroup>
            </Fragment>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <DockviewSplitAction
        {...properties}
        onDidSplit={(group) => {
          createWorkbenchNewTab({ api: properties.containerApi, group });
        }}
      />
    </div>
  );
}

/**
 * Whether the dock shows as a phone's Editor: one file at a time, with no tab strip, split, utility tab or launcher
 * (Mobile UI Policy, Rule 6a). The dock stays mounted with its whole layout; the phone only projects it.
 */
const WorkbenchPhoneProjectionContext = createContext(false);

/**
 * A panel that shows no file draws nothing on a phone: Parameters, Export, History and the other utilities each have
 * their own phone drawer, and the launcher's job is the All sheet's. They stay in the saved layout for desktop.
 */
function desktopOnlyPanel<PanelParameters extends Record<string, unknown>>(
  Panel: (properties: IDockviewPanelProps<PanelParameters>) => ReactNode,
): (properties: IDockviewPanelProps<PanelParameters>) => ReactNode {
  function DesktopOnlyPanel(properties: IDockviewPanelProps<PanelParameters>): ReactNode {
    const isPhone = useContext(WorkbenchPhoneProjectionContext);
    return isPhone ? null : <Panel {...properties} />;
  }
  return DesktopOnlyPanel;
}

const components = {
  browser: desktopOnlyPanel(BrowserWorkbenchPanel),
  editor: EditorPanel,
  newTab: desktopOnlyPanel(WorkbenchPlaceholderPanel),
  parameters: desktopOnlyPanel(ParametersWorkbenchPanel),
  model: desktopOnlyPanel(ModelWorkbenchPanel),
  motion: desktopOnlyPanel(MotionWorkbenchPanel),
  revisions: desktopOnlyPanel(RevisionsWorkbenchPanel),
  agents: desktopOnlyPanel(AgentsWorkbenchPanel),
  jobs: desktopOnlyPanel(JobsWorkbenchPanel),
  print: desktopOnlyPanel(PrintWorkbenchPanel),
  // Layouts persisted before the Print pane still name the retired Machines component.
  machines: desktopOnlyPanel(PrintWorkbenchPanel),
  export: desktopOnlyPanel(ExportWorkbenchPanel),
  share: desktopOnlyPanel(ShareWorkbenchPanel),
  details: desktopOnlyPanel(DetailsWorkbenchPanel),
  kernel: desktopOnlyPanel(TelemetryWorkbenchPanel),
  console: desktopOnlyPanel(ConsoleWorkbenchPanel),
  terminal: desktopOnlyPanel(TerminalWorkbenchPanel),
  [agentSignInComponent]: desktopOnlyPanel(AgentSignInWorkbenchPanel),
};

export const workbenchPanels = {
  browser: getWorkbenchSurface('browser').panel!,
  parameters: getWorkbenchSurface('parameters').panel!,
  model: getWorkbenchSurface('model').panel!,
  motion: getWorkbenchSurface('motion').panel!,
  revisions: getWorkbenchSurface('revisions').panel!,
  agents: getWorkbenchSurface('agents').panel!,
  jobs: getWorkbenchSurface('jobs').panel!,
  print: getWorkbenchSurface('print').panel!,
  export: getWorkbenchSurface('export').panel!,
  share: getWorkbenchSurface('share').panel!,
  details: getWorkbenchSurface('details').panel!,
  kernel: getWorkbenchSurface('kernel').panel!,
  console: getWorkbenchSurface('console').panel!,
  terminal: getWorkbenchSurface('terminal').panel!,
} as const satisfies Record<WorkbenchUtilityPanelId, { id: string; component: string; title: string }>;

/**
 * Tab glyph for workbench panes: the surface icon for utilities, the printer for printer files (as the
 * viewer tab shows), and nothing for other files so the extension icon stays.
 *
 * @param properties - The tab's panel id and parameters.
 * @returns The icon, or `undefined` for the default.
 */
export const getWorkbenchTabIcon: DockviewTabIconRenderer = (properties) => {
  const mode = getPlaceholderParameters(properties)?.mode;
  const surface = workbenchSurfaces.find((candidate) =>
    properties.api.component === 'browser' ? candidate.id === 'browser' : candidate.panel?.id === properties.api.id,
  );
  const filePath = getFileParameters(properties)?.filePath;
  const Icon =
    properties.api.component === agentSignInComponent
      ? KeyRound
      : mode === 'open-file'
        ? FolderOpen
        : mode === 'launcher'
          ? Plus
          : filePath !== undefined && isPrinterFileName(filePath)
            ? Printer
            : surface?.icon;
  if (surface?.id === 'export' && Icon !== undefined) {
    return <ExportTabIcon icon={Icon} />;
  }
  return Icon ? <Icon aria-hidden className='size-3 shrink-0' /> : undefined;
};

/**
 * The Export tab's glyph, which is also where the product tour's Export tip is placed: the tab itself is drawn by
 * Dockview and takes no ref.
 *
 * @param properties - The glyph.
 * @returns The glyph, registered as the tour's Export anchor.
 */
function ExportTabIcon({
  icon: Icon,
}: {
  readonly icon: React.ComponentType<{ className?: string }>;
}): React.JSX.Element {
  const exportAnchor = useTourAnchor('export');
  return (
    <span ref={exportAnchor} className='inline-flex shrink-0'>
      <Icon aria-hidden className='size-3 shrink-0' />
    </span>
  );
}

export const WorkbenchDockviewTab = withTabContextMenu(WorkbenchTabContextMenu, {
  getIcon: getWorkbenchTabIcon,
});

const tabComponents = { editor: WorkbenchDockviewTab };

/* The launcher a fresh desktop group shows; a phone's empty Editor draws its own empty state instead. */
function WorkbenchPhoneAwareWatermark(properties: IWatermarkPanelProps): ReactNode {
  const isPhone = useContext(WorkbenchPhoneProjectionContext);
  return isPhone ? null : <WorkbenchEmptyGroupWatermark {...properties} />;
}

const legacyWorkbenchFilesPanelId = 'workbench:files';
const legacyWorkbenchMachinesPanelId = 'workbench:machines';

export function openWorkbenchUtility(
  api: DockviewApi,
  panelId: WorkbenchUtilityPanelId,
  group?: DockviewGroupPanel,
): void {
  if (!isSurfaceShipped(panelId) || (panelId === 'print' && !isFeatureEnabled('machines'))) {
    return;
  }
  const definition = workbenchPanels[panelId];
  const existing = panelId === 'browser' ? undefined : api.panels.find((panel) => panel.id === definition.id);
  if (existing) {
    existing.api.setActive();
    return;
  }

  const referenceGroup = group ?? api.activeGroup ?? api.groups[0];
  api.addPanel({
    ...definition,
    ...(panelId === 'browser' ? { id: `browser:${generateEditorPaneId()}` } : {}),
    ...(referenceGroup ? { position: { direction: 'within', referenceGroup } } : {}),
  });
}

export function seedFreshWorkbench({
  api,
  profile = 'editor',
  isPhone = false,
}: {
  readonly api: DockviewApi;
  readonly profile?: WorkbenchProfile;
  /** A phone's Editor seeds nothing: it opens the project's main file instead of a launcher or a utility pane. */
  readonly isPhone?: boolean;
}): void {
  if (api.panels.length > 0 || isPhone) {
    return;
  }
  // A fresh dock's seed is the app's, not the person's: Dockview does not announce it ("New tab opened").
  changeQuietly(api, () => {
    if (profile === 'shared') {
      api.addPanel(workbenchPanels.parameters);
      return;
    }
    createWorkbenchNewTab({ api, group: api.activeGroup ?? api.groups[0] });
  });
}

/** The dock's file panels, in its order. */
export const workbenchFilePanels = (api: { readonly panels: readonly IDockviewPanel[] }): IDockviewPanel[] =>
  api.panels.filter((panel) => getFileParameters(panel) !== undefined);

/**
 * Project the dock for a phone's Editor (Mobile UI Policy, Rule 6a): one file at a time, full width.
 *
 * The file shown is the active panel when it is a file, else the editor's active file (the most recently used one),
 * else a file its group already shows, else the first file. With more than one group, the file's group is maximized, so
 * the other groups hide without leaving the layout. A maximized group never reaches the saved layout: Dockview's
 * serialization lays the grid out unmaximized, and the workbench record keeps no active group. The only change a
 * projection can make to the record is activating a file its group did not show, which a person's switch would make too.
 *
 * @param api - The dock.
 * @param preferred - The editor's active file's panel, when the dock holds it.
 * @returns The file panel shown, or `undefined` when the dock holds no file.
 */
export function projectWorkbenchForPhone(
  api: DockviewApi,
  preferred: IDockviewPanel | undefined,
): IDockviewPanel | undefined {
  const files = workbenchFilePanels(api);
  const active = api.activePanel;
  const isShownInGroup = (panel: IDockviewPanel): boolean => panel.group.activePanel?.id === panel.id;
  const target =
    files.find((panel) => panel.id === active?.id) ??
    files.find((panel) => panel.id === preferred?.id) ??
    files.find((panel) => isShownInGroup(panel)) ??
    files[0];
  if (target === undefined) {
    return undefined;
  }
  if (active?.id !== target.id) {
    target.api.setActive();
  }
  if (api.groups.length > 1 && !target.group.api.isMaximized()) {
    api.maximizeGroup(target);
  }
  return target;
}

/** Leave the phone projection: the layout shows every group again. */
export function exitPhoneProjection(api: DockviewApi): void {
  if (api.hasMaximizedGroup()) {
    api.exitMaximizedGroup();
  }
}

export function restoreWorkbenchLayout({
  api,
  layout,
  isTauDebugEnabled,
}: {
  readonly api: DockviewApi;
  readonly layout: SerializedDockview | undefined;
  readonly isTauDebugEnabled: boolean;
}): void {
  try {
    if (layout) {
      api.fromJSON(layout);
    }
    const legacyFilesPanel = api.panels.find((panel) => panel.id === legacyWorkbenchFilesPanelId);
    if (legacyFilesPanel) {
      api.removePanel(legacyFilesPanel);
    }
    const legacyMachinesPanel = api.panels.find((panel) => panel.id === legacyWorkbenchMachinesPanelId);
    if (legacyMachinesPanel) {
      api.addPanel({
        ...workbenchPanels.print,
        position: { direction: 'within', referenceGroup: legacyMachinesPanel.group },
      });
      api.removePanel(legacyMachinesPanel);
    }
    if (!isTauDebugEnabled) {
      for (const panelId of [workbenchPanels.kernel.id, workbenchPanels.console.id]) {
        const debugPanel = api.panels.find((panel) => panel.id === panelId);
        if (debugPanel) {
          api.removePanel(debugPanel);
        }
      }
    }
    const terminalPanel = isSurfaceShipped('terminal')
      ? undefined
      : api.panels.find((panel) => panel.id === workbenchPanels.terminal.id);
    if (terminalPanel) {
      api.removePanel(terminalPanel);
    }

    const launchers = api.panels.filter((panel) => getPlaceholderParameters(panel)?.mode === 'launcher');
    const substantivePanels = api.panels.filter((panel) => getPlaceholderParameters(panel)?.mode !== 'launcher');
    for (const launcher of substantivePanels.length > 0 ? launchers : launchers.slice(1)) {
      api.removePanel(launcher);
    }
  } catch {
    api.clear();
  }
}

export function handleWorkbenchPanelRemoved({
  panel,
  remainingPanelCount,
  isRestoringLayout,
  closeFile,
  closeWorkbench,
}: {
  readonly panel: { readonly params: unknown };
  readonly remainingPanelCount: number;
  readonly isRestoringLayout: boolean;
  readonly closeFile: (path: string) => void;
  readonly closeWorkbench: () => void;
}): void {
  const parameters = getFileParameters(panel);
  if (parameters) {
    closeFile(parameters.filePath);
  }
  if (!isRestoringLayout && remainingPanelCount === 0) {
    closeWorkbench();
  }
}

export function reconcileWorkbenchFiles({
  api,
  openFiles,
  pendingUserFilePath,
  pendingFilePlacements,
}: {
  readonly api: DockviewApi;
  readonly openFiles: OpenFile[];
  readonly activePaneId: EditorPaneId | undefined;
  readonly isMobile: boolean;
  readonly pendingUserFilePath: string | undefined;
  readonly pendingFilePlacements: Map<string, PendingFilePlacement>;
}): string | undefined {
  /* Keyed as Dockview keys its panels: a file tab's panel id is its pane id. */
  const desired = new Map<string, OpenFile>(openFiles.map((file) => [file.paneId, file]));
  const present = new Map(
    api.panels.filter((panel) => getFileParameters(panel) !== undefined).map((panel) => [panel.id, panel]),
  );

  for (const [panelId, panel] of present) {
    if (!desired.has(panelId)) {
      api.removePanel(panel);
    }
  }

  for (const [paneId, file] of desired) {
    const existing = present.get(paneId);
    if (!existing) {
      const fileName = file.path.split('/').pop() ?? file.path;
      const pendingPlacement = pendingFilePlacements.get(file.path);
      const droppedDirection = pendingPlacement?.position ? positionToDirection(pendingPlacement.position) : undefined;
      const position: AddPanelPositionOptions | undefined =
        pendingPlacement?.placeholderId && pendingPlacement.group
          ? {
              direction: 'within',
              referenceGroup: pendingPlacement.group,
              ...(pendingPlacement.index === undefined ? {} : { index: pendingPlacement.index }),
            }
          : pendingPlacement?.group && droppedDirection
            ? { direction: droppedDirection, referenceGroup: pendingPlacement.group }
            : droppedDirection && droppedDirection !== 'within'
              ? { direction: droppedDirection }
              : api.activeGroup
                ? { direction: 'within', referenceGroup: api.activeGroup }
                : undefined;
      api.addPanel({
        id: paneId,
        component: 'editor',
        tabComponent: 'editor',
        title: fileName,
        params: { ...pendingPlacement?.paneState, filePath: file.path, paneId, readOnly: file.readOnly },
        inactive: true,
        ...(position ? { position } : {}),
      });
      if (pendingPlacement?.placeholderId) {
        api.panels.find((panel) => panel.id === pendingPlacement.placeholderId)?.api.close();
      }
      pendingFilePlacements.delete(file.path);
      continue;
    }

    const pendingPlacement = pendingFilePlacements.get(file.path);
    if (pendingPlacement?.placeholderId) {
      api.panels.find((panel) => panel.id === pendingPlacement.placeholderId)?.api.close();
    }
    pendingFilePlacements.delete(file.path);
    const currentParameters = existing.params as EditorPanelParameters;
    if (currentParameters.filePath !== file.path || currentParameters.readOnly !== file.readOnly) {
      existing.api.updateParameters({ filePath: file.path, paneId, readOnly: file.readOnly });
      const fileName = file.path.split('/').pop() ?? file.path;
      existing.api.setTitle(fileName);
    }
  }

  const target = api.panels.find((panel) => {
    const parameters = getFileParameters(panel);
    return pendingUserFilePath ? parameters?.filePath === pendingUserFilePath : false;
  });
  if (target) {
    target.api.setActive();
    return undefined;
  }
  return pendingUserFilePath;
}

export function handleWorkbenchDrop({
  event,
  pendingFilePlacements,
  openFile,
}: {
  readonly event: DockviewDidDropEvent;
  readonly pendingFilePlacements: Map<string, PendingFilePlacement>;
  readonly openFile: (path: string) => void;
}): void {
  const dataTransfer = getDragDataTransfer(event.nativeEvent);
  const viewerData = dataTransfer?.getData(tauViewerPanelDragMime);
  if (viewerData) {
    try {
      const { entryPath } = JSON.parse(viewerData) as { entryPath?: string };
      if (entryPath) {
        pendingFilePlacements.set(entryPath, { position: event.position, group: event.group });
        openFile(entryPath);
      }
    } catch {
      // Ignore corrupt cross-dockview data.
    }
    return;
  }

  const fileData = dataTransfer?.getData(tauFileDragMime);
  if (!fileData) {
    return;
  }

  let paths: string[];
  try {
    paths = JSON.parse(fileData) as string[];
  } catch {
    return;
  }

  for (const [index, filePath] of paths.entries()) {
    if (index === 0) {
      pendingFilePlacements.set(filePath, { position: event.position, group: event.group });
    }
    openFile(filePath);
  }
}

/** The workbench's Dockview operations for one view, which its adapter calls (A8c). */
const dockOperationsFor = (profile: WorkbenchProfile): WorkbenchDockOperations => ({
  reconcile: reconcileWorkbenchFiles,
  filePathOf: (panel) => getFileParameters(panel)?.filePath,
  panelRemoved: handleWorkbenchPanelRemoved,
  openPanel: (api, panelId) => {
    if (panelId === 'files') {
      openWorkbenchFiles({ api });
    } else {
      openWorkbenchUtility(api, panelId);
    }
  },
  isPanelOffered: (panelId) =>
    isWorkbenchSurfaceAllowed(panelId, profile) &&
    ((panelId !== 'kernel' && panelId !== 'console') || isFeatureEnabled('tauDebug')),
  drop: handleWorkbenchDrop,
  shownNode: (api) => fromDockview('workbench', api.toJSON()),
  showNode: (api, node, { files }) => {
    // WP7: the record replaces the dock, so every window-local placeholder a record never carries (each launcher, and
    // each Files a person opened) stays in its group with what it shows now. Files stays its group's active tab when it
    // was; a plain launcher does not take activation from the record's tabs.
    const placeholders = api.panels.flatMap((panel) => {
      const params = getPlaceholderParameters(panel);
      return params?.mode !== 'launcher' && params?.mode !== 'open-file'
        ? []
        : [
            {
              id: panel.id,
              group: panel.group.id,
              title: panel.title ?? 'New tab',
              params,
              active: params.mode === 'open-file' && panel.group.activePanel?.id === panel.id,
            },
          ];
    });
    api.fromJSON(
      toDockview('workbench', withoutUnshippedPanes(node), {
        dimensions: { width: Math.max(1, api.width), height: Math.max(1, api.height) },
        files,
        placeholders,
      }),
      { reuseExistingPanels: true },
    );
  },
});

const workbenchDockOperations: Readonly<Record<WorkbenchProfile, WorkbenchDockOperations>> = {
  editor: dockOperationsFor('editor'),
  shared: dockOperationsFor('shared'),
};

/** The desktop Browser's tabs follow the workbench while it is not showing a record. */
/** External-agent sign-ins open as tabs beside the Terminal, where this desktop can run one. */
const connectWorkbenchAgentSignIns =
  (setWorkbenchOpen: (open: boolean) => void): NonNullable<WorkbenchAdapterPorts['connectAgentSignIns']> =>
  (api, isRestoring) =>
    desktopAgentSignInBridge() === undefined
      ? () => undefined
      : connectAgentSignInWorkbench({
          api,
          isRestoring,
          terminalPanelId: workbenchPanels.terminal.id,
          reveal() {
            setWorkbenchOpen(true);
          },
        });

const connectWorkbenchBrowser: NonNullable<WorkbenchAdapterPorts['connectBrowser']> = (api, isRestoring) => {
  const bridge = getBrowserBridge();
  if (!bridge) {
    return () => undefined;
  }
  return connectBrowserWorkbench({
    api,
    bridge,
    isRestoring,
    onError: (message) => {
      toast.error(message);
    },
  });
};

function FileWorkbenchPane({
  paneId,
  filePath,
  title,
  parameters,
  panelApi,
  shouldRenderFiles,
  viewerActions,
  presentation,
  shouldHandleReveal,
  onOpenFile,
  waitSlot,
  children,
}: {
  readonly paneId: EditorPaneId;
  readonly filePath?: string;
  readonly title: string;
  readonly parameters: FilePaneState;
  readonly panelApi: IDockviewPanelProps['api'];
  readonly shouldRenderFiles: boolean;
  readonly viewerActions?: ReactNode;
  readonly presentation?: FileViewerPresentation;
  readonly shouldHandleReveal: () => boolean;
  readonly onOpenFile: (path: string, readOnly?: boolean) => void;
  /**
   * The pane's wait indicator, in the header's actions group as its first child (loading states UX blueprint P-i): the
   * group is right-aligned, so the slot grows to its left and never moves the actions beside it.
   */
  readonly waitSlot?: ReactNode;
  readonly children: ReactNode;
}): React.JSX.Element {
  const profile = useContext(WorkbenchProfileContext);
  const { editorRef } = useProject();
  const regionId = useId();
  const savedWidth = useSelector(editorRef, (state) => (filePath ? state.context.fileSidebars[filePath] : undefined));
  const paneState = normalizeFilePaneState({
    parameters: { ...parameters, filesWidth: savedWidth ?? parameters.filesWidth },
    requestsFiles: shouldRenderFiles,
    presentation,
  });
  const [fileActionsContainer, setFileActionsContainer] = useState<HTMLDivElement>();
  const [symbolPath, setSymbolPath] = useState<readonly EditorSymbolCrumb[]>([]);
  const alternateView = presentation?.views.find((view) => view.id !== paneState.viewId);
  /* A phone Editor's drawer bar hosts the pane (Rule 6a): its title pill names the file and its folder, and Files is
   * its own drawer, so the pane draws neither breadcrumbs nor the Files sidecar. `filesOpen` stays as desktop left it. */
  const isHosted = useIsPaneHeaderHosted();
  const isShown = useWorkbenchPanelShown(panelApi);
  const filesAction = paneState.filesOpen ? `Hide files for ${title}` : `Show files for ${title}`;
  const alternateViewId = alternateView?.id;
  const alternateViewLabel = alternateView ? `View ${alternateView.label.toLocaleLowerCase()}` : undefined;
  /* Offered while the hosted pane is shown and mounted; withdrawn as it hides, unmounts or loses its other view. */
  /* React detaches a ref that returned no cleanup by calling it with nothing, hence the optional element. */
  const offerAlternateView = (element: HTMLDivElement | undefined): (() => void) | undefined =>
    alternateViewId === undefined || alternateViewLabel === undefined || element?.isConnected !== true
      ? undefined
      : offerFilePaneAlternateView(panelApi.id, {
          label: alternateViewLabel,
          select: () => {
            panelApi.updateParameters({ viewId: alternateViewId });
          },
        });

  const actions = (
    <div className='ml-2 flex shrink-0 items-center gap-1' role='group' aria-label={`File actions for ${title}`}>
      {waitSlot}
      {viewerActions}
      {alternateView ? (
        <PaneButton
          size='label'
          onClick={() => {
            panelApi.updateParameters({ viewId: alternateView.id });
          }}
        >
          View {alternateView.label.toLocaleLowerCase()}
        </PaneButton>
      ) : null}
      {paneState.filesOpen ? (
        <div
          ref={(element) => {
            setFileActionsContainer(element ?? undefined);
          }}
          className='flex items-center'
        />
      ) : null}
      {shouldRenderFiles ? (
        <PaneButton
          tooltip={filesAction}
          aria-label={filesAction}
          aria-pressed={paneState.filesOpen}
          aria-controls={regionId}
          onClick={() => {
            panelApi.updateParameters({ filesOpen: !paneState.filesOpen });
          }}
        >
          <FolderOpen aria-hidden className='size-3.5' />
        </PaneButton>
      ) : null}
    </div>
  );

  if (isHosted) {
    /* The other view is a ⋯ item, never a text button in the bar, which would push the title pill off a 320px bar. */
    const hostedActions = [waitSlot, viewerActions].some(Boolean) ? (
      <div className='flex shrink-0 items-center gap-1' role='group' aria-label={`File actions for ${title}`}>
        {waitSlot}
        {viewerActions}
      </div>
    ) : undefined;
    return (
      <div
        ref={isShown ? (element) => offerAlternateView(element ?? undefined) : undefined}
        className='flex size-full min-h-0 flex-col bg-background'
        data-file-pane-id={paneId}
      >
        {isShown && hostedActions ? <PaneHeaderFill name='end'>{hostedActions}</PaneHeaderFill> : null}
        <div className='relative min-h-0 min-w-0 flex-1'>
          <EditorSymbolPathProvider onSymbolPath={setSymbolPath}>{children}</EditorSymbolPathProvider>
        </div>
      </div>
    );
  }

  return (
    <div className='flex size-full min-h-0 flex-col bg-background' data-file-pane-id={paneId}>
      {filePath ? (
        <ChatEditorBreadcrumbs filePath={filePath} symbolPath={symbolPath}>
          {actions}
        </ChatEditorBreadcrumbs>
      ) : (
        <div className='flex min-h-9 flex-row items-center justify-between border-b border-border bg-background px-1 py-1 text-muted-foreground'>
          <span className='truncate px-1 text-sm font-medium'>{title}</span>
          {actions}
        </div>
      )}
      <div className='flex min-h-0 flex-1'>
        <div className='relative min-h-0 min-w-0 flex-1'>
          <EditorSymbolPathProvider onSymbolPath={setSymbolPath}>{children}</EditorSymbolPathProvider>
        </div>
        {paneState.filesOpen ? (
          <FilePaneFilesSidecar
            regionId={regionId}
            title={title}
            actionsContainer={fileActionsContainer}
            width={paneState.filesWidth}
            onWidthCommit={(width) => {
              panelApi.updateParameters({ filesWidth: width });
              if (filePath && profile !== 'shared') {
                editorRef.send({ type: 'setFileSidebarWidth', path: filePath, width });
              }
            }}
            onOpenChange={(open) => {
              panelApi.updateParameters({ filesOpen: open });
            }}
            onOpenFile={onOpenFile}
            shouldHandleReveal={shouldHandleReveal}
            isReadOnly={profile === 'shared'}
          />
        ) : null}
      </div>
    </div>
  );
}

/**
 * FileEditor - renders the source viewer for a single file.
 *
 * Each Dockview panel gets its own instance. The component keys
 * everything off the stable `paneId` (Dockview panel id) rather than the
 * file path so a rename does not unmount the editor — it just shifts
 * the live `filePath` lookup to the new path in `openFiles`.
 */
/**
 * Whether this pane may not be edited.
 *
 * The dispatch that opened the pane is a hint; the composed view's own answer is
 * the rule, so a file reached through the breadcrumb selector or a restored
 * layout is as read-only as one opened from a chat link. The user's access is
 * `source`, never `agentAccess` (ruling P10).
 */
function isPaneReadOnly(fromDispatch: boolean | undefined, provenance: FileProvenance | undefined): boolean {
  return (fromDispatch ?? false) || (provenance !== undefined && provenance.source !== 'project');
}

/** The path the editor holds for a pane now: a rename moves it in place, so an edit is checked against it. */
const selectPanePath = (editorRef: WorkbenchAdapterPorts['editor'], paneId: EditorPaneId): string | undefined =>
  editorRef.getSnapshot().context.openFiles.find((file) => file.paneId === paneId)?.path;

export const FileEditor = memo(function ({
  paneId,
  filePath: filePathFromParams,
  readOnly: readOnlyFromParams,
  parameters,
  panelApi,
  containerApi,
}: {
  readonly paneId: EditorPaneId;
  readonly filePath: string;
  readonly readOnly?: boolean;
  readonly parameters?: EditorPanelParameters;
  readonly panelApi: IDockviewPanelProps['api'];
  readonly containerApi?: DockviewApi;
}): ReactNode {
  const { editorRef, geometryUnits, mainEntryPath } = useProject();
  const cadActor = geometryUnits.get(mainEntryPath);
  const fileManager = useFileManager();
  const { contentService } = fileManager;
  const documentSession = useEditorDocumentSession();
  const isPanelShown = useWorkbenchPanelShown(panelApi);
  const handledSaveCompletion = useRef<Promise<void> | undefined>(undefined);
  // Resolve the live path via the stable paneId. The path param the
  // panel was created with is a starting hint only — once the panel is
  // mounted, the rename participant updates `openFiles[i].path` in
  // place and this selector picks the fresh path.
  const liveEntry = useSelector(
    editorRef,
    (state) => state.context.openFiles.find((file) => file.paneId === paneId),
    (previous, next) => previous?.path === next?.path && previous?.readOnly === next?.readOnly,
  );
  const filePath = liveEntry?.path ?? filePathFromParams;
  const readOnly =
    isVirtualDeclarationPath(filePath) ||
    isPaneReadOnly(readOnlyFromParams ?? liveEntry?.readOnly, useFileTreeEntry(filePath)?.provenance);
  const paneParameters = parameters ?? { filePath: filePathFromParams, readOnly: readOnlyFromParams };

  // Kernel diagnostics
  useKernelDiagnostics({ cadActor, session: documentSession });

  // Read file content from content service (auto-loads on cache miss).
  // The discriminated outcome is the single source of truth for the render
  // gate — there is no local "force open" state because the override is
  // expressed by re-resolving with `forceText` / `sizeLimit` options.
  const virtualDeclaration = useVirtualDeclarationContent(documentSession, filePath);
  /* A first view (STO-25): the entry closure's pane opens once the closure lands. Any other file may still hold the
     previous revision's bytes, or be absent, until the open's apply lands it (D9: an unlanded path is what is on disk),
     so its pane waits on its own file, and "File not found" for every authored file (I7). Nothing is read while the
     pane waits, and once its gate opens it shows only a read begun after that: the change that replaced what an
     earlier reader cached reaches the page late (I7). */
  const absence = useProjectAvailability('absence');
  const gate = useFilePaneAvailability(filePath, kernelClosure(mainEntryPath).includes(filePath));
  const fresh = useFreshContent(
    virtualDeclaration === undefined ? filePath : undefined,
    gate === 'ready',
    useCloudOpenPending(),
  );
  const availability = gate === 'ready' && fresh.state !== 'open' ? 'waiting' : gate;
  const fileContent = useFileContent(
    virtualDeclaration === undefined && availability === 'ready' ? filePath : undefined,
    { retainValue: !fresh.readAfresh },
  );
  /* The open itself showed only the fresh read (I7); once the pane's own observation is ready, last good bytes
   * outlive a later transient failure as for any other pane. */
  const { readAfresh, settled: freshSettled, state: freshState } = fresh;
  const observedReady = fileContent.observation.status === 'ready';
  useEffect(() => {
    if (readAfresh && freshState === 'open' && observedReady) {
      freshSettled();
    }
  }, [freshSettled, freshState, observedReady, readAfresh]);
  // A declaration held in memory has nothing to observe on disk, so it is always current.
  const result = useMemo(
    (): FileContentSelection =>
      virtualDeclaration === undefined
        ? fileContent
        : {
            ...virtualDeclaration,
            observation: { status: 'ready', value: virtualDeclaration },
            retry: fileContent.retry,
          },
    [fileContent, virtualDeclaration],
  );
  /* A file whose large object has not arrived holds its pointer: shown loading, never as text, so nothing edits or saves it.
     Being open, its object is fetched and written first (D10). */
  const isAwaitingLargeObject = useOpenedLargeObjectPending(filePath);

  const handleFileSelectorSelect = useCallback(
    (path: string) => {
      editorRef.send({ type: 'openFile', path, source: 'user' });
    },
    [editorRef],
  );

  const handleForceOpenBinary = useCallback(() => {
    if (!contentService) {
      return;
    }
    void contentService.resolve(filePath, {
      forceText: true,
      sizeLimit: Number.MAX_SAFE_INTEGER,
    });
  }, [contentService, filePath]);

  const handleOpenAnywayLarge = useCallback(() => {
    if (!contentService) {
      return;
    }
    void contentService.resolve(filePath, { sizeLimit: Number.MAX_SAFE_INTEGER });
  }, [contentService, filePath]);

  const textContent = result.kind === 'text' ? result.content : undefined;
  const binarySize = result.kind === 'binary' ? result.size : undefined;
  const handleReadAll = useCallback(async (): Promise<Uint8Array<ArrayBuffer>> => {
    if (textContent !== undefined) {
      return new Uint8Array(textContent);
    }
    if (binarySize !== undefined && contentService) {
      return contentService.readRawBytes(filePath, { sizeLimit: binarySize });
    }
    throw new Error(`File '${filePath}' is not available to a viewer`);
  }, [contentService, filePath, textContent, binarySize]);

  /* Typing is written once the debounce window closes (D17), or at once at a flush point. */
  const reportSave = useCallback(
    (path: string): void => {
      if (!documentSession) {
        return;
      }
      const completion = documentSession.scheduleSave(path);
      if (handledSaveCompletion.current === completion) {
        return;
      }
      handledSaveCompletion.current = completion;
      void reportEditorSaveFailure(completion, path);
    },
    [documentSession],
  );

  /* The pane's own flush points (D17): its editor losing focus, the pane hidden
   * by a tab switch, and the pane closing. */
  const flushPaneSave = useCallback((): void => {
    documentSession?.flushSaves(selectPanePath(editorRef, paneId) ?? filePath);
  }, [documentSession, editorRef, filePath, paneId]);
  /* A flush is idempotent, so one also running when the pane is shown again, or its path changes, is harmless. */
  useEffect(() => {
    if (!isPanelShown) {
      flushPaneSave();
    }
    return () => {
      flushPaneSave();
    };
  }, [isPanelShown, flushPaneSave]);

  const handleEditorApply = useCallback(
    (document: EditorDocument, transaction: DocumentTransaction): DocumentChange | undefined => {
      if (readOnly || isAwaitingLargeObject || !documentSession) {
        return undefined;
      }
      const livePath = selectPanePath(editorRef, paneId);
      if (livePath !== document.path) {
        return undefined;
      }
      const accepted = documentSession.apply(livePath, transaction);
      if (accepted) {
        reportSave(livePath);
      }
      return accepted;
    },
    [readOnly, isAwaitingLargeObject, documentSession, editorRef, paneId, reportSave],
  );

  const handleEditorHistory = useCallback(
    (document: EditorDocument, kind: 'undo' | 'redo'): DocumentChange | undefined => {
      if (readOnly || !documentSession) {
        return undefined;
      }
      const livePath = selectPanePath(editorRef, paneId);
      if (livePath !== document.path || documentSession.get(livePath) !== document) {
        return undefined;
      }
      const changed = document[kind](paneId);
      if (changed) {
        reportSave(livePath);
      }
      return changed;
    },
    [readOnly, documentSession, editorRef, paneId, reportSave],
  );

  let body: ReactNode;
  let resolvedViewer: ResolvedFileViewer | undefined;
  let viewerRequest: Omit<FileViewerRenderRequest, 'renderPane'> | undefined;
  /* One wait per pane, owned here and not by the placeholder, which is replaced when the text arrives: it runs until
     the file's text is on screen (the placeholder shows it as soon as it is read). A sync or a large object shows its
     own notice instead. */
  const isWaitingForText = availability === 'ready' && !isAwaitingLargeObject && result.kind === 'loading';
  const textWait = useWaitStart(isWaitingForText);
  const waitSlotRef = useRef<HTMLDivElement>(null);
  switch (result.kind) {
    case 'loading': {
      const loadingLabel = `Loading ${filePath.split('/').pop() ?? filePath}`;
      const language = getEditorLanguage(filePath);
      const isSourcePane =
        language !== undefined &&
        language !== 'stl' &&
        !/\.(?:usdc|usdz)$/iu.test(filePath) &&
        (!filePath.toLowerCase().endsWith('.md') || paneParameters.viewId === 'source');
      body =
        isPanelShown && isSourcePane ? (
          <CodeEditor viewId={paneId} languageId={language} loadingLabel={loadingLabel} />
        ) : (
          <EditorPanePlaceholder label={loadingLabel} />
        );
      break;
    }
    case 'too-large': {
      body = <ChatEditorTooLargeWarning size={result.size} limit={result.limit} onOpenAnyway={handleOpenAnywayLarge} />;
      break;
    }
    case 'error': {
      body = <ChatEditorErrorPlaceholder cause={result.cause} />;
      break;
    }
    case 'orphaned': {
      if (absence !== 'ready') {
        body = <ProjectWaitSkeleton state={absence} shape='code' label={filePath.split('/').pop() ?? filePath} />;
        break;
      }
      body = (
        <div className='flex h-full flex-col items-center justify-center gap-4 text-muted-foreground'>
          <FileX className='size-12 stroke-1' />
          <div className='flex flex-col items-center gap-1'>
            <p className='text-sm font-medium'>File not found</p>
            <p className='max-w-60 truncate text-xs'>{filePath}</p>
          </div>
          <FileSelector
            selectedFile={undefined}
            placeholder='Select file to edit…'
            className='h-8 w-50'
            title='Open File'
            description='Choose a file to open in the editor'
            searchPlaceholder='Search files…'
            emptyMessage='No files found.'
            onSelect={handleFileSelectorSelect}
          />
        </div>
      );
      break;
    }
    case 'binary':
    case 'text': {
      const name = filePath.split('/').pop() ?? filePath;
      const language = getEditorLanguage(filePath) ?? 'plaintext';
      resolvedViewer = fileViewerRouter.resolve({
        paneId,
        path: filePath,
        name,
        content:
          result.kind === 'text'
            ? { kind: 'text', bytes: result.content }
            : {
                kind: 'binary',
                size: result.size,
                head: result.head,
                revision: result.revision,
              },
        options: { readOnly },
      });
      const paneState = normalizeFilePaneState({
        parameters: paneParameters,
        requestsFiles: resolvedViewer.requestsFiles,
        presentation: resolvedViewer.presentation,
      });
      viewerRequest = {
        paneId,
        path: filePath,
        name,
        readOnly,
        viewId: paneState.viewId,
        resource: { outcome: result, readAll: handleReadAll },
        textEditor:
          result.kind === 'text' ? { language, onApply: handleEditorApply, onHistory: handleEditorHistory } : undefined,
        binaryFallback: result.kind === 'binary' ? { onForceOpen: handleForceOpenBinary } : undefined,
      };
      break;
    }
  }

  /* While no viewer answers (the file is re-read after a move, rename or delete, or is gone), the pane keeps the Files
   * request its last viewer made: the effect below writes `filesOpen` only for a viewer that requests Files. */
  const requestsFiles = resolvedViewer?.requestsFiles ?? paneParameters.filesOpen !== undefined;
  const presentation = resolvedViewer?.presentation;
  const normalizedState = normalizeFilePaneState({ parameters: paneParameters, requestsFiles, presentation });
  useEffect(() => {
    const patch: FilePaneState = {};
    if (resolvedViewer && paneParameters.filesOpen === undefined && requestsFiles) {
      patch.filesOpen = normalizedState.filesOpen;
    } else if (resolvedViewer && paneParameters.filesOpen !== undefined && !requestsFiles) {
      patch.filesOpen = undefined;
    }
    if (resolvedViewer && presentation && paneParameters.viewId !== normalizedState.viewId) {
      patch.viewId = normalizedState.viewId;
    } else if (resolvedViewer && !presentation && paneParameters.viewId !== undefined) {
      patch.viewId = undefined;
    }
    if (Object.keys(patch).length > 0) {
      panelApi.updateParameters(patch);
    }
  }, [
    normalizedState.filesOpen,
    normalizedState.viewId,
    paneParameters.filesOpen,
    paneParameters.viewId,
    panelApi,
    presentation,
    requestsFiles,
    resolvedViewer,
  ]);

  const name = filePath.split('/').pop() ?? filePath;
  const renderPane = ({ actions: viewerActions, body: paneBody }: FileViewerPaneContent): ReactNode => (
    <FileWorkbenchPane
      paneId={paneId}
      filePath={filePath}
      title={name}
      parameters={paneParameters}
      panelApi={panelApi}
      shouldRenderFiles={requestsFiles}
      viewerActions={viewerActions}
      presentation={presentation}
      shouldHandleReveal={() => containerApi?.activePanel?.id === paneId || containerApi === undefined}
      onOpenFile={(path, fileReadOnly) => {
        editorRef.send({ type: 'openFile', path, source: 'user', readOnly: fileReadOnly });
      }}
      waitSlot={
        /* Focus lands here after Retry, which replaces the indicator's words and its button (focus never falls to the
           page). Live only for a pane a person opened: one restored with the route open is part of its announcement. */
        <div ref={waitSlotRef} tabIndex={-1} className='flex rounded-md outline-none focus-visible:focus-outline'>
          <WaitIndicator
            active={isWaitingForText}
            label='Opening file'
            slowLabel='Still opening file'
            startedAt={textWait.startedAt}
            live={textWait.isGesture}
            variant='inline'
            onRetry={() => {
              textWait.restart();
              result.retry();
              waitSlotRef.current?.focus();
            }}
          />
        </div>
      }
    >
      <div className='flex h-full min-h-0 flex-1 flex-col' onBlur={flushPaneSave}>
        {result.observation.status === 'closed' || result.observation.status === 'error' ? (
          <div role='status' className='flex shrink-0 items-center justify-between gap-2 border-b px-3 py-1 text-xs'>
            <span>File updates unavailable</span>
            <Button variant='ghost' size='sm' aria-label='Retry file updates' onClick={result.retry}>
              Retry
            </Button>
          </div>
        ) : undefined}
        <div className='min-h-0 flex-1'>{paneBody}</div>
      </div>
    </FileWorkbenchPane>
  );

  if (fresh.state === 'failed') {
    /* The fresh read failed: say so and offer it again, never the content held before (I7). */
    return (
      <div className='flex h-full flex-col bg-background'>
        <div className='min-h-0 flex-1'>
          <ChatEditorErrorPlaceholder cause={fresh.cause} />
        </div>
        <div className='flex justify-center pb-4'>
          <Button variant='outline' size='sm' onClick={fresh.retry}>
            Try again
          </Button>
        </div>
      </div>
    );
  }
  if (availability === 'waiting') {
    return <EditorPanePlaceholder label={`Waiting for ${name}`} />;
  }
  if (availability !== 'ready') {
    return <ProjectWaitSkeleton state={availability} shape='code' label={name} />;
  }

  /* Every branch renders through one component type, so the pane (its header and its wait slot) stays the same node
     when the content arrives and the body moves from the loading branch to its viewer. */
  if (isAwaitingLargeObject) {
    return (
      <FilePaneContent render={(): ReactNode => renderPane({ body: <LargeObjectPendingPlaceholder name={name} /> })} />
    );
  }

  if (result.kind === 'binary' || result.kind === 'text') {
    return isPanelShown ? (
      <FilePaneContent render={(): ReactNode => resolvedViewer!.render({ ...viewerRequest!, renderPane })} />
    ) : (
      <FilePaneContent
        render={(): ReactNode => renderPane({ body: <EditorPanePlaceholder label={`Loading ${name}`} /> })}
      />
    );
  }

  return <FilePaneContent render={(): ReactNode => renderPane({ body })} />;
});

/** One file still downloading: the pane waits for its bytes, which replace the placeholder as they land. */
function LargeObjectPendingPlaceholder({ name }: { readonly name: string }): React.JSX.Element {
  return (
    <div
      role='status'
      aria-busy='true'
      data-slot='large-object-pending'
      className='flex size-full flex-col items-center justify-center gap-2 p-6 text-center text-muted-foreground'
    >
      <Loader className='size-5 motion-reduce:animate-none' />
      <p className='text-sm font-medium text-foreground'>Downloading {name}</p>
      <p className='max-w-60 text-xs'>This file opens when it arrives.</p>
    </div>
  );
}

/**
 * A file pane's content. A component boundary, as the routed viewer had, and one type for every branch of
 * {@link FileEditor}, so React keeps the pane a viewer returns from `renderPane` when the branch changes.
 *
 * @param props - Renders the pane.
 * @returns The pane.
 */
function FilePaneContent({ render }: { readonly render: () => ReactNode }): ReactNode {
  return render();
}

const clampFilesWidth = (width: number): number => Math.min(maximumFilesWidth, Math.max(minimumFilesWidth, width));

function FilePaneFilesSidecar({
  regionId,
  title,
  actionsContainer,
  width: savedWidth,
  onWidthCommit,
  onOpenChange,
  onOpenFile,
  shouldHandleReveal,
  isReadOnly = false,
}: {
  readonly regionId: string;
  readonly title: string;
  readonly actionsContainer: Element | DocumentFragment | undefined;
  readonly width: number;
  readonly onWidthCommit: (width: number) => void;
  readonly onOpenChange: (open: boolean) => void;
  readonly onOpenFile: (path: string, readOnly?: boolean) => void;
  readonly shouldHandleReveal: () => boolean;
  readonly isReadOnly?: boolean;
}): React.JSX.Element {
  const drag = useRef<{ readonly x: number; readonly width: number; currentWidth: number } | undefined>(undefined);
  const [draftWidth, setDraftWidth] = useState<number>();
  const width = draftWidth ?? savedWidth;
  const cancelDrag = useCallback(() => {
    drag.current = undefined;
    setDraftWidth(undefined);
  }, []);
  const requestOpen = useCallback(() => {
    onOpenChange(true);
  }, [onOpenChange]);

  useEffect(() => {
    window.addEventListener('blur', cancelDrag);
    return () => {
      window.removeEventListener('blur', cancelDrag);
    };
  }, [cancelDrag]);

  const commitWidth = (nextWidth: number): void => {
    const clamped = clampFilesWidth(nextWidth);
    onWidthCommit(clamped);
    setDraftWidth(undefined);
  };

  return (
    <div
      id={regionId}
      role='region'
      aria-label={`Files for ${title}`}
      className='relative h-full shrink-0 border-l border-border'
      style={{ width }}
    >
      <div
        role='separator'
        aria-label='Resize Files pane'
        aria-orientation='vertical'
        aria-valuemin={minimumFilesWidth}
        aria-valuemax={maximumFilesWidth}
        aria-valuenow={Math.round(width)}
        tabIndex={0}
        className='absolute top-0 -left-1 z-10 h-full w-2 cursor-col-resize outline-none focus-visible:focus-outline'
        onPointerDown={(event) => {
          if (event.button !== 0) {
            return;
          }
          drag.current = { x: event.clientX, width, currentWidth: width };
          capturePointer(event.currentTarget, event.pointerId);
        }}
        onPointerMove={(event) => {
          if (!drag.current) {
            return;
          }
          const nextWidth = clampFilesWidth(drag.current.width + drag.current.x - event.clientX);
          drag.current.currentWidth = nextWidth;
          setDraftWidth(nextWidth);
        }}
        onPointerUp={(event) => {
          if (!drag.current) {
            return;
          }
          const { currentWidth } = drag.current;
          drag.current = undefined;
          releasePointer(event.currentTarget, event.pointerId);
          onWidthCommit(currentWidth);
          setDraftWidth(undefined);
        }}
        onPointerCancel={cancelDrag}
        onLostPointerCapture={cancelDrag}
        onKeyDown={(event) => {
          if (event.key === 'ArrowLeft') {
            event.preventDefault();
            commitWidth(width + 8);
          } else if (event.key === 'ArrowRight') {
            event.preventDefault();
            commitWidth(width - 8);
          }
        }}
      />
      <FileTreePanelBody
        actionsContainer={actionsContainer}
        isOpen
        borderless
        className='size-full'
        onOpenChange={onOpenChange}
        onOpenFile={onOpenFile}
        shouldHandleReveal={shouldHandleReveal}
        readOnly={isReadOnly}
        onRequestOpen={requestOpen}
      />
    </div>
  );
}

/**
 * Right-side header actions for Workbench Dockview groups.
 *
 * Reserves the workspace-owned Workbench toggle's exact slot in the group
 * occupying the desktop Workbench's top-right corner.
 */

export function WorkbenchRightHeaderActions(properties: IDockviewHeaderActionsProps): React.JSX.Element {
  const isTopRight = useIsTopRightGroup(properties.group, properties.containerApi);
  const isMobile = useIsMobile();
  const profile = useContext(WorkbenchProfileContext);

  return (
    <div className='flex h-full items-center'>
      {profile === 'editor' && isTopRight && !isMobile ? <WorkbenchToggleSlot /> : undefined}
    </div>
  );
}

/* A key per adapter host: a Dockview made under one host is not reused under another. */
const dockHostKeys = new WeakMap<WeakKey, number>();
let nextDockHostKey = 0;
const dockHostKey = (host: WeakKey): number => {
  let key = dockHostKeys.get(host);
  if (key === undefined) {
    nextDockHostKey += 1;
    key = nextDockHostKey;
    dockHostKeys.set(host, key);
  }
  return key;
};

/**
 * WorkbenchDockview
 *
 * DockviewReact wrapper for the mixed Code-CAD workbench. Provides:
 * - Tab support with file names (replaces ChatEditorTabs)
 * - Split-view via drag-to-split
 * - Layout save/restore via EditorState persistence
 * - Two-way sync with the editor machine (open/close/active files)
 * - External file drops from the file tree
 */
export const WorkbenchDockview = memo(function ({
  profile = 'editor',
  onApiChange,
}: {
  readonly profile?: WorkbenchProfile;
  /** Reports the Dockview once ready, and `undefined` on unmount, for the workspace's Workbench toggle. */
  readonly onApiChange?: (api: DockviewApi | undefined) => void;
} = {}): React.JSX.Element {
  const { editorRef, routeKey } = useProject();
  const workspace = useProjectWorkspace();
  const { connectWorkbench, setWorkbenchOpen, layoutController } = workspace;
  /* The adapter's host: the project's layout, or on a page without one (share and preview) the editor (A8c). */
  const dockHost = workspace.layout ?? editorRef;
  const isMobile = useIsMobile();
  const isTauDebugEnabled = useFeature('tauDebug');
  /* The Dockview and the host it was made under. A host replaced under this component (a new project runtime) remounts
   * the Dockview (its key), and the new one is handed over in the commit after its `onReady`: the runtime starts in its
   * provider's passive effect, after this component's commit, and an unstarted host would only queue the hand-over. */
  const [ready, setReady] = useState<Readonly<{ api: DockviewApi; host: typeof dockHost }>>();
  const api = ready?.host === dockHost ? ready.api : undefined;
  const dockKey = dockHostKey(dockHost);
  const dockId = useId();

  useEffect(() => {
    onApiChange?.(api);
    return () => {
      onApiChange?.(undefined);
    };
  }, [api, onApiChange]);

  const workbenchOpen = useSelector(editorRef, (state) => state.context.panelState.desktopLayout.workbenchOpen);

  const ports = useMemo<WorkbenchAdapterPorts>(() => {
    /* A phone never writes the saved arrangement (Rule 14): its Editor shows one file of the desktop's workbench, so
     * every node this dock reports on a phone is the record's own. */
    const arrangement = keepPhoneArrangement<WorkbenchLaneTab>('none', isMobile);
    const keep = <Node extends WorkbenchLaneNode | false | undefined>(node: Node): Node =>
      (node === false || node === undefined ? node : arrangement.report(node)) as Node;
    return {
      editor: editorRef,
      projectId: routeKey,
      profile,
      isMobile,
      controller: {
        registerWorkbench: (apply) =>
          layoutController.registerWorkbench((node, applied) => {
            arrangement.shown(node);
            apply(node, (landed) => {
              applied(keep(landed));
            });
          }),
        personWorkbenchChanged: (node) => {
          layoutController.personWorkbenchChanged(arrangement.report(node));
        },
      },
      connectWorkbench: (opener, activateFile) =>
        connectWorkbench(
          (panelId) => keep(opener(panelId)),
          activateFile === undefined ? undefined : (path) => keep(activateFile(path)),
        ),
      setWorkbenchOpen,
      navigate: requestEditorNavigation,
      dock: workbenchDockOperations[profile],
      connectBrowser: profile === 'shared' ? undefined : connectWorkbenchBrowser,
      connectAgentSignIns: profile === 'shared' ? undefined : connectWorkbenchAgentSignIns(setWorkbenchOpen),
    };
  }, [connectWorkbench, editorRef, isMobile, layoutController, profile, routeKey, setWorkbenchOpen]);

  /* The Dockview reaches its adapter through this ref callback (I1, react-policy 5.5): once Dockview is ready the
   * adapter holds its `DockviewApi` until the ref's cleanup, and owns every listener on it and on the editor. */
  const handOver = useCallback(
    // oxlint-disable-next-line no-restricted-types -- React passes null to a ref callback on detach.
    (element: HTMLDivElement | null) => {
      if (element === null || api === undefined) {
        return undefined;
      }
      dockHost.send({ type: 'dockReady', adapter: 'workbench', dockId, api, ports });
      // The host has spawned the adapter and finished its step: the adapter attaches now, with the layout idle, so
      // the record applies before the reconciler adds the open files (see the adapter's `attach`).
      selectDockAdapter(dockHost, dockId)?.send({ type: 'attach' });
      return () => {
        dockHost.send({ type: 'dockReleased', adapter: 'workbench', dockId });
      };
    },
    [api, dockHost, dockId, ports],
  );

  /* A phone's Editor projects the dock to one file (Rule 6a), on the project page and the shared pages alike. */
  const isPhoneProjection = isMobile;

  const seedWorkbenchFromState = useCallback(
    (dockApi: DockviewApi) => {
      seedFreshWorkbench({ api: dockApi, profile, isPhone: isPhoneProjection });
    },
    [isPhoneProjection, profile],
  );

  /* The editor's active file, for the projection's fallback when the active panel is not a file. */
  const activePaneId = useSelector(editorRef, (state) => state.context.activePaneId);
  const activePaneIdRef = useRef(activePaneId);
  useEffect(() => {
    activePaneIdRef.current = activePaneId;
  }, [activePaneId]);

  useEffect(() => {
    if (!api || !isPhoneProjection) {
      return undefined;
    }
    const project = (): void => {
      const preferred = activePaneIdRef.current;
      projectWorkbenchForPhone(api, preferred === undefined ? undefined : api.getPanel(preferred));
    };
    project();
    /* Dockview's layout change is buffered to the end of the operation that changed the dock (a record apply, a drop,
     * a close, an activation), so the projection never runs inside one. A projection that changes nothing is quiet. */
    const disposable = api.onDidLayoutChange(project);
    return () => {
      disposable.dispose();
      // Leaving the phone (a wider window): the desktop layout shows every group again.
      exitPhoneProjection(api);
    };
  }, [api, isPhoneProjection]);

  // Tag outgoing tab drags with the editor MIME so the viewer can identify them
  useEffect(() => {
    if (!api) {
      return;
    }

    const disposable = api.onWillDragPanel((event) => {
      const filePath = getFileParameters(event.panel)?.filePath;
      const dataTransfer = getDragDataTransfer(event.nativeEvent);
      if (filePath) {
        dataTransfer?.setData(tauEditorPanelDragMime, JSON.stringify({ filePath }));
      }
    });

    return () => {
      disposable.dispose();
    };
  }, [api]);

  // Accept external file drags and cross-dockview panel drags
  useEffect(() => {
    if (!api) {
      return;
    }

    const disposable = api.onUnhandledDragOver((event) => {
      const types = getDragDataTransfer(event.nativeEvent)?.types;

      if (types?.includes(tauFileDragMime)) {
        event.accept();
        return;
      }

      const panelData = typeof event.getData === 'function' ? event.getData() : undefined;
      if (panelData ?? types?.includes(tauViewerPanelDragMime)) {
        event.accept();
      }
    });

    return () => {
      disposable.dispose();
    };
  }, [api]);

  // Handle ready event: restore layout, validate concrete utilities, and seed
  // one guided launcher when no usable layout remains.
  const onReady = useCallback(
    (event: DockviewReadyEvent) => {
      const dockApi = event.api;
      setReady({ api: dockApi, host: dockHost });
      restoreWorkbenchLayout({
        api: dockApi,
        layout: undefined,
        isTauDebugEnabled,
      });
      seedWorkbenchFromState(dockApi);
    },
    [dockHost, isTauDebugEnabled, seedWorkbenchFromState],
  );

  useEffect(() => {
    if (!api || !workbenchOpen || api.panels.length > 0) {
      return;
    }
    seedWorkbenchFromState(api);
  }, [api, seedWorkbenchFromState, workbenchOpen]);

  useEffect(() => {
    if (!api) {
      return;
    }
    if (!isTauDebugEnabled && profile === 'shared') {
      for (const panelId of [workbenchPanels.kernel.id, workbenchPanels.console.id]) {
        const debugPanel = api.panels.find((panel) => panel.id === panelId);
        if (debugPanel) {
          api.removePanel(debugPanel);
        }
      }
    }
    /* A view that does not offer the Terminal never keeps its tab, however it arrived. */
    if (!isWorkbenchSurfaceAllowed('terminal', profile)) {
      const terminalPanel = api.panels.find((panel) => panel.id === workbenchPanels.terminal.id);
      if (terminalPanel) {
        api.removePanel(terminalPanel);
      }
    }
  }, [api, isTauDebugEnabled, profile]);

  useEffect(() => {
    if (!api) {
      return;
    }

    const updateTitle = (): void => {
      const revisionsPanel = api.panels.find((panel) => panel.id === workbenchPanels.revisions.id);
      /* A layout saved while the retired *viewing an older revision* marker
       * showed (RS5, RA4) still carries it; the tab is always *History* (M11). */
      revisionsPanel?.api.setTitle('History');
    };

    updateTitle();
    const disposable = api.onDidAddPanel(updateTitle);
    return () => {
      disposable.dispose();
    };
  }, [api]);

  // External file drops and cross-dockview viewer panel drops are placed by the adapter, which keeps the placements.
  const onDidDrop = useCallback(
    (event: DockviewDidDropEvent) => {
      const adapter = selectDockAdapter(dockHost, dockId);
      if (adapter === undefined) {
        handleWorkbenchDrop({
          event,
          pendingFilePlacements: new Map(),
          openFile: (path) => {
            editorRef.send({ type: 'openFile', path, source: 'user', readOnly: profile === 'shared' || undefined });
          },
        });
        return;
      }
      adapter.send({ type: 'dropped', event });
    },
    [dockHost, dockId, editorRef, profile],
  );

  // Open-file action: delegate to editor machine which syncs with Dockview
  const handleOpenFile = useCallback(
    (path: string) => {
      editorRef.send({ type: 'openFile', path, source: 'user', readOnly: profile === 'shared' || undefined });
    },
    [editorRef, profile],
  );

  const handlePlaceholderOpenFile = useCallback<OpenPlaceholderFile>(
    (path, readOnly, placeholder) => {
      const { group } = placeholder.api;
      const parameters = getPlaceholderParameters(placeholder);
      const placement: PendingFilePlacement = {
        group,
        index: group.panels.findIndex((panel) => panel.id === placeholder.id),
        placeholderId: placeholder.id,
        paneState: { filesOpen: parameters?.filesOpen, filesWidth: parameters?.filesWidth },
      };
      const adapter = selectDockAdapter(dockHost, dockId);
      if (adapter === undefined) {
        editorRef.send({ type: 'openFile', path, source: 'user', readOnly: profile === 'shared' || readOnly });
        return;
      }
      adapter.send({ type: 'openFile', path, readOnly, placement });
    },
    [dockHost, dockId, editorRef, profile],
  );

  return (
    <WorkbenchProfileContext.Provider value={profile}>
      <WorkbenchPhoneProjectionContext.Provider value={isPhoneProjection}>
        <WorkbenchOpenPlaceholderFileContext.Provider value={handlePlaceholderOpenFile}>
          <DockviewFileActionProvider value={handleOpenFile}>
            <div key={dockKey} ref={handOver} className='contents'>
              <Dockview
                components={components}
                tabComponents={tabComponents}
                watermarkComponent={WorkbenchPhoneAwareWatermark}
                noPanelsOverlay='emptyGroup'
                defaultTabComponent={WorkbenchDockviewTab}
                getTabIcon={getWorkbenchTabIcon}
                leftHeaderActionsComponent={isPhoneProjection ? undefined : WorkbenchLeftActions}
                rightHeaderActionsComponent={isPhoneProjection ? undefined : WorkbenchRightHeaderActions}
                onReady={onReady}
                onDidDrop={onDidDrop}
              />
            </div>
          </DockviewFileActionProvider>
        </WorkbenchOpenPlaceholderFileContext.Provider>
      </WorkbenchPhoneProjectionContext.Provider>
    </WorkbenchProfileContext.Provider>
  );
});
