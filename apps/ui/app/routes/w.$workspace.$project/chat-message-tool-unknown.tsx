import { CircleHelp } from 'lucide-react';
import type { UIMessagePart } from 'ai';
import { CodeBlockContent, Pre } from '@taucad/editor-ui/components/code/code-block';
import {
  ChatToolCard,
  ChatToolCardBody,
  ChatToolCardContent,
  ChatToolCardHeader,
  ChatToolCardIcon,
  ChatToolCardTitle,
} from '@taucad/chat-ui/components/chat-tool-card';
import { ChatToolLabel } from '@taucad/chat-ui/components/chat-tool-label';
import { ChatToolDescription } from '@taucad/chat-ui/components/chat-tool-text';
import { ChatToolProse } from '@taucad/chat-ui/components/chat-tool-prose';
import { useFeature } from '#flags/use-feature.js';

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

/** What the opened row says to a person: what happened and what may help, never the record itself. */
const unknownStepSentence = 'Tau doesn’t know how to show this step. Reloading the page may help.';

/**
 * A part this version of Tau cannot show, such as a tool from a newer server. It reads as one quiet row naming the
 * step and opens to a plain sentence; the record itself shows below it, bounded, only with Tau's debug setting on, so
 * it is never silently dropped.
 *
 * @param properties - The part.
 * @returns The row.
 */
export function ChatMessagePartUnknown({ part }: { readonly part: UIMessagePart<never, never> }): React.JSX.Element {
  const isDebug = useFeature('tauDebug');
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
        <ChatToolCardBody>
          <ChatToolProse text={unknownStepSentence} />
          {isDebug ? (
            <CodeBlockContent>
              <Pre language='json' className='max-h-64 overflow-auto text-xs'>
                {JSON.stringify(part, undefined, 2)}
              </Pre>
            </CodeBlockContent>
          ) : undefined}
        </ChatToolCardBody>
      </ChatToolCardContent>
    </ChatToolCard>
  );
}
