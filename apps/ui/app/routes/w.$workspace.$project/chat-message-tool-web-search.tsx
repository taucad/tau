import { useState } from 'react';
import { ChevronRight, Globe } from 'lucide-react';
import type { AdmittedToolPart } from '@taucad/chat/schemas/tool-part-admission';
import { toolName } from '@taucad/chat/constants';
import {
  ChatToolCard,
  ChatToolCardHeader,
  ChatToolCardIcon,
  ChatToolCardTitle,
  ChatToolCardContent,
} from '@taucad/chat-ui/components/chat-tool-card';
import { ChatToolDescription } from '@taucad/chat-ui/components/chat-tool-text';
import { ChatToolLabel } from '@taucad/chat-ui/components/chat-tool-label';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@taucad/ui/components/collapsible';
import { WebFavicon } from '#routes/w.$workspace.$project/web-favicon.js';
import { WebSourceLink } from '#routes/w.$workspace.$project/web-source-link.js';
import { cn } from '@taucad/ui/utils/cn';
import { ChatToolError } from '#components/chat/chat-tool-error.js';

const maxVisibleSources = 5;

/** Longest query an error's action names before it is cut. */
const actionQueryLimit = 60;

type WebSource = {
  url: string;
  title: string;
  content: string;
};

function SourcesList({ sources }: { readonly sources: WebSource[] }): React.JSX.Element {
  const [isExpanded, setIsExpanded] = useState(false);

  const visibleSources = sources.slice(0, maxVisibleSources);
  const hiddenSources = sources.slice(maxVisibleSources);
  const hasMoreSources = hiddenSources.length > 0;

  return (
    <div className='flex flex-col'>
      {visibleSources.map((source) => (
        <WebSourceLink key={source.url} url={source.url} title={source.title} />
      ))}

      {hasMoreSources ? (
        <Collapsible open={isExpanded} onOpenChange={setIsExpanded}>
          <CollapsibleTrigger className='group flex w-full items-center gap-1.5 py-0.5 text-xs text-muted-foreground hover:text-foreground'>
            <ChevronRight
              className={cn('size-3 shrink-0 transition-transform duration-200', isExpanded && 'rotate-90')}
            />
            <span>{hiddenSources.length} more</span>
            <div className='flex items-center gap-0.5'>
              {hiddenSources.slice(0, 6).map((source) => (
                <WebFavicon key={source.url} url={source.url} className='size-3.5 rounded-sm opacity-60' />
              ))}
              {hiddenSources.length > 6 ? (
                <span className='ml-0.5 text-[10px] text-muted-foreground/50'>+{hiddenSources.length - 6}</span>
              ) : undefined}
            </div>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <div className='flex flex-col pl-4'>
              {hiddenSources.map((source) => (
                <WebSourceLink key={source.url} url={source.url} title={source.title} />
              ))}
            </div>
          </CollapsibleContent>
        </Collapsible>
      ) : undefined}
    </div>
  );
}

function Query({ query }: { readonly query: string }): React.JSX.Element {
  return <span className='italic'>{query}</span>;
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
              <ChatToolLabel verb='Searching'>
                <ChatToolDescription>
                  {query === '' ? (
                    'the web…'
                  ) : (
                    <>
                      the web for <Query query={query} />…
                    </>
                  )}
                </ChatToolDescription>
              </ChatToolLabel>
            </ChatToolCardTitle>
          </ChatToolCardHeader>
        </ChatToolCard>
      );
    }

    case 'output-error': {
      const query = part.input?.query.trim() ?? '';
      const shown = query.length > actionQueryLimit ? `${query.slice(0, actionQueryLimit - 1)}…` : query;
      return (
        <ChatToolError
          errorText={part.errorText}
          icon={Globe}
          noun='web search'
          action={shown === '' ? 'search the web' : `search for “${shown}”`}
        />
      );
    }

    case 'output-available': {
      const sources = part.output;
      const query = part.input.query.trim();

      if (sources.length === 0) {
        return (
          <ChatToolCard variant='minimal' status='ready' isCollapsible={false}>
            <ChatToolCardHeader>
              <ChatToolCardIcon icon={Globe} />
              <ChatToolCardTitle>
                <ChatToolLabel verb='No results'>
                  <ChatToolDescription>
                    for <Query query={query} />
                  </ChatToolDescription>
                </ChatToolLabel>
              </ChatToolCardTitle>
            </ChatToolCardHeader>
          </ChatToolCard>
        );
      }

      return (
        <ChatToolCard variant='minimal' status='ready' isDefaultOpen={false}>
          <ChatToolCardHeader>
            <ChatToolCardIcon icon={Globe} />
            <ChatToolCardTitle>
              <ChatToolLabel verb='Searched'>
                <ChatToolDescription>
                  the web for <Query query={query} />
                </ChatToolDescription>
              </ChatToolLabel>
            </ChatToolCardTitle>
          </ChatToolCardHeader>
          <ChatToolCardContent className='border-l-0'>
            <div className='border-l border-foreground/20 pl-4'>
              <SourcesList sources={sources} />
            </div>
          </ChatToolCardContent>
        </ChatToolCard>
      );
    }

    case 'approval-requested':
    case 'approval-responded':
    case 'output-denied': {
      throw new Error(`Unexpected ${toolName.webSearch} state: ${part.state}`);
    }
  }
}
