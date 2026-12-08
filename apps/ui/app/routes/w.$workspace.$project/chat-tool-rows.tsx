import type { ReactNode } from 'react';
import { ChatToolCappedList, chatToolCappedListLimit } from '@taucad/chat-ui/components/chat-tool-capped-list';
import { ChatToolProse } from '@taucad/chat-ui/components/chat-tool-prose';
import { countOf as sharedCountOf } from '@taucad/chat-ui/utils/count-of';

/*
 * Pieces the model and CAD tool cards share, kept under their old names while the cards move to the shared
 * primitives: the capped list is `ChatToolCappedList`, inline prose is `ChatToolProse`, and `countOf` is chat-ui's.
 */

/**
 * `1 requirement`, `2,400 lines`: a count with its noun.
 *
 * The shared `countOf` of `@taucad/chat-ui/utils/count-of`, under the name these cards import.
 *
 * @param count - How many.
 * @param singular - The noun for one.
 * @param plural - The noun for any other count, when it is not `singular` + `s`.
 * @returns The phrase.
 */
export const countOf = (count: number, singular: string, plural?: string): string =>
  sharedCountOf(count, singular, plural);

/** Rows a capped list shows before its control. */
export const cappedRowLimit = chatToolCappedListLimit;

/**
 * A row list that shows its first rows and a real "Show N more" control for the rest.
 *
 * The shared `ChatToolCappedList` of `@taucad/chat-ui/components/chat-tool-capped-list` under its old name; a new
 * caller uses that directly and names its list.
 *
 * @param props - The rows, keyed, how many show before the control, and an optional name for the list.
 * @returns The list.
 */
export function CappedRowList({
  rows,
  limit = cappedRowLimit,
  label = 'Rows',
  className,
}: {
  readonly rows: readonly ReactNode[];
  readonly limit?: number;
  readonly label?: string;
  readonly className?: string;
}): React.JSX.Element {
  return (
    <ChatToolCappedList rows={rows} limit={limit} label={label} {...(className === undefined ? {} : { className })} />
  );
}

/**
 * A host's or tool's own words, inline, with each backticked span set as code: "Parameter `holeCount` is unused."
 *
 * The shared `ChatToolProse` of `@taucad/chat-ui/components/chat-tool-prose`, inline, under its old name.
 *
 * @param props - The text.
 * @returns The text and its code spans, as inline nodes.
 */
export function InlineProse({ text }: { readonly text: string }): React.JSX.Element {
  return <ChatToolProse text={text} isInline />;
}
