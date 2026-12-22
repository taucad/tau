import { waitPercentAt } from '@taucad/ui/utils/wait-timing';
import type { WaitProgressStep } from '@taucad/ui/utils/wait-timing';
import type { CadBuildStep } from '#machines/cad.machine.js';

/*
 * How far a viewer's wait is, as one percentage from its first step to its last (Progressive Loading Policy rule 18).
 *
 * Nothing in a project open or a build says how long the rest will take, but each step says when it begins. So every step
 * owns a range of the percentage: reaching a step is what moves the percentage to its range, and inside the range it
 * climbs by itself, ever more slowly, and never reaches the end (`WaitProgressStep`). A download with a known size is the
 * one step that is measured, and stands where its bytes are. The ranges are shares of a typical wait, not promises.
 */

/** What a viewer waits for, in order: the project's open, its model's files, then the build, then its first frame. */
export type ViewerWaitStep = 'opening' | 'downloading' | 'preparing' | 'files' | CadBuildStep | 'drawing';

/** What a wait is for, which decides what its percentage is a percentage of. */
export type ViewerWaitGroup =
  /** A project's open, from the click to the drawn model. */
  | 'open'
  /** The model's files alone, for a check or a download after the open. */
  | 'files'
  /** A build alone, after the open. */
  | 'build';

type StepRange = Readonly<{ from: number; to: number; halfway: number }>;

/** The open's steps before its build, in percent of the whole open. */
const openRanges = {
  opening: { from: 0, to: 10, halfway: 1500 },
  downloading: { from: 10, to: 40, halfway: 4000 },
  preparing: { from: 40, to: 45, halfway: 1000 },
  files: { from: 45, to: 50, halfway: 4000 },
} as const satisfies Partial<Record<ViewerWaitStep, StepRange>>;

/** The build's steps, in percent of the build. */
const buildRanges = {
  starting: { from: 0, to: 12, halfway: 1500 },
  bundling: { from: 12, to: 28, halfway: 1000 },
  evaluating: { from: 28, to: 70, halfway: 4000 },
  viewing: { from: 70, to: 90, halfway: 2000 },
  drawing: { from: 90, to: 100, halfway: 1000 },
} as const satisfies Partial<Record<ViewerWaitStep, StepRange>>;

const isOpenRange = (step: ViewerWaitStep): step is keyof typeof openRanges => step in openRanges;

/** Where the model's files, checked or downloaded after the open, are their own whole wait. */
const filesRange: StepRange = { from: 0, to: 100, halfway: 4000 };

/** How far a viewer's wait has counted. */
export type ViewerProgress = Readonly<{
  group: ViewerWaitGroup;
  /** The step the percentage is in. */
  step: WaitProgressStep;
  /** Whether the open has fetched files, which gives its build the second half of the percentage instead of most of it. */
  hasFetched: boolean;
}>;

/**
 * The open's first step, which every surface that shows the open's status before the viewer does counts in.
 *
 * @param startedAt - When the open started on the wait clock. Milliseconds.
 * @returns The step.
 */
export const openingProgress = (startedAt: number): WaitProgressStep => ({ ...openRanges.opening, startedAt });

/**
 * The range of the percentage a step owns.
 *
 * @param group - What the wait is for.
 * @param step - The step the wait is in.
 * @param hasFetched - Whether the open has fetched files.
 * @returns The range, in whole percent.
 */
function rangeOf(group: ViewerWaitGroup, step: ViewerWaitStep, hasFetched: boolean): StepRange {
  if (isOpenRange(step)) {
    return group === 'open' ? openRanges[step] : filesRange;
  }
  /* The build takes what the steps before it leave: all of it on its own, and in an open what follows the steps it had. */
  const before = group === 'open' ? (hasFetched ? openRanges.files.to : openRanges.opening.to) : 0;
  const { from, to, halfway } = buildRanges[step];
  const place = (percent: number): number => Math.round(before + (percent * (100 - before)) / 100);
  return { from: place(from), to: place(to), halfway };
}

/**
 * The percentage's next step. It never shows less than it did: a step that begins below what is shown starts from there,
 * and one the wait has already passed (a second evaluation inside one open) changes nothing.
 *
 * @param previous - The progress so far, if the wait has any.
 * @param now - What the wait is for, the step it is in, how much of that step is measured (from 0 to 1, when it is)
 *   and the time on the wait clock.
 * @returns The same progress when nothing moved.
 */
export function advanceViewerProgress(
  previous: ViewerProgress | undefined,
  now: Readonly<{ group: ViewerWaitGroup; step: ViewerWaitStep; measured: number | undefined; at: number }>,
): ViewerProgress {
  const { group, step, measured, at } = now;
  /* Another group is another wait under other words, with a percentage of its own. */
  const current = previous?.group === group ? previous : undefined;
  const hasFetched = current?.hasFetched === true || (isOpenRange(step) && step !== 'opening');
  const range = rangeOf(group, step, hasFetched);
  const shown = current === undefined ? 0 : waitPercentAt(current.step, at);
  if (measured !== undefined) {
    const percent = Math.max(shown, Math.floor(range.from + Math.min(measured, 1) * (range.to - range.from)));
    return current?.step.from === percent && current.step.to === percent
      ? current
      : { group, hasFetched, step: { from: percent, to: percent, startedAt: at, halfway: 0 } };
  }
  if (current !== undefined && range.to <= current.step.to) {
    return current.hasFetched === hasFetched ? current : { ...current, hasFetched };
  }
  return { group, hasFetched, step: { ...range, from: Math.max(range.from, shown), startedAt: at } };
}
