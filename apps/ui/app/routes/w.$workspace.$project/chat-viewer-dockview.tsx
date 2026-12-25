import {
  Component,
  memo,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react';
import { useSelector } from '@xstate/react';
import type {
  DockviewApi,
  DockviewGroupPanel,
  DockviewReadyEvent,
  DockviewDidDropEvent,
  IDockviewHeaderActionsProps,
  IDockviewPanelProps,
  IWatermarkPanelProps,
} from 'dockview-react';
import { positionToDirection } from 'dockview-react';
import { generateWorkbenchViewId, withViewField } from '@taucad/workbench';
import type { ViewerTab, ViewFieldPath, WorkbenchView, WorkbenchViewId } from '@taucad/workbench';
import { AlertTriangle, Box, WifiOff } from 'lucide-react';
import type { ReactNode } from 'react';
import type { CapabilitiesManifest } from '@taucad/runtime';
import { sourcePathMatchesExtensions } from '@taucad/utils/file';
import type { FileEntry } from '@taucad/types';
import { tauFileDragMime, tauEditorPanelDragMime, tauViewerPanelDragMime } from '@taucad/types/constants';
import { generateEditorPaneId } from '@taucad/ui-core/types/editor-pane-id';
import { useWorkbenchViewCommands } from '#workbench-records/view-actions.js';
import { exceptionsForView, viewExceptions, viewExceptionsStore } from '#workbench-records/view-exceptions.js';
import { graphicsSettingsForView, newViewRecord } from '@taucad/workbench-panes/records/view-record';
import {
  useProjectWorkspace,
  useWorkspaceLayoutReady,
} from '#routes/w.$workspace.$project/project-workspace-context.js';
import type { WorkbenchLayoutController } from '#routes/w.$workspace.$project/workbench-layout-controller.js';
import type { FileTreeService } from '@taucad/fs-client/file-tree-service';
import { useOptionalFileManager } from '#hooks/use-file-manager.js';
import type { FileSelectorDataSource } from '@taucad/workbench-panes/files/file-selector';
import { FileExtensionIcon } from '@taucad/ui-kit/icons/file-extension-icon';
import { useProject } from '#hooks/use-project.js';
import { useModelAvailability } from '#hooks/use-project-availability.js';
import { chooseProjection } from '#routes/w.$workspace.$project/chat-viewer-projection-picker.js';
import { Dockview } from '#components/panes/dockview.js';
import { keepPhoneArrangement } from '#components/panes/phone-arrangement.js';
import { useIsMobile } from '@taucad/ui/hooks/use-mobile';
import { changeQuietly } from '#components/panes/dockview-announcements.js';
import { PanelEmptyState } from '@taucad/ui/components/panel-empty-state';
import { DockviewEmptyAction, DockviewEmptyCloseAction } from '#components/panes/dockview-empty-action.js';
import { getViewerTabIcon, ViewerDockviewTab } from '#components/panes/viewer-tab-context-menu.js';
import { DockviewLeftActions, DockviewFileActionProvider } from '#components/panes/dockview-open-file-action.js';
import { ProjectWorkspaceActions } from '#routes/w.$workspace.$project/project-workspace-actions.js';
import { ViewerChatLaneToggle } from '#routes/w.$workspace.$project/chat-lane-toggle.js';
import { isModelFilesWait } from '#routes/w.$workspace.$project/project-sync-placeholder.js';
import { selectCadEvaluation } from '#machines/cad.machine.js';
import type { cadMachine } from '#machines/cad.machine.js';
import type { ActorRefFrom } from 'xstate';
import { setLocalInstanceChoice } from '#workbench-records/local-instance.js';
import { useCommandPaletteItems } from '#components/layout/command-palette.js';
import type { CommandPaletteItem } from '#components/layout/command-palette.js';
import { useTourAnchor } from '#components/tour/tour-anchors.js';
import { publishViewerWidth } from '@taucad/workbench-panes/shell/viewer-width';
import type * as ChatViewerModule from '#routes/w.$workspace.$project/chat-viewer.js';
import { provideViewerChunk } from '#runtime/project-runtime.session.js';
import { pageProjectOpenPerformance } from '@taucad/ui-core/lib/project-open-performance';
import { isCodeLoadFailure, loadCode, readCodeLoadFailureOutcome } from '@taucad/ui-core/lib/code-loading';
import { useNetworkConnectivity } from '#hooks/use-network-connectivity.js';
import { codeNotOnDeviceCopy, offlineRetryLabel } from '#lib/offline-copy.js';
import {
  createViewerAdapterFactsPort,
  ensureViewerGroup,
  isViewerPanelParameters,
  selectViewerDockAdapter,
  viewSourceOf,
} from '#workbench-records/viewer-adapter.js';
import type {
  ViewerAdapterFacts,
  ViewerAdapterFactsPort,
  ViewerAdapterPorts,
  ViewerDockReady,
  ViewerDockReleased,
  ViewerPanelParameters,
  ViewSource,
} from '#workbench-records/viewer-adapter.js';
import { lazyCode } from '@taucad/ui-core/lib/lazy-code';
import { openWaitContext, useOpenWaitStart } from '#hooks/use-wait-start.js';
import { OpeningPill } from '#routes/w.$workspace.$project/opening-pill.js';
import { Button } from '@taucad/ui/components/button';
import { useAdmissionCommitRef, useAdmissionGate, useAdmissionKit } from '#hooks/use-admission.js';
import type { WorkingCopyId } from '@taucad/project-core/project-id';

let viewerChunk: Promise<typeof ChatViewerModule> | undefined;

/*
 * The viewer's one import, shared by its pane's `lazy` and the admission fold (E2c); a failed import is forgotten, so
 * the next caller imports again. The import stays in this module, as before the fold: an import named elsewhere would
 * change which of the page's modules the bundler may assume are loaded beside the viewer's chunk.
 */
const loadChatViewer = async (): Promise<typeof ChatViewerModule> => {
  viewerChunk ??= (async () => {
    // `tau.load.viewer.chunk`: how long the deferred viewer took to arrive, for the harness.
    const span = pageProjectOpenPerformance().begin('viewer.chunk');
    try {
      const module = await loadCode(async () => import('#routes/w.$workspace.$project/chat-viewer.js'));
      span.finish('ok');
      return module;
    } catch (error) {
      span.finish('error');
      viewerChunk = undefined;
      throw error;
    }
  })();
  return viewerChunk;
};
/* With the `admissionOrder` flag on, the fold fetches it on the route fact and reports its arrival (E2c). */
provideViewerChunk(loadChatViewer);

/*
 * The viewer is deferred (progressive loading PL5, rule 10): three.js, the viewer package and the runtime client
 * load when a viewer pane first mounts, and the model appears in the pane's frame when it is ready. There is no
 * cached picture of the model (operator ruling). With the `admissionOrder` flag on, the pane mounts once the
 * admission fold admits the viewer unit.
 */
const ChatViewer = lazyCode(async () => {
  const module = await loadChatViewer();
  return { default: module.ChatViewer };
});

/* The admission unit an empty viewer dock ends (E2c), and none. */
const viewerUnit = ['viewer'] as const;
const noUnits = [] as const;

/**
 * Whether the dock shows a view now: a visible viewer panel, whose canvas then ends the viewer unit at its first
 * presented frame (E2c). Without one, the dock's empty state or launcher ends it, since nothing heavy will mount.
 *
 * @param api - The viewer dock.
 * @returns Whether a viewer panel is visible.
 * @internal
 */
export const dockShowsViewer = (api: Pick<DockviewApi, 'panels'>): boolean =>
  api.panels.some((panel) => isViewerPanelParameters(panel.params) && panel.api.isVisible);

/**
 * {@link dockShowsViewer}, read again on each change of the dock's layout (a panel added, removed, moved or activated,
 * a layout record applied), so the empty state and the launcher see a view a restore adds after they render. Without a
 * fold (the flag off) it follows nothing and reads `false`, so the dock renders as before.
 *
 * @param api - The viewer dock.
 * @returns Whether a viewer panel is visible.
 * @internal
 */
export const useDockShowsViewer = (api: Pick<DockviewApi, 'panels' | 'onDidLayoutChange'>): boolean => {
  const hasFold = useAdmissionKit() !== undefined;
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (!hasFold) {
        return () => undefined;
      }
      const subscription = api.onDidLayoutChange(onChange);
      return () => {
        subscription.dispose();
      };
    },
    [api, hasFold],
  );
  const read = (): boolean => hasFold && dockShowsViewer(api);
  return useSyncExternalStore(subscribe, read, read);
};

/**
 * Whether the page's layout has landed its first arrangement in the viewer dock, or has none to land
 * (`viewerArranged`); without a layout actor the dock is arranged at once.
 */
const useViewerArranged = (): boolean => {
  // oxlint-disable-next-line typescript/no-unnecessary-condition -- The optional workspace is absent in shared-profile embeds.
  const layoutController = useProjectWorkspace({ enableNoContext: true })?.layoutController;
  const subscribe = useCallback(
    (onChange: () => void) => layoutController?.subscribe(onChange) ?? (() => undefined),
    [layoutController],
  );
  const read = (): boolean => layoutController?.viewerArranged?.() ?? true;
  return useSyncExternalStore(subscribe, read, read);
};

/**
 * The commit report of the viewer dock's empty state or launcher (E2c): it ends the viewer unit when the dock shows no
 * view, since nothing heavy will mount, but only once the layout has arranged the dock. Before that the dock is empty
 * because the record's arrangement has not landed, and only a canvas's first frame ends the unit.
 *
 * @param api - The viewer dock.
 * @param source - What reports, for the unit's end mark.
 * @returns The ref callback for a hidden element, or `undefined` without a fold.
 * @internal
 */
export const useEmptyDockCommitRef = (
  api: Pick<DockviewApi, 'panels' | 'onDidLayoutChange'>,
  source: string,
  // oxlint-disable-next-line no-restricted-types -- React passes null to a ref callback on detach.
): ((element: HTMLElement | null) => void) | undefined => {
  const isArranged = useViewerArranged();
  const showsViewer = useDockShowsViewer(api);
  return useAdmissionCommitRef(isArranged && !showsViewer ? viewerUnit : noUnits, source);
};

/*
 * The empty state's or launcher's commit report, rendered only with a fold: with the flag off the dock reads neither
 * the workspace nor the layout for it.
 */
function EmptyDockReport({
  api,
  source,
}: {
  readonly api: Pick<DockviewApi, 'panels' | 'onDidLayoutChange'>;
  readonly source: string;
}): React.JSX.Element | undefined {
  const commitRef = useEmptyDockCommitRef(api, source);
  return commitRef === undefined ? undefined : <span hidden ref={commitRef} />;
}

/**
 * The viewer's frame until its chunk is in: the pane's own box, busy. While the project opens it keeps the open's one
 * status where the workspace frame drew it, on the open's clock (Progressive Loading Policy rules 16 and 17), so the
 * pill neither leaves nor starts over when the live pane takes the frame's place. A viewer a person opens later shows
 * the box alone. Not live: the route speaks for the open (rule 22).
 */
export function ViewerFrame(): React.JSX.Element {
  const open = useContext(openWaitContext);
  const { startedAt } = useOpenWaitStart(true);
  const isOpenWait = open !== undefined && startedAt <= open.startedAt;
  return (
    <div aria-busy='true' data-slot='viewer-frame' className='relative size-full'>
      {isOpenWait ? (
        <div className='absolute top-1/2 right-2 left-2 mx-auto flex w-fit max-w-full -translate-y-1/2'>
          <OpeningPill startedAt={startedAt} />
        </div>
      ) : null}
    </div>
  );
}

type ViewerNewTabParameters = { mode: 'launcher' };

/** A view, not a launcher: what a phone's stage may show (Rule 14). */
const isViewPanel = (panel: Readonly<{ params?: unknown }>): boolean => isViewerPanelParameters(panel.params);
type ViewerProfile = 'editor' | 'shared';

function getDragDataTransfer(event: DragEvent | PointerEvent): DataTransfer | undefined {
  return 'dataTransfer' in event ? (event.dataTransfer ?? undefined) : undefined;
}

/**
 * Viewer panel component rendered inside each Dockview panel. Exported for its admission test only.
 *
 * @internal
 */
export function ViewerPanel({
  properties,
  profile,
}: {
  readonly properties: IDockviewPanelProps<ViewerPanelParameters>;
  readonly profile: ViewerProfile;
}): React.JSX.Element | undefined {
  const { viewId, entryPath } = properties.params;
  const viewerAnchor = useTourAnchor('viewer');
  const subscribeVisibility = useCallback(
    (onChange: () => void) => {
      const subscription = properties.api.onDidVisibilityChange(onChange);
      return () => {
        subscription.dispose();
      };
    },
    [properties.api],
  );
  const isVisible = useSyncExternalStore(
    subscribeVisibility,
    () => properties.api.isVisible,
    () => true,
  );
  /* The viewer's first frame waits for layout-ready (#2293). A project's layout record is applied the moment its dock
   * attaches, which on a return to a live project is before the lanes are laid out: the panel is then at Dockview's
   * 100 px minimum inside a 1 px lane, and a canvas mounted there takes that box's aspect and keeps it for frames after
   * the lanes settle. Until then the panel shows the viewer's frame, which has no size of its own to keep. */
  const isLayoutReady = useWorkspaceLayoutReady();
  /* E2c (`admissionOrder` flag): the viewer is one heavy unit the admission fold admits; without the flag, `open`. Its
   * canvas's first presented frame ends the unit (the runtime's admission facts child), not this pane's mount. */
  const admission = useAdmissionGate('viewer');
  /* The stage publishes its width tier from the sizes Dockview lays the panel out at, so it is no query container
   * (R2, I3): a divider step that crosses no tier boundary writes nothing. */
  const panelApi = properties.api;
  const attachViewer = useCallback(
    // oxlint-disable-next-line no-restricted-types -- React's ref callback type admits null.
    (element: HTMLDivElement | null) => {
      if (element === null) {
        return undefined;
      }
      const removeAnchor = viewerAnchor(element);
      publishViewerWidth(element, panelApi.width);
      const subscription = panelApi.onDidDimensionsChange(({ width }) => {
        publishViewerWidth(element, width);
      });
      return () => {
        subscription.dispose();
        removeAnchor?.();
      };
    },
    [panelApi, viewerAnchor],
  );
  if (!isVisible) {
    return undefined;
  }
  if (admission === 'chunkFailed') {
    return <ViewerChunkFailed />;
  }
  return isLayoutReady && admission === 'open' ? (
    /* The product tour's Look around tip hangs from this viewer's corner; the first viewer on the page is used. */
    <div ref={attachViewer} className='size-full'>
      <ViewerChunkBoundary>
        <Suspense fallback={<ViewerFrame />}>
          <ChatViewer viewId={viewId} entryPath={entryPath} panelApi={properties.api} profile={profile} />
        </Suspense>
      </ViewerChunkBoundary>
    </div>
  ) : (
    <ViewerFrame />
  );
}

/**
 * The viewer's failure when its chunk could not load (E2c rule 4: the viewer unit fails at once on a failed chunk), in
 * the pane's own box rather than a blank pane. A realm keeps a module that failed to load (`loadCode`), so the way back
 * is a reload, which the page's recovery may already be offering. Offline a reload fetches nothing new: the owner
 * decides at render with the network read now (WP4, O4), and the pane shows the offline words with Try again waiting
 * for the network.
 */
function ViewerChunkFailed(): React.JSX.Element {
  const isOnline = useNetworkConnectivity();
  // The admission fold reports that the chunk failed, not its rejection, so the owner is asked without one.
  const isOffline = readCodeLoadFailureOutcome(undefined, isOnline) === 'offline';
  return (
    <PanelEmptyState
      role='alert'
      data-slot='viewer-chunk-failed'
      icon={isOffline ? WifiOff : AlertTriangle}
      title={isOffline ? codeNotOnDeviceCopy[0] : "Couldn't load the viewer"}
      description={isOffline ? codeNotOnDeviceCopy[1] : 'Reload the page to try again.'}
    >
      <Button
        variant='outline'
        size='sm'
        disabled={isOffline}
        onClick={() => {
          globalThis.location.reload();
        }}
      >
        {isOffline ? offlineRetryLabel : 'Reload'}
      </Button>
    </PanelEmptyState>
  );
}

/**
 * The viewer's chunk failure caught in its own pane (E2c rule 4), when no admission fold reports it: the pane's lazy
 * import rejects (`lazyCode` keeps the rejection), and without this boundary the failure reached the route's error
 * page ("Something went wrong") in place of the whole workspace. That is the fill window offline (offline PWA
 * blueprint revision 6, OW3): the project's open code is stored and the viewer's chunk not yet, so the pane says the
 * code is not on this device (WP4). The page's recovery already heard of the failure (`loadCode`). Any other error
 * passes on to the route's boundary.
 */
class ViewerChunkBoundary extends Component<{ readonly children: ReactNode }, { readonly failure: unknown }> {
  public static getDerivedStateFromError(failure: unknown): { readonly failure: unknown } {
    return { failure };
  }

  public override state: { readonly failure: unknown } = { failure: undefined };

  public override render(): ReactNode {
    const { failure } = this.state;
    if (failure === undefined) {
      return this.props.children;
    }
    if (!isCodeLoadFailure(failure)) {
      throw failure instanceof Error ? failure : new Error('The viewer pane failed', { cause: failure });
    }
    return <ViewerChunkFailed />;
  }
}

export function createViewerNewTab({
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
    title: 'Viewer',
    params: { mode: 'launcher' },
    ...(group ? { position: { direction: 'within', referenceGroup: group } } : {}),
  });
}

export function replaceViewerNewTabWithFile({
  api,
  placeholderId,
  path,
  viewId = generateWorkbenchViewId(),
  onViewCreated,
}: {
  readonly api: DockviewApi;
  readonly placeholderId: string;
  readonly path: string;
  readonly viewId?: WorkbenchViewId;
  readonly onViewCreated: (viewId: WorkbenchViewId, path: string) => void;
}): void {
  const placeholder = api.panels.find((panel) => panel.id === placeholderId);
  if (!placeholder) {
    return;
  }

  const { group } = placeholder.api;
  const index = group.panels.findIndex((panel) => panel.id === placeholderId);
  api.addPanel({
    id: viewId,
    component: 'viewer',
    title: path.split('/').pop() ?? path,
    params: { viewId, entryPath: path },
    position: { direction: 'within', referenceGroup: group, ...(index === -1 ? {} : { index }) },
  });
  onViewCreated(viewId, path);
  placeholder.api.close();
}

export function handleViewerDrop<Source>({
  event,
  getViewSource,
  onViewCreated,
}: {
  readonly event: DockviewDidDropEvent;
  /** The view a new one is made from, read when the view is made. */
  readonly getViewSource: () => Source;
  readonly onViewCreated: (viewId: WorkbenchViewId, entryPath: string, source: Source) => void;
}): void {
  const dataTransfer = getDragDataTransfer(event.nativeEvent);
  const addViewer = (entryPath: string): void => {
    const viewId = generateWorkbenchViewId();
    event.api.addPanel({
      id: viewId,
      component: 'viewer',
      title: entryPath.split('/').pop() ?? entryPath,
      params: { viewId, entryPath },
      position: {
        direction: positionToDirection(event.position),
        referenceGroup: event.group ?? undefined,
      },
    });
    onViewCreated(viewId, entryPath, getViewSource());
  };

  const editorData = dataTransfer?.getData(tauEditorPanelDragMime);
  if (editorData) {
    try {
      const { filePath } = JSON.parse(editorData) as { filePath?: string };
      if (filePath) {
        addViewer(filePath);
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
  const filePath = paths[0];
  if (!filePath) {
    return;
  }

  const existing = event.group?.panels.find(
    (panel) => (panel.params as ViewerPanelParameters | undefined)?.entryPath === filePath,
  );
  if (existing) {
    existing.api.setActive();
    return;
  }
  addViewer(filePath);
}

/**
 * Empty state shown when all viewer panels have been closed.
 */
export type ViewerSelectableFile = Pick<FileEntry, 'name' | 'path'> & { readonly size?: number };

export const viewerExcludedSourceSuffixes = ['.geospec.ts', '.geospec.js'] as const;

const isProjectViewerEntry = (entry: Pick<FileEntry, 'provenance'>): boolean =>
  entry.provenance === undefined || entry.provenance.source === 'project';

const isViewerSourcePath = (path: string, capabilities: Pick<CapabilitiesManifest, 'registrations'>): boolean =>
  !viewerExcludedSourceSuffixes.some((suffix) => path.toLowerCase().endsWith(suffix)) &&
  capabilities.registrations.some(
    (registration) => registration.kind === 'kernel' && sourcePathMatchesExtensions(path, registration.extensions),
  );

/** A file entry as the tree or the project search answers it: enough to decide whether the viewer opens it. */
type ViewerCandidateEntry = Pick<FileEntry, 'type' | 'path' | 'name' | 'size' | 'provenance'>;

export const listViewerSelectableFiles = (
  entries: Iterable<ViewerCandidateEntry>,
  capabilities: Pick<CapabilitiesManifest, 'registrations'>,
): ViewerSelectableFile[] =>
  [...new Map([...entries].map((entry) => [entry.path, entry])).values()]
    .filter(
      (entry) => entry.type === 'file' && isProjectViewerEntry(entry) && isViewerSourcePath(entry.path, capabilities),
    )
    .map(({ name, path, size }) => ({ name, path, size }))
    .sort((a, b) => a.path.localeCompare(b.path));

/** How many files one extension's search lists for an empty viewer; the picker scrolls past ten. */
const viewerSourceSearchLimit = 200;

/**
 * The project's viewer source files, from the project's authority rather than the lazy tree: the tree holds only the
 * directories someone has expanded, so a file under a collapsed folder would be missing from an empty viewer.
 *
 * @param tree - The project's file tree service.
 * @param capabilities - The runtime's registrations; kernel extensions decide what the viewer opens.
 * @returns Every viewer source file the searches found, in path order.
 */
export async function listViewerSourceFiles(
  tree: Pick<FileTreeService, 'searchFiles'>,
  capabilities: Pick<CapabilitiesManifest, 'registrations'>,
): Promise<ViewerSelectableFile[]> {
  const extensions = capabilities.registrations.flatMap((registration) =>
    registration.kind === 'kernel' ? registration.extensions : [],
  );
  // A name glob per extension, at any depth; a wildcard kernel takes every file.
  const queries = extensions.includes('*') ? [''] : [...new Set(extensions.map((extension) => `*.${extension}`))];
  const results = await Promise.all(
    queries.map(async (query) =>
      tree.searchFiles(query, { maxResults: viewerSourceSearchLimit, includeDirectories: false }),
    ),
  );
  return listViewerSelectableFiles(results.flat(), capabilities);
}

/** Browse and search the project's authority, including directories the visible tree has never expanded. */
export function createViewerFileDataSource(
  tree: Pick<FileTreeService, 'listDirectory' | 'searchFilesDebounced' | 'getTreeSnapshot'> | undefined,
  capabilities: Pick<CapabilitiesManifest, 'registrations'> | undefined,
  revision = 0,
): FileSelectorDataSource & { readonly revision: number } {
  return {
    revision,
    async loadDirectory(path) {
      if (!tree || !capabilities) {
        return [];
      }
      const entries = await tree.listDirectory(path);
      const snapshot = tree.getTreeSnapshot();
      return entries.filter(
        (entry) =>
          isProjectViewerEntry(snapshot.get(entry.path) ?? {}) &&
          (entry.isFolder || isViewerSourcePath(entry.path, capabilities)),
      );
    },
    async searchFiles(query) {
      if (!tree || !capabilities) {
        return [];
      }
      const entries = await tree.searchFilesDebounced(query, {
        maxResults: 100,
        includeDirectories: false,
        caller: 'quick-open',
      });
      if (entries.length === 100) {
        throw new Error('Refine your search or browse folders to see supported files.');
      }
      return entries
        .filter(
          (entry) =>
            entry.type === 'file' && isProjectViewerEntry(entry) && isViewerSourcePath(entry.path, capabilities),
        )
        .map(({ name, path, size }) => ({ name, path, size, isFolder: false }));
    },
  };
}

function useViewerCapabilities() {
  const { geometryUnits, mainEntryPath } = useProject();
  return useSelector(geometryUnits.get(mainEntryPath), (state) => state?.context.capabilities);
}

function useViewerFileDataSource(): FileSelectorDataSource {
  const tree = useOptionalFileManager()?.treeService;
  const capabilities = useViewerCapabilities();
  const revision = useSyncExternalStore(
    useCallback((listener: () => void) => tree?.subscribeTree(listener) ?? (() => undefined), [tree]),
    useCallback(() => tree?.completeTreeVersion ?? 0, [tree]),
    () => 0,
  );
  return useMemo(() => createViewerFileDataSource(tree, capabilities, revision), [tree, capabilities, revision]);
}

function useViewerSelectableFiles(): ViewerSelectableFile[] | undefined {
  const tree = useOptionalFileManager()?.treeService;
  const capabilities = useViewerCapabilities();
  const revision = useSyncExternalStore(
    useCallback((listener: () => void) => tree?.subscribeTree(listener) ?? (() => undefined), [tree]),
    useCallback(() => tree?.completeTreeVersion ?? 0, [tree]),
    () => 0,
  );
  const [listed, setListed] = useState<ViewerSelectableFile[]>();

  useEffect(() => {
    if (!tree || !capabilities) {
      return undefined;
    }
    const superseded = new AbortController();
    // A search answers the tree revision it started on; a later revision runs its own.
    const isCurrent = (): boolean => !superseded.signal.aborted && tree.completeTreeVersion === revision;
    // async-iife: bootstrap -- An effect cannot await the project search.
    void (async () => {
      try {
        const files = await listViewerSourceFiles(tree, capabilities);
        if (isCurrent()) {
          setListed(files);
        }
      } catch {
        if (isCurrent()) {
          setListed([]);
        }
      }
    })();
    return () => {
      superseded.abort();
    };
  }, [tree, capabilities, revision]);

  // A list for an older tree is kept while the next search runs, so the picker does not flash back to loading.
  return capabilities ? listed : undefined;
}

export function ViewerEmptyFilePicker({
  files,
  onSelect,
  onClose,
  closeLabel = 'Close tab',
}: {
  readonly files: readonly ViewerSelectableFile[] | undefined;
  readonly onSelect: (path: string) => void;
  readonly onClose?: () => void;
  readonly closeLabel?: string;
}): React.JSX.Element {
  const isScrollable = (files?.length ?? 0) >= 10;
  /* A phone's stage has no tabs or splits to close (Rule 14, wording item 13): a view closes from its actions page. */
  const isMobile = useIsMobile();

  return (
    <div className='flex w-full max-w-lg flex-col gap-2'>
      {files === undefined ? (
        <p className='px-3 py-2 text-center text-xs text-muted-foreground'>Loading runtime formats…</p>
      ) : files.length === 0 ? (
        <p className='px-3 py-2 text-center text-xs text-muted-foreground'>No runtime-supported viewer files found.</p>
      ) : (
        <div
          data-testid='viewer-empty-file-list'
          className={
            isScrollable
              ? 'flex max-h-[clamp(4rem,calc(100cqh-8rem),22rem)] flex-col gap-2 overflow-y-auto pr-1'
              : 'flex flex-col gap-2'
          }
        >
          {files.map((file) => (
            <DockviewEmptyAction
              key={file.path}
              title={file.path}
              onClick={() => {
                onSelect(file.path);
              }}
            >
              <FileExtensionIcon filename={file.name} className='size-3.5 shrink-0' />
              <span className='truncate'>{file.name}</span>
              <span aria-hidden className='ml-auto text-xs text-muted-foreground'>
                Open
              </span>
            </DockviewEmptyAction>
          ))}
        </div>
      )}
      {onClose && !isMobile ? (
        <DockviewEmptyCloseAction onClick={onClose}>{closeLabel}</DockviewEmptyCloseAction>
      ) : null}
    </div>
  );
}

function ViewerEmptyState({
  containerApi,
  group,
  placeholderId,
  onClose,
  closeLabel,
}: {
  readonly containerApi: DockviewApi;
  readonly group?: DockviewGroupPanel;
  readonly placeholderId?: string;
  readonly onClose?: () => void;
  readonly closeLabel?: string;
}): React.JSX.Element {
  const { projectRef, entriesRecord } = useProject();
  const viewCommands = useWorkbenchViewCommands();
  const files = useViewerSelectableFiles();

  const handleSelect = useCallback(
    (path: string) => {
      const onViewCreated = (viewId: WorkbenchViewId, entryPath: string): void => {
        void viewCommands.edit(viewId, (current) => current ?? newViewRecord(entryPath));
        projectRef.send({
          type: 'createGeometryUnit',
          entryPath,
          operationTimeout: entriesRecord?.entries[entryPath]?.renderTimeout,
        });
      };

      if (placeholderId) {
        replaceViewerNewTabWithFile({ api: containerApi, placeholderId, path, onViewCreated });
        return;
      }

      const viewId = generateWorkbenchViewId();
      containerApi.addPanel({
        id: viewId,
        component: 'viewer',
        title: path.split('/').pop() ?? path,
        params: { viewId, entryPath: path },
        ...(group ? { position: { direction: 'within', referenceGroup: group } } : {}),
      });
      onViewCreated(viewId, path);
    },
    [containerApi, entriesRecord, group, placeholderId, projectRef, viewCommands],
  );

  return (
    <PanelEmptyState
      icon={Box}
      title='Choose a file to view'
      description='Select a design file below, or drag one here from the file tree'
    >
      <ViewerEmptyFilePicker files={files} onSelect={handleSelect} onClose={onClose} closeLabel={closeLabel} />
    </PanelEmptyState>
  );
}

/** Whether the layout record's first read has settled; without a project layout there is nothing to wait for. */
function useLayoutReadSettled(): boolean {
  // oxlint-disable-next-line typescript/no-unnecessary-condition -- The optional workspace is absent in shared-profile embeds.
  const layoutController = useProjectWorkspace({ enableNoContext: true })?.layoutController;
  return useSyncExternalStore(
    useCallback(
      (listener: () => void) => layoutController?.subscribe(listener) ?? (() => undefined),
      [layoutController],
    ),
    () => layoutController?.ready() ?? true,
    () => layoutController?.ready() ?? true,
  );
}

/**
 * The dock's empty state. Before the layout record's first read settles the dock is empty only because the record has
 * not arranged it yet, so it shows nothing in place rather than offering a file choice the record is about to make
 * (A8d, staging M2). Once the read settles, an empty group is really empty.
 */
function ViewerWatermark({ containerApi, group }: IWatermarkPanelProps): React.JSX.Element | undefined {
  const isSettled = useLayoutReadSettled();
  /* E2c: an arranged dock that shows no view has nothing heavy to mount, so its empty state ends the viewer unit. */
  const hasFold = useAdmissionKit() !== undefined;
  if (!isSettled) {
    return undefined;
  }
  return (
    <>
      {hasFold ? <EmptyDockReport api={containerApi} source='dock.empty' /> : null}
      <ViewerEmptyState
        containerApi={containerApi}
        group={group as DockviewGroupPanel | undefined}
        closeLabel='Close split'
        onClose={
          group && containerApi.groups.length > 1
            ? () => {
                group.api.close();
              }
            : undefined
        }
      />
    </>
  );
}

function ViewerNewTabPanel(properties: IDockviewPanelProps<ViewerNewTabParameters>): React.JSX.Element {
  /* E2c: as the watermark, a launcher ends the viewer unit when the dock shows no view beside it. */
  const hasFold = useAdmissionKit() !== undefined;
  return (
    <>
      {hasFold ? <EmptyDockReport api={properties.containerApi} source='dock.launcher' /> : null}
      <ViewerEmptyState
        containerApi={properties.containerApi}
        group={properties.api.group}
        placeholderId={properties.api.id}
        onClose={() => {
          properties.api.close();
        }}
      />
    </>
  );
}

/**
 * The record of a view made from another (onboarding blueprint, V8). With a source, the source's own file values for
 * the inheritable leaves, its grid unit included, so a leaf it sets stays set and a leaf it inherits keeps inheriting;
 * its camera, section and measurements stay behind, because they belong to the geometry they were made through. With
 * none, the format values.
 *
 * @param entryPath - The entry the new view renders.
 * @param source - The view it is made from, if a viewer is active.
 * @returns The new record.
 */
export const newViewRecordFrom = (entryPath: string, source: WorkbenchView | undefined): WorkbenchView => {
  if (!source) {
    return newViewRecord(entryPath);
  }
  const { cameraView: _camera, ...settings } = graphicsSettingsForView(source);
  return withViewField(newViewRecord(entryPath, settings), 'grid.unit', source.grid.unit);
};

/* Put a view's exceptions back to `leaves`, as they were before a copy onto it. */
const restoreViewExceptions = (
  projectId: WorkingCopyId,
  viewId: WorkbenchViewId,
  leaves: readonly ViewFieldPath[],
): void => {
  viewExceptions.clearView(projectId, viewId);
  for (const leaf of leaves) {
    viewExceptions.add(projectId, viewId, leaf);
  }
};

/**
 * Write the record of a view made from `source`: this device's exceptions for the source are copied to the new id
 * first, so the new view reads as set exactly where the source does, then the record is created if it is missing.
 * When the copy is not saved, no record is written; when the record is not written after the copy saved, the new id's
 * exceptions are put back as they were.
 *
 * @param input - The project, the new view, its entry, the view it is made from and the record store's edit.
 * @returns Whether both the exceptions (when there is a source) and the record were saved.
 */
export const recordNewView = async ({
  projectId,
  viewId,
  entryPath,
  source,
  edit,
}: Readonly<{
  projectId: WorkingCopyId;
  viewId: WorkbenchViewId;
  entryPath: string;
  source: ViewSource | undefined;
  edit: (viewId: WorkbenchViewId, change: (current: WorkbenchView | undefined) => WorkbenchView) => Promise<boolean>;
}>): Promise<boolean> => {
  const write = async (): Promise<boolean> =>
    edit(viewId, (current) => current ?? newViewRecordFrom(entryPath, source?.record));
  if (!source) {
    return write();
  }
  const prior = exceptionsForView(viewExceptionsStore.read(), projectId, viewId);
  if (viewExceptions.copy(projectId, source.viewId, viewId) !== 'saved') {
    return false;
  }
  let saved = false;
  try {
    saved = await write();
    return saved;
  } finally {
    if (!saved) {
      restoreViewExceptions(projectId, viewId, prior);
    }
  }
};

function ViewerLeftActions(properties: IDockviewHeaderActionsProps): React.JSX.Element {
  const fileSelectorDataSource = useViewerFileDataSource();

  return (
    <DockviewLeftActions
      {...properties}
      fileSelectorDataSource={fileSelectorDataSource}
      onDidSplit={(group) => {
        createViewerNewTab({ api: properties.containerApi, group });
      }}
    />
  );
}

/** Palette actions follow the active Dockview panel and the build's current offers. */
export function ViewerProjectionCommandItems({
  cadActor,
  viewId,
  entryPath,
}: {
  readonly cadActor: ActorRefFrom<typeof cadMachine>;
  readonly viewId: WorkbenchViewId;
  readonly entryPath: string;
}): undefined {
  const evaluation = useSelector(cadActor, selectCadEvaluation);
  const viewCommands = useWorkbenchViewCommands();
  useCommandPaletteItems(
    'viewer-projections',
    (): CommandPaletteItem[] =>
      evaluation?.success && evaluation.views.length > 1
        ? evaluation.views.flatMap((view): CommandPaletteItem[] => [
            {
              id: `show-view-${view.id}`,
              label: `Show ${view.title}`,
              detail: entryPath,
              group: 'Viewer',
              icon: <Box />,
              action: () => {
                setLocalInstanceChoice(viewId, undefined);
                chooseProjection({ viewCommands, viewId, entryPath, evaluation, nextId: view.id });
              },
            },
          ])
        : [],
    [entryPath, evaluation, viewCommands, viewId],
  );
  return undefined;
}

export function ViewerRightActions(properties: IDockviewHeaderActionsProps): React.JSX.Element {
  return <ProjectWorkspaceActions {...properties} />;
}

/** The mounted viewer's fresh-view command and its runtime-supported project files. */
export type ViewerFileActions = Readonly<{
  openFile: (path: string) => void;
  dataSource: FileSelectorDataSource;
}>;

/** What a viewer dock hands itself to: the project's layout, or on a page without one, its editor. */
type ViewerDockHost = Readonly<{
  send: (event: ViewerDockReady | ViewerDockReleased) => void;
  getSnapshot: () => { children: Readonly<Record<string, unknown>> };
}>;

/**
 * Hand the viewer's Dockview to its adapter (D11): the dock's ref callback sends `dockReady` once Dockview's `onReady`
 * gave it an api, then `attach` to the adapter the host spawned, once that step has returned and the layout is idle
 * (A8c's handover); its cleanup sends `dockReleased`. The host spawns and stops the adapter, so the component starts
 * and stops nothing (I1). A new host, api or port hands the dock over again; a release names its mount.
 *
 * @param host - The project's layout, or its editor on a page without one.
 * @param handover - The Dockview api, once `onReady` gave it, with the adapter's ports.
 * @returns The ref callback for the dock's box.
 */
function useViewerDockRef(
  host: ViewerDockHost,
  handover: Readonly<{ api: DockviewApi; ports: ViewerAdapterPorts }> | undefined,
  // oxlint-disable-next-line typescript/no-restricted-types -- React passes a ref callback `null` on detach.
): (element: HTMLDivElement | null) => (() => void) | undefined {
  const dockId = useId();
  return useCallback(
    // oxlint-disable-next-line typescript/no-restricted-types -- React passes a ref callback `null` on detach.
    (element: HTMLDivElement | null): (() => void) | undefined => {
      if (element === null || handover === undefined) {
        return undefined;
      }
      const { api, ports } = handover;
      host.send({ type: 'dockReady', adapter: 'viewer', dockId, api, ports });
      selectViewerDockAdapter(host, dockId)?.send({ type: 'attach' });
      return () => {
        host.send({ type: 'dockReleased', adapter: 'viewer', dockId });
      };
    },
    [dockId, handover, host],
  );
}

/**
 * The layout port the viewer adapter speaks to: the page's controller, on the editor profile of a page whose controller
 * offers viewer intents.
 *
 * @param controller - The page's layout controller, if the viewer speaks to one.
 * @returns The port, stable while the controller is.
 */
function useViewerLayoutPort(controller: WorkbenchLayoutController | undefined): ViewerAdapterPorts['layout'] {
  /* A phone never writes the saved arrangement (Rule 14): it writes the views a person opened or closed, with the
   * desktop arrangement kept around them. One keeper for the dock's life, told as the window crosses `md`, so the port
   * and the adapter it was handed to stay. */
  const [arrangement] = useState(() => keepPhoneArrangement<ViewerTab>('views'));
  const isMobile = useIsMobile();
  useEffect(() => {
    arrangement.setPhone(isMobile);
  }, [arrangement, isMobile]);
  return useMemo(() => {
    const connectViewerIntents = controller?.connectViewerIntents;
    const requestViewerFile = controller?.requestViewerFile;
    if (controller === undefined || connectViewerIntents === undefined || requestViewerFile === undefined) {
      return undefined;
    }
    return {
      registerViewer: (apply) =>
        controller.registerViewer((node, applied) => {
          arrangement.shown(node);
          apply(node, applied);
        }),
      personViewerChanged: (node) => {
        controller.personViewerChanged(arrangement.report(node));
      },
      connectViewerIntents: (open) =>
        connectViewerIntents((entryPath) => {
          const node = open(entryPath);
          return node === undefined ? undefined : arrangement.report(node);
        }),
      requestViewerFile,
    };
  }, [arrangement, controller]);
}

/**
 * The handover a viewer dock makes once Dockview gave it an api: the api and the adapter's ports. Each handover gets
 * its own facts port, made from this render's facts: the dock's ref hands the adapter over and attaches it before the
 * component's layout effects run, so a port fed only from them would attach a re-handed adapter on the previous
 * commit's facts. A layout effect then keeps it current.
 *
 * @param api - The Dockview api, once `onReady` gave it.
 * @param facts - What the page's tree owns, this render.
 * @param ports - The adapter's other ports.
 * @returns The handover, or `undefined` before Dockview is ready.
 */
function useViewerHandover(
  api: DockviewApi | undefined,
  facts: ViewerAdapterFacts,
  { profile, projectId, project, layout }: Omit<ViewerAdapterPorts, 'facts'>,
): Readonly<{ api: DockviewApi; ports: ViewerAdapterPorts; facts: ViewerAdapterFactsPort }> | undefined {
  const handover = useMemo(() => {
    if (api === undefined) {
      return undefined;
    }
    const port = createViewerAdapterFactsPort(facts);
    return { api, ports: { profile, projectId, project, layout, facts: port }, facts: port };
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- New facts feed the port; only a new handover makes one.
  }, [api, layout, profile, project, projectId]);
  useLayoutEffect(() => {
    handover?.facts.set(facts);
  }, [facts, handover]);
  return handover;
}

/**
 * ViewerDockview
 *
 * DockviewReact wrapper for the geometry viewer area. Provides:
 * - Tab support with file names as tab titles
 * - Split-view via drag-to-split
 * - Layout save/restore via EditorState persistence
 * - External file drops from the file tree
 * - Actor reconciliation on layout restore
 */
export const ViewerDockview = memo(function ({
  profile = 'editor',
  onApiChange,
  onFileActionsChange,
}: {
  readonly profile?: ViewerProfile;
  /** Exposes the mounted viewer for a host-owned view selector; clears it on teardown. */
  readonly onApiChange?: (api: DockviewApi | undefined) => void;
  /** Registers the same fresh-view action used by the desktop file picker; clears it on teardown. */
  readonly onFileActionsChange?: (actions: ViewerFileActions | undefined) => void;
} = {}): React.JSX.Element {
  const {
    routeKey,
    projectRef,
    editorRef,
    mainEntryPath,
    viewRecords,
    entriesRecord,
    geometryUnits,
    setViewEntryPath,
  } = useProject();
  const viewCommands = useWorkbenchViewCommands();
  // oxlint-disable-next-line typescript/no-unnecessary-condition -- The optional workspace is absent in shared-profile embeds.
  const workspace = useProjectWorkspace({ enableNoContext: true });
  // oxlint-disable-next-line typescript/no-unnecessary-condition -- The optional workspace is absent in shared-profile embeds.
  const layoutController = workspace?.layoutController;
  const components = useMemo(
    () => ({
      viewer: (properties: IDockviewPanelProps<ViewerPanelParameters>) => (
        <ViewerPanel properties={properties} profile={profile} />
      ),
      newTab: ViewerNewTabPanel,
    }),
    [profile],
  );
  const fileDataSource = useViewerFileDataSource();
  const [api, setApi] = useState<DockviewApi>();
  useEffect(() => {
    onApiChange?.(api);
    return () => {
      onApiChange?.(undefined);
    };
  }, [api, onApiChange]);
  // Track the active (focused) viewer panel for settings inheritance
  const [activeViewerPanelId, setActiveViewerPanelId] = useState<string | undefined>();
  const activeViewerPanel = activeViewerPanelId
    ? api?.panels.find((panel) => panel.id === activeViewerPanelId)
    : api?.activePanel;
  const activeViewerParams =
    activeViewerPanel && isViewerPanelParameters(activeViewerPanel.params) ? activeViewerPanel.params : undefined;
  const activeViewerEntryPath = activeViewerParams?.entryPath;
  const activeViewerCadActor = activeViewerEntryPath ? geometryUnits.get(activeViewerEntryPath) : undefined;

  /**
   * Get the graphics settings to use for a new panel.
   * Inherits from the active panel's settings if available, otherwise falls back
   * to defaults. This gives new panels the same FOV, visibility toggles,
   * environment preset, etc. as what the user was just looking at.
   */
  const getViewSource = useCallback(
    (): ViewSource | undefined => viewSourceOf(activeViewerPanel, viewRecords),
    [activeViewerPanel, viewRecords],
  );

  /* A new view's record, made from the active view: its file values and grid unit, and this device's exceptions for
   * it copied first, so the new view reads as set exactly where the source does (V8). */
  const createViewRecord = useCallback(
    (viewId: WorkbenchViewId, entryPath: string, source: ViewSource | undefined): void => {
      if (profile !== 'editor') {
        return;
      }
      void recordNewView({ projectId: routeKey, viewId, entryPath, source, edit: viewCommands.edit });
    },
    [profile, routeKey, viewCommands],
  );

  /* What the viewer adapter reads from this tree (A8d): fed as a value before any passive effect of the commit runs.
   * The adapter, a child of the project's layout, holds the Dockview and does everything over time. */
  const projectIsReady = useSelector(projectRef, (state) => state.matches('ready'));
  const availability = useModelAvailability();
  const adapterLayout = useViewerLayoutPort(profile === 'editor' ? layoutController : undefined);
  const adapterFacts = useMemo(
    (): ViewerAdapterFacts => ({
      /* The view is admitted once the project is on this device, and through a check of its model files (A15e). */
      admitsView: projectIsReady && (availability === 'ready' || isModelFilesWait(availability)),
      admitsGeometry: projectIsReady && availability === 'ready',
      mainEntryPath,
      viewRecords,
      entriesRecord,
      geometryUnits,
      viewCommands,
      setViewEntryPath,
      createViewRecord,
    }),
    [
      projectIsReady,
      availability,
      mainEntryPath,
      viewRecords,
      entriesRecord,
      geometryUnits,
      viewCommands,
      setViewEntryPath,
      createViewRecord,
    ],
  );
  const handover = useViewerHandover(api, adapterFacts, {
    profile,
    projectId: routeKey,
    project: projectRef,
    layout: adapterLayout,
  });
  // The layout runs the adapter on a page with one; elsewhere (a shared embed, a project without a layout) the editor
  // does (programme control, 2026-11-14).
  const dockRef = useViewerDockRef(workspace?.layout ?? editorRef, handover);

  // Track active viewer panel for settings inheritance
  useEffect(() => {
    if (!api) {
      return;
    }

    const disposable = api.onDidActivePanelChange((event) => {
      const { panel } = event;
      setActiveViewerPanelId(panel && isViewerPanelParameters(panel.params) ? panel.id : undefined);
    });

    return () => {
      disposable.dispose();
    };
  }, [api]);

  // Tag outgoing tab drags with the viewer MIME so the editor can identify them
  useEffect(() => {
    if (!api) {
      return;
    }

    const disposable = api.onWillDragPanel((event) => {
      const entryPath = (event.panel.params as ViewerPanelParameters | undefined)?.entryPath;
      const dataTransfer = getDragDataTransfer(event.nativeEvent);
      if (entryPath) {
        dataTransfer?.setData(tauViewerPanelDragMime, JSON.stringify({ entryPath }));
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
      if (panelData ?? types?.includes(tauEditorPanelDragMime)) {
        event.accept();
      }
    });

    return () => {
      disposable.dispose();
    };
  }, [api]);

  // Handle ready event: seed a shared page's one viewer; the dock's ref then hands the Dockview to its adapter (D11).
  const onReady = useCallback(
    (event: DockviewReadyEvent) => {
      const dockApi = event.api;
      setApi(dockApi);
      if (profile === 'shared') {
        const viewId = generateWorkbenchViewId();
        // The shared page's seed is the app's, not the person's: Dockview does not announce it.
        changeQuietly(dockApi, () => {
          dockApi.addPanel({
            id: viewId,
            component: 'viewer',
            title: mainEntryPath || 'Viewer',
            params: { viewId, entryPath: mainEntryPath || undefined },
          });
        });
      }
      ensureViewerGroup(dockApi);
    },
    [mainEntryPath, profile],
  );

  // Handle external file drops and cross-dockview editor panel drops
  const onDidDrop = useCallback(
    (event: DockviewDidDropEvent) => {
      handleViewerDrop({
        event,
        getViewSource,
        onViewCreated: (viewId, entryPath, source) => {
          createViewRecord(viewId, entryPath, source);
          projectRef.send({
            type: 'createGeometryUnit',
            entryPath,
            operationTimeout: entriesRecord?.entries[entryPath]?.renderTimeout,
          });
        },
      });
    },
    [createViewRecord, entriesRecord, getViewSource, projectRef],
  );

  // Open-file action: add a new viewer panel in the same group
  const handleOpenFile = useCallback(
    (path: string, group: DockviewGroupPanel | undefined, containerApi: DockviewApi) => {
      const viewId = generateWorkbenchViewId();
      const fileName = path.split('/').pop() ?? path;

      containerApi.addPanel({
        id: viewId,
        component: 'viewer',
        title: fileName,
        params: { viewId, entryPath: path },
        ...(group ? { position: { direction: 'within', referenceGroup: group } } : {}),
      });

      createViewRecord(viewId, path, getViewSource());

      projectRef.send({
        type: 'createGeometryUnit',
        entryPath: path,
        operationTimeout: entriesRecord?.entries[path]?.renderTimeout,
      });
    },
    [createViewRecord, entriesRecord, getViewSource, projectRef],
  );

  useEffect(() => {
    onFileActionsChange?.(
      api
        ? {
            openFile: (path) => {
              handleOpenFile(path, api.activeGroup ?? api.groups[0], api);
            },
            dataSource: fileDataSource,
          }
        : undefined,
    );
    return () => {
      onFileActionsChange?.(undefined);
    };
  }, [api, fileDataSource, handleOpenFile, onFileActionsChange]);

  return (
    <DockviewFileActionProvider value={handleOpenFile}>
      {profile === 'editor' && activeViewerParams && activeViewerEntryPath && activeViewerCadActor ? (
        <ViewerProjectionCommandItems
          cadActor={activeViewerCadActor}
          viewId={activeViewerParams.viewId}
          entryPath={activeViewerEntryPath}
        />
      ) : null}
      <div ref={dockRef} data-slot='viewer-dock' className='relative size-full'>
        {/* D1: phones keep the mounted viewer and its file state; under `md` the shared wrapper hides the tab strip and
            shows one view (Rule 14): a launcher gives way to the most recent view. */}
        <Dockview
          components={components}
          noPanelsOverlay='emptyGroup'
          defaultTabComponent={ViewerDockviewTab}
          getTabIcon={getViewerTabIcon}
          tabLeadingIcon='viewer'
          watermarkComponent={ViewerWatermark}
          isShownOnPhones={isViewPanel}
          leftHeaderActionsComponent={ViewerLeftActions}
          prefixHeaderActionsComponent={profile === 'editor' ? ViewerChatLaneToggle : undefined}
          rightHeaderActionsComponent={profile === 'editor' ? ViewerRightActions : undefined}
          onReady={onReady}
          onDidDrop={onDidDrop}
        />
      </div>
    </DockviewFileActionProvider>
  );
});
