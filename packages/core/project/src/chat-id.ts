/*
 * The chat id kind (TypeScript policy § 14; branded ids ID2). A chat is one of a project's conversations with the
 * agent: its transcript, its log under `.tau/chats/<chat id>/` and the runs it holds, synced with the project under
 * `refs/tau/chats/*`. Declared here, in the shared core every chat consumer depends on, because the page's foundation
 * (`@taucad/ui-core`, which carries no agent protocol) and `@taucad/types` (which `@taucad/agent-host` reaches through
 * `@taucad/utils`) name chats too and cannot depend on the agent host. `@taucad/agent-host/wire` re-exports it.
 *
 * A chat id is opaque: a terminal client names its own chat (`tau agent run chat-1`), so the format bounds the id
 * rather than requiring a prefix. The page mints `chat_` and 21 letters or digits with `generateChatId`.
 *
 * A chat's startup request id is declared beside it: the page mints it and only the chat's record stores it, so it has
 * the strict `csr_` format. A startup request minted under the `req_` prefix it once shared with HTTP requests is not
 * read as one (operator ruling OQ-B5, R6).
 */
import { generatePrefixedId, idPrefix, idSchema, opaqueIdFormat, prefixedIdFormat } from '@taucad/ids';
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

/**
 * A chat's startup request (`Chat.startupRequest.id`): the one-shot intent to run a new chat's first message once the
 * chat opens, consumed when the host accepts that run.
 *
 * @public
 */
export type ChatStartupRequestId = Id<'ChatStartupRequestId'>;

/**
 * A chat startup request id: `csr_` and 21 letters or digits.
 *
 * @public
 */
export const chatStartupRequestIdSchema: IdSchema<ChatStartupRequestId> = idSchema(
  prefixedIdFormat({ prefix: idPrefix.chatStartupRequest, noun: 'chat startup request id' }),
);

/**
 * Mint a chat startup request id.
 *
 * @returns A fresh `csr_` id.
 * @public
 */
export const generateChatStartupRequestId = (): ChatStartupRequestId =>
  chatStartupRequestIdSchema.parse(generatePrefixedId(idPrefix.chatStartupRequest));
