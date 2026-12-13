/**
 * The row-rhythm layout probe (closeout blueprint X10, R15), for a real browser: reads the laid-out transcript and
 * reports every place where the stack does not own the space between blocks or a row is not its fixed box.
 *
 * - Every two neighbouring blocks of a `[data-slot='chat-block-stack']` stand `gap` px apart (8), border box to border
 *   box. A stack's blocks are read through `display: contents` wrappers (an answer's parts sit in one); a block that
 *   is not laid out (`display: none`, or taken out of flow) is not a block.
 * - No block carries a block margin, and no block has zero height (a zero-height child of a gapped column still takes
 *   a gap).
 * - Every `[data-slot='chat-row']` is 24 px tall, 32 px under a coarse pointer, and nothing inside it crosses its top or
 *   bottom edge, except decorative paint that is out of flow and takes no pointer events.
 *
 * The probe only reads layout; it opens and closes nothing.
 */

/** What the probe checks. */
export type RhythmCheck = 'gap' | 'margin' | 'empty' | 'row-height' | 'row-overflow';

/** One place the rhythm breaks. */
export type RhythmViolation = Readonly<{
  check: RhythmCheck;
  /** The element, as a short selector-like description with the start of its text. */
  element: string;
  /** What was measured against what was expected. */
  detail: string;
}>;

type RhythmOptions = Readonly<{
  /** Where to look; the whole document by default. */
  root?: ParentNode;
  /** The space between two blocks, in CSS px. */
  gap?: number;
}>;

/** Sub-pixel layout rounding the probe forgives. */
const tolerance = 0.5;

const near = (actual: number, expected: number): boolean => Math.abs(actual - expected) <= tolerance;

const px = (value: number): string => `${String(Math.round(value * 100) / 100)}px`;

/** A short description of an element: its tag, slot and the start of its text. */
const describe = (element: Element): string => {
  const { slot } = (element as HTMLElement).dataset;
  const words = element.textContent.replaceAll(/\s+/gu, ' ').trim().slice(0, 48);
  return `${element.tagName.toLowerCase()}${slot === undefined ? '' : `[data-slot=${slot}]`}${words === '' ? '' : ` "${words}"`}`;
};

/**
 * A stack's blocks as laid out: its children, with each `display: contents` wrapper replaced by its own children, and
 * without what takes no place in the column (`display: none`, absolute or fixed positioning).
 *
 * @param stack - The stack.
 * @returns Its blocks, in order.
 */
export const stackBlocks = (stack: Element): Element[] =>
  [...stack.children].flatMap((child) => {
    const style = getComputedStyle(child);
    if (style.display === 'contents') {
      return stackBlocks(child);
    }
    if (style.display === 'none' || style.position === 'absolute' || style.position === 'fixed') {
      return [];
    }
    return [child];
  });

/** Whether an element is drawn for assistive technology only (`sr-only`) or not drawn at all. */
const isUndrawn = (element: Element): boolean => {
  const style = getComputedStyle(element);
  if (style.display === 'none' || style.visibility === 'hidden') {
    return true;
  }
  const box = element.getBoundingClientRect();
  if (box.width === 0 && box.height === 0) {
    return true;
  }
  /* `sr-only`: a 1 px box taken out of flow. */
  return style.position === 'absolute' && box.width <= 1 && box.height <= 1;
};

/**
 * Paint outside the layout: an out-of-flow box that takes no pointer events (the live spinner's canvas is drawn at
 * twice its slot, centred and overflowing). It neither moves a neighbour nor catches a click, so it is not part of the
 * row's box; a control or text that crosses the row edge still is.
 *
 * @param element - A row descendant.
 * @param row - The row.
 * @returns Whether the element, or an ancestor inside the row, is decorative overflow.
 */
const isDecorativeOverflow = (element: Element, row: Element): boolean => {
  for (
    let node: Element | undefined = element;
    node !== undefined && node !== row;
    node = node.parentElement ?? undefined
  ) {
    const style = getComputedStyle(node);
    if ((style.position === 'absolute' || style.position === 'fixed') && style.pointerEvents === 'none') {
      return true;
    }
  }
  return false;
};

const probeStack = (stack: Element, gap: number, report: (violation: RhythmViolation) => void): void => {
  const blocks = stackBlocks(stack);
  for (const block of blocks) {
    const style = getComputedStyle(block);
    for (const side of ['marginTop', 'marginBottom'] as const) {
      const margin = Number.parseFloat(style[side]);
      if (margin !== 0) {
        report({ check: 'margin', element: describe(block), detail: `${side} is ${px(margin)}, expected 0px` });
      }
    }
    if (block.getBoundingClientRect().height === 0) {
      report({ check: 'empty', element: describe(block), detail: 'a block with no height still takes a gap' });
    }
  }
  for (const [index, block] of blocks.entries()) {
    const next = blocks[index + 1];
    if (next === undefined) {
      continue;
    }
    const space = next.getBoundingClientRect().top - block.getBoundingClientRect().bottom;
    if (!near(space, gap)) {
      report({
        check: 'gap',
        element: `${describe(block)} → ${describe(next)}`,
        detail: `${px(space)} apart, expected ${px(gap)}`,
      });
    }
  }
};

const probeRow = (row: Element, height: number, report: (violation: RhythmViolation) => void): void => {
  const box = row.getBoundingClientRect();
  if (box.width === 0 && box.height === 0) {
    return;
  }
  if (!near(box.height, height)) {
    report({ check: 'row-height', element: describe(row), detail: `${px(box.height)} tall, expected ${px(height)}` });
  }
  for (const inner of row.querySelectorAll('*')) {
    if (isUndrawn(inner) || isDecorativeOverflow(inner, row)) {
      continue;
    }
    const part = inner.getBoundingClientRect();
    if (part.top < box.top - tolerance || part.bottom > box.bottom + tolerance) {
      report({
        check: 'row-overflow',
        element: `${describe(inner)} in ${describe(row)}`,
        detail: `spans ${px(part.top - box.top)} to ${px(part.bottom - box.top)} of a ${px(box.height)} row`,
      });
    }
  }
};

/**
 * Reads the row rhythm of everything under `root`.
 *
 * @param options - Where to look and the expected gap.
 * @returns Every violation, empty when the rhythm holds.
 */
export const probeChatRowRhythm = ({ root = document, gap = 8 }: RhythmOptions = {}): RhythmViolation[] => {
  const violations: RhythmViolation[] = [];
  const report = (violation: RhythmViolation): void => {
    violations.push(violation);
  };
  const rowHeight = globalThis.matchMedia('(pointer: coarse)').matches ? 32 : 24;
  for (const stack of root.querySelectorAll('[data-slot="chat-block-stack"]')) {
    probeStack(stack, gap, report);
  }
  for (const row of root.querySelectorAll('[data-slot="chat-row"]')) {
    probeRow(row, rowHeight, report);
  }
  return violations;
};

/**
 * Throws when the row rhythm breaks under `root`, listing every violation.
 *
 * @param scene - The scene's name, for the message.
 * @param options - Where to look and the expected gap.
 */
export const assertChatRowRhythm = (scene: string, options: RhythmOptions = {}): void => {
  const violations = probeChatRowRhythm(options);
  if (violations.length > 0) {
    throw new Error(
      `Row rhythm breaks in ${scene}:\n${violations
        .map(({ check, element, detail }) => `- ${check}: ${element}: ${detail}`)
        .join('\n')}`,
    );
  }
};
