import { cn } from '@taucad/ui/utils/cn';

type ChatToolProseProps = {
  /** The words: a tool's or host's message, or Tau's own sentence. Backticked spans read as code. */
  readonly text: string;
  /** Renders the words inline, inside a row's own text, instead of as a paragraph. */
  readonly isInline?: boolean;
  readonly className?: string;
};

/** Splits on backticked spans; one regular expression over the text, never compiled from it. */
const codeSpan = /(`[^`\n]+`)/u;

/**
 * Prose in a tool card's body: the reading face, wrapping between words and keeping the message's own line breaks,
 * with each backticked span set as inline code ("No kernel for `.foo` files.").
 *
 * @param properties - The words, and whether they sit inline in a row.
 * @returns A paragraph, or the inline nodes when `isInline`.
 *
 * @example <caption>An error's message in a card body</caption>
 * ```tsx
 * <ChatToolProse text='No kernel for `.foo` files.' />
 * ```
 */
export function ChatToolProse({ text, isInline = false, className }: ChatToolProseProps): React.ReactNode {
  const parts = text.split(codeSpan).map((part, index) =>
    part.length > 2 && part.startsWith('`') && part.endsWith('`') ? (
      // oxlint-disable-next-line react/no-array-index-key -- fixed split of one immutable string
      <code key={index} className='rounded bg-muted px-1 font-mono text-[0.95em] text-foreground'>
        {part.slice(1, -1)}
      </code>
    ) : (
      part
    ),
  );
  if (isInline) {
    return parts;
  }
  return (
    <p
      data-slot='tool-prose'
      className={cn('text-xs break-words whitespace-pre-wrap text-muted-foreground', className)}
    >
      {parts}
    </p>
  );
}

export type { ChatToolProseProps };
