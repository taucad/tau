import { Search } from 'lucide-react';
import type { ReactNode } from 'react';
import type { GrepInput, GrepMatch, GrepOutput } from '@taucad/chat';
import type { AdmittedToolPart } from '@taucad/chat/schemas/tool-part-admission';
import { toolName } from '@taucad/chat/constants';
import {
  ChatToolCard,
  ChatToolCardBody,
  ChatToolCardHeader,
  ChatToolCardIcon,
  ChatToolCardTitle,
  ChatToolCardContent,
} from '@taucad/chat-ui/components/chat-tool-card';
import { ChatToolCappedList } from '@taucad/chat-ui/components/chat-tool-capped-list';
import { ChatToolHeadline } from '@taucad/chat-ui/components/chat-tool-headline';
import { ChatToolLabel } from '@taucad/chat-ui/components/chat-tool-label';
import { countOf, formatCount } from '@taucad/chat-ui/utils/count-of';
import { FileLink } from '@taucad/files-ui/components/files/file-link';
import { ChatToolError } from '#components/chat/chat-tool-error.js';
import {
  FilePathRow,
  folderNotFoundReasons,
  isProjectRoot,
  looksLikeFile,
} from '#components/chat/chat-tool-file-operation.js';

/** A search pattern as every state of the row quotes it: `"cube("`, in the code face. */
function Pattern({ pattern }: { readonly pattern: string }): React.JSX.Element {
  return <span className='font-mono'>&quot;{pattern}&quot;</span>;
}

/** The folder or file a search was narrowed to, without a trailing slash; `undefined` for the whole project. */
const searchedPathOf = (input: Pick<GrepInput, 'path'>): string | undefined =>
  isProjectRoot(input.path) ? undefined : String(input.path).replace(/\/$/u, '');

/** Where a search looked, when it was narrowed: ` under lib/parts · *.scad`. */
const scopeOf = (input: Pick<GrepInput, 'path' | 'glob'>): string => {
  const path = searchedPathOf(input);
  const under = path === undefined ? '' : ` under ${path}`;
  const only = input.glob === undefined || input.glob === '' ? '' : ` · ${input.glob}`;
  return `${under}${only}`;
};

/** What a failed search tried, for its error line: `search for “wall” in enclosure/old`. */
const searchAction = (input: Partial<Pick<GrepInput, 'pattern' | 'path'>> | undefined): string => {
  const path = input === undefined ? undefined : searchedPathOf(input);
  const what = input?.pattern === undefined ? 'search' : `search for “${input.pattern}”`;
  return path === undefined ? what : `${what} in ${path}`;
};

type Skipped = Readonly<{ path: string; reason: string }>;

const skippedOf = (output: GrepOutput): Skipped[] => [
  ...(output.oversizedFiles ?? []).map((path) => ({ path, reason: 'too large' })),
  ...(output.pendingFiles ?? []).map((path) => ({ path, reason: 'not downloaded' })),
];

/** The settled header: how many matches, for what, where, and which of them the result holds. */
function GrepHeadline({
  input,
  output,
  skipped,
}: {
  readonly input: GrepInput;
  readonly output: GrepOutput;
  readonly skipped: number;
}): ReactNode {
  const { totalMatches, matches, appliedOffset } = output;
  const scope = scopeOf(input);
  const notSearched = skipped === 0 ? undefined : `${countOf(skipped, 'file')} not searched`;
  const quoted = `"${input.pattern}"`;
  if (totalMatches === 0) {
    return (
      <ChatToolHeadline
        verb='Found no matches'
        target={
          <>
            for <Pattern pattern={input.pattern} />
            {scope}
          </>
        }
        targetText={`for ${quoted}${scope}`}
        outcome={notSearched}
      />
    );
  }
  const isPartial = appliedOffset > 0 || appliedOffset + matches.length < totalMatches;
  const files = new Set(matches.map((match) => match.file)).size;
  // The file count is only known when the result holds every match.
  const inFiles = isPartial ? '' : ` in ${countOf(files, 'file')}`;
  const showing =
    isPartial && matches.length > 0
      ? `showing ${formatCount(appliedOffset + 1)}–${formatCount(appliedOffset + matches.length)}`
      : undefined;
  const outcome = [showing, notSearched].filter((part) => part !== undefined).join(' · ');
  const found = countOf(totalMatches, 'match', 'matches');
  return (
    <ChatToolHeadline
      verb='Found'
      target={
        <>
          {found} for <Pattern pattern={input.pattern} />
          {inFiles}
          {scope}
        </>
      }
      targetText={`${found} for ${quoted}${inFiles}${scope}`}
      outcome={outcome}
    />
  );
}

/** A pattern with no regular-expression syntax in it: only such a pattern is highlighted, by plain text search. */
const regularExpressionSyntax = /[.*+?^${}()|[\]\\]/u;

/** How a match line marks what the search found: the literal pattern, matched as the search matched it. */
type Highlight = Readonly<{ text: string; isCaseSensitive: boolean }>;

const highlightOf = (input: GrepInput): Highlight | undefined =>
  input.pattern === '' || regularExpressionSyntax.test(input.pattern)
    ? undefined
    : { text: input.pattern, isCaseSensitive: input.caseSensitive !== false };

/** A line with each occurrence of the literal pattern marked. A regular expression is never built from agent text. */
function MarkedText({ text, highlight }: { readonly text: string; readonly highlight?: Highlight }): ReactNode {
  if (highlight === undefined) {
    return text;
  }
  const haystack = highlight.isCaseSensitive ? text : text.toLowerCase();
  const needle = highlight.isCaseSensitive ? highlight.text : highlight.text.toLowerCase();
  const pieces: ReactNode[] = [];
  let from = 0;
  let index = haystack.indexOf(needle, from);
  while (index !== -1) {
    if (index > from) {
      pieces.push(text.slice(from, index));
    }
    pieces.push(
      <mark key={index} className='bg-feature/15 text-foreground'>
        {text.slice(index, index + needle.length)}
      </mark>,
    );
    from = index + needle.length;
    index = haystack.indexOf(needle, from);
  }
  if (from < text.length) {
    pieces.push(text.slice(from));
  }
  return pieces;
}

/** The leading whitespace every non-blank line shares, so a file's shown lines keep their shape but not its margin. */
export const commonIndentOf = (lines: readonly string[]): string => {
  let common: string | undefined;
  for (const line of lines) {
    if (line.trim() === '') {
      continue;
    }
    const indent = /^[\t ]*/u.exec(line)?.[0] ?? '';
    if (common === undefined) {
      common = indent;
      continue;
    }
    let shared = 0;
    while (shared < common.length && shared < indent.length && common[shared] === indent[shared]) {
      shared += 1;
    }
    common = common.slice(0, shared);
  }
  return common ?? '';
};

function MatchLine({
  match,
  indent,
  numberWidth,
  highlight,
}: {
  readonly match: GrepMatch;
  /** The indent common to this file's shown lines, removed from each. */
  readonly indent: string;
  /** Characters of the widest line number shown, so the numbers line up on the right. */
  readonly numberWidth: number;
  readonly highlight?: Highlight;
}): React.JSX.Element {
  const content = match.content.startsWith(indent) ? match.content.slice(indent.length) : match.content.trimStart();
  return (
    <div className='flex min-w-0 gap-2 pl-2 text-xs text-muted-foreground'>
      <span
        className='shrink-0 text-right font-mono tabular-nums opacity-70'
        style={{ width: `${String(numberWidth)}ch` }}
      >
        <FileLink path={match.file} lineNumber={match.line}>
          {match.line}
        </FileLink>
      </span>
      <span className='min-w-0 flex-1 truncate font-mono whitespace-pre'>
        <MarkedText text={content.trimEnd()} highlight={highlight} />
      </span>
    </div>
  );
}

function GrepBody({
  input,
  output,
  skipped,
}: {
  readonly input: GrepInput;
  readonly output: GrepOutput;
  readonly skipped: readonly Skipped[];
}): ReactNode {
  const { matches, totalMatches, appliedOffset } = output;
  const matchesByFile = new Map<string, GrepMatch[]>();
  for (const match of matches) {
    const fileMatches = matchesByFile.get(match.file) ?? [];
    fileMatches.push(match);
    matchesByFile.set(match.file, fileMatches);
  }
  const numberWidth = Math.max(1, ...matches.map((match) => String(match.line).length));
  const highlight = highlightOf(input);
  // One row per match, the file named above its first; the files it could not search follow, under their heading.
  const rows: ReactNode[] = [];
  for (const [file, fileMatches] of matchesByFile) {
    const indent = commonIndentOf(fileMatches.map((match) => match.content));
    for (const [index, match] of fileMatches.entries()) {
      rows.push(
        <div key={`${match.file}:${String(match.line)}`} className='min-w-0 py-0.5 text-xs'>
          {index === 0 ? <FilePathRow path={file} lineNumber={match.line} /> : undefined}
          <MatchLine match={match} indent={indent} numberWidth={numberWidth} highlight={highlight} />
        </div>,
      );
    }
  }
  for (const [index, file] of skipped.entries()) {
    rows.push(
      <div key={`skipped:${file.path}`} className='min-w-0 py-0.5 text-xs'>
        {index === 0 ? <div className='text-muted-foreground'>Not searched</div> : undefined}
        <div className='min-w-0 pl-2'>
          <FilePathRow path={file.path} meta={file.reason} />
        </div>
      </div>,
    );
  }
  return (
    <ChatToolCardContent>
      <ChatToolCardBody>
        <ChatToolCappedList label='Matches' rows={rows} omitted={totalMatches - appliedOffset - matches.length} />
      </ChatToolCardBody>
    </ChatToolCardContent>
  );
}

export function ChatMessageToolGrep({ part }: { readonly part: AdmittedToolPart<typeof toolName.grep> }): ReactNode {
  switch (part.state) {
    case 'input-streaming':
    case 'input-available': {
      // A pattern still streaming in is half a pattern: the row quotes it once the call is complete.
      const input = part.state === 'input-available' ? part.input : undefined;
      return (
        <ChatToolCard variant='minimal' status='loading' isCollapsible={false}>
          <ChatToolCardHeader>
            <ChatToolCardIcon icon={Search} />
            <ChatToolCardTitle>
              {input === undefined ? (
                <ChatToolLabel verb='Searching…' />
              ) : (
                <ChatToolHeadline
                  verb='Searching for'
                  target={
                    <>
                      <Pattern pattern={input.pattern} />
                      {scopeOf(input)}…
                    </>
                  }
                  targetText={`"${input.pattern}"${scopeOf(input)}…`}
                />
              )}
            </ChatToolCardTitle>
          </ChatToolCardHeader>
        </ChatToolCard>
      );
    }

    case 'output-available': {
      const { input, output } = part;
      const skipped = skippedOf(output);
      const hasBody = output.matches.length > 0 || skipped.length > 0;

      return (
        <ChatToolCard variant='minimal' status='ready' isDefaultOpen={false} isCollapsible={hasBody}>
          <ChatToolCardHeader>
            <ChatToolCardIcon icon={Search} />
            <ChatToolCardTitle>
              <GrepHeadline input={input} output={output} skipped={skipped.length} />
            </ChatToolCardTitle>
          </ChatToolCardHeader>
          {hasBody ? <GrepBody input={input} output={output} skipped={skipped} /> : undefined}
        </ChatToolCard>
      );
    }

    case 'output-error': {
      const path = part.input === undefined ? undefined : searchedPathOf(part.input);
      // The host answers a missing search path with FILE_NOT_FOUND, for a file and a folder alike.
      const namesFolder = path !== undefined && !looksLikeFile(path);
      return (
        <ChatToolError
          errorText={part.errorText}
          action={searchAction(part.input)}
          {...(namesFolder ? { reasons: folderNotFoundReasons } : {})}
        />
      );
    }

    case 'approval-requested':
    case 'approval-responded':
    case 'output-denied': {
      throw new Error(`Unexpected ${toolName.grep} state: ${part.state}`);
    }
  }
}
