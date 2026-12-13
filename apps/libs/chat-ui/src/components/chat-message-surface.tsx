import type { ComponentProps } from 'react';
import { cn } from '@taucad/ui/utils/cn';
import { chatUserMessagePaddingClassName } from '#components/chat-input-styles.js';
import { chatBlockStackClassName } from '#components/chat-block-stack.js';

/**
 * The transcript's message surface, with the same user bubble geometry in every host.
 *
 * A request's sections (pictures, words, comments) sit 12px apart in its bubble. An answer is the block stack
 * (`chatBlockStackClassName`, `data-slot='chat-block-stack'`): its blocks stand 8px apart and carry no margin of their
 * own, and its 4px of padding puts the first and last block where a paragraph's own margin used to.
 *
 * @param properties - Whether the message is the person's, and the div's own properties.
 * @returns The surface.
 */
export function ChatMessageSurface({
  isUser,
  className,
  ...props
}: ComponentProps<'div'> & { readonly isUser: boolean }): React.JSX.Element {
  return (
    <div
      data-slot={isUser ? undefined : 'chat-block-stack'}
      {...props}
      className={cn(
        isUser
          ? 'relative z-10 flex min-w-0 flex-col gap-3 cursor-action rounded-lg border bg-background px-3 outline-none hover:border-foreground/20 focus-visible:focus-outline'
          : cn(chatBlockStackClassName, 'py-1'),
        isUser && chatUserMessagePaddingClassName,
        className,
      )}
    />
  );
}
