/**
 * Which transcript disclosure lines the chat pins over the top of its scroller, and how far the pinned stack is
 * pushed up as the disclosure it rides ends. Pure geometry, so every edge case is testable without a layout engine.
 */

/** One disclosure line of the turn at the viewport's top, measured in viewport pixels, in document order. */
export type DisclosureMeasure = {
  /** The top of the line's row box. */
  readonly top: number;
  /** The row box's height: 24 px, 32 px under a coarse pointer. */
  readonly height: number;
  /** The bottom of what the line reveals, while it is open; `undefined` while it is closed. */
  readonly contentBottom: number | undefined;
};

/** A line the stack shows. */
export type PinnedSlot = {
  /** The line's position in the measures. */
  readonly index: number;
  /** The slot's top within the stack. */
  readonly top: number;
  /** The open line whose body reaches the stack, deepest first: the one being read. */
  readonly isCurrent: boolean;
};

/** The stack the chat draws, empty while no open body crosses the viewport's top. */
export type PinnedStack = {
  readonly slots: readonly PinnedSlot[];
  /** The stack's height before it is pushed. */
  readonly height: number;
  /** How far the stack is moved up, zero or negative, so it leaves with the last body it rides. */
  readonly offset: number;
};

export const emptyPinnedStack: PinnedStack = {
  slots: [],
  height: 0,
  offset: 0,
};

/** At most this many lines pin, and never more than this share of the viewport. */
export const maxPinnedLines = 3;
const maxPinnedShare = 0.3;
/** Sub-pixel slack, so a line resting exactly on an edge is not counted past it. */
const edge = 0.5;

/**
 * How many lines may pin in a viewport this tall: three, fewer in a short pane so the stack never takes more than
 * a third of what the person is reading, and always one.
 *
 * @param viewportHeight - The scroller's visible height.
 * @param lineHeight - One line's height.
 * @returns The line budget.
 */
export const pinnedLineBudget = (viewportHeight: number, lineHeight: number): number =>
  Math.max(1, Math.min(maxPinnedLines, Math.floor((viewportHeight * maxPinnedShare) / Math.max(1, lineHeight))));

/**
 * Selects the lines to pin.
 *
 * A line pins once its row has scrolled under the viewport's top edge or under the stack itself. The stack exists
 * only while an open line's body still crosses the top: those open lines (a group, then the thought inside it) always
 * pin, deepest kept when they outnumber the budget, and the nearest lines passed before them fill what remains, so the
 * person can close what they are reading or reopen what sits just above it without scrolling back. As the outermost
 * body ends, the stack is pushed up with it instead of vanishing under the reader's eye.
 *
 * @param measures - The turn's disclosure lines, in document order.
 * @param viewportTop - The scroller's top edge.
 * @param budget - How many lines may pin.
 * @returns The stack to draw.
 */
export function selectPinnedStack(
  measures: readonly DisclosureMeasure[],
  viewportTop: number,
  budget: number = maxPinnedLines,
): PinnedStack {
  let height = 0;
  let chosen: number[] = [];
  let outermostBottom = Number.NEGATIVE_INFINITY;
  let current = -1;

  /* A line under the stack is hidden by it, so it joins the stack: grow until the selection settles. The height only
   * grows with the selection and the selection is capped, so this ends within budget + 1 passes. */
  for (let pass = 0; pass <= budget; pass += 1) {
    const limit = viewportTop + height - edge;
    const passed: number[] = [];
    const open: number[] = [];
    for (const [index, measure] of measures.entries()) {
      if (measure.top >= limit) {
        break;
      }
      passed.push(index);
      if (measure.contentBottom !== undefined && measure.contentBottom > viewportTop + edge) {
        open.push(index);
      }
    }
    if (open.length === 0) {
      return emptyPinnedStack;
    }

    const bodyEnd = Math.max(...open.map((index) => measures[index]!.contentBottom!));
    outermostBottom = bodyEnd;
    /* A line after the outermost body never hides under the stack: the stack is pushed up to that body's end. */
    const nearby = passed.filter((index) => measures[index]!.top < bodyEnd);
    const kept = new Set(open.slice(-budget));
    for (let cursor = nearby.length - 1; cursor >= 0 && kept.size < budget; cursor -= 1) {
      kept.add(nearby[cursor]!);
    }
    chosen = [...kept].toSorted((left, right) => left - right);
    current = open.at(-1)!;

    const nextHeight = chosen.reduce((sum, index) => sum + measures[index]!.height, 0);
    if (nextHeight === height) {
      break;
    }
    height = nextHeight;
  }

  const offset = Math.min(0, outermostBottom - (viewportTop + height));
  if (offset <= -height) {
    return emptyPinnedStack;
  }

  let top = 0;
  const slots = chosen.map((index) => {
    const slot = { index, top, isCurrent: index === current };
    top += measures[index]!.height;
    return slot;
  });
  return { slots, height, offset };
}
