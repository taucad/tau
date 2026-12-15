/*
 * The name a chat's records carry where an earlier build wrote them: its lease record, its directory under
 * `.tau/chats` and its ref under `refs/tau/chats`. A chat id (`@taucad/project-core/chat-id`) since branded ids ID2c;
 * before then the agent host took any single path segment as a chat id, so a lease left by a crashed run, a chat
 * directory or a chat ref from those builds can carry a name a chat id refuses (`my chat@1`, `chat+1`, `café`). Such a
 * name is read as it was written, a legacy chat name, so nothing an earlier build stored is refused, hidden or lost:
 * the lease still holds its checkout, and the chat is still recorded, pushed and projected (program rule).
 */
import { chatIdSchema } from '@taucad/project-core/chat-id';
import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';
import type { ChatId } from '#revision-ids.types.js';

/**
 * A chat name an earlier build wrote that is not a chat id: one path segment, never `.` or `..`, with no `/` or `\`.
 * No current chat is named by one; it is carried as text so its records are kept.
 *
 * @public
 */
export type LegacyChatName = Id<'LegacyChatName'>;

/**
 * The name a chat's stored records carry: a chat id, or a {@link LegacyChatName}.
 *
 * @public
 */
export type ChatName = ChatId | LegacyChatName;

/**
 * The most characters a stored chat name may have. A chat name names a directory, so a longer one is not one a
 * filesystem holds; the cap only keeps a corrupt value from being carried around whole.
 */
const storedChatNameMaxLength = 4096;

/**
 * A legacy chat name: what the agent-host wire accepted as a chat id before ID2c (`/^(?!\.\.?$)[^/\\]+$/`).
 *
 * @public
 */
export const legacyChatNameSchema: IdSchema<LegacyChatName> = idSchema(
  opaqueIdFormat({
    noun: 'chat name',
    maxLength: storedChatNameMaxLength,
    alphabet: 'any',
  }).regex(/^(?!\.\.?$)[^/\\]+$/u, 'A chat name is one path segment.'),
);

/**
 * Read a stored chat name: as a chat id when it is one, otherwise as the legacy name an earlier build wrote.
 *
 * @param value - The stored value.
 * @returns The chat name, or `undefined` when the value is no chat name at all (not text, empty, or not one segment).
 * @public
 */
export const parseChatName = (value: unknown): ChatName | undefined => {
  const chat = chatIdSchema.safeParse(value);
  if (chat.success) {
    return chat.data;
  }
  const legacy = legacyChatNameSchema.safeParse(value);
  return legacy.success ? legacy.data : undefined;
};

/**
 * The chat id a chat name is, when it is one: where a chat is announced to a page or matched against an attempt, which
 * only chat ids name.
 *
 * @param name - A stored chat name.
 * @returns The chat id, or `undefined` for a legacy name.
 * @public
 */
export const chatIdOfName = (name: ChatName): ChatId | undefined => {
  const chat = chatIdSchema.safeParse(name);
  return chat.success ? chat.data : undefined;
};

/**
 * The chat ids among chat names: the chats a page is told of, which only chat ids name. A chat under a legacy name is
 * kept and synced, but no page can open it, so it is not announced.
 *
 * @param names - Chat names, as refs and records carry them.
 * @returns The ones that are chat ids, in order.
 */
export const chatIdsOfNames = (names: readonly ChatName[]): ChatId[] =>
  names.flatMap((name) => {
    const chat = chatIdOfName(name);
    return chat === undefined ? [] : [chat];
  });
