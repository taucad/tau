import type { ChatId } from '@taucad/project-core/chat-id';
import { selectRunElsewhereRecheckDelay } from '#machines/chat-projection.logic.js';
import type { ChatProjection } from '#machines/chat-projection.logic.js';

/** One chat: its id alone, or a working copy's chat (project identity W8), which is read as that copy's. @internal */
export type RunElsewhereChat = ChatId | Readonly<{ routeKey: string; chatId: ChatId }>;

/** Where the clock reads a chat's projection and hears it change. @internal */
export type RunElsewhereSource = Readonly<{
  getProjection: (chat: RunElsewhereChat) => ChatProjection | undefined;
  subscribeProjection: (chatId: ChatId, listener: () => void) => () => void;
}>;

/**
 * Hear a chat's projection, and the moments another device's run changes standing with the clock alone (XD3), which no
 * store announces. One timeout is armed for the next such moment (`selectRunElsewhereRecheckDelay`), and only while a
 * foreign run is unsettled. It is re-armed when the other devices' segments change (`projection.remote`), never on
 * the chunks a live run streams.
 *
 * @param source - The chat session store.
 * @param chat - The chat, or a working copy's chat, which is read as that copy's.
 * @param listener - Told on every projection change and every armed moment.
 * @returns The unsubscribe.
 * @internal
 */
export const subscribeRunElsewhere = (
  source: RunElsewhereSource,
  chat: RunElsewhereChat,
  listener: () => void,
): (() => void) => {
  const chatId = typeof chat === 'string' ? chat : chat.chatId;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let armedFor: ChatProjection['remote'];
  const arm = (): void => {
    clearTimeout(timer);
    timer = undefined;
    const projection = source.getProjection(chat);
    armedFor = projection?.remote;
    const recheckDelay = projection === undefined ? undefined : selectRunElsewhereRecheckDelay(projection, Date.now());
    if (recheckDelay !== undefined) {
      timer = setTimeout(() => {
        listener();
        arm();
      }, recheckDelay);
    }
  };
  arm();
  const unsubscribe = source.subscribeProjection(chatId, () => {
    listener();
    if (source.getProjection(chat)?.remote !== armedFor) {
      arm();
    }
  });
  return () => {
    clearTimeout(timer);
    unsubscribe();
  };
};
