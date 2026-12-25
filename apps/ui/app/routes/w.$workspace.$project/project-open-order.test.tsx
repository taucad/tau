/**
 * A0.7: the open-order load defects, pinned red until their fix (U13, U20, M2).
 *
 * Each row renders the route as the app does — `ProjectRouteGate` with
 * `ProjectChatRoute` below it, over the real live-session subtree — and scripts
 * the session's facts: the registry's liveness, the editor's state and the
 * revision status that model availability reads. The fixes act on the open
 * order, so a row that rendered one pane could never go green: `ChatViewer`
 * keeps its swap (`chat-viewer.tsx`, the `ChatViewer` wrapper). The viewer
 * dock is a stand-in that renders the real `ChatViewer` for one view.
 *
 * A14: the session owns the file check. The registry is composed with a
 * file-manager stand-in and a `revisions` stand-in that reports the check from
 * the scripted status through the real derivation (`isFileCheckSettled`), as
 * `session-revisions.ts` does from its client's projections.
 */
import { workbenchViewIdSchema } from '@taucad/workbench';
import { routeIdOf } from '@taucad/project-library/types/project-library.types';
import { routeKeyFixture } from '#machines/route-key.fixture.js';
import { createProjectFixture } from '@taucad/ui-core/lib/project.fixture';
import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { act, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { mock } from 'vitest-mock-extended';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { KeyboardProvider } from '@taucad/ui/components/keyboard';
import type { ViewerNode } from '@taucad/workbench';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectReadiness, RevisionStatusProjection } from '@taucad/revisions';
import type { ProjectRouteAccess } from '@taucad/project-library/runtime/project-library';
import { SessionsProvider } from '#hooks/use-sessions.js';
import { createSessionsActor } from '#services/sessions-store.js';
import type { SessionWiring } from '#services/sessions-store.js';
import type { SessionRevisionsCallback, SessionRevisionsPorts } from '#runtime/session-revisions.js';
import { openSessionFileManagerStandIn } from '#runtime/session-file-manager.fixture.js';
import { isFileCheckSettled } from '#hooks/use-project-availability.js';
import type * as AgentHostClientModule from '#services/agent-host-client.js';
import type * as HandleStoreModule from '@taucad/files-ui/filesystem/handle-store';
import type * as ProjectWorkspaceContextModule from '#routes/w.$workspace.$project/project-workspace-context.js';
import type * as PartThumbnailProviderModule from '#providers/part-thumbnail-provider.js';
import type * as WorkspaceFrameModule from '#routes/w.$workspace.$project/workspace-frame.js';
import type * as SidebarStatusModule from '#hooks/use-sidebar-status.js';
import { revisionStatusHarness } from '#hooks/use-revision-status.test-harness.js';
import type * as ViewerDockviewModule from '#routes/w.$workspace.$project/chat-viewer-dockview.js';
import type * as UnavailableOverlayModule from '#routes/w.$workspace.$project/project-unavailable-overlay.js';
import type { WorkbenchLayoutController } from '#routes/w.$workspace.$project/workbench-layout-controller.js';
import { createActor, createAsyncLogic } from 'xstate';
import type { Actor } from 'xstate';
import { graphicsMachine } from '@taucad/viewer/machines/graphics.machine';
import { viewerAdapterLogic } from '#workbench-records/viewer-adapter.js';
import type { ViewerDockReady } from '#workbench-records/viewer-adapter.js';
import { exampleId } from '@taucad/ids/testing';

const projectA = routeKeyFixture('proj_aaaaaaaaaaaaaaaaaaaaa');
const mainEntryPath = 'main.ts';

// ── Scripted facts ─────────────────────────────────────────────────────────

/** A tiny external store: the scripted fact and the React subscribers that read it. */
const createFact = <T,>(initial: T) => {
  const listeners = new Set<() => void>();
  let value = initial;
  return {
    get: (): T => value,
    set(next: T): void {
      value = next;
      for (const listener of listeners) {
        listener();
      }
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
};

const facts = vi.hoisted(() => ({
  isMobile: false,
  /* The phone rows mount the real viewer dock and unavailable overlay; the others mount a one-panel stand-in. */
  isRealViewerBox: false,
  /* The viewer content's own lifecycle, read from its file hook: one mount per mounted content. */
  viewer: { mounts: 0, removals: 0 },
}));

/** What the revision client has published: `undefined` until its first projection. */
const revisionStatus = createFact<RevisionStatusProjection | undefined>(undefined);

/**
 * The session's `revisions` child (A14), as `session-revisions.ts` reports the file check: from each projection the
 * scripted client publishes, through the real derivation, once on start and then on each change.
 */
const revisionsStandIn: SessionRevisionsCallback = ({ sendBack }) => {
  let settled: boolean | undefined;
  const report = (): void => {
    const status = revisionStatus.get();
    const next = isFileCheckSettled(status, false);
    if (next !== settled) {
      settled = next;
      sendBack({ type: 'fileCheckChanged', settled: next, judged: status !== undefined });
    }
  };
  report();
  return revisionStatus.subscribe(report);
};

const sessionWiring: SessionWiring = {
  loadRevisions: async () => ({
    sessionRevisionsCallback: () => revisionsStandIn,
    createSessionRevisionsPorts: (ports) => ports as SessionRevisionsPorts,
  }),
  loadHostConnector: async () => ({ hostConnectorCallback: () => () => () => undefined }),
  registerCloseCut: () => () => undefined,
  registerProducer: () => () => undefined,
  focusedProject: { get: () => undefined, subscribe: () => () => undefined },
  documentVisible: { get: () => true, subscribe: () => () => undefined },
  chatSessions: { setRevisionFacts: () => undefined } as unknown as SessionWiring['chatSessions'],
  choices: () => {
    throw new Error('no chat attaches in these rows');
  },
  rootSync: () => ({ syncProjectRoots: async () => undefined, close: () => undefined }),
};

/** The registry these rows share, composed as the app's root composes its own (MC-R4). */
const sessionsActor = createSessionsActor({
  openFileManager: (projectId) => openSessionFileManagerStandIn(projectId),
  wiring: sessionWiring,
}).start();

/** The shared harness's clean local checkout; the fact the rows move is its readiness (D10). */
const statusAt = (readiness: ProjectReadiness): RevisionStatusProjection => ({
  ...revisionStatusHarness.status,
  readiness,
});

type EditorStateValue = string | { readonly [state: string]: EditorStateValue };

/** Whether `value` is in `pattern`, as XState matches a state value. */
const matchesStateValue = (value: EditorStateValue, pattern: EditorStateValue): boolean => {
  if (typeof pattern === 'string') {
    return typeof value === 'string' ? value === pattern : Object.hasOwn(value, pattern);
  }
  if (typeof value === 'string') {
    return false;
  }
  return Object.entries(pattern).every(([key, child]) => {
    const region = value[key];
    return region !== undefined && matchesStateValue(region, child);
  });
};

const editorReady = { ready: { operation: 'idle', storing: 'idle' } } as const;
const editorEnsuring = { ready: { operation: 'ensuringFocusedChat', storing: 'idle' } } as const;

const editorFact = createFact<{ value: EditorStateValue; focusedChatId: string | undefined }>({
  value: editorReady,
  focusedChatId: 'chat-1',
});

const desktopLayout = {
  chatOpen: true,
  workbenchOpen: false,
  chatWidth: 320,
  workbenchWidth: 420,
  compactAuxiliary: 'chat',
};

const editorSnapshot = () => {
  const { value, focusedChatId } = editorFact.get();
  return {
    status: 'active',
    value,
    matches: (pattern: EditorStateValue) => matchesStateValue(value, pattern),
    context: { focusedChatId, focusedChatError: undefined, error: undefined, panelState: { desktopLayout } },
  };
};
/* One snapshot per published fact, so `useSelector` sees a stable value between publications. */
let editorSnapshotValue = editorSnapshot();
editorFact.subscribe(() => {
  editorSnapshotValue = editorSnapshot();
});
const editorRef = {
  send: vi.fn(),
  getSnapshot: () => editorSnapshotValue,
  subscribe: (observer: { next?: (snapshot: unknown) => void } | ((snapshot: unknown) => void)) => {
    const unsubscribe = editorFact.subscribe(() => {
      const next = typeof observer === 'function' ? observer : observer.next;
      next?.(editorSnapshotValue);
    });
    return { unsubscribe };
  },
};

const routeProject = createProjectFixture({
  id: projectA,
  name: projectA,
  description: '',
  tags: [],
  assets: { main: { entryPath: mainEntryPath } },
});
const projectSnapshot = {
  /* The viewer stage rows (A15e) put a graphics actor for `view-main` here, as the viewer adapter's admission does. */
  context: {
    project: routeProject,
    viewGraphics: new Map<string, Actor<typeof graphicsMachine>>(),
    error: undefined,
  },
  matches: (state: unknown) => state !== 'runtimeCloseFailed' && state !== 'error',
};
const projectRef = {
  send: vi.fn(),
  on: () => ({ unsubscribe: () => undefined }),
  getSnapshot: () => projectSnapshot,
  subscribe: () => ({ unsubscribe: () => undefined }),
};
const projectValue = {
  projectId: projectA,
  projectRef,
  editorRef,
  parameterService: { close: async () => undefined, subscribeUnsavedDrafts: () => () => undefined },
  viewGraphics: projectSnapshot.context.viewGraphics,
  viewRecords: new Map(),
  entriesRecord: undefined,
  /* The viewer stage rows (A15e) put a geometry unit here once the files settle, as the viewer adapter's admission does. */
  geometryUnits: new Map<string, unknown>(),
  mainEntryPath,
  setViewEntryPath: () => undefined,
  flushWorkbenchRecordProducers: async () => undefined,
};

/**
 * The layout record as the record host serves it (`workbench-record-host.tsx`, `registerViewer`): a viewer that
 * registers after the record was read is applied at once, and one that registered before it is applied when it is read
 * (`readLayoutRecord`). The phone rows read it before the route mounts, except the A8d rows, which read it later.
 */
const mainViewer: ViewerNode = {
  kind: 'group',
  tabs: [{ kind: 'view', view: workbenchViewIdSchema.parse('view-main') }],
};
const layoutRecord: {
  viewer: ViewerNode | undefined;
  applyViewer: ((node: ViewerNode, applied: () => void) => void) | undefined;
  listeners: Set<() => void>;
  viewerAdapter: Actor<typeof viewerAdapterLogic> | undefined;
  viewerDockId: string;
} = { viewer: undefined, applyViewer: undefined, listeners: new Set(), viewerAdapter: undefined, viewerDockId: '' };
/** The record's first read lands: the registered viewer applies it, and the page's readers hear it. */
const readLayoutRecord = (viewer: ViewerNode): void => {
  layoutRecord.viewer = viewer;
  layoutRecord.applyViewer?.(viewer, () => undefined);
  for (const listener of layoutRecord.listeners) {
    listener();
  }
};
const layoutController: WorkbenchLayoutController = {
  snapshot: () => undefined,
  subscribe(listener) {
    layoutRecord.listeners.add(listener);
    return () => {
      layoutRecord.listeners.delete(listener);
    };
  },
  restorePreviousArrangement: async () => false,
  registerViewer(apply) {
    layoutRecord.applyViewer = apply;
    if (layoutRecord.viewer) {
      apply(layoutRecord.viewer, () => undefined);
    }
    return () => {
      if (layoutRecord.applyViewer === apply) {
        layoutRecord.applyViewer = undefined;
      }
    };
  },
  registerWorkbench: () => () => undefined,
  personViewerChanged: () => undefined,
  personWorkbenchChanged: () => undefined,
  ready: () => layoutRecord.viewer !== undefined,
  connectViewerIntents: () => () => undefined,
  requestViewerFile: () => undefined,
};

/** The layout as a dock host: it spawns the viewer's adapter on `dockReady` and stops it on `dockReleased` (A8d). */
const layoutDockHost = {
  send(event: Readonly<{ type: string }> | ViewerDockReady) {
    layoutRecord.viewerAdapter?.stop();
    layoutRecord.viewerAdapter = undefined;
    if ('api' in event) {
      layoutRecord.viewerAdapter = createActor(viewerAdapterLogic, { input: { api: event.api, ports: event.ports } });
      layoutRecord.viewerDockId = event.dockId;
      layoutRecord.viewerAdapter.start();
    }
  },
  getSnapshot: () => ({
    children:
      layoutRecord.viewerAdapter === undefined
        ? {}
        : { [`viewerAdapter:${layoutRecord.viewerDockId}`]: layoutRecord.viewerAdapter },
  }),
};

const getProjectRouteAccess = vi.fn<(projectId: string) => Promise<ProjectRouteAccess>>();
const projectManager = { getProjectRouteAccess, restoreProject: vi.fn(), libraryRevision: 0 };

const fileManagerRef = {
  getSnapshot: () => ({
    context: { rootDirectory: '/projects/live', openFileSystemBridge: vi.fn(), openRevisionSessionPort: vi.fn() },
    matches: (state: string) => state === 'ready',
  }),
  subscribe: () => ({ unsubscribe: () => undefined }),
};

const chatSessionStore = {
  get: () => undefined,
  setProjectSession: () => undefined,
  setRevisionFacts: () => undefined,
  setFocusedProject: () => undefined,
  publishProjectHostConnector: () => () => undefined,
  getChatHostSettings: async () => undefined,
  cancelProjectedRun: async () => 'stopped',
};

// ── Session subtree: the route suite's doubles ─────────────────────────────

vi.mock('#services/agent-host-client.js', async (importOriginal) => ({
  ...(await importOriginal<typeof AgentHostClientModule>()),
  noteBrowserRunRated: async (): Promise<'held'> => 'held',
  createBrowserAgentHostClient: () => ({ close: async () => undefined }),
  retainBrowserAgentHostProject: () => () => undefined,
  createAgentHostClient: () => ({ close: async () => undefined }),
  readBrowserRunStoppability: async () => 'stoppable',
}));
vi.mock('@taucad/chat-ui/services/daemon-agent-host-client', () => ({
  createDaemonAgentHostTransport: (dial: unknown) => ({ dial }),
}));
vi.mock('@taucad/files-ui/filesystem/handle-store', async (importOriginal) => ({
  ...(await importOriginal<typeof HandleStoreModule>()),
  getProjectFileSystemConfig: async (projectId: string) => ({
    projectId,
    backend: 'opfs',
    providerBasePath: projectId,
  }),
}));
vi.mock('#hooks/use-resolved-auth.js', () => ({ useResolvedAuth: () => 'authed' }));
vi.mock('#cloud/commercial-features.js', () => ({
  useCommercialFeatures: () => ({ isResolved: true, canSyncFiles: true }),
}));
vi.mock('#hooks/use-project-manager.js', () => ({ useProjectManager: () => projectManager }));
vi.mock('#hooks/use-file-manager.js', () => ({
  SharedWorkerGate: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  SessionFileManagerProvider: ({ children, routeKey }: React.PropsWithChildren<{ routeKey: string }>) => (
    <div data-testid='project-session' data-project-id={routeKey}>
      {children}
    </div>
  ),
  useFileManager: () => ({
    fileManagerRef,
    workspace: { syncProjectRoots: async () => undefined },
    unavailableReason: undefined,
  }),
  useOptionalFileManager: () => undefined,
}));
vi.mock('#hooks/project-provider.js', () => ({
  SessionProjectProvider: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
}));
vi.mock('#hooks/use-project.js', () => ({
  useProject: () => projectValue,
}));
vi.mock('#hooks/use-publish-cloud-project-preview.js', () => ({
  usePublishCloudProjectPreview: () => () => undefined,
}));
vi.mock('./workbench-record-host.js', () => ({ WorkbenchRecordHost: () => null }));
vi.mock('./view-settings-sync-host.js', () => ({ ViewSettingsSyncHost: () => null }));
vi.mock('#hooks/use-flush-on-close.js', () => {
  const flushProducers = async (): Promise<void> => undefined;
  return { useFlushOnClose: () => undefined, useFlushProducers: () => flushProducers };
});
vi.mock('#services/project-agent-host-registration.js', () => ({
  registerProjectAgentHost: async () => ({ release: async () => undefined }),
}));
/* Model availability reads the revision status; the rows publish it. */
vi.mock('#hooks/use-revision-status.js', () => {
  const useStatus = (): RevisionStatusProjection | undefined =>
    useSyncExternalStore(revisionStatus.subscribe, revisionStatus.get, revisionStatus.get);
  return {
    useRevisionClient: () => undefined,
    useRevisionClientStatus: useStatus,
    useRevisionStatus: useStatus,
    useRevisionStatusFacet: <Facet,>(select: (status: RevisionStatusProjection | undefined) => Facet): Facet =>
      select(useStatus()),
    useProjectRole: () => 'owner',
    useRevisionCommands: () => ({ connectRemote: async () => undefined, syncNow: () => undefined }),
  };
});
vi.mock('#hooks/chat-session-store-provider.js', () => ({ useChatSessionStore: () => chatSessionStore }));
vi.mock('#hooks/use-models.js', () => ({
  useModels: () => ({
    defaultExecution: { kind: 'tau', model: 'fixture-model' },
    resolveModel: (id: string) => ({ id, name: id, isResolved: false, provider: { id: 'unknown', name: 'Unknown' } }),
  }),
}));
vi.mock('#routes/w.$workspace.$project/revision-save-shortcut.js', () => ({
  RevisionSaveShortcut: () => <span data-testid='focused-project' />,
}));
vi.mock('#hooks/use-editor-document-session.js', () => ({
  EditorDocumentSessionProvider: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
}));
vi.mock('@taucad/viewer/hooks/use-webgl-context-tracker', () => ({
  WebglContextTrackerProvider: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
}));
vi.mock('#routes/w.$workspace.$project/revision-provider.js', () => ({
  RevisionProvider: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
}));
vi.mock('#routes/w.$workspace.$project/revision-restore.js', () => ({ RevisionRestore: () => null }));
vi.mock('#routes/w.$workspace.$project/workbench-checkout-root.js', () => ({ WorkbenchCheckoutRoot: () => null }));
vi.mock('#routes/w.$workspace.$project/revision-outcomes.js', () => ({ RevisionOutcomes: () => null }));
vi.mock('#routes/w.$workspace.$project/project-command-items.js', () => ({ ProjectCommandPaletteItems: () => null }));
vi.mock('#routes/w.$workspace.$project/project-export-action.js', () => ({ ProjectExportAction: () => null }));
vi.mock('#routes/w.$workspace.$project/project-pane-route-intent.js', () => ({ ProjectPaneRouteIntent: () => null }));
vi.mock('#routes/w.$workspace.$project/project-share-action.js', () => ({
  ProjectShareRouteIntent: () => null,
  ProjectShareWorkbenchPanel: () => null,
}));
vi.mock('#routes/w.$workspace.$project/project-workspace-provider.js', () => ({
  ProjectWorkspaceProvider: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
}));
vi.mock('#routes/w.$workspace.$project/project-workspace-context.js', async (importOriginal) => ({
  ...(await importOriginal<typeof ProjectWorkspaceContextModule>()),
  useProjectWorkspace: () => ({
    setChatOpen: () => undefined,
    setWorkbenchOpen: () => undefined,
    layoutController,
    layout: layoutDockHost,
  }),
}));
vi.mock('#routes/w.$workspace.$project/revision-conflict-chat.js', () => ({ RevisionConflictChat: () => null }));
vi.mock('#hooks/use-focused-chat-read-state.js', () => ({ useFocusedChatReadState: () => undefined }));
vi.mock('#providers/chat-workspace-authority-provider.js', () => ({
  ChatWorkspaceAuthorityProvider: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  readRootedBridgeCapabilities: async () => ({ writable: true, durability: 'exclusive-append' }),
}));
vi.mock('#routes/w.$workspace.$project/project-route-notices.js', async () => {
  const { ProjectRouteRetryContext } = await import('#routes/w.$workspace.$project/project-route-state.js');
  return {
    ProjectRouteRetryContext,
    ProjectRouteNotice: ({ state }: { readonly state: { kind: string } }) => <p>Notice: {state.kind}</p>,
  };
});

// ── The editor layout, real down to the viewer ─────────────────────────────

vi.mock('@taucad/ui/hooks/use-mobile', () => ({ useIsMobile: () => facts.isMobile }));
vi.mock('#providers/part-thumbnail-provider.js', async (importOriginal) => ({
  ...(await importOriginal<typeof PartThumbnailProviderModule>()),
  PartThumbnailProvider: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
}));
vi.mock('#components/geometry/cad/part-gallery.js', () => ({
  PartGalleryProvider: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  PartGalleryOutlet: () => null,
}));
vi.mock('#components/tour/tour-host.js', () => ({
  TourHost: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
}));
vi.mock('#components/layout/command-palette.js', () => ({ useCommandPaletteItems: () => undefined }));
vi.mock('#routes/w.$workspace.$project/workspace-frame.js', async (importOriginal) => ({
  ...(await importOriginal<typeof WorkspaceFrameModule>()),
  WorkspaceOpening: () => <div data-testid='workspace-opening' />,
}));
vi.mock('#hooks/active-chat-provider.js', () => ({
  ActiveChatProvider: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  useOptionalChatComposer: () => undefined,
  useChatSessionInScope: () => false,
}));
vi.mock('#chat-clients/chat-turn-host.js', () => ({ ChatTurnHost: () => null }));
vi.mock('#routes/w.$workspace.$project/chat-sign-in-return.js', () => ({ ChatSignInReturn: () => null }));
vi.mock('#routes/w.$workspace.$project/chat-history.js', () => ({
  ChatHistory: () => <div data-testid='chat-lane' />,
}));
vi.mock('#routes/w.$workspace.$project/chat-workbench-dockview.js', () => ({
  WorkbenchDockview: () => <div data-testid='workbench-lane' />,
  getWorkbenchTabIcon: () => undefined,
}));
vi.mock('#routes/w.$workspace.$project/workbench-toggle.js', () => ({ WorkbenchToggle: () => null }));
vi.mock('#routes/w.$workspace.$project/project-unavailable-overlay.js', async (importOriginal) => {
  const actual = await importOriginal<typeof UnavailableOverlayModule>();
  return {
    ...actual,
    ProjectUnavailableOverlay: (props: React.ComponentProps<typeof actual.ProjectUnavailableOverlay>) =>
      facts.isRealViewerBox ? <actual.ProjectUnavailableOverlay {...props} /> : null,
  };
});
/* Both layouts put the banner in the viewer box, beside the dock and the overlay: its slot names the box. */
vi.mock('#routes/w.$workspace.$project/project-manifest-issue-banner.js', () => ({
  ProjectManifestIssueBanner: () => <span hidden data-testid='viewer-box-slot' />,
}));
vi.mock('#routes/w.$workspace.$project/project-held-copy-banner.js', () => ({ ProjectHeldCopyBanner: () => null }));
/* The dock's header actions; the phone hides the header, and their revision facts have their own suites. */
vi.mock('#routes/w.$workspace.$project/project-workspace-actions.js', () => ({ ProjectWorkspaceActions: () => null }));
vi.mock('#routes/w.$workspace.$project/chat-lane-toggle.js', () => ({ ViewerChatLaneToggle: () => null }));
vi.mock('#components/ui/sidebar.js', () => ({ useSidebar: () => ({ open: true }) }));
vi.mock('@taucad/chat-ui/components/chat-context-insertion', () => ({
  ChatContextInsertionProvider: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
}));
vi.mock('allotment', () => {
  const Pane = ({ children }: React.PropsWithChildren) => <div data-pane>{children}</div>;
  const Allotment = Object.assign(({ children }: React.PropsWithChildren) => <div>{children}</div>, { Pane });
  return { Allotment, LayoutPriority: { Low: 0, High: 1 } };
});
/* The dock stands in for Dockview's one viewer panel, whose content is the real `ChatViewer`; the phone rows mount the real dock. */
vi.mock('#routes/w.$workspace.$project/chat-viewer-dockview.js', async (importOriginal) => {
  const actual = await importOriginal<typeof ViewerDockviewModule>();
  const { ChatViewer } = await import('#routes/w.$workspace.$project/chat-viewer.js');
  const panelApi = mock<React.ComponentProps<typeof ChatViewer>['panelApi']>();
  return {
    ...actual,
    ViewerDockview: (props: React.ComponentProps<typeof actual.ViewerDockview>) =>
      facts.isRealViewerBox ? (
        <actual.ViewerDockview {...props} />
      ) : (
        <div data-testid='viewer-dock'>
          <ChatViewer
            viewId={exampleId(workbenchViewIdSchema, 'view-main')}
            entryPath={mainEntryPath}
            panelApi={panelApi}
            profile='editor'
          />
        </div>
      ),
  };
});
vi.mock('#workbench-records/view-actions.js', () => ({
  useWorkbenchViewCommands: () => ({ edit: async () => true, remove: async () => true }),
}));
vi.mock('@taucad/files-ui/hooks/use-file-tree', () => ({
  useFileTreeSelector: <T,>(selector: (tree: ReadonlyMap<string, unknown>) => T) => selector(new Map()),
  useFileTreeMap: () => new Map(),
}));
/* The viewer content's file read: its effect is the viewer marker's mount and removal. */
vi.mock('@taucad/files-ui/hooks/use-file-content', () => ({
  useFileContent: () => {
    useEffect(() => {
      facts.viewer.mounts += 1;
      return () => {
        facts.viewer.removals += 1;
      };
    }, []);
    return { kind: 'loading' };
  },
}));
/* The phone layout's sheet state, as `chat-interface-mobile.test.tsx` drives it: the chat surface is open. */
vi.mock('#routes/w.$workspace.$project/use-chat-interface-state.js', () => ({
  useChatInterfaceState: () => ({
    activeTab: 'chat',
    handleTabChange: () => undefined,
    drawerOpen: true,
    handleDrawerChange: () => undefined,
    snapPoints: [0.5, 1],
    activeSnapPoint: 0.5,
    handleSnapChange: () => undefined,
  }),
}));
vi.mock('#hooks/use-sidebar-status.js', async (importOriginal) => ({
  ...(await importOriginal<typeof SidebarStatusModule>()),
  useProjectSidebarRow: () => ({ attention: 0, conflicted: false, settings: 0, failed: 0 }),
}));
vi.mock('#flags/use-feature.js', () => ({ useFeature: () => false, useFeatureState: () => 'off' }));
vi.mock('#routes/w.$workspace.$project/mobile-project-top-bar.js', () => ({
  MobileProjectTopBar: () => null,
}));

/* The viewer stage (A15e): the canvas is a stand-in element, so a row can tell one canvas from a replaced one. */
vi.mock('@taucad/viewer/cad/cad-viewer', () => ({
  CadViewer: () => <canvas data-testid='stage-canvas' />,
}));
vi.mock('#routes/w.$workspace.$project/chat-stack-trace.js', () => ({
  ViewerIssues: ({
    children,
  }: {
    readonly children: (parts: { segment: React.ReactNode; list: React.ReactNode }) => React.ReactNode;
  }): React.ReactNode => children({ segment: null, list: null }),
}));
vi.mock('#routes/w.$workspace.$project/chat-viewer-controls.js', () => ({
  ChatViewerControls: () => null,
}));
vi.mock('#components/cad/ar-button.js', () => ({ ArButton: () => null }));
vi.mock('#components/geometry/cad/model-component-action-menu.js', () => ({
  useModelComponentMenuActions: () => ({
    addToChat: () => undefined,
    revealInExplorer: () => undefined,
    showMotion: () => undefined,
    openPreview: () => undefined,
  }),
}));

const routeModule = await import('./project-route.js');
const sessionsModule = await import('./project-live-sessions.js');
const { startFocusHost } = await import('#runtime/app-runtime-focus.fixture.js');

/* Focus and its ports over the registry, as the runtime root composes them (A5b). One host per row, so a focus a row
 * left on a project never answers the next row's request. */
const startRowFocus = () =>
  startFocusHost({
    sessions: sessionsActor,
    library: {
      routeAccess: async (projectId) => getProjectRouteAccess(projectId),
      epoch: () => projectManager.libraryRevision,
      onEpochChanged: () => () => undefined,
    },
    loadModule: async () => undefined,
  });
let focusHost = startRowFocus();
/* Both layouts are lazy chunks; load them before a row runs so a fake clock never waits on a module read. */
await import('./chat-interface-desktop.js');
await import('./chat-interface-mobile.js');

const OpenRoute = (): React.JSX.Element => (
  <MemoryRouter>
    <KeyboardProvider>
      <TooltipProvider>
        <SessionsProvider actor={sessionsActor} focus={focusHost}>
          <routeModule.ProjectRouteProviders routeKey={projectA}>
            <sessionsModule.ProjectChatRoute />
          </routeModule.ProjectRouteProviders>
        </SessionsProvider>
      </TooltipProvider>
    </KeyboardProvider>
  </MemoryRouter>
);

/** Whether project A's session has reported live. */
const isSessionLive = (): boolean =>
  sessionsActor.getSnapshot().context.refs[projectA]?.getSnapshot().matches('live') === true;

/**
 * Let the route, the registry and the lazy layout settle under the fake clock: rounds of tasks until the document
 * stops changing, so a fix that adds asynchronous hops reaches the row's own assertion.
 */
const settle = async (): Promise<void> => {
  const quietRounds = 3;
  const maxRounds = 200;
  let previous = document.body.innerHTML;
  let quiet = 0;
  for (let round = 0; round < maxRounds; round++) {
    // oxlint-disable-next-line no-await-in-loop -- each round lets one round of tasks and commits land, in order
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const current = document.body.innerHTML;
    quiet = current === previous ? quiet + 1 : 0;
    previous = current;
    if (quiet >= quietRounds) {
      return;
    }
  }
  throw new Error(`settle: the document was still changing after ${maxRounds} rounds of tasks`);
};

/** The box a layout gives the viewer: the element that holds the viewer-box slot as a child. */
const isViewerBox = (element: Element): boolean =>
  [...element.children].some((child) => child.matches('[data-testid="viewer-box-slot"]'));

/** Whether `element`, or an ancestor along its own parent chain, is a viewer box. */
const climbsIntoViewerBox = (element: Element): { readonly isIn: boolean; readonly top: Element | undefined } => {
  let top: Element | undefined;
  for (let current: Element | undefined = element; current; current = current.parentElement ?? undefined) {
    if (isViewerBox(current)) {
      return { isIn: true, top: current };
    }
    top = current;
  }
  return { isIn: false, top };
};

/**
 * Whether a node a commit added or removed sat in a viewer box, read from its own position. A node still attached
 * climbs its own ancestors. A detached one climbs what is left of its subtree and, where that ends at the record's own
 * added or removed root, the parent the root was added to or removed from.
 */
const isInViewerBoxAt = (match: Element, record: MutationRecord): boolean => {
  const own = climbsIntoViewerBox(match);
  if (own.isIn || match.isConnected) {
    return own.isIn;
  }
  const roots = [...record.addedNodes, ...record.removedNodes];
  const isRecordRoot = own.top !== undefined && roots.includes(own.top);
  return isRecordRoot && record.target instanceof Element && climbsIntoViewerBox(record.target).isIn;
};

/**
 * Every node matching `selector` that any commit put in the document, recorded as it lands, including one a later
 * commit in the same task removed again: a removal is recorded too, since the observer starts before the render.
 *
 * @param selector - The nodes to record.
 * @param where - Which added nodes count, by their own position; every one by default.
 * @returns `read` (drains pending records first) and `stop`.
 */
const recordAdditions = (
  selector: string,
  where: (match: Element, record: MutationRecord) => boolean = () => true,
): { readonly read: () => readonly Element[]; readonly stop: () => void } => {
  const added = new Set<Element>();
  const collect = (records: readonly MutationRecord[]): void => {
    for (const record of records) {
      for (const node of [...record.addedNodes, ...record.removedNodes]) {
        if (node instanceof Element) {
          const matches = [...(node.matches(selector) ? [node] : []), ...node.querySelectorAll(selector)];
          for (const match of matches.filter((candidate) => where(candidate, record))) {
            added.add(match);
          }
        }
      }
    }
  };
  const observer = new MutationObserver(collect);
  observer.observe(document.body, { childList: true, subtree: true });
  return {
    read: () => {
      collect(observer.takeRecords());
      return [...added];
    },
    stop: () => {
      observer.disconnect();
    },
  };
};

beforeEach(() => {
  vi.useFakeTimers();
  focusHost = startRowFocus();
  facts.isMobile = false;
  facts.isRealViewerBox = false;
  layoutRecord.viewer = undefined;
  layoutRecord.applyViewer = undefined;
  layoutRecord.listeners.clear();
  layoutRecord.viewerAdapter?.stop();
  layoutRecord.viewerAdapter = undefined;
  facts.viewer.mounts = 0;
  facts.viewer.removals = 0;
  for (const graphics of projectSnapshot.context.viewGraphics.values()) {
    graphics.stop();
  }
  projectSnapshot.context.viewGraphics.clear();
  projectValue.geometryUnits.clear();
  revisionStatus.set(undefined);
  editorFact.set({ value: editorReady, focusedChatId: 'chat-1' });
  getProjectRouteAccess.mockReset();
  getProjectRouteAccess.mockImplementation(async (id) => ({
    status: 'ready',
    project: createProjectFixture({
      id: routeIdOf(id),
      name: id,
      description: '',
      tags: [],
      assets: { main: { entryPath: mainEntryPath } },
    }),
  }));
});

afterEach(async () => {
  vi.useRealTimers();
  focusHost.stop();
  /* The registry is one app singleton: close what a row left live, as the route suite does. */
  await act(async () => {
    for (const projectId of Object.keys(sessionsActor.getSnapshot().context.refs)) {
      sessionsActor.send({ type: 'close', routeKey: routeIdOf(projectId), reason: 'user' });
    }
    await new Promise<void>((resolve) => {
      globalThis.setTimeout(resolve, 0);
    });
    for (const ref of Object.values(sessionsActor.getSnapshot().context.refs)) {
      ref.send({ type: 'confirmClose' });
    }
    await new Promise<void>((resolve) => {
      globalThis.setTimeout(resolve, 0);
    });
  });
  expect(Object.keys(sessionsActor.getSnapshot().context.refs)).toEqual([]);
});

/*
 * T9 (STO-25 E2c): focus no longer waits for the first files check, so the viewer mounts while it is outstanding and
 * its stage shows the check (A15e). U13 and U20 were the editor shown and then withdrawn for that check: these rows
 * hold that the viewer, once mounted, is never removed and that no "Preparing model" block ever renders.
 */
describe('project open order (A0.7)', () => {
  it('U13: should mount the viewer once and never remove it when the files check follows live', async () => {
    render(<OpenRoute />);
    await settle();
    expect(isSessionLive()).toBe(true);

    /* The revision client's first projection: the authored files of this tree are still landing. */
    await act(async () => {
      revisionStatus.set(statusAt('entryReady'));
    });
    await settle();
    expect(facts.viewer, 'U13: the viewer is mounted while the first files check is outstanding').toEqual({
      mounts: 1,
      removals: 0,
    });
    expect(screen.queryByText('Notice: resolving')).toBeNull();
    await act(async () => {
      revisionStatus.set(statusAt('filled'));
    });
    await settle();

    expect(screen.getByTestId('viewer-dock')).toBeInTheDocument();
    expect(facts.viewer, 'U13: the check settling does not remount or remove it').toEqual({ mounts: 1, removals: 0 });
  });

  it('U20: should never render "Preparing model" when local files settle 200 ms after live', async () => {
    const preparing = recordAdditions(
      '[role="region"][aria-label="Preparing model"], [data-testid="viewer-dock"] [role="region"][aria-label="Checking model files"]',
    );
    /* Each wait indicator the stage mounts, with the reveal delay it mounted with (Progressive Loading Policy rule 16). */
    const reveals: string[] = [];
    const indicators = recordAdditions('[data-slot="wait-indicator-body"]', (match) => {
      reveals.push((match as HTMLElement).style.getPropertyValue('--wait-reveal-delay') || 'none');
      return true;
    });
    /* Local files: no Tau Cloud open is owed, and this tree's authored files are still landing. */
    revisionStatus.set(statusAt('entryReady'));
    const session = createFact(false);
    const unsubscribe = sessionsActor.subscribe(() => {
      if (!session.get() && isSessionLive()) {
        session.set(true);
        globalThis.setTimeout(() => {
          revisionStatus.set(statusAt('filled'));
        }, 200);
      }
    });
    try {
      render(<OpenRoute />);
      await settle();
      expect(session.get()).toBe(true);
      expect(facts.viewer, 'U20: the viewer is mounted while the first files check is outstanding').toEqual({
        mounts: 1,
        removals: 0,
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(200);
      });
      await settle();

      expect(screen.getByTestId('viewer-dock')).toBeInTheDocument();
      expect(facts.viewer).toEqual({ mounts: 1, removals: 0 });
      expect(preparing.read().map((node) => node.getAttribute('aria-label'))).toEqual([]);
      /* T9: the check began on the mounted stage, so its indicator counts the full delay from now and the 200 ms check
       * never shows it: no wait indicator before 300 ms. */
      expect(indicators.read().length, 'the stage mounted its wait indicator for the check').toBeGreaterThan(0);
      expect(reveals.filter((revealDelay) => revealDelay === 'none' || Number.parseFloat(revealDelay) < 300)).toEqual(
        [],
      );
    } finally {
      unsubscribe.unsubscribe();
      preparing.stop();
      indicators.stop();
    }
  });
});

describe('viewer stage through the file check (A15e; C11, P-j, U13 remainder)', () => {
  /** The view's graphics owner, as the viewer adapter admits it once the project is ready (A15e). */
  const admitViewGraphics = (): void => {
    const graphics = createActor(
      graphicsMachine.provide({
        actors: { probeWebGpu: createAsyncLogic({ run: async () => false }) },
      }),
      { input: {} },
    ).start();
    projectSnapshot.context.viewGraphics.set('view-main', graphics);
  };
  /** The entry's geometry unit, as the adapter creates it once the files settle: idle, with nothing built yet. */
  const admitGeometryUnit = (): void => {
    const snapshot = {
      status: 'active',
      context: {
        entryPath: mainEntryPath,
        kernelIssues: new Map(),
        gpuIssues: [],
        units: { length: 'mm' },
      },
      hasTag: () => false,
      matches: () => false,
    };
    projectValue.geometryUnits.set(mainEntryPath, {
      id: 'cad-main',
      getSnapshot: () => snapshot,
      subscribe: () => ({ unsubscribe: () => undefined }),
      on: () => ({ unsubscribe: () => undefined }),
      send: () => undefined,
    });
  };
  const stage = '[data-slot="viewer-stage"]';
  /* The old block, under its old name and its new one: the viewer dock never draws a pane check view (U20). */
  const preparing =
    '[role="region"][aria-label="Preparing model"], [data-testid="viewer-dock"] [role="region"][aria-label="Checking model files"]';

  it('C11: should show the viewer stage with its canvas, and no "Preparing model" block, during a first file check', async () => {
    admitViewGraphics();
    const preparingAdded = recordAdditions(preparing);
    revisionStatus.set(statusAt('entryReady'));
    try {
      render(<OpenRoute />);
      /* The open does not wait for the check (T9): the editor shows at once while the check runs on. */
      await settle();

      expect(screen.getByTestId('viewer-dock').querySelector(stage)).not.toBeNull();
      expect(screen.getByTestId('stage-canvas')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /reopen renderer/i })).toBeNull();
      expect(preparingAdded.read()).toEqual([]);
    } finally {
      preparingAdded.stop();
    }
  });

  it('C11: should keep the same canvas element across filesChecking, ready and filesChecking', async () => {
    admitViewGraphics();
    const preparingAdded = recordAdditions(preparing);
    const canvases = recordAdditions('[data-testid="stage-canvas"]');
    revisionStatus.set(statusAt('entryReady'));
    try {
      render(<OpenRoute />);
      await settle();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      await settle();
      const canvas = screen.getByTestId('stage-canvas');

      await act(async () => {
        admitGeometryUnit();
        revisionStatus.set(statusAt('filled'));
      });
      await settle();
      expect(screen.getByTestId('stage-canvas')).toBe(canvas);

      /* A later check of the same tree. */
      await act(async () => {
        revisionStatus.set(statusAt('entryReady'));
      });
      await settle();
      expect(screen.getByTestId('stage-canvas')).toBe(canvas);
      expect(screen.queryByRole('button', { name: /reopen renderer/i })).toBeNull();
      expect(canvases.read()).toEqual([canvas]);
      expect(preparingAdded.read()).toEqual([]);
    } finally {
      preparingAdded.stop();
      canvases.stop();
    }
  });
});

describe('phone viewer box while the focused chat is ensured (A0.7)', () => {
  const emptyState = '[data-slot="panel-empty-state"]';

  /** Render the phone route over the real viewer dock and overlay, with the layout record already read. */
  const openOnPhone = async (editor: EditorStateValue): Promise<readonly Element[]> => {
    facts.isMobile = true;
    facts.isRealViewerBox = true;
    layoutRecord.viewer = mainViewer;
    // Files are already filled, so availability does not hold the open and the row isolates the chat-session fact.
    revisionStatus.set(statusAt('filled'));
    editorFact.set({ value: editor, focusedChatId: 'chat-1' });
    const emptyStates = recordAdditions(emptyState, isInViewerBoxAt);
    try {
      render(<OpenRoute />);
      await settle();
      return [...emptyStates.read()];
    } finally {
      emptyStates.stop();
    }
  };

  const viewerBoxes = (): readonly Element[] =>
    [...document.querySelectorAll('[data-testid="viewer-box-slot"]')].flatMap((slot) =>
      slot.parentElement ? [slot.parentElement] : [],
    );

  it('should record an empty state inserted with its viewer box and removed in the same task, and none outside it', async () => {
    function TransientBox(): React.JSX.Element {
      const [isShown, setIsShown] = useState(true);
      useLayoutEffect(() => {
        setIsShown(false);
      }, []);
      return (
        <div>
          <span hidden data-testid='viewer-box-slot' />
          {isShown ? <div data-slot='panel-empty-state' /> : null}
        </div>
      );
    }
    const emptyStates = recordAdditions(emptyState, isInViewerBoxAt);
    try {
      render(
        <>
          <TransientBox />
          <div data-slot='panel-empty-state' />
        </>,
      );
      expect(document.querySelectorAll(emptyState)).toHaveLength(1);
      expect(emptyStates.read()).toHaveLength(1);
    } finally {
      emptyStates.stop();
    }
  });

  it('M2: should render no empty-state panel in the phone viewer box while the focused chat is ensured', async () => {
    const added = await openOnPhone(editorEnsuring);

    /* Today the layout mounts while the chat is ensured and its pane waits below the viewer; once the open waits for
     * the chat, nothing of the layout mounts until it is ready. Either way, no viewer box shows an empty state. */
    const boxes = viewerBoxes();
    /* The chat pane, still ensured, keeps its lane frame busy with the transcript's shape (rule 15). */
    expect(
      boxes.length === 0 ||
        document.querySelector('[data-testid="chat-lane-frame"] [data-slot="project-wait"][aria-busy="true"]') !== null,
    ).toBe(true);
    expect(boxes.filter((box) => box.querySelector(emptyState) !== null)).toEqual([]);
    expect(added.map((node) => node.textContent)).toEqual([]);
  });

  /** Render the phone route over the real viewer dock with the editor ready and the layout record not yet read. */
  const openOnPhoneUnread = async (): Promise<ReturnType<typeof recordAdditions>> => {
    facts.isMobile = true;
    facts.isRealViewerBox = true;
    revisionStatus.set(statusAt('filled'));
    editorFact.set({ value: editorReady, focusedChatId: 'chat-1' });
    const emptyStates = recordAdditions(emptyState, isInViewerBoxAt);
    render(<OpenRoute />);
    await settle();
    return emptyStates;
  };

  it('M2 (A8d): should render no empty-state panel in the phone viewer box before the viewer layout record is applied', async () => {
    const emptyStates = await openOnPhoneUnread();
    try {
      // The dock is mounted and waits for the record: what it will show is not known yet, so it offers no choice.
      expect(viewerBoxes()).toHaveLength(1);
      expect(
        emptyStates.read().map((node) => node.textContent),
        'M2: the viewer watermark was shown before the layout record was applied',
      ).toEqual([]);

      await act(async () => {
        readLayoutRecord(mainViewer);
      });
      await settle();
      expect(emptyStates.read().map((node) => node.textContent)).toEqual([]);
    } finally {
      emptyStates.stop();
    }
  });

  it('should show the empty state once the applied layout record names no view (A8d guard)', async () => {
    const emptyStates = await openOnPhoneUnread();
    try {
      await act(async () => {
        readLayoutRecord({ kind: 'group', tabs: [] });
      });
      await settle();
      expect(viewerBoxes().filter((box) => box.querySelector(emptyState) !== null)).toHaveLength(1);
    } finally {
      emptyStates.stop();
    }
  });
});
