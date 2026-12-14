/**
 * The page's chat ids as the agent host takes them (branded ids ID2). The page holds a chat's id as its stored record
 * names it; the agent host takes a `ChatId`, so the page parses one where it hands it over. Every chat the page has
 * minted (`chat_…`) parses. A chat an older build stored under an id the schema refuses (a space, a slash) is still
 * listed, from its log or its record, and can be deleted, but its transcript is not shown and every command for it
 * throws `CHAT_ID_INVALID` (operator ruling OQ-B5: no fallback).
 */

import { chatIdSchema } from '@taucad/agent-host/wire';
import type { ChatId } from '@taucad/agent-host/wire';

/**
 * The chat id the agent host takes, or `undefined` for a stored id it refuses.
 *
 * @param chatId - The chat's id as its record names it.
 * @returns The chat id, when it parses.
 */
export const hostChatIdOf = (chatId: string): ChatId | undefined => chatIdSchema.safeParse(chatId).data;

/**
 * The chat id the agent host takes, for a command the person asked for: a stored id it refuses fails the command with a
 * reason the person can act on, and nothing is sent.
 *
 * @param chatId - The chat's id as its record names it.
 * @returns The chat id.
 * @throws An error coded `CHAT_ID_INVALID` for a chat id the agent host refuses.
 */
export const commandableChatIdOf = (chatId: string): ChatId => {
  const parsed = hostChatIdOf(chatId);
  if (parsed === undefined) {
    throw Object.assign(
      new Error(
        'This chat was saved by an earlier version of Tau under an id the agent no longer accepts. Start a new chat.',
      ),
      { code: 'CHAT_ID_INVALID' },
    );
  }
  return parsed;
};
