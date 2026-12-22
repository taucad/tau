/**
 * The one timing ladder for loading waits (loading states UX blueprint, "One timing ladder"; UI Policy § 6). Every
 * loading surface reads these constants; nothing on a load path defines its own delay or minimum.
 *
 * Times are milliseconds on the page's performance timeline, where 0 is the navigation start. A wait's clock starts at
 * the navigation for a document load and at the gesture for anything later. It is one clock per wait, never per
 * mount: a region that mounts 200 ms into a wait shows its indicator 100 ms later.
 */

/**
 * A click or key press produces a visible change within this time. Milliseconds.
 *
 * @public
 */
export const acknowledgeMilliseconds = 100;

/**
 * A region whose content has a known shape draws its `Skeleton` bars once a wait that started on the client passes
 * this mark; before it, the region shows its frame alone, so a fast read draws no bars at all. Bars have no minimum:
 * content replaces them the moment it arrives. Milliseconds.
 *
 * @public
 */
export const skeletonDelayMilliseconds = 300;

/**
 * No wait indicator appears before this much of the wait has passed: the skeleton mark, so a region's words and its
 * bars arrive together, and a read that ends before it shows neither. Milliseconds.
 *
 * @public
 */
export const indicatorDelayMilliseconds = 300;

/**
 * A measurable wait's detail line (its numbers, such as "189 of 295 files") appears under the indicator once the wait
 * passes this mark. A wait with no known total has no detail line. Milliseconds.
 *
 * @public
 */
export const detailDelayMilliseconds = 1000;

/**
 * A shown indicator stays at least this long. It holds the indicator only: content that arrives inside the minimum
 * renders at once, and the indicator finishes its time in its own slot. Counted from when the indicator became
 * visible, which is later than the delay for a region that mounts partway through a wait. Milliseconds.
 *
 * @public
 */
export const indicatorMinimumMilliseconds = 500;

/**
 * Once a wait has made no progress for this long, the indicator's words say the wait is long and "Try again" appears
 * beside them. Counted from the wait's start, or from its last progress for a wait that reports progress, so a wait
 * whose numbers still move is never called slow. Milliseconds.
 *
 * @public
 */
export const slowWaitMilliseconds = 10_000;

/**
 * The indicator's opacity entrance. Reduced motion collapses it; loaded content has no entrance at all. Milliseconds.
 *
 * @public
 */
export const indicatorEntranceMilliseconds = 150;

/**
 * What a wait indicator shows at one moment: nothing, its words, or its slow words with "Try again".
 *
 * @public
 */
export type WaitPhase = 'hidden' | 'shown' | 'slow';

/**
 * Input for {@link waitPhaseAt}. Every time is measured from the wait's start.
 *
 * @public
 */
export type WaitPhaseInput = Readonly<{
  /** Time since the wait started. Milliseconds. */
  elapsed: number;
  /** When the wait ended; omit while it is still running. Milliseconds. */
  settledAt?: number;
  /**
   * When the indicator became visible: the delay (the default), later for a region that mounted after it, or earlier,
   * even negative, for a wait that took over an indicator already showing. Milliseconds.
   */
  shownAt?: number;
}>;

/**
 * The phase of a wait indicator at one moment of its wait.
 *
 * @param input - The elapsed time, and when the wait settled and the indicator showed.
 * @returns `hidden` before the indicator shows, and after a settled wait's indicator has served its minimum; `shown`
 *   from when it shows; `slow` from the slow mark, which a hold that starts after the mark keeps.
 * @public
 *
 * @example <caption>Content at 400 ms keeps the indicator up to 800 ms</caption>
 * ```typescript
 * import { waitPhaseAt } from '@taucad/ui/utils/wait-timing';
 *
 * export const phases = [waitPhaseAt({ elapsed: 500, settledAt: 400 }), waitPhaseAt({ elapsed: 800, settledAt: 400 })];
 * ```
 */
export function waitPhaseAt({ elapsed, settledAt, shownAt = indicatorDelayMilliseconds }: WaitPhaseInput): WaitPhase {
  if (settledAt !== undefined && elapsed >= settledAt) {
    const isHeld = settledAt >= shownAt && elapsed < shownAt + indicatorMinimumMilliseconds;
    if (!isHeld) {
      return 'hidden';
    }
    return settledAt >= slowWaitMilliseconds ? 'slow' : 'shown';
  }
  if (elapsed < shownAt) {
    return 'hidden';
  }
  return elapsed < slowWaitMilliseconds ? 'shown' : 'slow';
}

/**
 * How a wait indicator is drawn, as CSS delays measured from the moment the timing is applied. A CSS animation, not a
 * script timer, reveals the words, swaps in the slow words and ends a hold, so the same element works before hydration
 * and nothing on the page runs a timer for it.
 *
 * - `idle`: no wait, or a wait that ended before its indicator showed or after it served its minimum. The slot is empty.
 * - `waiting`: the wait is running. Skeleton bars reveal after `skeletonDelay`, the words after `revealDelay`, a
 *   detail line after `detailDelay` and the slow words after `slowDelay`. The slow delay is measured from the wait's
 *   last progress where it has one: key the elements that swap at it on the progress, so their animations restart.
 * - `holding`: the wait ended while the indicator was showing; the words stay until `hideDelay`. `isSlow` keeps the
 *   slow words for a hold that starts after the slow mark.
 *
 * A delay is a CSS `<time>`, and may be negative: an indicator mounted 500 ms into a wait has a reveal delay of
 * -200ms, so it is already showing.
 *
 * @public
 */
export type WaitIndicatorTiming =
  | Readonly<{ state: 'idle' }>
  | Readonly<{
      state: 'waiting';
      skeletonDelay: string;
      revealDelay: string;
      detailDelay: string;
      slowDelay: string;
      entrance: string;
    }>
  | Readonly<{ state: 'holding'; hideDelay: string; isSlow: boolean }>;

const idleTiming: WaitIndicatorTiming = { state: 'idle' };

/**
 * Input for {@link waitingTiming}. `isShowing` needs `now`: before hydration there is no clock to take over with.
 *
 * @public
 */
export type WaitingTimingInput =
  | Readonly<{
      /** When the wait started, on the performance timeline. Milliseconds. */
      startedAt: number;
      /** The current time on the same timeline. Milliseconds. */
      now: number;
      /**
       * The wait takes over an indicator that is showing and still owes its minimum (a wait that starts again during
       * a hold, or a Retry soon after a late-mounted indicator showed), so it starts revealed, with no entrance.
       */
      isShowing?: boolean;
      /**
       * When the wait last made progress, on the same timeline: the slow mark is 10,000 ms after the later of this and
       * `startedAt`. Omit for a wait that reports no progress. Milliseconds.
       */
      progressedAt?: number;
    }>
  | Readonly<{
      /** When the wait started, on the performance timeline. Milliseconds. */
      startedAt: number;
      /**
       * Omitted before hydration, where the page has no script clock: the delays are taken from navigation start
       * through the `--wait-offset` variable (the elapsed time, negated, that the pre-paint script writes on the root
       * element; `0ms` when it is absent).
       */
      now?: undefined;
      isShowing?: never;
      progressedAt?: never;
    }>;

/**
 * The timing of a running wait.
 *
 * @param input - When the wait started and last made progress, the current time, and whether it takes over a showing
 *   indicator.
 * @returns The ladder's delays measured from now, or from navigation start before hydration.
 * @public
 */
export function waitingTiming(input: WaitingTimingInput): WaitIndicatorTiming {
  const { startedAt, now } = input;
  const marks = {
    skeletonDelay: startedAt + skeletonDelayMilliseconds,
    revealDelay: startedAt + indicatorDelayMilliseconds,
    detailDelay: startedAt + detailDelayMilliseconds,
    slowDelay: Math.max(startedAt, input.progressedAt ?? startedAt) + slowWaitMilliseconds,
  };
  const entrance = `${indicatorEntranceMilliseconds}ms`;
  if (now === undefined) {
    const fromNavigation = (at: number): string => `calc(${at}ms + var(--wait-offset, 0ms))`;
    return {
      state: 'waiting',
      skeletonDelay: fromNavigation(marks.skeletonDelay),
      revealDelay: fromNavigation(marks.revealDelay),
      detailDelay: fromNavigation(marks.detailDelay),
      slowDelay: fromNavigation(marks.slowDelay),
      entrance,
    };
  }
  const fromNow = (at: number): string => `${at - now}ms`;
  return {
    state: 'waiting',
    skeletonDelay: fromNow(marks.skeletonDelay),
    revealDelay: input.isShowing === true ? `${-indicatorEntranceMilliseconds}ms` : fromNow(marks.revealDelay),
    detailDelay: fromNow(marks.detailDelay),
    slowDelay: fromNow(marks.slowDelay),
    entrance,
  };
}

/**
 * Input for {@link settledTiming}. Both times are measured from the wait's start.
 *
 * @public
 */
export type SettledTimingInput = Readonly<{
  /** When the wait ended. Milliseconds. */
  settledAt: number;
  /** When the indicator became visible, as for {@link WaitPhaseInput}. Defaults to the delay. Milliseconds. */
  shownAt?: number;
}>;

/**
 * The timing once a wait ends.
 *
 * @param input - When the wait ended and when its indicator showed.
 * @returns `holding` while a shown indicator still owes part of its minimum, with the slow words when it settled after
 *   the slow mark; otherwise `idle`.
 * @public
 */
export function settledTiming({
  settledAt,
  shownAt = indicatorDelayMilliseconds,
}: SettledTimingInput): WaitIndicatorTiming {
  if (waitPhaseAt({ elapsed: settledAt, settledAt, shownAt }) === 'hidden') {
    return idleTiming;
  }
  const holdsUntil = shownAt + indicatorMinimumMilliseconds;
  return {
    state: 'holding',
    hideDelay: `${holdsUntil - settledAt}ms`,
    isSlow: settledAt >= slowWaitMilliseconds,
  };
}

/**
 * The timing of no wait.
 *
 * @returns A timing whose slot is empty.
 * @public
 */
export function idleWaitTiming(): WaitIndicatorTiming {
  return idleTiming;
}

/**
 * One step of a wait whose own end nobody can measure: the wait was `from` percent done when the step began and is `to`
 * percent done when it ends. While it runs the percentage climbs from `from`, quickly at first and ever more slowly, and
 * never reaches `to`, so the number keeps moving without claiming the step is done. A measured step, such as a download
 * whose size is known, has equal ends: the percentage stands at what was measured.
 *
 * @public
 */
export type WaitProgressStep = Readonly<{
  /** The wait's percentage when the step began, a whole number from 0 to 99. */
  from: number;
  /** The wait's percentage when the step ends, a whole number of at least `from`. */
  to: number;
  /** When the step began, on the performance timeline. Milliseconds. */
  startedAt: number;
  /** How long the step takes to climb half its way, about what the step usually takes. Milliseconds. */
  halfway: number;
}>;

/** The last percentage a running wait shows: it is done only when its content is there. */
const lastPercent = 99;

/**
 * The percentages a step climbs through, and the time since its start at which the climb leaves each one behind.
 *
 * @param step - The step.
 * @returns The first percentage, how many the step has, and when it reaches the one at an index.
 */
function climbOf(step: WaitProgressStep): { first: number; count: number; reachedAt: (index: number) => number } {
  const first = Math.min(Math.max(Math.floor(step.from), 0), lastPercent);
  const count = Math.max(1, Math.min(Math.ceil(step.to), lastPercent + 1) - first);
  return { first, count, reachedAt: (index) => (step.halfway * index) / (count - index) };
}

/**
 * The percentage a step shows at one moment.
 *
 * @param step - The step.
 * @param now - The time on the performance timeline. Milliseconds.
 * @returns A whole number from 0 to 99.
 * @public
 *
 * @example <caption>Half the way after `halfway`, and never the end</caption>
 * ```typescript
 * import { waitPercentAt } from '@taucad/ui/utils/wait-timing';
 *
 * const step = { from: 10, to: 30, startedAt: 0, halfway: 2000 };
 * export const percentages = [waitPercentAt(step, 0), waitPercentAt(step, 2000), waitPercentAt(step, 600_000)]; // [10, 20, 29]
 * ```
 */
export function waitPercentAt(step: WaitProgressStep, now: number): number {
  const { first, count } = climbOf(step);
  const elapsed = Math.max(0, now - step.startedAt);
  /* The epsilon keeps a percentage from its own mark on, where the division falls a hair short of it. */
  const climbed = elapsed === 0 ? 0 : Math.floor((count * elapsed) / (elapsed + step.halfway) + 1e-9);
  return first + Math.min(climbed, count - 1);
}

/**
 * How a step's percentage is drawn: a column of percentages behind a one-line window, moved a line at a time by a CSS
 * transform animation, so it counts on the compositor while a loading page holds the main thread, with no timer.
 *
 * @public
 */
export type WaitProgressTiming = Readonly<{
  /** The first percentage the step shows. */
  first: number;
  /** The last percentage the step shows, which it keeps until the next step. */
  last: number;
  /** When the climb began, measured from now, or from navigation start before hydration; `0ms` for a measured step. */
  climbDelay: string;
  /** How long the climb takes to reach `last`; `0ms` for a measured step. */
  duration: string;
  /** The climb, as a CSS `linear()` easing that holds each percentage and then steps to the next. */
  easing: string;
}>;

/**
 * The timing of a step's percentage.
 *
 * @param step - The step.
 * @param now - The current time on the performance timeline; omit before hydration, where the climb is measured from
 *   navigation start through `--wait-offset`, as every mark of {@link waitingTiming} is. Milliseconds.
 * @returns The percentages the step runs through and the animation that runs them.
 * @public
 */
export function waitProgressTiming(step: WaitProgressStep, now?: number): WaitProgressTiming {
  const { first, count, reachedAt } = climbOf(step);
  if (count === 1) {
    return { first, last: first, climbDelay: '0ms', duration: '0ms', easing: 'linear' };
  }
  const duration = reachedAt(count - 1);
  const marks = Array.from({ length: count }, (_, index) => {
    const from = (reachedAt(index) / duration) * 100;
    const to = index === count - 1 ? 100 : (reachedAt(index + 1) / duration) * 100;
    return `${Number((index / (count - 1)).toFixed(4))} ${Number(from.toFixed(3))}% ${Number(to.toFixed(3))}%`;
  });
  return {
    first,
    last: first + count - 1,
    climbDelay: now === undefined ? `calc(${step.startedAt}ms + var(--wait-offset, 0ms))` : `${step.startedAt - now}ms`,
    duration: `${duration}ms`,
    easing: `linear(${marks.join(', ')})`,
  };
}
