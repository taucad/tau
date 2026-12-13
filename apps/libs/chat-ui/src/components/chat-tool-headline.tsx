import { cn } from '@taucad/ui/utils/cn';

/** Characters of the target a headline keeps visible by default. */
const defaultTargetFloor = 12;

type ChatToolHeadlineProps = {
  /** The leading verb phrase. Never truncates. Its span's text is exactly this string. */
  readonly verb: string;
  /** What the step acted on. The only part that gives way; cut with an ellipsis. */
  readonly target?: React.ReactNode;
  /** The target as plain text: its `title`, and the source of its floor. Required when `target` is not a string. */
  readonly targetText?: string;
  /** Characters of the target that always stay visible. Default 12. A target no longer than this never truncates. */
  readonly targetFloor?: number;
  /** The short result, read after " · ". Holds its width until the target is at its floor, then truncates; at most 60% of the line. */
  readonly outcome?: React.ReactNode;
  /** Sets the target in the code face (commands, patterns). */
  readonly isCode?: boolean;
  readonly className?: string;
};

const isShown = (node: React.ReactNode): boolean =>
  node !== undefined && node !== null && node !== false && node !== '';

/** The verb's colours, as {@link ChatToolLabel} draws them: muted at rest, lifted when the row is pointed at. */
const verbClassName =
  'font-normal text-muted-foreground transition-colors group-hover/chat-tool-trigger:text-foreground group-focus-visible/chat-tool-trigger:text-foreground';

/** The target's and outcome's colours, as {@link ChatToolDescription} draws them. Never tinted: colour is the glyph's. */
const detailClassName =
  'font-normal text-muted-foreground transition-colors group-hover/chat-tool-trigger:text-foreground/80 group-focus-visible/chat-tool-trigger:text-foreground/80';

/**
 * A tool row's headline: a verb that never truncates, a target that gives way first down to a floor, and an outcome
 * that keeps its place ("Couldn’t read lid.scad · not found").
 *
 * Spaces and the " · " separator are text in the DOM, never CSS gaps, so the accessible name and `textContent` read as
 * one sentence. The verb's span holds only the verb. Place it inside `ChatToolCardTitle` in place of `ChatToolLabel`
 * on any header that has an outcome or can lose its target.
 *
 * @param properties - The headline's verb, target and outcome.
 * @returns The headline.
 *
 * @example <caption>A failed read</caption>
 * ```tsx
 * <ChatToolHeadline verb='Couldn’t' target='read lid.scad' outcome='not found' />
 * ```
 */
export function ChatToolHeadline({
  verb,
  target,
  targetText,
  targetFloor = defaultTargetFloor,
  outcome,
  isCode = false,
  className,
}: ChatToolHeadlineProps): React.JSX.Element {
  const title = targetText ?? (typeof target === 'string' ? target : undefined);
  const length = title?.length ?? 0;
  /* A target no longer than its floor never gives way: its own text is its width. A `ch` floor would be wider than
   * most proportional text of that many characters, and the excess would open a gap before the outcome. */
  const isWhole = length > 0 && length <= targetFloor;
  const floor = isWhole ? 0 : Math.min(length, targetFloor);
  return (
    /* `text-start`: inside a button the centred default would set a floored target's text off its box's start. */
    <span data-slot='tool-headline' className={cn('flex min-w-0 items-baseline text-start', className)}>
      <span data-slot='tool-headline-verb' className={cn('shrink-0 whitespace-nowrap', verbClassName)}>
        {verb}
      </span>
      {isShown(target) ? (
        <span
          data-slot='tool-headline-target'
          className={cn(
            'truncate whitespace-pre',
            isWhole ? 'shrink-0' : 'min-w-0 shrink-[999]',
            detailClassName,
            isCode && 'font-mono',
          )}
          title={title}
          style={floor > 0 ? { minWidth: `min(${String(floor)}ch, 100%)` } : undefined}
        >
          {' '}
          {target}
        </span>
      ) : undefined}
      {isShown(outcome) ? (
        <span
          data-slot='tool-headline-outcome'
          className={cn('max-w-[60%] min-w-0 shrink truncate whitespace-pre', detailClassName)}
        >
          {' · '}
          {outcome}
        </span>
      ) : undefined}
    </span>
  );
}

export type { ChatToolHeadlineProps };
