import type { ChatId } from '@taucad/project-core/chat-id';
import type { ChatRecord } from '@taucad/chat/schemas';
import { compareChatsByRecency } from '@taucad/chat-ui/utils/chat-recency.utils';
import { hostChatIdOf } from '#services/agent-chat-id.js';

/**
 * Deterministic focus repair after a chat is deleted: the most recent other chat the page can open. A chat stored
 * under an id the chat id kind refuses is listed but never focused, so it is passed over.
 */
export function pickNextFocusedChatId(
  chats: readonly ChatRecord[],
  deletedChatId: ChatId,
  focusedChatId: ChatId | undefined,
): ChatId | undefined {
  if (focusedChatId !== deletedChatId) {
    return focusedChatId;
  }

  let mostRecent: Readonly<{ chat: ChatRecord; chatId: ChatId }> | undefined;
  for (const chat of chats) {
    const chatId = hostChatIdOf(chat.id);
    if (chatId === undefined || chatId === deletedChatId) {
      continue;
    }
    if (mostRecent === undefined || compareChatsByRecency(chat, mostRecent.chat) < 0) {
      mostRecent = { chat, chatId };
    }
  }
  return mostRecent?.chatId;
}
