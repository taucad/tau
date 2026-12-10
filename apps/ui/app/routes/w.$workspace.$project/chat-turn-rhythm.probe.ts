/**
 * The turn-rhythm layout probe, for a real browser: how far apart every two neighbouring messages of a transcript are
 * drawn, measured between what each one paints rather than between their boxes, so a row that a negative margin
 * tucks under the next message reads as the overlap it is.
 */

/** The space between two neighbouring messages. */
export type TurnRhythmGap = Readonly<{
  /** The two messages, as `<role>-><role>`. */
  pair: `${'user' | 'assistant'}->${'user' | 'assistant'}`;
  /** Whether the two sit in one turn or across two. */
  span: 'in-turn' | 'between-turns';
  /** Whether the earlier message draws its action row (copy, rating). */
  hasActions: boolean;
  /** From the earlier message's lowest painted edge to the later one's highest, in CSS px. */
  gap: number;
}>;

/** Whether an element paints a box: laid out, visible and not a 1 px `sr-only` box. */
const isPainted = (element: Element): boolean => {
  const style = getComputedStyle(element);
  if (style.display === 'contents' || style.visibility === 'hidden') {
    return style.display === 'contents';
  }
  const box = element.getBoundingClientRect();
  return box.width > 1 && box.height > 1;
};

/** The top and bottom of everything a message paints. */
const paintedExtent = (message: Element): Readonly<{ top: number; bottom: number }> => {
  let top = Number.POSITIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  for (const element of message.querySelectorAll('*')) {
    if (!isPainted(element) || getComputedStyle(element).display === 'contents') {
      continue;
    }
    const box = element.getBoundingClientRect();
    top = Math.min(top, box.top);
    bottom = Math.max(bottom, box.bottom);
  }
  return { top, bottom };
};

const roleOf = (message: Element): 'user' | 'assistant' =>
  (message as HTMLElement).dataset['role'] === 'user' ? 'user' : 'assistant';

/**
 * Every two neighbouring messages under `root`, in order, and the space between them.
 *
 * @param root - The transcript.
 * @returns One gap per neighbouring pair.
 */
export const measureTurnRhythm = (root: ParentNode): TurnRhythmGap[] => {
  const messages = [...root.querySelectorAll('[data-slot="chat-message"]')];
  return messages.slice(1).map((message, index) => {
    const earlier = messages[index]!;
    return {
      pair: `${roleOf(earlier)}->${roleOf(message)}`,
      span:
        earlier.closest('[data-slot="chat-turn"]') === message.closest('[data-slot="chat-turn"]')
          ? 'in-turn'
          : 'between-turns',
      hasActions: earlier.querySelector('[data-slot="chat-message-actions"]') !== null,
      gap: Math.round((paintedExtent(message).top - paintedExtent(earlier).bottom) * 100) / 100,
    };
  });
};
