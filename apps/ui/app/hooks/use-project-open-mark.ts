import { createContext, useContext, useLayoutEffect, useMemo, useRef } from 'react';
import { useSelector } from '@xstate/react';
import type { ActorRefFrom } from 'xstate';
import type { graphicsMachine } from '@taucad/viewer/machines/graphics.machine';
import { useLocation } from 'react-router';
import { pageProjectOpenPerformance } from '@taucad/ui-core/lib/project-open-performance';
import { openWaitContext } from '#hooks/use-wait-start.js';

/** The open marks a fact of the page measures (STO-25 E0, `projectOpenMarkPhases`). */
type ProjectOpenMarkPhase = 'composer.usable' | 'canvas.presented' | 'model.rendered';

/**
 * The focused project's open start on the page's `performance.now()` clock, which every open mark counts from. Only the
 * focused project's view provides it, so a surface of any other page (Home's composer while the frame is already drawn
 * for the destination) measures nothing.
 *
 * @public
 */
export const projectOpenStartContext = createContext<number | undefined>(undefined);
/* The render-count gate finds the focused project's subtree by this name, which a production build keeps. */
projectOpenStartContext.displayName = 'ProjectOpenStart';

/** The latest router navigation's start, heard synchronously from the router as the navigation begins. */
let latestNavigation: Readonly<{ pathname: string; at: number }> | undefined;

/**
 * Note that the router started a navigation to `pathname` now: inside the click or key press that asked for it, so
 * an open reached by a client navigation counts from it rather than from the route's commit.
 *
 * @param pathname - The destination's pathname.
 * @param at - When it started, on the page's `performance.now()` clock.
 * @public
 */
export const noteNavigationStart = (pathname: string, at: number): void => {
  latestNavigation = { pathname, at };
};

/**
 * The open start for the focused project's view: the router's navigation start to its pathname when it began no later
 * than the workspace frame's own open (a client navigation, project to project too, whose frame open is the route's
 * commit), else the frame's (navigation start, 0, for the document's own open).
 *
 * @returns The open start, or `undefined` outside a workspace frame.
 * @public
 */
export function useProjectOpenStart(): number | undefined {
  const { pathname } = useLocation();
  const frameStart = useContext(openWaitContext)?.startedAt;
  return useMemo(() => {
    if (frameStart === undefined) {
      return undefined;
    }
    const navigation = latestNavigation;
    return navigation !== undefined && navigation.pathname === pathname && navigation.at <= frameStart
      ? navigation.at
      : frameStart;
  }, [frameStart, pathname]);
}

/**
 * Measure an open mark once per project open, when its fact first holds: `tau.load.<phase>` from the focused project's
 * open start to `at`, the fact's own moment, or else to the commit in which it first holds. A fact that holds outside
 * the focused project's view, or before its open started, measures nothing. No timer: the mark is the fact.
 *
 * @param phase - The mark the fact makes.
 * @param isReached - Whether the fact holds in this render.
 * @param at - The fact's moment on the page's `performance.now()` clock, when it has one of its own.
 * @public
 */
export function useProjectOpenMark(phase: ProjectOpenMarkPhase, isReached: boolean, at?: number): void {
  const startedAt = useContext(projectOpenStartContext);
  /* The open this mount measured, so a later open in the same mount is measured again. */
  const measuredOpen = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    if (!isReached || startedAt === undefined || measuredOpen.current === startedAt) {
      return;
    }
    const end = at ?? performance.now();
    if (end < startedAt) {
      return;
    }
    measuredOpen.current = startedAt;
    pageProjectOpenPerformance().record(phase, { start: startedAt, end, outcome: 'ok' });
  }, [at, isReached, phase, startedAt]);
}

/**
 * The main viewer's open marks: its canvas's first presented frame (`canvas.presented`, at the commit that sees it)
 * and its model's first frame (`model.rendered`, at the moment the mesh submitted it). Any other viewer measures
 * nothing, whether or not the status pane is open.
 *
 * @param graphicsActor - The viewer's graphics actor.
 * @param isMain - Whether this viewer is the project's main viewer.
 * @public
 */
export function useMainViewerOpenMarks(
  graphicsActor: ActorRefFrom<typeof graphicsMachine> | undefined,
  isMain: boolean,
): void {
  const canvasRef = useSelector(graphicsActor, (snapshot) => snapshot?.context.canvas?.ref);
  const isCanvasPresented = useSelector(canvasRef, (snapshot) => snapshot?.matches('presented') ?? false);
  /* The latest committed model's first frame: one from before this open ended before its start and measures nothing,
   * and the open's first is measured in the commit that sees it, which a later model's frame cannot precede. Another
   * viewer does not read it, so its frames render nothing here. Accepted gap: a viewer that becomes main during the open
   * (a person's action mid-open) can read the previous file's latest frame; following it would re-render every other
   * viewer on each frame, which the render-count gate forbids. */
  const modelFrameAt = useSelector(isMain ? graphicsActor : undefined, (snapshot) => snapshot?.context.modelFrameAt);
  useProjectOpenMark('canvas.presented', isMain && isCanvasPresented);
  useProjectOpenMark('model.rendered', isMain && modelFrameAt !== undefined, modelFrameAt);
}
