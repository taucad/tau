import { useId, useState } from 'react';
import type { ReactNode } from 'react';
import { ButtonBase } from '@taucad/ui/components/button-base';
import { ChatToolCardList } from '@taucad/chat-ui/components/chat-tool-card';

/*
 * Pieces the model and CAD tool cards share: a bounded row list whose count of the rows it leaves out sits outside its
 * scroll area, and a failure's own words with their backticked spans set as code, inline.
 */

/** Rows a capped list shows before it counts the rest. */
export const cappedRowLimit = 8;

/**
 * `1 requirement`, `3 requirements`: a count with its noun.
 *
 * @param count - How many.
 * @param singular - The noun for one.
 * @param plural - The noun for more than one, when it is not `singular` + `s`.
 * @returns The phrase.
 */
export const countOf = (count: number, singular: string, plural = `${singular}s`): string =>
  `${String(count)} ${count === 1 ? singular : plural}`;

/**
 * A row list that shows its first rows and counts the rest beneath it, outside the scroll area, where the count is
 * always seen; pressing the count shows every row.
 *
 * @param props - The rows, keyed, and how many show before the count.
 * @returns The list and its count.
 */
export function CappedRowList({
  rows,
  limit = cappedRowLimit,
  className,
}: {
  readonly rows: readonly ReactNode[];
  readonly limit?: number;
  readonly className?: string;
}): React.JSX.Element {
  const [isShowingAll, setShowingAll] = useState(false);
  const listId = useId();
  const shown = isShowingAll ? rows : rows.slice(0, limit);
  const hidden = rows.length - shown.length;
  return (
    <>
      <div id={listId}>
        <ChatToolCardList maxHeight='max-h-48' {...(className === undefined ? {} : { className })}>
          {shown}
        </ChatToolCardList>
      </div>
      {rows.length > limit ? (
        <div className='border-l border-foreground/20 pl-4'>
          <ButtonBase
            aria-expanded={isShowingAll}
            aria-controls={listId}
            className='py-0.5 text-xs text-muted-foreground hover:text-foreground'
            onClick={() => {
              setShowingAll(!isShowingAll);
            }}
          >
            {isShowingAll ? 'Show fewer' : `${String(hidden)} more`}
          </ButtonBase>
        </div>
      ) : undefined}
    </>
  );
}

/**
 * A host's or tool's own words, inline, with each backticked span set as code: "Parameter `holeCount` is unused."
 * Prose stays in the sans font and wraps between words, never by hyphenating one.
 *
 * @param props - The text.
 * @returns The text and its code spans, as inline nodes.
 */
export function InlineProse({ text }: { readonly text: string }): React.JSX.Element {
  const parts = text.split(/(`[^`\n]+`)/u);
  return (
    <>
      {parts.map((part, index) =>
        part.length > 2 && part.startsWith('`') && part.endsWith('`') ? (
          // oxlint-disable-next-line react/no-array-index-key -- fixed split of one immutable string
          <code key={index} className='rounded bg-muted px-1 font-mono text-[0.95em] text-foreground'>
            {part.slice(1, -1)}
          </code>
        ) : (
          part
        ),
      )}
    </>
  );
}
