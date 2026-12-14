import { createContext, use, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@taucad/ui/components/collapsible';
import { Button } from '@taucad/ui/components/button';
import { cn } from '@taucad/ui/utils/cn';
import { failedSuffix } from '#utils/count-of.js';
import { chatRowClassName } from '#components/chat-block-stack.js';

/** What a row learns from the activity group it sits in. */
export type ActivityRow = {
  /** The turn has ended, so a row left running draws no motion. */
  readonly isSettled: boolean;
};

const ActivityRowContext = createContext<ActivityRow | undefined>(undefined);

/**
 * The activity group around a row, when there is one.
 *
 * @returns The group's facts, or `undefined` for a row that stands outside every group.
 */
export const useActivityRow = (): ActivityRow | undefined => use(ActivityRowContext);

/**
 * Detaches descendants from the surrounding activity group: a disclosure nested inside a row's detail is not a row.
 *
 * @param properties - The detail to detach.
 * @returns The detail, outside the group's row context.
 */
export function ActivityRowBoundary({ children }: { readonly children: React.ReactNode }): React.JSX.Element {
  return <ActivityRowContext value={undefined}>{children}</ActivityRowContext>;
}

/**
 * The surface an opened activity line reveals: the group's rows, or a thought's text. It ends at its own box: the
 * stack's gap, not a margin, keeps the next block away.
 */
export const activityContainerClassName = 'mt-0.5 overflow-hidden rounded-lg border bg-background';

/**
 * Where a live line's marker hangs: in the gutter before the column, centred in its 24 px (the turn's 8 px inset and
 * the answer's 16 px), with its glyph's right edge 4 px before the words. The marker takes no width in the line, so the
 * words of every line start at the column's edge whether the line is live or settled, and a line that settles (its
 * spinner gone, its words in the past tense) never moves them. It sits outside the line's trigger, which clips what it
 * holds.
 */
export const activityMarkerClassName =
  'pointer-events-none absolute end-full top-1/2 me-1 flex -translate-y-1/2 items-center';

/**
 * One transcript row's fixed box (`chatRowClassName`), marked `data-slot='chat-row'`: the activity line, the thought
 * line, the fold line, the live line and a minimal tool row each stand in one.
 *
 * @param properties - What the row holds: its trigger or line, any controls beside it, and the live line's marker.
 * @returns The row.
 */
export function ChatRow({
  children,
  marker,
  className,
}: {
  readonly children: React.ReactNode;
  /** The live line's spinner or pause glyph, hung in the gutter before the words (`activityMarkerClassName`). */
  readonly marker?: React.ReactNode;
  readonly className?: string;
}): React.JSX.Element {
  return (
    <div
      data-slot='chat-row'
      className={cn(chatRowClassName, marker === undefined ? undefined : 'relative', className)}
    >
      {marker === undefined ? undefined : (
        <span data-slot='activity-marker' className={activityMarkerClassName}>
          {marker}
        </span>
      )}
      {children}
    </div>
  );
}

/** The shared disclosure chevron: always visible, because a touch screen has no hover to reveal it. */
export const activityChevronClassName =
  'size-3.5 shrink-0 opacity-60 transition-[opacity,transform] duration-200 group-hover/chat-tool-trigger:opacity-100 group-focus-visible/chat-tool-trigger:opacity-100 motion-reduce:transition-none';

/**
 * A line's far-edge preview: its images sit 5px in from the edge of the column, on the same right edge as the images
 * of the rows beneath it (the box's 1px border and a 4px inset, twice the 2px above and below a row's image).
 */
export const activityTrailingClassName = 'ml-auto -mr-0.75 flex shrink-0 items-center gap-1 pl-2';

/**
 * A settled line's failure count, " · 3 failed": after the words and before the chevron, in a segment of its own that
 * never truncates, so a narrow pane cuts the words and never the count.
 *
 * @param properties - How many steps failed.
 * @returns The segment, or nothing when no step failed.
 */
export function ChatActivityFailures({ failures }: { readonly failures?: number }): React.JSX.Element | undefined {
  return failures === undefined || failures <= 0 ? undefined : (
    <span data-slot='activity-line-failures' className='shrink-0 whitespace-pre'>
      {failedSuffix(failures)}
    </span>
  );
}

/**
 * One activity line's trigger: a muted, text-first row at body size, as wide as its column plus the left gutter its
 * padding hangs into. Settled lines light on hover; live ones stay muted.
 */
export const activityLineClassName =
  'group/chat-tool-trigger -ml-2 flex w-[calc(100%+var(--spacing)*2)] min-w-0 items-center justify-start gap-1.5 overflow-hidden text-sm font-normal text-muted-foreground hover:bg-transparent hover:text-foreground aria-busy:hover:text-muted-foreground dark:hover:bg-transparent pointer-coarse:min-h-8';

type ChatActivityLineContentProps = {
  /** What the line says: a past-tense summary at rest, the present-tense action while live. */
  readonly label: React.ReactNode;
  /**
   * An icon before the label, in the line's flow: a contained row's glyph. A top-level line's live spinner is no
   * leading: it hangs in the gutter (`ChatRow`'s marker), so the words never move as the line goes live or settles.
   */
  readonly leading?: React.ReactNode;
  /** Read after the label and before the chevron, never truncated: the turn's elapsed time while live. */
  readonly meta?: React.ReactNode;
  /** Held at the line's far edge: a preview of what the line holds, such as its latest images. */
  readonly trailing?: React.ReactNode;
  /** Whether the line opens; a line that holds nothing has no chevron. */
  readonly isCollapsible?: boolean;
  /** How many steps failed, drawn right after the label as " · 3 failed", never truncated. */
  readonly failures?: number;
};

/**
 * The anatomy every activity line shares, in reading order: leading icon, label, time, chevron, preview. A live line's
 * marker hangs before it in the gutter (`ChatRow`).
 *
 * The chevron follows the words, so it moves with them instead of sitting at an edge the eye has to travel to; the
 * preview sits at the far edge, where it never pushes the words.
 *
 * @param properties - The line's parts.
 * @returns The line's content, for a trigger or a static row.
 */
export function ChatActivityLineContent({
  label,
  leading,
  meta,
  trailing,
  isCollapsible = true,
  failures,
}: ChatActivityLineContentProps): React.JSX.Element {
  return (
    <>
      {leading}
      <span data-slot='activity-line-label' className='min-w-0 truncate'>
        {label}
      </span>
      <ChatActivityFailures failures={failures} />
      {meta}
      {isCollapsible ? (
        <ChevronRight
          aria-hidden='true'
          className={cn(activityChevronClassName, 'group-data-[state=open]/chat-tool-trigger:rotate-90')}
        />
      ) : undefined}
      {trailing === undefined || trailing === null ? undefined : (
        <span data-slot='activity-line-trailing' className={activityTrailingClassName}>
          {trailing}
        </span>
      )}
    </>
  );
}

type ChatActivityGroupProps = {
  /** The group's past-tense summary ("Read files, ran commands"): its words unless `label` replaces them, and its rows' region name. */
  readonly summary: string;
  /** How many of the group's steps failed. A settled line draws " · 3 failed" after its words; the live line's cue speaks instead. */
  readonly failures?: number;
  /** The rows, each wrapped in a {@link ChatActivityRow}. */
  readonly children: React.ReactNode;
  /** What the line shows instead of the summary: the live, present-tense action of the turn's trailing group. */
  readonly label?: React.ReactNode;
  /** The live marker, hung in the gutter before the label (`ChatRow`); a settled group has none. */
  readonly leading?: React.ReactNode;
  /** Read after the label, before the chevron: the turn's elapsed time while live. */
  readonly meta?: React.ReactNode;
  /** Held at the line's far edge: the group's latest images. */
  readonly trailing?: React.ReactNode;
  /** Beside the trigger, never inside it: the live line's polite status, so the button keeps its visible words as its name. */
  readonly announcement?: React.ReactNode;
  /** The turn has ended; rows left running draw no motion. */
  readonly isSettled?: boolean;
  /** The group's root, for a host that points at this group (the product tour). */
  readonly anchorRef?: React.Ref<HTMLDivElement>;
  /** Called when the person opens the group. */
  readonly onOpen?: () => void;
};

/**
 * One muted line over a chronological group of activity rows, however many rows it holds.
 *
 * Every group has the same shape, one row or twenty: a line that names what happened and a bordered container of rows
 * that only the reader opens. Running, failed, finished and reloaded groups all rest closed, so a turn keeps its
 * height while tools arrive. The turn's trailing group, while the turn is live, is the chat's one live line: the same
 * line with the working spinner hung in the gutter before it, the present-tense action as its words and the elapsed
 * time after them.
 *
 * @param properties - The summary, rows and live state of the group.
 * @returns The group's line and, once the person opens it, its rows.
 */
export function ChatActivityGroup({
  summary,
  failures = 0,
  children,
  label,
  leading,
  meta,
  trailing,
  announcement,
  isSettled = false,
  anchorRef,
  onOpen,
}: ChatActivityGroupProps): React.JSX.Element {
  const [isOpen, setIsOpen] = useState(false);
  const isLive = leading !== undefined;

  return (
    <ActivityRowContext value={isSettled ? settledRow : liveRow}>
      <Collapsible
        ref={anchorRef}
        open={isOpen}
        data-slot='activity-group'
        data-live={isLive || undefined}
        /* A width container, so the line's preview can show fewer images in a narrow pane. */
        className='@container/activity-line'
        onOpenChange={(isNowOpen) => {
          setIsOpen(isNowOpen);
          if (isNowOpen) {
            onOpen?.();
          }
        }}
      >
        <ChatRow marker={leading}>
          <CollapsibleTrigger asChild>
            <Button variant='ghost' size='xs' aria-busy={isLive || undefined} className={activityLineClassName}>
              <ChatActivityLineContent
                label={label ?? summary}
                meta={meta}
                trailing={trailing}
                {...(isLive ? {} : { failures })}
              />
            </Button>
          </CollapsibleTrigger>
        </ChatRow>
        {announcement}
        <CollapsibleContent>
          <div
            role='region'
            aria-label={`${summary}${failedSuffix(failures)} details`}
            data-slot='activity-rows'
            className={cn(
              'flex min-w-0 flex-col',
              activityContainerClassName,
              '[&>:not(:empty)~:not(:empty)]:border-t',
            )}
          >
            {children}
          </div>
        </CollapsibleContent>
      </Collapsible>
    </ActivityRowContext>
  );
}

const settledRow: ActivityRow = { isSettled: true };
const liveRow: ActivityRow = { isSettled: false };

/**
 * One item of an activity group: a padded cell of the group's container.
 *
 * @param properties - The row's own line and detail.
 * @returns The row.
 */
export function ChatActivityRow({ children }: { readonly children: React.ReactNode }): React.JSX.Element {
  return (
    <div data-slot='activity-row' className='min-w-0 py-0.5 pr-1 pl-2.5 empty:hidden'>
      {children}
    </div>
  );
}
