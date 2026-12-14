import { chatIdSchema } from '@taucad/project-core/chat-id';
import type { ChatId } from '@taucad/project-core/chat-id';
import { readSessionStorage } from '#lib/session-storage.js';

/**
 * Chat id the desktop project registration attaches to prove the host.
 *
 * It is one id for every project. A build that opened the log left an empty
 * `.tau/chats/<id>` directory behind, and listing that directory as a chat makes
 * every open project observe the same id.
 */
export const registrationProbeChatId: ChatId = chatIdSchema.parse('00000000-0000-4000-8000-000000000000');

/** This tab's chats that must not be observed again after the shell crashed on one. */
const quarantineStorageKey = 'tau.chat-observation-quarantine';

const observationConflictPattern = /^Chat (\S+) is already (?:observed|acquired) in project (\S+)\.$/u;

/**
 * The chat a cross-project observation error names.
 *
 * @param error - The route error the shell caught.
 * @returns The chat and the project that already holds it.
 */
export const chatObservationConflict = (
  error: unknown,
): { readonly chatId: ChatId; readonly projectId: string } | undefined => {
  if (!(error instanceof Error)) {
    return undefined;
  }
  const match = observationConflictPattern.exec(error.message);
  const chatId = chatIdSchema.safeParse(match?.[1]).data;
  const projectId = match?.[2];
  if (chatId === undefined || projectId === undefined) {
    return undefined;
  }
  return { chatId, projectId };
};

/* The last stored list as read, keyed on its raw storage string: a listing asks once per row, and the list changes only
 * when this tab quarantines a chat. */
let quarantineRead: { readonly raw: string; readonly chatIds: readonly ChatId[] } | undefined;

/** The quarantined chats this tab stored; an entry that is no chat id names no chat to skip, so it is dropped. */
const quarantinedChatIds = (): readonly ChatId[] => {
  const raw = readSessionStorage()?.getItem(quarantineStorageKey);
  if (raw === undefined || raw === null) {
    return [];
  }
  if (quarantineRead?.raw !== raw) {
    let chatIds: readonly ChatId[] = [];
    try {
      const parsed: unknown = JSON.parse(raw);
      chatIds = Array.isArray(parsed) ? parsed.flatMap((id) => chatIdSchema.safeParse(id).data ?? []) : [];
    } catch {
      /* Unreadable: names no chat to skip. */
    }
    quarantineRead = { raw, chatIds };
  }
  return quarantineRead.chatIds;
};

/**
 * Whether this id is not a person's chat, or this tab already crashed by observing it.
 *
 * The registration probe is never a chat, including after the app restarts. A chat
 * remembered here stays out for this tab only, so Go Back and Reload can mount the shell.
 *
 * @param chatId - The id a list or `observe` is about to use.
 * @returns `true` when observation must not claim the id for a project.
 */
export const isUnownedChatObservation = (chatId: ChatId): boolean =>
  chatId === registrationProbeChatId || quarantinedChatIds().includes(chatId);

/**
 * Remember a chat the shell crashed on, so the next mount of this tab skips it.
 *
 * @param chatId - The chat named by the observation error.
 */
export const quarantineChatObservation = (chatId: ChatId): void => {
  const storage = readSessionStorage();
  if (storage === undefined) {
    return;
  }
  const ids = new Set(quarantinedChatIds());
  ids.add(chatId);
  storage.setItem(quarantineStorageKey, JSON.stringify([...ids]));
};
