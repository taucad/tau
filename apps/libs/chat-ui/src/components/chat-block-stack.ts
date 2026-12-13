/**
 * The one column an answer's blocks stand in: 8 px apart. A block carries no margin of its own, so the space between
 * any two blocks (a paragraph, an activity line, a tool row, a card, an image) is this gap and nothing else.
 *
 * Two elements carry it, each with `data-slot='chat-block-stack'`: an answer's message surface and the narrative of a
 * folded turn. It is a plain `gap-2`, not a `touch-gap`: a stack's children are blocks, not controls. A block that
 * draws nothing renders no element, because a zero-height child of a gapped column still takes a gap.
 */
export const chatBlockStackClassName = 'flex min-w-0 flex-col gap-2';

/**
 * One row of the transcript: a box of a fixed 24 px (32 px under a coarse pointer), whatever it holds. The activity
 * line, the thought line, the fold line, the live line and a minimal tool row each stand in one, marked
 * `data-slot='chat-row'`, so nothing a row holds (a control, a preview) can make it taller or reach into the stack's
 * gap. The height is fixed, never a minimum.
 */
export const chatRowClassName = 'flex h-6 min-w-0 items-center pointer-coarse:h-8';
