import { memo, useCallback } from 'react';
import { stoppedTurnLine, stoppedTurnModelState } from '@taucad/chat-ui/utils/chat-turn-ending';
import { cn } from '@taucad/ui/utils/cn';
import { useChatSelector } from '#hooks/use-chat.js';
import type { CombinedChatState } from '#hooks/use-chat.js';
import { selectTurnRevision } from '#machines/chat-projection.logic.js';

/**
 * The host's closing line under a turn that stopped, failed or was cancelled (agent prose policy rule 14).
 *
 * The agent's last words in such a turn are often about a step it never took. This line follows them in the
 * transcript, for the latest turn and for every earlier one, and says that the turn stopped and what state the
 * model is in. It is host copy beside the reply, never text added to the reply itself; why the turn stopped and
 * what to do next stay with the chat's own card on the latest turn.
 *
 * The turn's ending is the log's: its newest attempt's terminal row. Nothing shows while a newer attempt is on its
 * way, and nothing shows for a turn that completed.
 */
export const ChatTurnEnding = memo(function ({
  messageIds,
  isLatestTurn,
  className,
}: {
  readonly messageIds: readonly string[];
  readonly isLatestTurn: boolean;
  readonly className?: string;
}): React.JSX.Element | undefined {
  const line = useChatSelector(
    useCallback(
      (state: CombinedChatState): string | undefined => {
        const turnId = messageIds[0];
        if (turnId === undefined || state.projection === undefined) {
          return undefined;
        }
        const terminal = selectTurnRevision(state.projection, turnId)?.terminal;
        if (terminal !== 'failed' && terminal !== 'cancelled') {
          return undefined;
        }
        /* A resume or a retry is on its way: the turn is running again before its log says so. */
        if (isLatestTurn && (state.status === 'submitted' || state.status === 'streaming')) {
          return undefined;
        }
        return stoppedTurnLine(
          stoppedTurnModelState(messageIds.flatMap((id) => state.messagesById.get(id)?.parts ?? [])),
        );
      },
      [messageIds, isLatestTurn],
    ),
  );

  if (line === undefined) {
    return undefined;
  }
  return (
    <p role='note' aria-label='How this turn ended' className={cn('text-sm text-muted-foreground', className)}>
      {line}
    </p>
  );
});
