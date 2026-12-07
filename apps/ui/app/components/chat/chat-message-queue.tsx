import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { useSelector } from '@xstate/react';
import { useChatContext, useChatSelector } from '#hooks/use-chat.js';
import { selectVisibleChatErrorEntry } from '#utils/run-auto-resume-plan.js';
import type { ChatKey } from '#services/chat-session-store.js';
import { useChatSessionStore } from '#hooks/chat-session-store-provider.js';
import { selectQueueStrip } from '#services/outbox-gate.js';
import { useChatSessionSnapshot } from '#hooks/use-chat-session.js';
import type { ChatMessageQueueActor } from '@taucad/chat-ui/machines/chat-message-queue.machine';
import { ChatMessageQueueView } from '@taucad/chat-ui/components/chat-message-queue-view';

function ConnectedQueue({
  actor,
  chat,
}: {
  readonly actor: ChatMessageQueueActor;
  /** This working copy's chat (project identity W8): every read and command names it. */
  readonly chat: ChatKey;
}): React.JSX.Element {
  const { chatId } = chat;
  const store = useChatSessionStore();
  const context = useSelector(actor, (snapshot) => snapshot.context);
  /* A send nothing runs ahead of is in the thread, and a stopped one on its way back to the composer is neither: the
   * strip shows only work waiting behind a turn. */
  const subscribe = useCallback((listener: () => void) => store.subscribeChat(chatId, listener), [chatId, store]);
  const readUnqueued = useCallback(() => store.unqueuedSendOf(chat), [chat, store]);
  const unqueuedId = useSyncExternalStore(subscribe, readUnqueued, readUnqueued);
  /* R1 (HA-I4): a message prepared for another computer is the residual line's, with Remove and Send here instead;
   * the strip offers no Retry that would only meet the same pin. */
  const readPinned = useCallback(() => store.pinnedElsewhereOf(chat)?.queueId, [chat, store]);
  const pinnedId = useSyncExternalStore(subscribe, readPinned, readPinned);
  const { items, sendingId } = useMemo(() => selectQueueStrip(context, unqueuedId), [context, unqueuedId]);
  /* A refused send's reason is the chat's failure region's to say, once (Progressive Loading Policy rule 21). */
  const isChatFailureShown = useChatSelector((state) => selectVisibleChatErrorEntry(state) !== undefined);
  const error = pinnedId === undefined ? context.error : undefined;
  return (
    <ChatMessageQueueView
      items={items}
      {...(sendingId === undefined ? {} : { sendingId })}
      {...(error === undefined ? {} : { error })}
      isErrorAnnounced={isChatFailureShown}
      onEdit={async (id, text) => store.editQueuedMessage(chat, id, text)}
      onSteer={async (id) => store.steerQueuedMessage(chat, id)}
      onMove={async (id, beforeId) => store.moveQueuedMessage(chat, id, beforeId)}
      onRetry={() => {
        store.retryMessageQueue(chat);
      }}
    />
  );
}

/** Subscribe to the retained session's outbox independently of streamed text. */
export function ChatMessageQueue(): React.JSX.Element | undefined {
  const { activeChatId, activeChatKey } = useChatContext();
  const actor = useChatSessionSnapshot(activeChatKey, (session) => session?.messageQueueRef);
  return actor === undefined ? undefined : <ConnectedQueue key={activeChatId} actor={actor} chat={activeChatKey} />;
}
