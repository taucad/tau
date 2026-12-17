import { describe, expect, it } from 'vitest';
import {
  emptyPinnedStack,
  pinnedLineBudget,
  selectPinnedStack,
} from '#routes/w.$workspace.$project/chat-pinned-disclosures.js';
import type { DisclosureMeasure } from '#routes/w.$workspace.$project/chat-pinned-disclosures.js';

const viewportTop = 100;
const closed = (top: number, height = 24): DisclosureMeasure => ({ top, height, contentBottom: undefined });
const open = (top: number, contentBottom: number, height = 24): DisclosureMeasure => ({ top, height, contentBottom });
const pinnedIndices = (measures: readonly DisclosureMeasure[], budget?: number): number[] =>
  selectPinnedStack(measures, viewportTop, budget).slots.map((slot) => slot.index);

describe('selectPinnedStack', () => {
  it('pins nothing while no line is open', () => {
    expect(selectPinnedStack([closed(-200), closed(-100), closed(40)], viewportTop)).toBe(emptyPinnedStack);
  });

  it('pins nothing while the open line is still on screen', () => {
    expect(selectPinnedStack([open(120, 900)], viewportTop)).toBe(emptyPinnedStack);
  });

  it('pins nothing once the open body has ended above the viewport', () => {
    expect(selectPinnedStack([open(-600, 60), closed(-20)], viewportTop)).toBe(emptyPinnedStack);
  });

  it('pins the open line whose body crosses the top, as the current line', () => {
    const stack = selectPinnedStack([open(-400, 900)], viewportTop);

    expect(stack).toEqual({ slots: [{ index: 0, top: 0, isCurrent: true }], height: 24, offset: 0 });
  });

  it('fills the stack with the nearest lines passed before the open one, in reading order', () => {
    const measures = [closed(-900), closed(-800), closed(-700), closed(-600), open(-500, 900)];

    expect(pinnedIndices(measures)).toEqual([2, 3, 4]);
    expect(selectPinnedStack(measures, viewportTop).slots.map((slot) => slot.top)).toEqual([0, 24, 48]);
  });

  it('pins fewer lines when fewer were passed', () => {
    expect(pinnedIndices([closed(-600), open(-500, 900)])).toEqual([0, 1]);
  });

  it('keeps a group and the thought open inside it, with the nearest row between them', () => {
    // An opened group, two settled rows in it, then an opened thought whose body crosses the top.
    const measures = [open(-900, 1200), closed(-860), closed(-830), open(-800, 400)];
    const stack = selectPinnedStack(measures, viewportTop);

    expect(stack.slots.map((slot) => slot.index)).toEqual([0, 2, 3]);
    expect(stack.slots.map((slot) => slot.isCurrent)).toEqual([false, false, true]);
  });

  it('keeps the deepest open lines when they outnumber the budget', () => {
    const measures = [open(-900, 1500), open(-850, 1400), open(-800, 1300), open(-750, 1200)];

    expect(pinnedIndices(measures)).toEqual([1, 2, 3]);
  });

  it('keeps a thought that ended inside a still-open group as a passed line', () => {
    // The thought's body ended above the viewport; the group around it still crosses the top.
    const measures = [open(-900, 1200), open(-800, -300), closed(-200)];
    const stack = selectPinnedStack(measures, viewportTop);

    expect(stack.slots.map((slot) => slot.index)).toEqual([0, 1, 2]);
    expect(stack.slots.find((slot) => slot.isCurrent)?.index).toBe(0);
  });

  it('docks a line that scrolls under the stack instead of hiding it', () => {
    // The open line pins at 100-124; the next line's row starts under it, at 110.
    const stack = selectPinnedStack([open(-400, 900), closed(110)], viewportTop);

    expect(stack.slots.map((slot) => slot.index)).toEqual([0, 1]);
    expect(stack.height).toBe(48);
  });

  it('leaves a line just below the stack where it is', () => {
    expect(pinnedIndices([open(-400, 900), closed(125)])).toEqual([0]);
  });

  it('pushes the stack up as the body it rides ends, then lets it go', () => {
    const ending = selectPinnedStack([closed(-600), open(-500, viewportTop + 30)], viewportTop);

    expect(ending.height).toBe(48);
    expect(ending.offset).toBe(-18);
    expect(selectPinnedStack([open(-500, viewportTop + 1)], viewportTop).offset).toBe(-23);
    expect(selectPinnedStack([open(-500, viewportTop)], viewportTop)).toBe(emptyPinnedStack);
  });

  it('never docks a line that follows the body the stack is leaving with', () => {
    // The body ends 30 px under the top; the next line stands just below it, where the pushed stack no longer reaches.
    const stack = selectPinnedStack(
      [closed(-600), open(-500, viewportTop + 30), closed(viewportTop + 38)],
      viewportTop,
    );

    expect(stack.slots.map((slot) => slot.index)).toEqual([0, 1]);
    expect(stack.offset).toBe(-18);
  });

  it('pushes against the outermost open body, not an inner one that ends first', () => {
    const stack = selectPinnedStack([open(-900, 1200), open(-800, viewportTop + 10)], viewportTop);

    expect(stack.offset).toBe(0);
  });

  it('honours a smaller budget', () => {
    const measures = [closed(-700), closed(-600), open(-500, 900)];

    expect(pinnedIndices(measures, 1)).toEqual([2]);
  });

  it('measures each line at its own height, as under a coarse pointer', () => {
    const stack = selectPinnedStack([closed(-600, 32), open(-500, 900, 32)], viewportTop);

    expect(stack.height).toBe(64);
    expect(stack.slots.map((slot) => slot.top)).toEqual([0, 32]);
  });
});

describe('pinnedLineBudget', () => {
  it('pins three lines in a tall pane', () => {
    expect(pinnedLineBudget(900, 24)).toBe(3);
  });

  it('keeps the stack within a third of a short pane', () => {
    expect(pinnedLineBudget(200, 24)).toBe(2);
    expect(pinnedLineBudget(200, 32)).toBe(1);
  });

  it('always pins one line', () => {
    expect(pinnedLineBudget(40, 24)).toBe(1);
  });
});
