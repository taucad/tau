/*
 * The chat id kind (TypeScript policy § 14; branded ids ID2). A chat is one of a project's conversations with the
 * agent: its transcript, its log under `.tau/chats/<chat id>/` and the runs it holds, synced with the project under
 * `refs/tau/chats/*`. Declared here, in the shared core every chat consumer depends on, because the page's foundation
 * (`@taucad/ui-core`, which carries no agent protocol) and `@taucad/types` (which `@taucad/agent-host` reaches through
 * `@taucad/utils`) name chats too and cannot depend on the agent host. `@taucad/agent-host/wire` re-exports it.
 *
 * A chat id is opaque: a terminal client names its own chat (`tau agent run chat-1`), so the format bounds the id
 * rather than requiring a prefix. The page mints `chat_` and 21 letters or digits with `generateChatId`.
 */
import { generatePrefixedId, idPrefix, idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/**
 * One chat: its transcript, its log and the runs it holds. A page mints one with `generateChatId`; a terminal client
 * names its own (`tau agent run chat-1`).
 *
 * @public
 */
export type ChatId = Id<'ChatId'>;

/**
 * A chat id: 1 to 128 letters, digits and `. _ : -`, and never a whole `.` or `..`. A chat's log lives in a directory of
 * that name, so an id a launcher could not store is refused before anything counts it (W6.r1 round 5).
 *
 * @public
 */
export const chatIdSchema: IdSchema<ChatId> = idSchema(opaqueIdFormat({ noun: 'chat id', maxLength: 128 }));

/**
 * Mint a chat id.
 *
 * @returns A fresh `chat_` id.
 * @public
 */
export const generateChatId = (): ChatId => chatIdSchema.parse(generatePrefixedId(idPrefix.chat));
