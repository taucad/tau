import { useId, useLayoutEffect, useRef, useState } from 'react';
import { ButtonBase } from '@taucad/ui/components/button-base';
import { cn } from '@taucad/ui/utils/cn';
import { formatCount } from '#utils/count-of.js';

/**
 * The hairline rule every card list draws on its own, dropped inside a `ChatToolCardBody`, which already draws
 * it, so a rule is never doubled and no caller passes a flag.
 */
export const chatToolListRuleClassName =
  'border-l border-foreground/20 pl-4 [[data-slot=tool-card-body]_&]:border-l-0 [[data-slot=tool-card-body]_&]:pl-0';

/** Rows a capped list shows before its control. */
export const chatToolCappedListLimit = 8;

const defaultMoreLabel = (hidden: number): string => `Show ${formatCount(hidden)} more`;

type ChatToolCappedListProps = {
  /** Keyed rows, normally `ChatToolCardListItem`s. */
  readonly rows: readonly React.ReactNode[];
  /** Rows shown before the control. Default 8. */
  readonly limit?: number;
  /** Names the list for assistive technology when it scrolls: "Matches", "Files in enclosure". */
  readonly label: string;
  /** Rows the result did not carry (the host cut them). Drawn as a last line of text, never a control. */
  readonly omitted?: number;
  /** The control's closed words. Default `(n) => \`Show ${formatCount(n)} more\``. */
  readonly moreLabel?: (hidden: number) => string;
  readonly className?: string;
};

/**
 * A card's list: its first rows at their natural height, then a real "Show 72 more" button that opens every row in a
 * bounded scroll region and reads "Show less" in the same place. Rows the result never carried are counted after it as
 * text, never as a control.
 *
 * @param properties - The rows, how many show first, the list's name and the rows the host left out.
 * @returns The list.
 *
 * @example <caption>A listing the host cut at 200 entries</caption>
 * ```tsx
 * <ChatToolCappedList label='Files in enclosure' rows={entries.map((entry) => <Row key={entry} />)} omitted={1240} />
 * ```
 */
export function ChatToolCappedList({
  rows,
  limit = chatToolCappedListLimit,
  label,
  omitted = 0,
  moreLabel = defaultMoreLabel,
  className,
}: ChatToolCappedListProps): React.JSX.Element {
  const [isOpen, setIsOpen] = useState(false);
  const [isOverflowing, setIsOverflowing] = useState(false);
  const regionId = useId();
  const regionRef = useRef<HTMLDivElement>(null);
  const isCapped = rows.length > limit;
  const isScrolling = isCapped && isOpen;
  const shown = isCapped && !isOpen ? rows.slice(0, limit) : rows;

  /* An open region that scrolls takes focus, so the keyboard can scroll it (WCAG 2.1.1). */
  useLayoutEffect(() => {
    const region = regionRef.current;
    if (!isScrolling || region === null) {
      setIsOverflowing(false);
      return undefined;
    }
    const measure = (): void => {
      setIsOverflowing(region.scrollHeight > region.clientHeight);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      return undefined;
    }
    const observer = new ResizeObserver(measure);
    observer.observe(region);
    return () => {
      observer.disconnect();
    };
  }, [isScrolling, rows.length]);

  return (
    <div data-slot='tool-capped-list' className={cn('flex min-w-0 flex-col', chatToolListRuleClassName, className)}>
      <div
        ref={regionRef}
        id={regionId}
        className={cn('flex min-w-0 flex-col', isScrolling && 'max-h-80 scroll-shadows-y overflow-y-auto')}
        {...(isOverflowing ? { tabIndex: 0, role: 'group', 'aria-label': label } : {})}
      >
        {shown}
      </div>
      {isCapped ? (
        <ButtonBase
          aria-expanded={isOpen}
          aria-controls={regionId}
          className='touch-target self-start py-0.5 text-xs text-muted-foreground hover:text-foreground'
          onClick={() => {
            setIsOpen(!isOpen);
          }}
        >
          {isOpen ? 'Show less' : moreLabel(rows.length - limit)}
        </ButtonBase>
      ) : undefined}
      {omitted > 0 ? (
        <p data-slot='tool-capped-list-omitted' className='py-0.5 text-xs text-muted-foreground'>
          {formatCount(omitted)} more not shown
        </p>
      ) : undefined}
    </div>
  );
}

export type { ChatToolCappedListProps };
