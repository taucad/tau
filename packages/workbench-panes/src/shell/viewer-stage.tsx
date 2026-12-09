/**
 * The viewer's canvas stage, drawn by both the Tau app and the agent plugin viewer: the focusable canvas region with the
 * part menu's gesture and keys, the hover label, the status and failure overlays and the bottom controls. A host keeps
 * its model source, its canvas element (through `renderCanvas`), its layout container and its app-only slot content.
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useSelector } from '@xstate/react';
import { AlertTriangle } from 'lucide-react';
import { cn } from '@taucad/ui/utils/cn';
import type { ModelComponentSecondaryPointerTarget } from '@taucad/viewer/graphics/three/react/gltf-mesh';
import { RuntimeErrorOverlay } from '@taucad/viewer/model-viewer';
import { selectCanvasAwaitingFrame } from '@taucad/viewer/machines/canvas.machine';
import {
  createModelComponentNameBadgePlacement,
  HoveredModelComponentBadge,
} from '#component-menu/component-name-badge.jsx';
import type { ViewerPartMenu, ViewerPartMenuDecorator } from '#component-menu/use-viewer-part-menu.jsx';
import type { GraphicsRef } from '#host/workbench-host.jsx';
import { ViewerStatusPill } from '#shell/viewer-status.jsx';
import { observeViewerWidth, publishViewerWidth } from '#shell/viewer-width.js';

/**
 * What the stage shows over the canvas besides the model: nothing, running work, or a failure.
 *
 * @public
 */
export type ViewerStageStatus =
  | Readonly<{ kind: 'idle' }>
  | Readonly<{
      kind: 'loading';
      /** What is running, such as "Loading gear.glb" or a build phase. */
      label: string;
      /** From 0 to 1; omit while unknown. */
      progress?: number;
    }>
  | Readonly<{
      kind: 'failed';
      /** The error, shown in full or under "Details" when there is a summary. */
      message: string;
      /** A plain-language line shown above the details. */
      summary?: string;
      /**
       * What the person can do about it, such as a "Try again" button. With one, the stage draws the failure as an alert
       * with the summary in full (no "Details" disclosure) and the action under it.
       */
      action?: React.ReactNode;
      /**
       * Whether the stage announces a failure with an action. `false` where another live region already says it, such
       * as a route's announcement for a project open: the failure is then a group named by its summary, seen but not
       * announced a second time. Defaults to `true`, an alert.
       */
      live?: boolean;
    }>;

/**
 * What the stage hands the host's canvas element (`CadViewer` or `ModelViewer`).
 *
 * @public
 */
export type ViewerStageCanvasProps = Readonly<{
  /** The selector of the region the view cube draws in, the canvas region itself. */
  gizmoContainer: string;
  /**
   * The canvas region, for the canvas's pointer events. Keep the default offset computation: a window-relative event
   * prefix mis-rays a docked panel.
   */
  eventSource: React.RefObject<HTMLElement>;
  /** The part under a right press, for the part menu; absent while the stage has no part menu. */
  onComponentSecondaryPointerCandidate?: (target: ModelComponentSecondaryPointerTarget | undefined) => void;
}>;

/**
 * Props for {@link ViewerStage}.
 *
 * @public
 */
export type ViewerStageProps = Readonly<
  Omit<React.HTMLAttributes<HTMLDivElement>, 'children' | 'className'> & {
    /**
     * The viewer's graphics actor; the stage reads whether a model is drawn and which unit it is. `undefined` while the
     * host has none yet (such as a project still opening): the stage is laid out with its status and failure, draws no
     * model, and keeps its identity when the actor arrives.
     */
    graphicsRef: GraphicsRef | undefined;
    /** The canvas region's element id, unique on the page; the view cube draws inside it. */
    regionId: string;
    /** The canvas region's accessible name. "CAD canvas" when absent. */
    regionLabel?: string;
    /** Draws the host's canvas element with the stage's region wiring. */
    renderCanvas: (canvas: ViewerStageCanvasProps) => React.ReactNode;
    /**
     * The part menu from `useViewerPartMenu`. Without it the region takes no focus and offers no part menu, as in the
     * agent plugin's inline card or while a host's renderer is closed.
     */
    partMenu?: ViewerPartMenu;
    /** Adds host-only data to the open part menu, such as the Tau app's part thumbnail. */
    decoratePartMenu?: ViewerPartMenuDecorator;
    /**
     * Whether the canvas draws a model: the status sits higher over one and the hover label shows only then. Whether the
     * graphics actor holds an artifact when absent.
     */
    isModelShown?: boolean;
    /** What is running or failed. Idle when absent. */
    status?: ViewerStageStatus;
    /**
     * Whether the host is still waiting for what the canvas will draw, such as the model's files: the canvas region is
     * busy until then, as it is until its first frame.
     */
    isWaiting?: boolean;
    /** Host content under the status, such as an upgrade banner or a view notice. */
    statusExtra?: React.ReactNode;
    /** The bottom controls, usually `ViewerControls` with the host's slots; the hover label flips above them. */
    controls?: React.ReactNode;
    /** Host overlays inside the canvas region, such as an empty-state message. */
    children?: React.ReactNode;
    /** Classes on the stage's root, which also takes the other HTML attributes, such as a test id or key handler. */
    className?: string;
  }
>;

/** Over a model the status sits in the upper sixth, below the view cube and the tab strip, above the model's middle. */
const statusOverModelClasses = 'top-[clamp(5rem,16%,8rem)]';

/** The failure overlay's box: across the top of the canvas region, over whatever the canvas still draws. */
const failureClasses =
  'absolute top-4 right-4 left-4 z-10 mx-auto w-fit max-w-[calc(100%-2rem)] rounded-md border border-feature/40 bg-background/90 p-2 shadow-sm backdrop-blur-sm';

/** Before a model is drawn the status sits where the model will appear. */
const statusWithoutModelClasses = 'top-1/2 -translate-y-1/2';

/**
 * The status slot: the loading pill and the host's status content, placed by whether a model is drawn.
 *
 * @param props - The status, the host content and whether a model is drawn.
 * @returns The slot, or nothing with neither to show.
 */
function StageStatus({
  status,
  statusExtra,
  hasModel,
}: Readonly<Pick<ViewerStageProps, 'status' | 'statusExtra'> & { hasModel: boolean }>): React.ReactNode {
  const loading = status?.kind === 'loading' ? status : undefined;
  if (loading === undefined && statusExtra === undefined) {
    return null;
  }
  return (
    <div
      data-slot='viewer-status'
      className={cn(
        'absolute right-2 left-2 z-10 mx-auto flex w-fit max-w-full flex-col gap-2',
        hasModel ? statusOverModelClasses : statusWithoutModelClasses,
      )}
    >
      {loading === undefined ? null : <ViewerStatusPill label={loading.label} progress={loading.progress} />}
      {statusExtra}
    </div>
  );
}

/**
 * The stage's failure over the canvas region: the runtime error overlay, or, with an action the person can take, one
 * alert with what failed, what it means and the action, announced once (UI Policy § 5). Where another live region says
 * the failure (`live: false`), it is a group named by its summary instead, so it is not announced twice. Whatever the canvas still
 * draws stays under it. While no model is drawn the alert is centred where the status pill sits, so a wait that fails
 * says so in the place the person was already looking.
 *
 * @param props - The failed status and whether a model is drawn.
 * @returns The failure overlay.
 */
function StageFailure({
  failure,
  hasModel,
}: Readonly<{
  failure: Extract<ViewerStageStatus, { kind: 'failed' }>;
  hasModel: boolean;
}>): React.JSX.Element {
  const summaryId = useId();
  if (failure.action === undefined) {
    return <RuntimeErrorOverlay message={failure.message} summary={failure.summary} className={failureClasses} />;
  }
  const isLive = failure.live !== false;
  return (
    <div
      role={isLive ? 'alert' : 'group'}
      aria-labelledby={isLive || failure.summary === undefined ? undefined : summaryId}
      data-slot='viewer-failure'
      className={cn(
        failureClasses,
        'flex max-w-[min(24rem,calc(100%-2rem))] flex-col items-center gap-2 p-3 text-center',
        hasModel ? undefined : statusWithoutModelClasses,
      )}
    >
      <div className='flex items-start gap-2 text-left'>
        {/* The icon sits in a box one line of the first text tall, so it is centred on that line (UI Policy § 5). */}
        <span className='flex h-lh shrink-0 items-center text-sm'>
          <AlertTriangle aria-hidden className='size-4 text-feature' strokeWidth={1.5} />
        </span>
        <div className='flex flex-col gap-1'>
          {failure.summary === undefined ? null : (
            <p id={summaryId} className='text-sm font-medium'>
              {failure.summary}
            </p>
          )}
          <p className={failure.summary === undefined ? 'text-sm' : 'text-xs text-muted-foreground'}>
            {failure.message}
          </p>
        </div>
      </div>
      {failure.action}
    </div>
  );
}

/**
 * Publishes the stage's own width tier while the stage is the fullscreen element. Fullscreen takes the stage out of the
 * lane whose layout owner publishes its tier, so the lane's narrow tier would hold the bar's labels back on a full
 * screen. While fullscreen the stage fills the screen and no divider resizes it, so it observes its own width; on exit
 * it drops the attribute and the lane decides again.
 *
 * @param stageRef - The stage's root, the element fullscreen takes (`[data-viewer-frame]`).
 */
function useFullscreenViewerWidth(
  // oxlint-disable-next-line @typescript-eslint/no-restricted-types -- React ref object
  stageRef: React.RefObject<HTMLDivElement | null>,
): void {
  useEffect(() => {
    const stage = stageRef.current;
    if (stage === null) {
      return undefined;
    }
    let stopObserving: (() => void) | undefined;
    const sync = (): void => {
      const isFullscreen = document.fullscreenElement === stage;
      if (isFullscreen && stopObserving === undefined) {
        publishViewerWidth(stage, stage.clientWidth);
        stopObserving = observeViewerWidth(stage);
      } else if (!isFullscreen && stopObserving !== undefined) {
        stopObserving();
        stopObserving = undefined;
        delete stage.dataset['viewerWidth'];
      }
    };
    document.addEventListener('fullscreenchange', sync);
    sync();
    return () => {
      document.removeEventListener('fullscreenchange', sync);
      stopObserving?.();
    };
  }, [stageRef]);
}

/**
 * The canvas stage. Render it inside the host's `GraphicsProvider`, `KeyboardProvider` and `TooltipProvider`, under an
 * element that publishes the stage's width tier (`publishViewerWidth` or `observeViewerWidth` from
 * `@taucad/workbench-panes/shell/viewer-width`): the bar and the issues list lay out by it. While the stage is the
 * fullscreen element it publishes its own tier from its own width. Pointer
 * moves place the hover label outside React, writing to the label alone and nothing while no label is drawn; only pointer
 * entry and exit are state, and a move with a button held (an orbit, a touch) is a drag that enters nothing.
 *
 * @param props - The graphics actor, the region, the canvas renderer, the part menu, the status and the slots.
 * @returns The stage, filling its parent.
 * @public
 *
 * @example <caption>A host draws its model viewer on the stage</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { ModelViewer } from '@taucad/viewer/model-viewer';
 * import type { GraphicsRef } from '@taucad/workbench-panes/host/workbench-host';
 * import { useViewerPartMenu } from '@taucad/workbench-panes/component-menu/use-viewer-part-menu';
 * import { ViewerStage } from '@taucad/workbench-panes/shell/viewer-stage';
 *
 * export function Stage({ graphicsRef }: { readonly graphicsRef: GraphicsRef }): React.JSX.Element {
 *   const partMenu = useViewerPartMenu({ graphicsRef });
 *   return createElement(ViewerStage, {
 *     graphicsRef,
 *     regionId: 'tau-viewer-canvas',
 *     partMenu,
 *     status: { kind: 'loading', label: 'Loading gear.glb', progress: 0.5 },
 *     renderCanvas: ({ gizmoContainer, onComponentSecondaryPointerCandidate }) =>
 *       createElement(ModelViewer, {
 *         graphicsRef,
 *         artifact: undefined,
 *         artifactHash: undefined,
 *         gizmoContainer,
 *         onComponentSecondaryPointerCandidate,
 *       }),
 *   });
 * }
 * ```
 */
export function ViewerStage({
  graphicsRef,
  regionId,
  regionLabel = 'CAD canvas',
  renderCanvas,
  partMenu,
  decoratePartMenu,
  isModelShown,
  status,
  isWaiting = false,
  statusExtra,
  controls,
  children,
  className,
  ...layoutProps
}: ViewerStageProps): React.JSX.Element {
  const layoutRef = useRef<HTMLDivElement>(null);
  useFullscreenViewerWidth(layoutRef);
  const controlsRef = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line @typescript-eslint/no-restricted-types -- required by React
  const ownRegionRef = useRef<HTMLElement | null>(null);
  const regionRef = partMenu?.regionProps.ref ?? ownRegionRef;
  const [isPointerOver, setIsPointerOver] = useState(false);
  const hasArtifact = useSelector(graphicsRef, (state) => state?.context.artifact !== undefined);
  const hasModel = isModelShown ?? hasArtifact;
  const unitId = useSelector(graphicsRef, (state) => state?.context.modelInteractionUnitId);
  // A mounted Three canvas (or the placeholder holding its place during the WebGPU probe) attaches a canvas actor that
  // awaits its first frame on screen; until then the region is busy, so assistive technology and automation wait for a
  // drawn stage. On a software adapter that first frame can take seconds of pipeline compiling. Content that draws no
  // frames (an SVG) attaches no canvas, so it is never busy.
  const canvasRef = useSelector(graphicsRef, (state) => state?.context.canvas?.ref);
  const isBusy = useSelector(canvasRef, selectCanvasAwaitingFrame);

  const [placement] = useState(createModelComponentNameBadgePlacement);

  const handlePointerMove = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      // A move with a button held is a drag: an orbit, a pan or a touch, which has no hover. It never places the label
      // or counts as the pointer coming over the canvas, so a touch stroke renders nothing here.
      if (event.buttons !== 0) {
        placement.drag();
        return;
      }
      const layout = layoutRef.current;
      if (layout === null) {
        return;
      }
      // The controls are read at each placement: the bar grows and shrinks as tools start and stop.
      placement.hover(layout, { clientX: event.clientX, clientY: event.clientY }, controlsRef.current);
      // Only entry is state: a repeated update could still render the stage once more on a later move.
      if (!isPointerOver) {
        setIsPointerOver(true);
      }
    },
    [isPointerOver, placement],
  );
  const handlePointerLeave = useCallback(() => {
    setIsPointerOver(false);
  }, []);

  const failure = status?.kind === 'failed' ? status : undefined;
  const canvas = renderCanvas({
    gizmoContainer: `#${regionId}`,
    eventSource: regionRef as React.RefObject<HTMLElement>,
    onComponentSecondaryPointerCandidate: partMenu?.onComponentSecondaryPointerCandidate,
  });

  return (
    <div
      {...layoutProps}
      ref={layoutRef}
      data-viewer-frame
      data-slot='viewer-stage'
      className={cn('group/viewer fullscreen:bg-background relative flex h-full flex-col', className)}
    >
      <StageStatus status={status} statusExtra={statusExtra} hasModel={hasModel} />
      <section
        {...partMenu?.regionProps}
        ref={regionRef}
        id={regionId}
        data-slot='viewer-canvas-region'
        data-testid='cad-viewer-canvas-region'
        role='application'
        aria-label={regionLabel}
        aria-busy={isBusy || isWaiting || undefined}
        tabIndex={partMenu === undefined ? undefined : 0}
        /* The orientation cube stacks under the viewer bar (z-10): on a short stage, such as a phone's at Half, the
           cube's box reaches the bar and would take its taps. The cube styles its own states (`viewportGizmoClassName`).
           A canvas the renderer has not sized yet (no `width` attribute) fills its box rather than the element's 300 by
           150 default, so it is attached at the stage's size (U12). */
        className='relative min-h-0 flex-1 overflow-hidden focus-visible:focus-outline [&_canvas:not([width])]:size-full [&>.viewport-gizmo-cube]:z-[5]'
        onPointerMove={handlePointerMove}
        onPointerLeave={handlePointerLeave}
        onPointerCancel={handlePointerLeave}
      >
        {canvas}
        {failure === undefined ? null : <StageFailure failure={failure} hasModel={hasModel} />}
        {children}
      </section>
      {partMenu?.renderMenu(decoratePartMenu)}
      {/* The hover label reads the view's model interaction, which comes with its graphics actor. */}
      {graphicsRef === undefined ? null : (
        <HoveredModelComponentBadge
          unitId={unitId}
          isSuppressed={!isPointerOver || !hasModel || partMenu?.isOpen === true}
          placement={placement}
        />
      )}
      {controls === undefined ? null : (
        /* The bar is centred on the last line and grows upward as tools start. */
        <div
          ref={controlsRef}
          data-slot='viewer-controls'
          className='pointer-events-none absolute inset-x-2 bottom-2 z-10 flex flex-col items-center-safe gap-2'
        >
          {controls}
        </div>
      )}
    </div>
  );
}
