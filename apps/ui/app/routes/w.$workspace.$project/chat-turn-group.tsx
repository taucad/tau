import { memo, useCallback } from 'react';
import { cn } from '@taucad/ui/utils/cn';
import { ChatMessagePlanning } from '#routes/w.$workspace.$project/chat-message-planning.js';
import { ChatMessage } from '#routes/w.$workspace.$project/chat-message.js';
import { ChatMessageBoundary } from '#routes/w.$workspace.$project/chat-part.js';
import { ChatRevisionMarker } from '#routes/w.$workspace.$project/chat-revision-marker.js';
import { ChatMessageDividers } from '#routes/w.$workspace.$project/chat-transcript-dividers.js';
import { ChatError } from '#routes/w.$workspace.$project/chat-error.js';
import { useChatSelector } from '#hooks/use-chat.js';
import type { CombinedChatState } from '#hooks/use-chat.js';
import { selectDisplayedTurnTerminals } from '#machines/chat-projection.logic.js';

/**
 * The transcript's spacing scale, the one place it is set, the same on every surface. Within a turn its parts (a
 * divider, a message, the live line, its error) stand 4px apart: the turn column's gap. Turns
 * stand 8px apart: each is its own virtual row, so the space is the turn's 4px of padding above and below. No message
 * or row carries a margin of its own, so whatever role follows a message (and whether that message drew its action
 * row) the space between them is one of these two. Under a coarse pointer a row's 24px buttons reach 4px past their
 * box (`touch-reach-1`), which either space leaves clear of the next message.
 */
export const chatTurnClassName = 'flex flex-col gap-1 py-1';

/** One conversational turn per virtual row, sized only by its content. */
export const ChatTurnGroup = memo(function ({
  messageIds,
  isLast,
}: {
  readonly messageIds: readonly string[];
  readonly isLast: boolean;
}) {
  /* The turn's ending is its run's terminal row (`completed`, `failed` or `cancelled`), read from the runs the transcript
   * draws: this device's and other devices', by the request or steering input that starts the turn. A turn the person
   * stopped, or that failed, never completed, so it never folds under a "Worked for" line. */
  const isStopped = useChatSelector(
    useCallback(
      (state: CombinedChatState): boolean => {
        const turnId = messageIds[0];
        if (turnId === undefined || state.projection === undefined) {
          return false;
        }
        const terminal = selectDisplayedTurnTerminals(state.projection).get(turnId);
        return terminal === 'failed' || terminal === 'cancelled';
      },
      [messageIds],
    ),
  );
  return (
    <div data-slot='chat-turn' className={cn('mx-auto w-[calc(100%_-_1rem)] max-w-xl', chatTurnClassName)}>
      {messageIds.map((id, index) => (
        // Ring 2: a message whose own work throws (grouping, summaries, its fold) fails alone, in place.
        <ChatMessageBoundary key={id} messageId={id}>
          {/* When it was written (the thread's top, after a long pause) and where the unseen messages begin. */}
          <ChatMessageDividers messageId={id} />
          <ChatMessage
            messageId={id}
            isPastTurn={!isLast}
            isStoppedTurn={isStopped}
            // The request's revision summary is a card attached under the user
            // message, so appending assistant messages never moves it.
            footer={index === 0 ? <ChatRevisionMarker userMessageId={id} isLatestTurn={isLast} /> : undefined}
          />
        </ChatMessageBoundary>
      ))}
      {/* The latest turn's standalone live line: the only place it is drawn, unless the answer's trailing thought or
       * tool row holds it (`selectLiveLine`). A message that draws nothing yet never takes the line with it. It sets its
       * own inset: where the row that takes it over will stand. */}
      {isLast ? <ChatMessagePlanning /> : null}
      {isLast ? <ChatError className='mx-4' /> : null}
    </div>
  );
});
