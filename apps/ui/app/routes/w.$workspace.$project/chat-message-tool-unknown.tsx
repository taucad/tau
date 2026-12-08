import { CircleHelp } from 'lucide-react';
import type { UIMessagePart } from 'ai';
import { CodeBlockContent, Pre } from '@taucad/editor-ui/components/code/code-block';
import {
  ChatToolCard,
  ChatToolCardContent,
  ChatToolCardHeader,
  ChatToolCardIcon,
  ChatToolCardTitle,
} from '@taucad/chat-ui/components/chat-tool-card';
import { ChatToolLabel } from '@taucad/chat-ui/components/chat-tool-label';
import { ChatToolDescription } from '@taucad/chat-ui/components/chat-tool-text';

/**
 * A part's type read as words: `tool-print_report` reads "print report", `data-foo-bar` reads "foo bar".
 *
 * @param type - The part's type.
 * @returns Its name in words, or the type itself when nothing is left.
 */
export const unknownPartName = (type: string): string => {
  const words = type
    .replace(/^(?:tool|data)-/u, '')
    .replaceAll(/[_-]+/gu, ' ')
    .trim();
  return words === '' ? type : words;
};

/**
 * A part this version of Tau cannot show, such as a tool from a newer server. It reads as one quiet row naming the
 * step; the record itself stays behind the row's disclosure for anyone who needs it, so it is never silently dropped.
 *
 * @param properties - The part.
 * @returns The row.
 */
export function ChatMessagePartUnknown({ part }: { readonly part: UIMessagePart<never, never> }): React.JSX.Element {
  return (
    <ChatToolCard variant='minimal' status='ready' isDefaultOpen={false}>
      <ChatToolCardHeader>
        <ChatToolCardIcon icon={CircleHelp} />
        <ChatToolCardTitle>
          <ChatToolLabel verb='Can’t show'>
            <ChatToolDescription>{unknownPartName(part.type)}</ChatToolDescription>
          </ChatToolLabel>
        </ChatToolCardTitle>
      </ChatToolCardHeader>
      <ChatToolCardContent>
        <CodeBlockContent>
          <Pre language='json'>{JSON.stringify(part, undefined, 2)}</Pre>
        </CodeBlockContent>
      </ChatToolCardContent>
    </ChatToolCard>
  );
}
