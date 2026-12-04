import { ButtonBase } from '@taucad/ui/components/button-base';
import { TriangleAlert, ChevronRight } from 'lucide-react';
import type { UIMessagePart } from 'ai';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@taucad/ui/components/collapsible';
import { CodeBlockContent, Pre } from '@taucad/editor-ui/components/code/code-block';
import { ChatToolLabel } from '@taucad/chat-ui/components/chat-tool-label';
import { ChatToolDescription } from '@taucad/chat-ui/components/chat-tool-text';

export function ChatMessagePartUnknown({ part }: { readonly part: UIMessagePart<never, never> }): React.JSX.Element {
  return (
    <Collapsible className='group/collapsible flex w-full flex-col justify-center overflow-hidden rounded-md border border-feature/20 bg-feature/10 text-sm'>
      <CollapsibleTrigger asChild>
        <ButtonBase className='group/chat-tool-trigger flex w-full min-w-0 items-center justify-between gap-1 p-2 pl-3 text-left text-muted-foreground'>
          <div className='flex w-full min-w-0 items-center gap-1.5'>
            <TriangleAlert className='size-3 shrink-0 text-feature' />
            <ChatToolLabel verb='Received unknown part'>
              <ChatToolDescription className='font-mono'>{part.type}</ChatToolDescription>
            </ChatToolLabel>
          </div>
          <ChevronRight className='size-3 shrink-0 text-foreground/60 transition duration-200 group-hover/chat-tool-trigger:text-foreground group-data-[state=open]/collapsible:rotate-90' />
        </ButtonBase>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <CodeBlockContent>
          <Pre
            language='json'
            // ClassName="overflow-x-scroll border-t border-feature/20 p-2 text-xs whitespace-pre-wrap"
          >
            {JSON.stringify(part, null, 2)}
          </Pre>
        </CodeBlockContent>
      </CollapsibleContent>
    </Collapsible>
  );
}
