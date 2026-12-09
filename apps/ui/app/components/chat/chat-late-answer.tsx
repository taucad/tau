import { CornerDownRight } from 'lucide-react';
import type { LateAnswer } from '@taucad/chat';
import { chatInputTextClassName } from '@taucad/chat-ui/components/chat-input-styles';
import { cn } from '@taucad/ui/utils/cn';

/**
 * A late answer as the person sees it in their bubble: each question quoted small above the answer they gave, in
 * place of the sentence the agent reads.
 *
 * @param props - The answers the message carries.
 * @param props.answers - The late answers, read back from the message's text.
 * @returns The bubble's content.
 * @public
 */
export function ChatLateAnswer({ answers }: { readonly answers: readonly LateAnswer[] }): React.JSX.Element {
  return (
    <div className='flex flex-col gap-2'>
      {answers.map(({ question, answer }) => (
        <p key={question} className='flex flex-col gap-0.5'>
          <span className='flex min-w-0 items-start gap-1.5 text-xs/5 text-muted-foreground'>
            <CornerDownRight aria-hidden='true' className='mt-1 size-3 shrink-0' />
            <span className='line-clamp-2 wrap-break-word'>
              <span className='sr-only'>Answer to: </span>
              {question}
            </span>
          </span>
          <span className={cn(chatInputTextClassName, 'wrap-break-word')}>{answer}</span>
        </p>
      ))}
    </div>
  );
}
