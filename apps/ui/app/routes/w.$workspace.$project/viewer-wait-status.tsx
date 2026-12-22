import { useContext, useEffect, useState } from 'react';
import type { LargeObjectsFacet } from '@taucad/revisions';
import { WaitIndicator } from '@taucad/ui/components/wait-indicator';
import type { WaitIndicatorProps } from '@taucad/ui/components/wait-indicator';
import { useWaitClock, useWaitClockSource } from '@taucad/ui/hooks/use-wait-clock';
import { cn } from '@taucad/ui/utils/cn';
import type { WaitProgressStep } from '@taucad/ui/utils/wait-timing';
import type { ViewerStageStatus } from '@taucad/workbench-panes/shell/viewer-stage';
import { useFileCheckSlow, useLargeObjects } from '#hooks/use-project-availability.js';
import type { ModelAvailability } from '#hooks/use-project-availability.js';
import { useRevisionStatusFacet } from '#hooks/use-revision-status.js';
import { isInOpen, openWaitContext, useSettleOpenWait, useWaitStart } from '#hooks/use-wait-start.js';
import type { OpenWait } from '#hooks/use-wait-start.js';
import type { CadBuildStep } from '#machines/cad.machine.js';
import { projectFilesCopy, projectOpenCopy } from '#lib/project-open-copy.js';
import {
  isProjectFilesFailure,
  largeObjectsProgressText,
  ModelFilesRetry,
  modelFilesFailure,
  ProjectFilesAction,
  useIsOpenBoundWait,
  useProjectOpenRetry,
} from '#routes/w.$workspace.$project/project-sync-placeholder.js';
import { advanceViewerProgress, openingProgress } from '#routes/w.$workspace.$project/viewer-wait-progress.js';
import type {
  ViewerProgress,
  ViewerWaitGroup,
  ViewerWaitStep,
} from '#routes/w.$workspace.$project/viewer-wait-progress.js';

/**
 * Everything the viewer's stage can wait on or fail at before it draws the model: the project's own open on this device
 * (opening, downloading, preparing, or offline, failed or signed out) and the model's own files (a check, a download or
 * its failure). The stage stays mounted through all of them and says each in its status slot.
 */
export type ViewerWait = Exclude<ModelAvailability, 'ready'>;

/** The waits that are running, which the stage's pill says. */
type RunningViewerWait = Extract<ViewerWait, 'connecting' | 'downloading' | 'preparing' | 'filesChecking' | 'files'>;

/**
 * Whether the stage is waiting for something that is still on its way, rather than for a person to act on a failure.
 *
 * @param wait - The stage's wait, if any.
 * @returns `true` while the pill says what is running.
 */
export const isRunningViewerWait = (wait: ViewerWait | undefined): wait is RunningViewerWait =>
  wait === 'connecting' ||
  wait === 'downloading' ||
  wait === 'preparing' ||
  wait === 'filesChecking' ||
  wait === 'files';

/**
 * Whether a wait is a step of the project's own open, rather than a wait for the model's files.
 *
 * @param wait - The running wait.
 * @returns `true` while connecting, downloading or preparing.
 */
const isProjectOpenStep = (wait: RunningViewerWait): boolean =>
  wait === 'connecting' || wait === 'downloading' || wait === 'preparing';

/** A download's numbers, as the pill and its detail line read them. */
type Measured = Readonly<{ fraction: number | undefined; numbers: string | undefined; key: string }>;

/**
 * A download's progress, from the large-object facet: the fraction the percentage stands on, the numbers the detail line
 * shows, and a key that changes whenever the wait moves on, which restarts the slow mark.
 *
 * @param step - The step the wait is in.
 * @param facet - The large-object download, when one runs.
 * @returns The download's measure; no fraction or numbers for a step that is no download or has no known size.
 */
function measure(step: ViewerWaitStep, facet: LargeObjectsFacet | undefined): Measured {
  const isDownload = step === 'files' || step === 'downloading';
  if (!isDownload || facet === undefined || facet.totalBytes <= 0) {
    return { fraction: undefined, numbers: undefined, key: step };
  }
  return {
    fraction: Math.min(1, facet.bytes / facet.totalBytes),
    numbers: largeObjectsProgressText(facet),
    key: `${step}:${facet.objects}:${facet.bytes}`,
  };
}

/** The step a wait for the project or the model's files is in. A check of files already here is part of opening them. */
const waitSteps = {
  connecting: 'opening',
  downloading: 'downloading',
  preparing: 'preparing',
  filesChecking: 'opening',
  files: 'files',
} as const satisfies Record<RunningViewerWait, ViewerWaitStep>;

/** The progress a wait showed last, and what it was read from. */
type TrackedProgress = Readonly<{ key: string | undefined; progress: ViewerProgress | undefined }>;

/**
 * The wait's one percentage, advanced as the wait moves from step to step or its download moves on, and read from the
 * clock only then (React's "information from previous renders" pattern; no timer). An open carries on from the step its
 * record holds, so a second surface that shows the status, such as a covering sheet's header, does not start over.
 *
 * @param input - The step, what the wait is for and how much of the step is measured; and the open, while the wait is
 *   the open's.
 * @returns The step the percentage is in; the last one once the wait has ended, for an indicator still on screen.
 */
function useViewerProgress({
  step,
  group,
  measured,
  open,
}: Readonly<{
  step: ViewerWaitStep | undefined;
  group: ViewerWaitGroup;
  measured: number | undefined;
  open: OpenWait | undefined;
}>): WaitProgressStep | undefined {
  const clock = useWaitClockSource();
  const [tracked, setTracked] = useState<TrackedProgress>(() => ({
    key: undefined,
    progress:
      open === undefined
        ? undefined
        : { group: 'open', hasFetched: false, step: open.record.progress() ?? openingProgress(open.startedAt) },
  }));
  const key = step === undefined ? undefined : `${group}:${step}:${measured ?? ''}`;
  let current = tracked;
  if (key !== tracked.key) {
    /* A wait of its own starts its percentage over; the steps of one open share theirs across a moment with none. */
    const previous = tracked.key === undefined && open === undefined ? undefined : tracked.progress;
    current = {
      key,
      progress:
        step === undefined
          ? tracked.progress
          : advanceViewerProgress(previous, {
              group,
              step,
              measured,
              /* The time the percentage's CSS animation counts from (`WaitClock`). */
              at: clock.animationNow === undefined ? clock.now() : clock.animationNow(),
            }),
    };
    setTracked(current);
  }
  const shown = current.progress?.step;
  const record = open?.record;
  useEffect(() => {
    if (shown !== undefined) {
      record?.advance(shown);
    }
  }, [record, shown]);
  return shown;
}

/**
 * The pill's words for a wait: the open's one label for every step of a project open, and for a wait for the model's
 * files that the open bore; the model's own words for a wait for its files that began after the open.
 *
 * @param wait - The wait the pill shows.
 * @param isOpen - Whether the pill's wait is the project's open.
 * @param isSlowCheck - Whether the session reports the file check slow.
 * @returns The label, which the pill ends with an ellipsis.
 */
function pillLabel(wait: RunningViewerWait, isOpen: boolean, isSlowCheck: boolean): string {
  if (isOpen) {
    return isSlowCheck ? projectOpenCopy.slowLabel : projectOpenCopy.label;
  }
  if (wait === 'files') {
    return 'Downloading model files';
  }
  return isSlowCheck ? 'Still checking model files' : 'Checking model files';
}

type WaitDelayStyle = React.CSSProperties & Partial<Record<`--${string}`, string>>;

/**
 * The detail line's row, always laid out and hanging below the pill, so its words arriving or changing move nothing. A
 * download's numbers are laid out from the wait's start and shown by CSS at the ladder's detail mark (1 s); a step with
 * no numbers leaves the row empty. Once a download has made no progress for the slow mark, its numbers give way to what
 * to do. New waits and each progress get new elements, so the animations restart from their delays.
 *
 * @param props - The pill's timing and counts, the numbers, and whether the wait can be slow.
 * @returns The detail row.
 */
function ViewerWaitCaption({
  timing,
  wait,
  stall,
  numbers,
  isStallable,
}: {
  readonly timing: ReturnType<typeof useWaitClock>['timing'];
  readonly wait: number;
  readonly stall: number;
  readonly numbers: string | undefined;
  readonly isStallable: boolean;
}): React.JSX.Element {
  const isWaiting = timing.state === 'waiting';
  const slowStyle: WaitDelayStyle | undefined = isWaiting ? { '--wait-slow-delay': timing.slowDelay } : undefined;
  return (
    <p
      data-slot='viewer-wait-caption'
      className='absolute top-full left-1/2 mt-1.5 grid h-4 w-72 max-w-[calc(100cqw-1rem)] -translate-x-1/2 text-center text-xs text-muted-foreground tabular-nums *:min-w-0 *:truncate *:[grid-area:1/1]'
    >
      {/* Mounted for the whole wait, numbers or none, so its reveal counts from the wait's start, not a later step's. */}
      {isWaiting ? (
        <span
          key={`detail-${wait}`}
          data-slot='viewer-wait-caption-text'
          className='wait-detail'
          style={{ '--wait-detail-delay': timing.detailDelay } satisfies WaitDelayStyle}
        >
          {numbers === undefined ? null : (
            <span
              key={`numbers-${stall}`}
              className={isStallable ? 'wait-until-slow' : undefined}
              style={isStallable ? slowStyle : undefined}
            >
              {numbers}
            </span>
          )}
        </span>
      ) : null}
      {isWaiting && isStallable ? (
        <span
          key={`slow-${wait}-${stall}`}
          data-slot='viewer-wait-caption-slow'
          className='wait-after-slow'
          style={slowStyle}
        >
          {projectOpenCopy.slowHelper}
        </span>
      ) : null}
    </p>
  );
}

/**
 * Whether the pill's current wait is the project's open, from the step it began at: a project open step, or a wait for
 * the model's files that the open itself waited for. A wait for the model's files that begins after the open is the
 * model's own. Kept with React's "information from previous renders" pattern; no effect runs.
 *
 * @param wait - The running wait, if any.
 * @returns Whether the pill says the open's one label.
 */
function useIsOpenPill(wait: RunningViewerWait | undefined): boolean {
  const isOpenBound = useIsOpenBoundWait();
  const opensNow = wait !== undefined && (isProjectOpenStep(wait) || isOpenBound);
  const [tracked, setTracked] = useState({ isActive: wait !== undefined, isOpen: opensNow });
  let current = tracked;
  if (tracked.isActive !== (wait !== undefined)) {
    current = { isActive: wait !== undefined, isOpen: wait === undefined ? tracked.isOpen : opensNow };
  } else if (wait !== undefined && opensNow && !tracked.isOpen) {
    current = { ...tracked, isOpen: true };
  }
  if (current !== tracked) {
    setTracked(current);
  }
  return current.isOpen;
}

/**
 * The open the viewer's wait belongs to, from the viewer's mount until the open is over: the model it opened for is
 * drawn, or it is known that none will be.
 *
 * @param isSettled - Whether the open's outcome is on the stage.
 * @returns The open while the viewer is still opening with it.
 */
function useViewerOpen(isSettled: boolean): OpenWait | undefined {
  const open = useContext(openWaitContext);
  const [isMember, setIsMember] = useState(() => isInOpen(open));
  if (isMember && isSettled) {
    setIsMember(false);
  }
  useSettleOpenWait(isSettled);
  return isMember && !isSettled ? open : undefined;
}

/** The build's one label, for every step of it (Progressive Loading Policy rules 18 and 19): never a transport step. */
export const viewerBuildLabel = 'Rendering';

/**
 * What the stage does once its files are here, on the way to the first model it draws and to every one after it.
 */
export type ViewerBuild = Readonly<{
  /** The running build's step; `undefined` while none runs. */
  step: CadBuildStep | undefined;
  /**
   * What is still to come before the open's model is drawn while no build runs: the view's graphics (`opening`), the
   * pane's own view (`viewing`), or the model's first frame (`drawing`). Only an open waits for these: later, the model
   * already on screen stays until the next one replaces it.
   */
  openStep: Extract<ViewerWaitStep, 'opening' | 'viewing' | 'drawing'> | undefined;
  /** Whether the open's outcome is on the stage: a drawn model, or the reason there is none. */
  isSettled: boolean;
}>;

const noBuild: ViewerBuild = { step: undefined, openStep: undefined, isSettled: false };

/** What the viewer's wait shows, wherever it is drawn: the stage's pill, or a covering sheet's header slot. */
type ViewerWaitModel = Readonly<{
  /** Whether a wait is running now. */
  isActive: boolean;
  /** Whether a wait has run, so the indicator is mounted: it keeps its slot, and its hold, after the wait. */
  hasWaited: boolean;
  /** The project's download is running: the one step whose stall Try again can restart. */
  isStallable: boolean;
  /** The session reports the open's file check slow. */
  isSlowCheck: boolean;
  /**
   * Whether the indicator says itself (rule 22): the open where no route announces it, a wait for the model's files after
   * the open, and a build a person started.
   */
  isLive: boolean;
  /** The wait's timing and counts, which the detail line keys its marks on. */
  clock: ReturnType<typeof useWaitClock>;
  /** The download's numbers while the wait runs. */
  numbers: string | undefined;
  /** The indicator's props: its words, its start, its percentage and its stall. */
  indicator: Omit<WaitIndicatorProps, 'variant' | 'live' | 'className'>;
}>;

/**
 * The viewer's wait as its indicator says it (Progressive Loading Policy rules 16 to 19): one clock and one percentage
 * from the project open's first step to its drawn model, one label for the open's steps and one for its build, and slow
 * words with "Try again" only once the project's download has made no progress for 10 s. A build or a wait for the
 * model's files after the open counts from its own start. Every mark is a CSS delay read when the wait starts, ends or
 * moves on; no timer runs.
 *
 * @param wait - The viewer's wait for its files, `undefined` once there is none.
 * @param build - What the stage does once its files are here.
 * @param isOpenAnnounced - Whether the route announces the project's open.
 * @returns What the indicator and its detail line show.
 */
function useViewerWaitModel(
  wait: ViewerWait | undefined,
  build: ViewerBuild,
  isOpenAnnounced: boolean,
): ViewerWaitModel {
  const isSlowCheck = useFileCheckSlow() && wait === 'filesChecking';
  const facet = useLargeObjects();
  const retryOpen = useProjectOpenRetry();
  const open = useViewerOpen(build.isSettled);
  const filesWait = isRunningViewerWait(wait) ? wait : undefined;
  const isOpenPill = useIsOpenPill(filesWait);
  /* A failed wait is said by the stage's failure, so nothing runs beside it. */
  const buildStep = wait === undefined ? (build.step ?? (open === undefined ? undefined : build.openStep)) : undefined;
  const step = filesWait === undefined ? buildStep : waitSteps[filesWait];
  const isActive = step !== undefined;
  const own = useWaitStart(isActive);
  const startedAt = open === undefined ? own.startedAt : Math.min(open.startedAt, own.startedAt);
  const isOpen = open !== undefined || (filesWait !== undefined && isOpenPill);
  const isBuilding = step !== undefined && filesWait === undefined && step !== 'opening';
  /* A shown indicator keeps its words while it holds its minimum after the wait. */
  const label = isBuilding
    ? viewerBuildLabel
    : filesWait === undefined
      ? projectOpenCopy.label
      : pillLabel(filesWait, isOpen, isSlowCheck);
  const isLive = isOpen ? !isOpenAnnounced : !isBuilding || own.isGesture;
  const [held, setHeld] = useState({ label, isLive });
  if (isActive && (held.label !== label || held.isLive !== isLive)) {
    setHeld({ label, isLive });
  }
  const [hasWaited, setHasWaited] = useState(isActive);
  if (isActive && !hasWaited) {
    setHasWaited(true);
  }
  const measured = step === undefined ? undefined : measure(step, facet);
  const isStallable = wait === 'downloading';
  /* The same timing the indicator reads: pure, from the wait's start, end and progress. */
  const clock = useWaitClock({ active: isActive, startedAt, progress: measured?.key });
  const progress = useViewerProgress({
    step,
    group: isOpen ? 'open' : isBuilding ? 'build' : 'files',
    measured: measured?.fraction,
    open,
  });
  return {
    isActive,
    hasWaited: hasWaited || isActive,
    isStallable,
    isSlowCheck,
    isLive: isActive ? isLive : held.isLive,
    clock,
    numbers: measured?.numbers,
    indicator: {
      active: isActive,
      startedAt,
      label: isActive ? label : held.label,
      slowLabel: isStallable ? projectOpenCopy.slowLabel : undefined,
      onRetry: isStallable ? retryOpen : undefined,
      progress,
      progressKey: measured?.key,
    },
  };
}

/**
 * The viewer stage's one status from the project open's start to the drawn model, and through every later wait
 * (Progressive Loading Policy rules 15 to 22): one pill, the shipped viewer pill skin, from 300 ms, that says one label
 * for the whole project open ("Opening project"), then "Rendering" for its build, or the model's own words for a wait for
 * its files that began after it. One indicator carries every step, so a step that follows another never changes the
 * pill's place, restarts its spinner or leaves a moment without it.
 *
 * The pill always shows a percentage that only moves forward (`viewer-wait-progress.ts`): a download's measured one, or
 * the range of the step the wait is in. Under it one muted detail line is always laid out, hanging below it so the pill
 * never moves: from 1,000 ms it gives a download's numbers, and nothing for a step without them. Once the project's
 * download has made no progress for 10,000 ms the pill reads "Still opening project" with "Try again", and the detail
 * line says what to do; every progress restarts that mark, so a download that moves is never called slow. A file check
 * the session reports slow reads its slow words with "Try again" (T5, A14). A failure drops the pill at once: the stage's
 * failure card says it ({@link useViewerWaitFailure}).
 *
 * Every mark is a CSS animation delay from `utils/wait-timing`, computed when the wait starts or moves on, so no timer
 * runs and a remount part way through keeps the wait's clock. The words, and "Try again", are laid out from the start
 * and stay hidden, out of focus and the accessibility tree, until their mark.
 *
 * Where the open's route announces it, neither the pill nor the detail line is live. The stage's other status
 * (`children`, what a build left to act on) shares the pill's cell and stays mounted: it gives way from the frame the
 * pill reveals in and while the pill holds, on the same CSS delays, so a wait too short to show the pill never hides it.
 *
 * @param props - The stage's wait for its files, `undefined` once there is none; what it does once they are here;
 *   whether the route announces the open; and the status it shares a cell with.
 * @returns The status slot's wait content.
 */
export function ViewerWaitStatus({
  wait,
  build = noBuild,
  isOpenAnnounced = true,
  children,
}: {
  readonly wait: ViewerWait | undefined;
  readonly build?: ViewerBuild;
  readonly isOpenAnnounced?: boolean;
  readonly children?: React.ReactNode;
}): React.JSX.Element {
  const { isActive, hasWaited, isStallable, isSlowCheck, isLive, clock, numbers, indicator } = useViewerWaitModel(
    wait,
    build,
    isOpenAnnounced,
  );
  const { timing } = clock;
  /* The pill mounts with the stage's first running wait and stays for its hold; a failure drops it at once. */
  const isPillShown = hasWaited && (wait === undefined || isActive);
  const concealStyle: WaitDelayStyle | undefined =
    timing.state === 'waiting' ? { '--wait-slow-delay': timing.revealDelay } : undefined;
  return (
    <div className='relative'>
      {/* A holding pill sets `--viewer-wait-held` on this cell, a few elements, and the stage's other status reads it: the
          cell tests its own subtree, so no rule below it tests an ancestor (I7, S1 of
          `docs/research/app-styling-performance.md`). */}
      <div className='grid justify-items-center *:[grid-area:1/1] has-[[data-slot=wait-indicator][data-state=holding]]:[--viewer-wait-held:hidden]'>
        <div data-slot='viewer-wait-status' className='flex items-center justify-center gap-1.5'>
          {isPillShown ? <WaitIndicator {...indicator} variant='pill' live={isLive} /> : null}
          {isSlowCheck ? <ModelFilesRetry /> : null}
        </div>
        {children === undefined ? null : (
          /* `wait-until-slow` conceals at its delay, set here to the pill's reveal. With no hold the property is unset,
             so the declaration is invalid at computed-value time and `visibility` inherits, as with none. */
          <div
            className={cn(
              '[visibility:var(--viewer-wait-held)]',
              concealStyle === undefined ? undefined : 'wait-until-slow',
            )}
            style={concealStyle}
          >
            {children}
          </div>
        )}
      </div>
      <ViewerWaitCaption
        timing={timing}
        wait={clock.wait}
        stall={clock.stall}
        numbers={isActive ? numbers : undefined}
        isStallable={isStallable}
      />
    </div>
  );
}

/**
 * The viewer's status where a phone sheet at full covers the viewer (rule 17): the same words and percentage in the
 * sheet header's trailing slot, in the indicator's inline skin, so the status moves instead of being shown twice. The
 * covered viewer is inert. Running waits for the project and its files only, with the stalled download's slow words and
 * its one "Try again", or the slow file check's retry; a failure is the covering sheet's notice
 * (`CoveringSheetFailure`).
 *
 * @param props - The viewer's wait, `undefined` once there is none.
 * @returns The header slot's indicator.
 */
export function ViewerWaitInline({ wait }: { readonly wait: ViewerWait | undefined }): React.JSX.Element {
  const { indicator, isLive, isSlowCheck } = useViewerWaitModel(wait, noBuild, true);
  return (
    <span className='inline-flex items-center gap-1.5'>
      <WaitIndicator {...indicator} variant='inline' live={isLive} />
      {/* The slow check's retry: the inert viewer's own is out of reach. */}
      {isSlowCheck ? <ModelFilesRetry /> : null}
    </span>
  );
}

/**
 * The stage's failure for a wait that cannot go on by itself: a project open that is offline, failed or needs a
 * sign-in, with the open's words and action, or a download of the model's files that did not finish. The route's
 * announcement already says a failed open, so that failure is a labelled group, not a second alert (rule 22); a failed
 * download of the model's files is said by the stage alone.
 *
 * @param wait - The stage's wait, if any.
 * @returns The failed status, or `undefined` while nothing failed.
 */
export function useViewerWaitFailure(wait: ViewerWait | undefined): ViewerStageStatus | undefined {
  const failure = wait !== undefined && isProjectFilesFailure(wait) ? wait : undefined;
  /* Facets (U2): the stage re-renders when the failure's words change, not on every frame. */
  const summary = useRevisionStatusFacet((status) =>
    failure === undefined ? undefined : projectFilesCopy(failure, status)[0],
  );
  const message = useRevisionStatusFacet((status) =>
    failure === undefined ? undefined : projectFilesCopy(failure, status)[1],
  );
  if (wait === 'filesFailed') {
    return modelFilesFailure;
  }
  if (failure === undefined || summary === undefined || message === undefined) {
    return undefined;
  }
  return { kind: 'failed', summary, message, action: <ProjectFilesAction state={failure} />, live: false };
}
