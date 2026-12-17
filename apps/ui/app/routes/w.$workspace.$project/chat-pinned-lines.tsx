import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ButtonBase } from '@taucad/ui/components/button-base';
import { cn } from '@taucad/ui/utils/cn';
import { paneSurfaceClass } from '#components/ui/floating-panel.js';
import {
  emptyPinnedStack,
  pinnedLineBudget,
  selectPinnedStack,
} from '#routes/w.$workspace.$project/chat-pinned-disclosures.js';
import type { DisclosureMeasure, PinnedStack } from '#routes/w.$workspace.$project/chat-pinned-disclosures.js';

/**
 * A transcript disclosure line: the trigger of a thought, an activity group, a tool row or the worked fold, standing
 * in its `ChatRow`. Radix marks every disclosure trigger with `aria-expanded` and `data-state`, and names what it reveals in `aria-controls` while open.
 */
export const disclosureLineSelector = '[data-slot="chat-row"] > [aria-expanded][data-state]';
/** One Virtuoso item: a whole turn group. */
const turnSelector = '[data-item-index]';

type PinnedLine = {
  readonly trigger: HTMLElement;
  readonly top: number;
  readonly left: number;
  readonly width: number;
  readonly height: number;
  readonly isOpen: boolean;
  readonly isCurrent: boolean;
};

type Layout = {
  readonly lines: readonly PinnedLine[];
  readonly height: number;
  /** The width the band covers: the scroller's content box, without its reserved scrollbar gutter. */
  readonly bandWidth: number;
};

const emptyLayout: Layout = { lines: [], height: 0, bandWidth: 0 };

const isSameLayout = (left: Layout, right: Layout): boolean =>
  left.height === right.height &&
  left.bandWidth === right.bandWidth &&
  left.lines.length === right.lines.length &&
  left.lines.every((line, index) => {
    const other = right.lines[index]!;
    return (
      line.trigger === other.trigger &&
      line.top === other.top &&
      line.left === other.left &&
      line.width === other.width &&
      line.height === other.height &&
      line.isOpen === other.isOpen &&
      line.isCurrent === other.isCurrent
    );
  });

/** The turn whose box crosses the viewport's top edge: only its lines can pin. */
const turnAtTop = (scroller: HTMLElement, viewportTop: number): Element | undefined => {
  for (const turn of scroller.querySelectorAll(turnSelector)) {
    const box = turn.getBoundingClientRect();
    if (box.top <= viewportTop && box.bottom > viewportTop) {
      return turn;
    }
  }
  return undefined;
};

/**
 * Measures the top turn's lines down to the deepest the stack could reach. Reads only, so a frame forces one layout.
 */
const measureLines = (
  turn: Element,
  reach: number,
): {
  triggers: HTMLElement[];
  rows: DOMRect[];
  measures: DisclosureMeasure[];
} => {
  const triggers: HTMLElement[] = [];
  const rows: DOMRect[] = [];
  const measures: DisclosureMeasure[] = [];
  for (const trigger of turn.querySelectorAll<HTMLElement>(disclosureLineSelector)) {
    const row = trigger.parentElement!.getBoundingClientRect();
    if (row.height === 0) {
      continue;
    }
    /* Document order is vertical order: nothing after a line below the stack's reach can pin. */
    if (row.top >= reach) {
      break;
    }
    const contentId = trigger.getAttribute('aria-controls');
    const content =
      trigger.dataset['state'] === 'open' && contentId !== null
        ? document.querySelector(`#${CSS.escape(contentId)}`)
        : null;
    triggers.push(trigger);
    rows.push(row);
    measures.push({
      top: row.top,
      height: row.height,
      contentBottom: content === null ? undefined : content.getBoundingClientRect().bottom,
    });
  }
  return { triggers, rows, measures };
};

/**
 * Pins the disclosure lines a reader is inside of to the top of the chat, so a long opened thought or group can be
 * closed, and the lines just above it reopened, without scrolling back to them.
 *
 * The stack is an overlay beside the Virtuoso list, never a `position: sticky` row inside it: it takes no layout in
 * the list, so Virtuoso's measurement and scroll anchoring never see it (the sticky user-message attempts that made
 * the list jump are recorded in `chat-message.tsx`). Each pinned line is a stand-in drawn at its real line's left
 * edge and width with the real line's content; pressing it presses the real line, so every disclosure keeps one
 * source of state. Positions are read once per animation frame on scroll, resize or a disclosure toggling, and the
 * push-out is a transform. The stand-ins leave the accessibility tree and the tab order: the real lines stay where
 * keyboard and screen-reader users already reach them.
 *
 * @param properties - The transcript's scroller.
 * @returns The pinned stack over the scroller's top edge.
 */
export function ChatPinnedLines({
  scroller,
}: {
  readonly scroller: HTMLElement | undefined;
}): React.JSX.Element | undefined {
  const [layout, setLayout] = useState<Layout>(emptyLayout);
  const overlayRef = useRef<HTMLDivElement>(null);
  const stackRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef(0);
  const offsetRef = useRef(0);

  const measure = useCallback((): void => {
    frameRef.current = 0;
    const overlay = overlayRef.current;
    if (!scroller || !overlay) {
      return;
    }
    const viewport = scroller.getBoundingClientRect();
    const turn = turnAtTop(scroller, viewport.top);
    let stack: PinnedStack = emptyPinnedStack;
    let lines: PinnedLine[] = [];
    if (turn !== undefined) {
      const lineHeight = turn.querySelector(disclosureLineSelector)?.parentElement?.offsetHeight ?? 24;
      const budget = pinnedLineBudget(scroller.clientHeight, lineHeight);
      const { triggers, measures } = measureLines(turn, viewport.top + budget * lineHeight + 1);
      stack = selectPinnedStack(measures, viewport.top, budget);
      const origin = overlay.getBoundingClientRect().left;
      lines = stack.slots.map((slot) => {
        const trigger = triggers[slot.index]!;
        const box = trigger.getBoundingClientRect();
        return {
          trigger,
          top: slot.top,
          left: box.left - origin,
          width: box.width,
          height: measures[slot.index]!.height,
          isOpen: trigger.dataset['state'] === 'open',
          isCurrent: slot.isCurrent,
        };
      });
    }
    /* The push-out changes every frame as a body ends: a transform, written here, never a render. */
    offsetRef.current = stack.offset;
    if (stackRef.current) {
      stackRef.current.style.transform = stack.offset === 0 ? '' : `translateY(${String(stack.offset)}px)`;
    }
    const next: Layout = {
      lines,
      height: stack.height,
      bandWidth: lines.length === 0 ? 0 : scroller.clientWidth,
    };
    setLayout((previous) => (isSameLayout(previous, next) ? previous : next));
  }, [scroller]);

  const schedule = useCallback((): void => {
    frameRef.current ||= requestAnimationFrame(measure);
  }, [measure]);

  useEffect(() => {
    if (!scroller) {
      return;
    }
    scroller.addEventListener('scroll', schedule, { passive: true });
    /* The list grows and shrinks without scrolling: a streamed answer, a turn appended, a pane resized. */
    const resizes = new ResizeObserver(schedule);
    resizes.observe(scroller);
    for (const child of scroller.children) {
      resizes.observe(child);
    }
    /* A line opened or closed in place moves everything under it without a scroll event. */
    const toggles = new MutationObserver(schedule);
    toggles.observe(scroller, {
      subtree: true,
      attributes: true,
      attributeFilter: ['data-state'],
    });
    schedule();
    return () => {
      scroller.removeEventListener('scroll', schedule);
      resizes.disconnect();
      toggles.disconnect();
      cancelAnimationFrame(frameRef.current);
      frameRef.current = 0;
    };
  }, [scroller, schedule]);

  /* Pressing a stand-in presses its line, then scrolls so the real line lands where the stand-in was: the line the
   * person pressed stays under their pointer while what it holds closes (or opens) beneath it. */
  const press = useCallback(
    (line: PinnedLine): void => {
      if (!scroller) {
        return;
      }
      const viewportTop = scroller.getBoundingClientRect().top;
      const slotTop = viewportTop + line.top + offsetRef.current;
      line.trigger.click();
      requestAnimationFrame(() => {
        const row = line.trigger.parentElement;
        if (row?.isConnected) {
          scroller.scrollTop += row.getBoundingClientRect().top - slotTop;
        }
      });
    },
    [scroller],
  );

  return (
    <div
      ref={overlayRef}
      aria-hidden='true'
      data-slot='chat-pinned-lines'
      /* Its own stacking context: the stack paints over the transcript and under every popover, whatever z-index the
       * transcript's own rows use. */
      className='pointer-events-none absolute inset-x-0 top-0 isolate z-10 overflow-clip'
      /* Clipped to the stack's own height, so a stack pushed up leaves under the scroller's edge, never over the header. */
      style={{ height: layout.height }}
    >
      {/* Always mounted, so the frame that first pins a line can already write its push-out. */}
      <div ref={stackRef} className='relative' style={{ height: layout.height }}>
        {layout.lines.length === 0 ? undefined : (
          <>
            {/* The band: the pane's own surface, opaque, across the scroller's content box, with the hairline every pane
             * header draws over what scrolls beneath it. */}
            <div
              data-slot='chat-pinned-band'
              className='absolute top-0 left-0 h-full border-b bg-background'
              style={{ width: layout.bandWidth }}
            >
              <div className={cn('size-full', paneSurfaceClass.content)} />
            </div>
            {layout.lines.map((line) => (
              <PinnedLineButton key={lineKey(line.trigger)} line={line} onPress={press} />
            ))}
          </>
        )}
      </div>
    </div>
  );
}

const lineKeys = new WeakMap<HTMLElement, string>();
let nextLineKey = 0;
/** A stable key per real line, so a stand-in keeps its element while the stack shifts. */
const lineKey = (trigger: HTMLElement): string => {
  let key = lineKeys.get(trigger);
  if (key === undefined) {
    nextLineKey += 1;
    key = `pinned-line-${String(nextLineKey)}`;
    lineKeys.set(trigger, key);
  }
  return key;
};

/**
 * One stand-in: the real line's classes and a copy of its content, kept current while the line's own words change
 * (the live line's action and elapsed time).
 */
function PinnedLineButton({
  line,
  onPress,
}: {
  readonly line: PinnedLine;
  readonly onPress: (line: PinnedLine) => void;
}): React.JSX.Element {
  const contentRef = useRef<HTMLSpanElement>(null);
  const { trigger } = line;

  useLayoutEffect(() => {
    const content = contentRef.current;
    if (!content) {
      return;
    }
    const copy = (): void => {
      const nodes = [...trigger.childNodes].map((node) => node.cloneNode(true));
      for (const node of nodes) {
        if (node instanceof Element) {
          node.removeAttribute('id');
          for (const withId of node.querySelectorAll('[id]')) {
            withId.removeAttribute('id');
          }
        }
      }
      content.replaceChildren(...nodes);
    };
    copy();
    const changes = new MutationObserver(copy);
    changes.observe(trigger, {
      subtree: true,
      childList: true,
      characterData: true,
    });
    return () => {
      changes.disconnect();
    };
  }, [trigger]);

  return (
    <ButtonBase
      type='button'
      tabIndex={-1}
      data-slot='chat-pinned-line'
      data-state={line.isOpen ? 'open' : 'closed'}
      data-current={line.isCurrent || undefined}
      /* The real line's own look (its group, hover and chevron rotation follow `data-state`), placed at its real
       * line's edge and width; the current line reads in the foreground colour, the line being read. */
      className={cn(trigger.className, 'pointer-events-auto absolute m-0 data-current:text-foreground')}
      style={{
        top: line.top,
        left: line.left,
        width: line.width,
        height: line.height,
      }}
      onClick={() => {
        onPress(line);
      }}
    >
      <span ref={contentRef} className='contents' />
    </ButtonBase>
  );
}
