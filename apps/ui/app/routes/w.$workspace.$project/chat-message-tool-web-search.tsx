import { Globe } from 'lucide-react';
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
import { WebSourceLink } from '#routes/w.$workspace.$project/web-source-link.js';
import { ChatToolError } from '#components/chat/chat-tool-error.js';

/** Longest query an error's action names before it is cut. */
const actionQueryLimit = 60;

/** Longest query a row with no results can show whole on its line; a longer one opens to it. */
const wholeQueryLimit = 40;

type WebSource = {
  url: string;
  title: string;
  content: string;
};

/** The query as the line quotes it, upright in every state: `“M3 insert hole”`. */
const quoted = (query: string): string => `“${query}”`;

/** The whole query, which every opened card leads with: the line cuts a long one to its width. */
function WholeQuery({ query }: { readonly query: string }): React.JSX.Element {
  return <p className='break-words text-foreground/80'>{quoted(query)}</p>;
}

function SourcesList({ sources }: { readonly sources: readonly WebSource[] }): React.JSX.Element {
  return (
    <ChatToolCappedList
      label='Sources'
      rows={sources.map((source) => (
        <WebSourceLink key={source.url} url={source.url} title={source.title} />
      ))}
    />
  );
}

/**
 * A settled search: `Searched “query”`, with `· no results` when it found none. Every opened card leads with the whole
 * query; an empty result opens only when its line had to cut the query.
 */
function SearchedCard({
  query,
  sources,
}: {
  readonly query: string;
  readonly sources: readonly WebSource[];
}): React.JSX.Element {
  const isEmpty = sources.length === 0;
  const hasBody = !isEmpty || query.length > wholeQueryLimit;
  return (
    <ChatToolCard variant='minimal' status='ready' isDefaultOpen={false} isCollapsible={hasBody}>
      <ChatToolCardHeader>
        <ChatToolCardIcon icon={Globe} />
        <ChatToolCardTitle>
          <ChatToolHeadline
            verb='Searched'
            target={query === '' ? 'the web' : quoted(query)}
            outcome={isEmpty ? 'no results' : undefined}
          />
        </ChatToolCardTitle>
      </ChatToolCardHeader>
      {hasBody ? (
        <ChatToolCardContent>
          <ChatToolCardBody>
            {query === '' ? undefined : <WholeQuery query={query} />}
            {isEmpty ? undefined : <SourcesList sources={sources} />}
          </ChatToolCardBody>
        </ChatToolCardContent>
      ) : undefined}
    </ChatToolCard>
  );
}

/**
 * The transcript's record of one `web_search` call: what it searched for, and the sources it found, by site and title.
 *
 * @param props - The tool part this message carries.
 * @param props.part - The `web_search` invocation, in whatever state it is in.
 * @returns The card.
 */
export function ChatMessageToolWebSearch({
  part,
}: {
  readonly part: AdmittedToolPart<typeof toolName.webSearch>;
}): React.JSX.Element | undefined {
  switch (part.state) {
    case 'input-available':
    case 'input-streaming': {
      const query = part.input?.query?.trim() ?? '';

      return (
        <ChatToolCard variant='minimal' status='loading' isCollapsible={false}>
          <ChatToolCardHeader>
            <ChatToolCardIcon icon={Globe} />
            <ChatToolCardTitle>
              <ChatToolHeadline
                verb='Searching'
                target={query === '' ? 'the web…' : `${quoted(query)}…`}
                targetText={query === '' ? 'the web' : quoted(query)}
              />
            </ChatToolCardTitle>
          </ChatToolCardHeader>
        </ChatToolCard>
      );
    }

    case 'output-error': {
      const query = part.input?.query.trim() ?? '';
      const shown = query.length > actionQueryLimit ? `${query.slice(0, actionQueryLimit - 1)}…` : query;
      return (
        <ChatToolError errorText={part.errorText} action={shown === '' ? 'search the web' : `search for “${shown}”`} />
      );
    }

    case 'output-available': {
      return <SearchedCard query={part.input.query.trim()} sources={part.output} />;
    }

    case 'approval-requested':
    case 'approval-responded':
    case 'output-denied': {
      throw new Error(`Unexpected ${toolName.webSearch} state: ${part.state}`);
    }
  }
}
