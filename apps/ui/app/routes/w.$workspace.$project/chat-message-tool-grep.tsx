import { Search } from 'lucide-react';
import type { ReactNode } from 'react';
import type { GrepInput, GrepMatch, GrepOutput } from '@taucad/chat';
import type { AdmittedToolPart } from '@taucad/chat/schemas/tool-part-admission';
import { toolName } from '@taucad/chat/constants';
import {
  ChatToolCard,
  ChatToolCardHeader,
  ChatToolCardIcon,
  ChatToolCardTitle,
  ChatToolCardContent,
  ChatToolCardList,
} from '@taucad/chat-ui/components/chat-tool-card';
import { ChatToolDescription } from '@taucad/chat-ui/components/chat-tool-text';
import { ChatToolLabel } from '@taucad/chat-ui/components/chat-tool-label';
import { FileLink } from '@taucad/files-ui/components/files/file-link';
import { ChatToolError } from '#components/chat/chat-tool-error.js';
import { ChatToolMoreCount, FilePathRow, countOf, isProjectRoot } from '#components/chat/chat-tool-file-operation.js';

/** A search pattern as every state of the row quotes it: `"cube("`, in the code face. */
function Pattern({ pattern }: { readonly pattern: string }): React.JSX.Element {
  return <span className='font-mono'>&quot;{pattern}&quot;</span>;
}

/** Where a search looked, when it was narrowed: ` under lib/parts · *.scad`. */
const scopeOf = (input: Pick<GrepInput, 'path' | 'glob'>): string => {
  const under = isProjectRoot(input.path) ? '' : ` under ${String(input.path).replace(/\/$/u, '')}`;
  const only = input.glob === undefined || input.glob === '' ? '' : ` · ${input.glob}`;
  return `${under}${only}`;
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
  const notSearched = skipped === 0 ? '' : ` · ${countOf(skipped, 'file')} not searched`;
  if (totalMatches === 0) {
    return (
      <ChatToolLabel verb='Found no matches'>
        <ChatToolDescription>
          for <Pattern pattern={input.pattern} />
          {scope}
          {notSearched}
        </ChatToolDescription>
      </ChatToolLabel>
    );
  }
  const isPartial = appliedOffset > 0 || appliedOffset + matches.length < totalMatches;
  const files = new Set(matches.map((match) => match.file)).size;
  // The file count is only known when the result holds every match.
  const inFiles = isPartial ? '' : ` in ${countOf(files, 'file')}`;
  const showing =
    isPartial && matches.length > 0
      ? ` · showing ${String(appliedOffset + 1)}–${String(appliedOffset + matches.length)}`
      : '';
  return (
    <ChatToolLabel verb='Found'>
      <ChatToolDescription>
        {countOf(totalMatches, 'match', 'matches')} for <Pattern pattern={input.pattern} />
        {inFiles}
        {scope}
        {showing}
        {notSearched}
      </ChatToolDescription>
    </ChatToolLabel>
  );
}

function MatchLine({ match }: { readonly match: GrepMatch }): React.JSX.Element {
  return (
    <div className='flex min-w-0 gap-2 pl-2 text-xs text-muted-foreground'>
      <FileLink path={match.file} lineNumber={match.line} className='shrink-0 font-mono tabular-nums opacity-70'>
        {match.line}
      </FileLink>
      <span className='min-w-0 flex-1 truncate font-mono'>{match.content.trim()}</span>
    </div>
  );
}

function GrepBody({
  output,
  skipped,
}: {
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
  const notReturned = totalMatches - appliedOffset - matches.length;
  return (
    <ChatToolCardContent>
      <ChatToolCardList maxHeight='max-h-48'>
        {[...matchesByFile.entries()].map(([file, fileMatches]) => (
          <div key={file} className='min-w-0 py-0.5 text-xs'>
            <FilePathRow path={file} lineNumber={fileMatches[0]?.line} />
            {fileMatches.map((match) => (
              <MatchLine key={`${match.file}:${String(match.line)}`} match={match} />
            ))}
          </div>
        ))}
        {skipped.length === 0 ? undefined : (
          <div className='min-w-0 py-0.5 text-xs'>
            <div className='text-muted-foreground'>Not searched</div>
            {skipped.map((file) => (
              <div key={file.path} className='min-w-0 pl-2'>
                <FilePathRow path={file.path} meta={file.reason} />
              </div>
            ))}
          </div>
        )}
      </ChatToolCardList>
      <ChatToolMoreCount count={notReturned} singular='match' plural='matches' />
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
                <ChatToolLabel verb='Searching for'>
                  <ChatToolDescription>
                    <Pattern pattern={input.pattern} />
                    {scopeOf(input)}…
                  </ChatToolDescription>
                </ChatToolLabel>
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
          {hasBody ? <GrepBody output={output} skipped={skipped} /> : undefined}
        </ChatToolCard>
      );
    }

    case 'output-error': {
      const pattern = part.input?.pattern;
      return (
        <ChatToolError
          errorText={part.errorText}
          icon={Search}
          noun='text search'
          action={pattern === undefined ? 'search' : `search for "${pattern}"`}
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
