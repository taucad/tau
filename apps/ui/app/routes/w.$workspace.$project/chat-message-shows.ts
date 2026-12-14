import type { MyUIMessage } from '@taucad/chat';
import { messageRole } from '@taucad/chat/constants';
import { findLastMeaningfulPartIndex } from '@taucad/chat-ui/utils/assistant-message-activity';
import type { CombinedChatState } from '#hooks/use-chat.js';

/**
 * What a message draws: nothing (an answer with no meaningful part yet: only `step-start`, an empty thought, or a phone's
 * hidden task list), its parts while it streams, or its parts and action row once it is finished.
 *
 * @param state - The chat.
 * @param messageId - The message.
 * @param isMobile - A phone, which shows the latest task list in its Tasks sheet and draws no card for it.
 * @returns What the message draws.
 */
export const selectMessageShows = (
  state: CombinedChatState,
  messageId: MyUIMessage['id'],
  isMobile: boolean,
): 'nothing' | 'parts' | 'parts-and-actions' => {
  const message = state.messageEdits[messageId] ?? state.messagesById.get(messageId);
  if (message?.role === messageRole.user) {
    return 'parts-and-actions';
  }
  const isStreaming = state.status === 'streaming' && state.messageOrder.at(-1) === messageId;
  const hiddenPart = isMobile ? state.latestTaskList?.part : undefined;
  const parts = message?.parts ?? [];
  const shownParts = hiddenPart === undefined ? parts : parts.filter((part) => part !== hiddenPart);
  if (findLastMeaningfulPartIndex(shownParts) < 0) {
    return 'nothing';
  }
  return isStreaming ? 'parts' : 'parts-and-actions';
};
