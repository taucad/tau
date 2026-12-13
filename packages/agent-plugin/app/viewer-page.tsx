/**
 * The Tau viewer page: one bundle, two compositions (blueprint D10, I7).
 *
 * Inline (a card in the conversation) draws the canvas and two actions; the
 * tab (Codex's thread tab, fullscreen on any host, the loopback page) is the
 * Tau workbench: a header with the file tab and the app's Share, Export and
 * workbench toggle, the app's viewer bar over the canvas with the view cube
 * top-right, and the workbench panes beside it (viewer parity R1).
 * Everything the page shows comes through the host bridge.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useActorRef, useSelector } from '@xstate/react';
import type { ActorRefFrom, SnapshotFrom } from 'xstate';
import { Box, Maximize2, MessageSquarePlus } from 'lucide-react';
import { tauViewerToolName } from '@taucad/mcp/viewer-protocol';
import type {
  TauViewerCamera,
  TauViewerEntryStatus,
  TauViewerIssue,
  TauViewerModel,
  TauViewerShowResult,
  TauViewerWorkbenchState,
} from '@taucad/mcp/viewer-protocol';
import type { Artifact } from '@taucad/runtime';
import { isKernelIssueCode } from '@taucad/runtime/types';
import type { GeometryComponentReference } from '@taucad/types';
import { Button } from '@taucad/ui/components/button';
import { KeyboardProvider } from '@taucad/ui/components/keyboard';
import { Separator } from '@taucad/ui/components/separator';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { useIsMobile } from '@taucad/ui/hooks/use-mobile';
import { cn } from '@taucad/ui/utils/cn';
import { ViewerControls } from '@taucad/viewer/cad/viewer-controls';
import { ViewerEnvironmentProvider, defaultViewerEnvironment } from '@taucad/viewer/environment/viewer-environment';
import type { ViewerEnvironment } from '@taucad/viewer/environment/viewer-environment';
import { defaultGraphicsSettings } from '@taucad/viewer/graphics/graphics-settings';
import { GraphicsProvider } from '@taucad/viewer/hooks/use-graphics';
import { graphicsMachine, selectGraphicsFramed } from '@taucad/viewer/machines/graphics.machine';
import type { GraphicsCameraRef } from '@taucad/viewer/machines/graphics.machine';
import { buildGeometryComponentReference } from '@taucad/viewer/graphics/metadata/geometry-component-reference';
import { getModelInteractionUnitState } from '@taucad/viewer/machines/model-interaction.machine';
import { ModelViewer } from '@taucad/viewer/model-viewer';
import { ToolCallError } from '#app/host-bridge.js';
import type { ChatRoute, HostBridge, HostView } from '#app/host-bridge.js';
import { loadModel } from '#app/model-loader.js';
import { chatReferenceOf } from '#app/chat-reference.js';
import { captureLiveView, startLiveLink, viewStateOf, whenDrawn } from '#app/live-link.js';
import { applyPoseCommand, motionOf } from '#app/kinematics-link.js';
import type { LiveLink } from '#app/live-link.js';
import {
  createModelComponentActionMenus,
  ModelComponentActionDropdown,
} from '@taucad/workbench-panes/component-menu/component-action-menu';
import type { ModelComponentActionMenuData } from '@taucad/workbench-panes/component-menu/component-action-menu';
import { useViewerPartMenu } from '@taucad/workbench-panes/component-menu/use-viewer-part-menu';
import { WorkbenchTab } from '@taucad/workbench-panes/components/workbench-tab';
import { WorkbenchToggleButton } from '@taucad/workbench-panes/components/workbench-toggle';
import type { WorkbenchPaneId } from '@taucad/workbench-panes/registry/pane-registry';
import { ViewerHeaderActions } from '@taucad/workbench-panes/shell/viewer-header-actions';
import { observeViewerWidth } from '@taucad/workbench-panes/shell/viewer-width';
import { ViewerStage } from '@taucad/workbench-panes/shell/viewer-stage';
import type { ViewerStageStatus } from '@taucad/workbench-panes/shell/viewer-stage';
import { createComponentReveal, createPageComponentActions } from '#app/sources/component-menu.jsx';
import { createFilesSource } from '#app/sources/files-source.js';
import { WorkbenchLane } from '#app/workbench-lane.jsx';
import {
  createPageViewFields,
  entryPathOf,
  liveViewSettings,
  readWorkbenchState,
  seedViewer,
} from '#app/workbench-state.js';
import { PageViewerIssues } from '#app/page-issues.jsx';
import type { PageIssues } from '#app/page-issues.jsx';
import { laneStoreFor } from '#app/lane-store.js';
import { PagePartGallery, usePartPreviews } from '#app/part-previews.jsx';
import { usePageViewerControls } from '#app/viewer-chrome.jsx';

type Loaded = Readonly<{ model: TauViewerModel; artifact: Artifact }>;

type PageState =
  | Readonly<{ kind: 'waiting' }>
  | Readonly<{ kind: 'loading'; model: TauViewerModel; loaded: number; previous?: Loaded }>
  | Readonly<{ kind: 'ready'; current: Loaded }>
  | Readonly<{
      kind: 'failed';
      message: string;
      /** What the failure reported, as issues the bar lists. */
      issues: readonly TauViewerIssue[];
      /** The source that failed, when the page knows it. */
      sourceFile: string | undefined;
      previous?: Loaded;
    }>;

const previousOf = (state: PageState): Loaded | undefined =>
  state.kind === 'ready' ? state.current : state.kind === 'waiting' ? undefined : state.previous;

/**
 * A failure the page heard as a code and a message, as the one issue it lists.
 *
 * @param message - The failure's message.
 * @param code - The server's code, when it named one; a code the runtime does not define reads as `UNKNOWN`.
 * @returns The issue.
 */
const failureIssue = (message: string, code: string | undefined): TauViewerIssue => ({
  message,
  code: isKernelIssueCode(code) ? code : 'UNKNOWN',
  severity: 'error',
});

/**
 * The page's one issue source: the server's live status of the shown source (PAR-1), else the shown model's issues, or
 * the failed show's. Nothing while a model loads, as the desktop bar shows no issues while the build runs.
 *
 * @param state - What the page shows.
 * @param liveStatus - The live state of each watched source, by project-relative path; absent from an older server.
 * @returns The issues, whether the build failed and the source they are for.
 */
const pageIssuesOf = (
  state: PageState,
  liveStatus: Readonly<Record<string, TauViewerEntryStatus>> | undefined,
): PageIssues => {
  if (state.kind === 'failed') {
    return { issues: state.issues, isFailed: true, sourceFile: state.sourceFile };
  }
  if (state.kind === 'ready') {
    const { model } = state.current;
    const entry = liveStatus?.[model.sourceFile ?? model.path];
    if (entry !== undefined) {
      return {
        issues: entry.issues,
        isFailed: entry.issues.some((issue) => issue.severity === 'error'),
        sourceFile: model.sourceFile,
      };
    }
    return { issues: model.issues ?? [], isFailed: false, sourceFile: model.sourceFile };
  }
  return { issues: [], isFailed: false, sourceFile: undefined };
};

/** The card's height where the host's cap allows it (E5, G21). */
const inlineHeight = 420;

/**
 * The inline card's height: {@link inlineHeight}, or the host's cap when that is lower.
 *
 * @param view - What the page knows about its host.
 * @returns The height in CSS pixels, or `undefined` for the tab, which fills the viewport.
 */
const cardHeight = (view: HostView): number | undefined =>
  view.composition === 'inline' ? Math.min(inlineHeight, view.maxHeight ?? inlineHeight) : undefined;

/** The reference action's name per route, on the card and in the part menu: each says what a click does (D3, D9). */
const chatAction: Readonly<Record<ChatRoute, string>> = {
  context: 'Add to chat',
  message: 'Send to chat',
  clipboard: 'Copy reference',
};

/**
 * What the page says once a reference went its route.
 *
 * @param route - The route it took.
 * @param added - On the model-context route, how many parts the chat now holds and whether this one was there before.
 * @returns The notice.
 */
const chatNotice = (route: ChatRoute, added?: Readonly<{ count: number; isRepeat: boolean }>): string => {
  if (route === 'message') {
    return 'Sent to chat';
  }
  if (route === 'clipboard') {
    return 'Copied; paste it into your chat';
  }
  if (added === undefined) {
    return 'Added to chat';
  }
  return added.isRepeat ? 'Already in chat' : `Added to chat (${String(added.count)})`;
};

/** The parts the person added to chat from one shown model, keyed `path#componentId`, in the order added. */
type AddedParts = Readonly<{ modelKey: string; parts: ReadonlyMap<string, GeometryComponentReference> }>;

/** Seeds the viewer from a model's saved view before the model is drawn (PAR-3). */
type SeedViewer = (model: TauViewerModel, saved: TauViewerWorkbenchState | undefined) => void;

/**
 * Follows the bridge: shows each model it hands over, keeping the last one on screen while the next loads, and seeds
 * the viewer from the model's saved view before it is drawn. The returned `show` takes a model the live link heard of;
 * `select` is the agent's latest selection request.
 */
function useShownModel(
  bridge: HostBridge,
  seedRef: React.RefObject<SeedViewer | undefined>,
): readonly [
  PageState,
  HostView,
  React.RefObject<((result: TauViewerShowResult) => void) | undefined>,
  SelectRequest,
  React.RefObject<((failure: ShowFailure) => void) | undefined>,
] {
  const [state, setState] = useState<PageState>({ kind: 'waiting' });
  const [view, setView] = useState<HostView>(() => bridge.view());
  const [select, setSelect] = useState<SelectRequest>(undefined);
  const shownSha = useRef<string | undefined>(undefined);
  const showRef = useRef<((result: TauViewerShowResult) => void) | undefined>(undefined);
  const failRef = useRef<((failure: ShowFailure) => void) | undefined>(undefined);

  useEffect(() => {
    let current = 0;
    const show = (result: TauViewerShowResult): void => {
      const { model } = result;
      if (result.select !== undefined) {
        setSelect({ modelSha: model.sha256, componentIds: result.select });
      }
      if (model.sha256 === shownSha.current) {
        /* The same bytes may come with other issues, such as after a kernel was prepared: the bar follows them. */
        setState((previous) =>
          previous.kind === 'ready' && previous.current.model.sha256 === model.sha256
            ? { kind: 'ready', current: { ...previous.current, model } }
            : previous,
        );
        return;
      }
      shownSha.current = model.sha256;
      current += 1;
      const request = current;
      setState((previous) => ({ kind: 'loading', model, loaded: 0, previous: previousOf(previous) }));
      const load = async (): Promise<void> => {
        try {
          const [artifact, saved] = await Promise.all([
            loadModel(bridge.callTool, model, (loaded) => {
              if (request === current) {
                setState((previous) => (previous.kind === 'loading' ? { ...previous, loaded } : previous));
              }
            }),
            readWorkbenchState(bridge.callTool, model),
          ]);
          if (request === current) {
            seedRef.current?.(model, saved);
            setState({ kind: 'ready', current: { model, artifact } });
          }
        } catch (error) {
          if (request === current) {
            shownSha.current = undefined;
            const message = error instanceof Error ? error.message : String(error);
            setState((previous) => ({
              kind: 'failed',
              message,
              issues: [failureIssue(message, undefined)],
              sourceFile: model.sourceFile,
              previous: previousOf(previous),
            }));
          }
        }
      };
      // async-iife: bootstrap — a host event starts the load; its outcome lands in state, and a newer model supersedes it.
      void load();
    };
    const fail = ({ message, code, targetFile }: ShowFailure): void => {
      /* A failed show supersedes a model still loading; the one on screen stays behind the issues. */
      current += 1;
      shownSha.current = undefined;
      setState((previous) => ({
        kind: 'failed',
        message,
        issues: [failureIssue(message, code)],
        sourceFile: targetFile,
        previous: previousOf(previous),
      }));
    };
    showRef.current = show;
    failRef.current = fail;
    const unsubscribe = bridge.subscribe((event) => {
      if (event.type === 'context') {
        setView(event.view);
        return;
      }
      if (event.type === 'error') {
        fail(event);
        return;
      }
      show(event.result);
    });
    return () => {
      showRef.current = undefined;
      failRef.current = undefined;
      unsubscribe();
    };
  }, [bridge, seedRef]);

  return [state, view, showRef, select, failRef] as const;
}

/** A show that failed, as the bridge reports it. */
type ShowFailure = Readonly<{ message: string; code?: string | undefined; targetFile?: string | undefined }>;

/** The agent's request to select components of one model (`show_model` with `select`). */
type SelectRequest = Readonly<{ modelSha: string; componentIds: readonly string[] }> | undefined;

/** The canvas region the view cube draws in; in the tab it takes focus, so Shift+F10 opens the part menu (VUI-6). */
const canvasRegionId = 'tau-viewer-canvas';

/** A short confirmation over the canvas. */
function Notice({ text }: Readonly<{ text: string }>): React.JSX.Element {
  return (
    <p role='status' className='pointer-events-auto rounded-md border bg-popover px-2 py-1 text-xs shadow-xs'>
      {text}
    </p>
  );
}

type PageHeaderProps = Readonly<{
  model: TauViewerModel | undefined;
  /** The selected part's menu, which its name in the header opens; `undefined` with no part selected. */
  selectedMenu: ModelComponentActionMenuData | undefined;
  /** The selected part's name, as its chat reference names it. */
  selectedLabel: string | undefined;
  onOpenPane: (pane: WorkbenchPaneId) => void;
  /** The workbench toggle, drawn last while the lane is closed; the open lane draws it at the end of its tabs. */
  toggle: React.ReactNode;
}>;

/**
 * The canvas's header, as the app's viewer header: the shown file as the workbench's one editor tab (its name, its
 * path in the tooltip and beside it, and the selected part, whose name opens its part menu), then the shared Share and
 * Export, which open their panes (viewer chrome D4, D5, D8). The open lane's tabs continue the same row beside it,
 * ending in the workbench toggle, as the app's dock groups share one top bar; with the lane closed the toggle ends
 * this header.
 *
 * @param props - The shown model, the selected part's menu and name, what the actions do and the toggle while the
 *   lane is closed.
 * @returns The header.
 */
function PageHeader({ model, selectedMenu, selectedLabel, onOpenPane, toggle }: PageHeaderProps): React.JSX.Element {
  const path = model === undefined ? undefined : (model.sourceFile ?? model.path);
  return (
    <div className='flex h-9 shrink-0 items-center gap-1 border-b px-0.5'>
      {path === undefined ? null : (
        <>
          <WorkbenchTab
            as='div'
            isActive
            icon={<Box aria-hidden className='size-3.5 shrink-0 text-muted-foreground' />}
            title={basenameOf(path)}
            fullTitle={path}
            className='mx-0.5 h-7 w-auto max-w-56 min-w-28 shrink-0 rounded-sm'
          />
          {/* The folder only when the file is not at the project root, so the name shows once. */}
          <p className='ml-1 min-w-0 truncate text-xs text-muted-foreground'>
            {path === basenameOf(path) ? null : path}
            {selectedMenu === undefined || selectedLabel === undefined ? null : (
              <span>
                {path === basenameOf(path) ? '' : ' · '}
                <ModelComponentActionDropdown
                  {...selectedMenu}
                  actionButtonClassName='inline-flex h-6 max-w-full items-center rounded-sm px-1 align-middle hover:bg-accent hover:text-foreground focus-visible:focus-outline'
                >
                  <span className='truncate'>{selectedLabel}</span>
                </ModelComponentActionDropdown>
              </span>
            )}
          </p>
        </>
      )}
      <div className='ml-auto flex shrink-0 items-center pr-0.5'>
        <ViewerHeaderActions isDisabled={model === undefined} trailing={toggle} onOpenPane={onOpenPane} />
      </div>
    </div>
  );
}

const basenameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/**
 * The rule and the workbench toggle at the end of the open lane's tabs; the canvas header draws its own rule.
 *
 * @param props - The workbench toggle button the rule precedes.
 * @returns The rule and the toggle.
 */
function LaneToggle({ children }: Readonly<{ children: React.ReactNode }>): React.JSX.Element {
  return (
    <>
      {/* The variant, not `h-4`: the separator's own `data-[orientation=vertical]:h-full` outranks a bare height. */}
      <Separator orientation='vertical' className='data-[orientation=vertical]:h-4' />
      {children}
    </>
  );
}

/**
 * What the canvas shows besides the model, in the shared stage: the download's progress, the server's build of a
 * change to the shown source, or the card's failure.
 *
 * @param state - Whether the page waits, loads, shows or failed, with the download's byte count.
 * @param building - The title of the shown source the server is building again, if it is.
 * @param isInline - Whether the page is the card, which has no bar to list the failure in.
 * @returns The loading pill with its share, the build, the card's failure, or `undefined` while waiting or showing.
 */
const stageStatusOf = (
  state: PageState,
  building: string | undefined,
  isInline: boolean,
): ViewerStageStatus | undefined => {
  if (state.kind === 'loading') {
    return {
      kind: 'loading',
      label: `Loading ${state.model.title}`,
      progress: state.model.byteLength === 0 ? 1 : state.loaded / state.model.byteLength,
    };
  }
  if (state.kind === 'failed') {
    /* The tab lists a failure in the bar's issues, as desktop's editor does; the card has no bar. */
    return isInline ? { kind: 'failed', message: state.message } : undefined;
  }
  return building === undefined ? undefined : { kind: 'loading', label: `Building ${building}` };
};

/** The key the parts added to chat are kept under: the source, which a newer render keeps, else the drawn bytes. */
const addedKeyOf = (model: TauViewerModel): string => model.sourceFile ?? model.sha256;

/** The view camera's pose once it has framed the model, else `undefined`. */
const selectFramedCameraView = (
  graphicsRef: ActorRefFrom<typeof graphicsMachine>,
): SnapshotFrom<GraphicsCameraRef>['context']['view'] | undefined => {
  const snapshot = graphicsRef.getSnapshot();
  return selectGraphicsFramed(snapshot) ? snapshot.context.cameraRef.getSnapshot().context.view : undefined;
};

/**
 * The page.
 *
 * @param props - The connected host bridge.
 * @returns The viewer in the composition the host asks for.
 */
export function ViewerPage({ bridge }: Readonly<{ bridge: HostBridge }>): React.JSX.Element {
  const seedRef = useRef<SeedViewer | undefined>(undefined);
  const [state, view, showRef, select, failRef] = useShownModel(bridge, seedRef);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const graphicsRef = useActorRef(graphicsMachine, {
    input: {
      enableSurfaces: defaultGraphicsSettings.enableSurfaces,
      enableLines: defaultGraphicsSettings.enableLines,
      enableGizmo: defaultGraphicsSettings.enableGizmo,
      enableGrid: defaultGraphicsSettings.enableGrid,
      enableAxes: defaultGraphicsSettings.enableAxes,
      enableMatcap: defaultGraphicsSettings.enableMatcap,
      upDirection: defaultGraphicsSettings.upDirection,
      /* The sandboxed frame gets WebGL (I6). */
      graphicsBackend: 'webgl',
    },
  });
  /* The bar's view commands, so the page reports the inheritable leaves the person set and no other. */
  const [viewFields] = useState(() => createPageViewFields(graphicsRef));
  seedRef.current = (model, saved) => {
    const sources = seedViewer(graphicsRef, entryPathOf(model), saved);
    if (sources !== undefined) {
      viewFields.seed(sources);
    }
  };
  const environment = useMemo(
    (): ViewerEnvironment => ({
      ...defaultViewerEnvironment,
      colorScheme: view.colorScheme,
      /* The host's high-contrast theme and accent, as the Tau app passes its own (PAR-8). */
      isHighContrast: view.isHighContrast,
      accentColor: view.accentColor ?? defaultViewerEnvironment.accentColor,
      graphicsBackend: 'webgl',
      /* The page prints no status text of its own (E2). */
      showRenderFps: false,
      /* The view_state tool captures the live canvas (W6). */
      readableCanvas: true,
    }),
    [view.accentColor, view.colorScheme, view.isHighContrast],
  );
  const shown = state.kind === 'ready' ? state.current : previousOf(state);
  const isInline = view.composition === 'inline';
  /* The tab opens with its panes beside a wide canvas; a narrow one keeps the canvas whole until asked. */
  const [isPanelOpen, setIsPanelOpen] = useState(() => globalThis.innerWidth >= 720);
  /* What the lane remembers per project (PAR-7): once the shown model names its project, the lane opens as it was. */
  const projectKey = shown?.model.projectKey;
  const laneStore = useMemo(() => laneStoreFor(projectKey), [projectKey]);
  useEffect(() => {
    const { isOpen } = laneStore.readLane();
    if (isOpen !== undefined) {
      // oxlint-disable-next-line react/set-state-in-effect -- the project's saved lane state arrives with its model.
      setIsPanelOpen(isOpen);
    }
  }, [laneStore]);
  const previews = usePartPreviews(bridge, shown?.model);
  /* What the canvas draws follows the graphics actor, so Viewer settings and the panes change it as in the app. */
  const enableGrid = useSelector(graphicsRef, (snapshot) => snapshot.context.enableGrid);
  const enableAxes = useSelector(graphicsRef, (snapshot) => snapshot.context.enableAxes);
  const enableLines = useSelector(graphicsRef, (snapshot) => snapshot.context.enableLines);
  const enableSurfaces = useSelector(graphicsRef, (snapshot) => snapshot.context.enableSurfaces);
  const enableMatcap = useSelector(graphicsRef, (snapshot) => snapshot.context.enableMatcap);
  const isMobile = useIsMobile();
  // A phone draws no view cube, as in the project viewer; Viewer settings offers no switch for one there.
  const enableGizmo = useSelector(graphicsRef, (snapshot) => snapshot.context.enableGizmo) && !isMobile;

  /* The live link (W6) reads the latest of these, not the render they were captured in. */
  const rootRef = useRef<HTMLElement>(null);
  const interactedAt = useRef(0);
  const latest = useRef({ state, view, shown });
  latest.current = { state, view, shown };
  /* The server watches a shown source and says when it builds a change (PAR-1); the status of another source is not
   * this page's. */
  const [liveStatus, setLiveStatus] = useState<Readonly<Record<string, TauViewerEntryStatus>> | undefined>(undefined);
  const shownSource = shown?.model.sourceFile;
  const status = shownSource === undefined ? undefined : liveStatus?.[shownSource];
  /* Shows a source again once its kernel is prepared, reporting the outcome as a show or a failure. */
  const showSource = useCallback(
    (targetFile: string | undefined) => {
      // async-iife: bootstrap — a finished preparation asks for the model again.
      void (async () => {
        try {
          const result = await bridge.callTool('show_model', targetFile === undefined ? {} : { targetFile });
          showRef.current?.(result as TauViewerShowResult);
        } catch (error) {
          failRef.current?.({
            message: error instanceof Error ? error.message : String(error),
            code: error instanceof ToolCallError ? error.code : undefined,
            targetFile,
          });
        }
      })();
    },
    [bridge, failRef, showRef],
  );
  const isDrawn = useCallback((): boolean => {
    const { current } = latest;
    if (current.state.kind !== 'ready') {
      return false;
    }
    const { context } = graphicsRef.getSnapshot();
    return (
      current.state.current.model.mimeType !== 'model/gltf-binary' || context.gltfPresentation.phase === 'presented'
    );
  }, [graphicsRef]);
  const shownUnit = useCallback(() => {
    const { context } = graphicsRef.getSnapshot();
    const unitId = context.modelInteractionUnitId;
    return unitId === undefined
      ? undefined
      : { unitId, unit: getModelInteractionUnitState(context.modelInteractionRef.getSnapshot().context, unitId) };
  }, [graphicsRef]);
  /* What the person added to chat; a newly shown model starts an empty set, a newer render of its source keeps it (VUI-3). */
  const added = useRef<AddedParts | undefined>(undefined);
  const addedFrom = useCallback(
    (modelKey: string): GeometryComponentReference[] =>
      added.current?.modelKey === modelKey ? [...added.current.parts.values()] : [],
    [],
  );
  const linkRef = useRef<LiveLink | undefined>(undefined);
  /* The Files pane's open (PAR-9): the server renders the file for this page alone, and the page shows it as it shows
   * a model the agent showed, so neither the agent's last shown model nor another page moves. */
  const openFile = useCallback(
    async (path: string): Promise<void> => {
      const pageId = linkRef.current?.pageId;
      if (pageId === undefined) {
        throw new Error('The viewer is not linked to Tau yet.');
      }
      const modelId = latest.current.shown?.model.id;
      const result = await bridge.callTool(tauViewerToolName.appOpenFile, {
        pageId,
        path,
        ...(modelId === undefined ? {} : { modelId }),
      });
      if (typeof result !== 'object' || result === null || !('model' in result)) {
        throw new Error(`Tau could not open ${path}.`);
      }
      showRef.current?.(result as TauViewerShowResult);
    },
    [bridge, showRef],
  );
  /* One Files source per bridge: it lists in the shown model's project, and the live link tells it the files moved. */
  const files = useMemo(
    () => createFilesSource(bridge, { modelId: () => latest.current.shown?.model.id, openFile }),
    [bridge, openFile],
  );
  useEffect(() => {
    const link = startLiveLink(bridge.callTool, {
      view() {
        const model = latest.current.shown?.model;
        const unit = shownUnit();
        if (model === undefined || unit === undefined) {
          return undefined;
        }
        const cameraView = selectFramedCameraView(graphicsRef);
        const camera: TauViewerCamera | undefined =
          cameraView === undefined
            ? undefined
            : {
                target: [...cameraView.target],
                direction: [...cameraView.direction],
                up: [...cameraView.up],
                verticalSpan: cameraView.verticalSpan,
                frameId: cameraView.frameId,
                perspectiveZoom: cameraView.perspectiveZoom,
              };
        const { context } = graphicsRef.getSnapshot();
        const reported = viewStateOf({
          model,
          unit: unit.unit,
          camera,
          sectionActive: context.isSectionViewActive,
          measurementCount: context.measurements.length,
          composition: latest.current.view.composition,
          interactedAt: interactedAt.current,
          references: addedFrom(addedKeyOf(model)),
          motion: motionOf(context.kinematicsRef, unit.unitId),
        });
        /* The section and measurements the server keeps in the view record, and the leaves the person set. */
        const settings = liveViewSettings(graphicsRef);
        return settings === undefined
          ? reported
          : {
              ...reported,
              settings,
              viewFields: viewFields.commanded(),
              viewFieldSequence: viewFields.sequence(),
            };
      },
      follows: () => latest.current.view.follows,
      linked: () => latest.current.view.linked,
      toolCallId: () => latest.current.view.toolCallId,
      show(result) {
        showRef.current?.(result);
      },
      status(next) {
        setLiveStatus(next);
      },
      filesVersion(filesVersion) {
        files.setFilesVersion(filesVersion);
      },
      async capture() {
        if (!(await whenDrawn(isDrawn))) {
          return { error: 'The viewer has not drawn a model yet.' };
        }
        /* The canvas region alone: a pane may draw canvases of its own. */
        const region = rootRef.current?.querySelector(`#${canvasRegionId}`) ?? rootRef.current;
        return region === null ? { error: 'The viewer is not on screen.' } : captureLiveView(region);
      },
      pose(command) {
        const unit = shownUnit();
        if (unit !== undefined && latest.current.shown?.model.id === command.modelId) {
          applyPoseCommand(graphicsRef.getSnapshot().context.kinematicsRef, unit.unitId, command);
        }
      },
    });
    linkRef.current = link;
    return () => {
      linkRef.current = undefined;
      link.stop();
    };
  }, [addedFrom, bridge, files, graphicsRef, isDrawn, showRef, shownUnit]);

  /* Report the view once a newly shown model is drawn, so `view_state` finds the page without waiting for its held
   * sync to come back: a card's first sync left before it had a model. */
  const shownModelId = shown?.model.id;
  useEffect(() => {
    if (shownModelId === undefined) {
      return;
    }
    let cancelled = false;
    const report = async (): Promise<void> => {
      if (!(await whenDrawn(isDrawn)) || cancelled) {
        return;
      }
      linkRef.current?.nudge();
    };
    // async-iife: bootstrap — the report goes once the model is drawn; a newer model cancels it.
    void report();
    return () => {
      cancelled = true;
    };
  }, [isDrawn, shownModelId]);

  /* After the person changes the view, report it once they pause. */
  const reportTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const noteInteraction = useCallback(() => {
    interactedAt.current = Date.now();
    clearTimeout(reportTimer.current);
    reportTimer.current = setTimeout(() => {
      linkRef.current?.nudge();
    }, 400);
  }, []);
  useEffect(
    () => () => {
      clearTimeout(reportTimer.current);
    },
    [],
  );

  /* The agent's selection (show_model with select), once the model it names is drawn. */
  useEffect(() => {
    if (select === undefined) {
      return;
    }
    let cancelled = false;
    const apply = async (): Promise<void> => {
      if (!(await whenDrawn(() => isDrawn() && latest.current.shown?.model.sha256 === select.modelSha)) || cancelled) {
        return;
      }
      const shownNow = shownUnit();
      const manifest = shownNow?.unit.manifest;
      if (shownNow === undefined || manifest === undefined) {
        return;
      }
      const { unitId } = shownNow;
      const known = select.componentIds.filter((componentId) => manifest.nodesById[componentId] !== undefined);
      graphicsRef.send({ type: 'clearModelComponentSelection', unitId, source: 'chat' });
      for (const [index, componentId] of known.entries()) {
        graphicsRef.send({
          type: index === 0 ? 'selectModelComponent' : 'toggleModelComponentSelection',
          unitId,
          componentId,
          source: 'chat',
        });
      }
      linkRef.current?.nudge();
    };
    // async-iife: bootstrap — the selection lands when the model is drawn; a newer request cancels it.
    void apply();
    return () => {
      cancelled = true;
    };
  }, [graphicsRef, isDrawn, select, shownUnit]);

  /* The app's part menu (viewer parity V13): right-click a part on the canvas, or a row's menu in the Model pane. */
  const reveal = useMemo(() => createComponentReveal(), []);
  const [openPaneRequest, setOpenPaneRequest] = useState<
    Readonly<{ pane: WorkbenchPaneId; requestId: number }> | undefined
  >(undefined);
  /* Request ids only grow, so a request made after the lane closed still reads as new. */
  const paneRequests = useRef(0);
  const openPane = useCallback(
    (pane: WorkbenchPaneId) => {
      paneRequests.current += 1;
      laneStore.writeLaneOpen(true);
      setIsPanelOpen(true);
      setOpenPaneRequest({ pane, requestId: paneRequests.current });
    },
    [laneStore],
  );
  /* One verb for the part menu, the Model pane's rows and the card: the part joins the set, the chat gets it along
   * the host's route, and the next sync reports the set to view_state (D2). */
  const addPartToChat = useCallback(
    (reference: GeometryComponentReference) => {
      const model = latest.current.shown?.model;
      if (model === undefined) {
        return;
      }
      const parts = new Map(addedFrom(addedKeyOf(model)).map((part) => [`${part.filePath}#${part.componentId}`, part]));
      const key = `${reference.filePath}#${reference.componentId}`;
      const isRepeat = parts.has(key);
      parts.set(key, parts.get(key) ?? reference);
      added.current = { modelKey: addedKeyOf(model), parts };
      linkRef.current?.nudge();
      const all = chatReferenceOf(model, [...parts.values()]);
      // async-iife: bootstrap — a menu click starts it; the notice reports its outcome.
      void (async () => {
        try {
          const route = await bridge.addToChat(chatReferenceOf(model, [reference]), all);
          setNotice(chatNotice(route, { count: parts.size, isRepeat }));
        } catch {
          setNotice('Could not add to chat');
        }
      })();
    },
    [addedFrom, bridge],
  );
  const latestSelected = useRef<GeometryComponentReference | undefined>(undefined);
  /* The card's action adds the picked part, or names the whole model when nothing is picked (D1). */
  const addToChat = useCallback(() => {
    if (shown === undefined) {
      return;
    }
    const selected = latestSelected.current;
    if (selected !== undefined) {
      addPartToChat(selected);
      return;
    }
    const add = async (): Promise<void> => {
      try {
        setNotice(chatNotice(await bridge.addToChat(chatReferenceOf(shown.model, []))));
      } catch {
        setNotice('Could not add to chat');
      }
    };
    // async-iife: bootstrap — a click starts it; the notice reports its outcome.
    void add();
  }, [addPartToChat, bridge, shown]);
  const componentActions = useMemo(
    () =>
      createPageComponentActions({
        addToChat: addPartToChat,
        addToChatLabel: chatAction[view.chatRoute],
        openPane,
        reveal,
        openPreview: previews.openPartGallery,
      }),
    [addPartToChat, openPane, previews.openPartGallery, reveal, view.chatRoute],
  );
  const rowMenus = useMemo(() => createModelComponentActionMenus(componentActions), [componentActions]);
  /* The selected part is the graphics actor's first selected component, whichever surface picked it. */
  const partMenu = useViewerPartMenu({ graphicsRef, actions: componentActions });
  const { selectedMenu } = partMenu;
  const selectedReference = useMemo(
    () =>
      selectedMenu === undefined
        ? undefined
        : buildGeometryComponentReference(selectedMenu.manifest, selectedMenu.node),
    [selectedMenu],
  );
  latestSelected.current = selectedReference;
  const selectedLabel = selectedReference?.label;
  /* A secondary press on a part in the card picks it, as the card has no part menu (D1). */
  const pickPart = useCallback(
    (reference: GeometryComponentReference) => {
      const unitId = graphicsRef.getSnapshot().context.modelInteractionUnitId;
      if (unitId !== undefined) {
        graphicsRef.send({
          type: 'selectModelComponent',
          unitId,
          componentId: reference.componentId,
          source: 'viewer',
        });
      }
    },
    [graphicsRef],
  );

  useEffect(() => {
    if (notice === undefined) {
      return;
    }
    const timer = setTimeout(() => {
      setNotice(undefined);
    }, 2500);
    return () => {
      clearTimeout(timer);
    };
  }, [notice]);

  /* Closing drops the last pane request, so the lane reopens on its opening tabs instead of replaying it. The toggle
   * moves between the canvas header and the lane's, so the one it lands in takes focus back. */
  const toggleRef = useRef<HTMLButtonElement>(null);
  const isToggleFocusPending = useRef(false);
  const togglePanel = useCallback(() => {
    if (isPanelOpen) {
      setOpenPaneRequest(undefined);
    }
    isToggleFocusPending.current = toggleRef.current !== null && toggleRef.current === document.activeElement;
    laneStore.writeLaneOpen(!isPanelOpen);
    setIsPanelOpen(!isPanelOpen);
  }, [isPanelOpen, laneStore]);
  useEffect(() => {
    if (isToggleFocusPending.current) {
      isToggleFocusPending.current = false;
      toggleRef.current?.focus();
    }
  }, [isPanelOpen]);
  /* The page's Capture and render timeout in the shared bar, as the Tau app adds its own (PAR-8). */
  const captureRegion = useCallback(
    () => rootRef.current?.querySelector(`#${canvasRegionId}`) ?? rootRef.current ?? undefined,
    [],
  );
  const barControls = usePageViewerControls({ bridge, model: shown?.model, captureRegion, onNotice: setNotice });
  const toggle = <WorkbenchToggleButton ref={toggleRef} isOpen={isPanelOpen} onClick={togglePanel} />;
  return (
    <ViewerEnvironmentProvider value={environment}>
      <KeyboardProvider>
        <TooltipProvider>
          <GraphicsProvider graphicsRef={graphicsRef}>
            <main
              ref={rootRef}
              data-composition={view.composition}
              onPointerUp={noteInteraction}
              onKeyUp={noteInteraction}
              onWheel={noteInteraction}
              className={cn('flex flex-col bg-background text-foreground', !isInline && 'h-dvh')}
              style={{
                height: cardHeight(view),
                paddingTop: view.safeArea.top,
                paddingRight: view.safeArea.right,
                paddingBottom: view.safeArea.bottom,
                paddingLeft: view.safeArea.left,
              }}
            >
              <div className='flex min-h-0 flex-1'>
                {/* The canvas column: its header and the open lane's tabs make one top row (viewer chrome D4). No
                    divider resizes it, so it publishes its own width tier, which the header actions, the bar and the
                    issues list lay out by; it is no query container (R2, I3). */}
                <div ref={observeViewerWidth} className='flex min-w-0 flex-1 flex-col'>
                  {isInline ? null : (
                    <PageHeader
                      model={shown?.model}
                      selectedMenu={selectedMenu}
                      selectedLabel={selectedLabel}
                      onOpenPane={openPane}
                      toggle={isPanelOpen ? undefined : toggle}
                    />
                  )}
                  {/* In the tab the region takes focus, so its part menu has a keyboard route (VUI-6, D8). */}
                  <ViewerStage
                    graphicsRef={graphicsRef}
                    regionId={canvasRegionId}
                    regionLabel='Model viewer'
                    partMenu={isInline ? undefined : partMenu}
                    isModelShown={shown !== undefined}
                    status={stageStatusOf(state, status?.building === true ? shown?.model.title : undefined, isInline)}
                    className='min-h-0 min-w-0 flex-1'
                    /* The app's bar, over the canvas, growing upward as tools start (viewer parity V2). */
                    controls={
                      isInline ? undefined : (
                        <>
                          {notice === undefined ? null : <Notice text={notice} />}
                          <PageViewerIssues
                            bridge={bridge}
                            source={pageIssuesOf(state, liveStatus)}
                            chatRoute={view.chatRoute}
                            onPrepared={showSource}
                            onNotice={setNotice}
                          >
                            {({ segment, list }) => (
                              <ViewerControls
                                {...barControls}
                                viewFields={viewFields}
                                leading={segment}
                                aboveControls={list}
                              />
                            )}
                          </PageViewerIssues>
                        </>
                      )
                    }
                    renderCanvas={({ eventSource, gizmoContainer, onComponentSecondaryPointerCandidate }) =>
                      shown === undefined && state.kind !== 'loading' ? (
                        state.kind === 'failed' ? null : (
                          <div className='flex size-full items-center justify-center p-4 text-center'>
                            <p className='text-sm text-muted-foreground'>Waiting for a model.</p>
                          </div>
                        )
                      ) : (
                        <ModelViewer
                          graphicsRef={graphicsRef}
                          artifact={shown?.artifact}
                          artifactHash={shown?.model.sha256}
                          /* The unit the panes name: the source, or the GLB itself when it has none. */
                          sourceFile={shown?.model.sourceFile ?? shown?.model.path}
                          enablePan={!isInline}
                          enableZoom={!isInline}
                          graphicsOptions={{
                            enableGrid,
                            enableAxes,
                            enableLines,
                            enableSurfaces,
                            enableMatcap,
                            /* The view cube belongs to the tab; a card shows the canvas and two actions (E2). */
                            enableGizmo: !isInline && enableGizmo,
                          }}
                          /* The canvas region's pointer events, so the part menu and the camera see the same press. */
                          eventSource={eventSource}
                          /* Top-right of the canvas, as in the workbench (viewer parity V5). */
                          gizmoContainer={isInline ? undefined : gizmoContainer}
                          onComponentReference={isInline ? pickPart : undefined}
                          onComponentSecondaryPointerCandidate={onComponentSecondaryPointerCandidate}
                        />
                      )
                    }
                  >
                    {shown === undefined || !isInline ? null : (
                      <div className='pointer-events-none absolute inset-x-0 top-0 flex flex-col items-start gap-1 p-2'>
                        <p className='rounded-md bg-background/80 px-2 py-1 text-xs font-medium'>
                          {shown.model.title}
                          {selectedLabel === undefined ? null : (
                            <span className='text-muted-foreground'> · {selectedLabel}</span>
                          )}
                        </p>
                      </div>
                    )}
                    {isInline && notice !== undefined ? (
                      <div className='absolute right-2 bottom-2'>
                        <Notice text={notice} />
                      </div>
                    ) : null}
                  </ViewerStage>
                </div>
                {isInline || !isPanelOpen ? null : (
                  <WorkbenchLane
                    key={projectKey}
                    bridge={bridge}
                    model={shown?.model}
                    status={liveStatus}
                    graphicsRef={graphicsRef}
                    files={files}
                    store={laneStore}
                    thumbnails={previews.thumbnails}
                    openPartGallery={previews.openPartGallery}
                    reveal={reveal}
                    componentActions={rowMenus}
                    openPaneRequest={openPaneRequest}
                    headerEnd={<LaneToggle>{toggle}</LaneToggle>}
                  />
                )}
              </div>
              {/* In a card the conversation owns the wheel and vertical pan (E5, G21); its two actions are 44 pt and
               * the card keeps one height under the host's cap. The tab's part menu adds parts instead (D1). */}
              {isInline ? (
                <div className='flex items-center justify-end gap-1 border-t px-2 py-1'>
                  <Button variant='ghost' className='min-h-11' disabled={shown === undefined} onClick={addToChat}>
                    <MessageSquarePlus className='size-4' />
                    {chatAction[view.chatRoute]}
                  </Button>
                  {view.canRequestFullscreen ? (
                    <Button
                      variant='ghost'
                      className='min-h-11'
                      onClick={() => {
                        void bridge.requestFullscreen();
                      }}
                    >
                      <Maximize2 />
                      Open full view
                    </Button>
                  ) : null}
                </div>
              ) : null}
              {previews.galleryRequest === undefined ? null : (
                <PagePartGallery
                  key={`${previews.galleryRequest.unitId}:${previews.galleryRequest.componentId}`}
                  thumbnails={previews.thumbnails}
                  request={previews.galleryRequest}
                  actions={componentActions}
                  onClose={previews.closePartGallery}
                />
              )}
            </main>
          </GraphicsProvider>
        </TooltipProvider>
      </KeyboardProvider>
    </ViewerEnvironmentProvider>
  );
}
