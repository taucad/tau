/*
 * The id kinds a chat's history holds (TypeScript policy § 14; branded ids ID2): its messages, its turns and its tool
 * calls. Declared here, beside the chat id kind, because the page's chat libraries and the revisions engine name them
 * and cannot depend on the agent host. `@taucad/agent-host/wire` re-exports them.
 *
 * All three are opaque, with the printable alphabet and at most 512 characters. A message id is chosen by the client
 * that sends it (the page mints `msg_` and 21 letters or digits, a terminal client a UUID) or minted by the agent host
 * (32 hex digits, or a safeguard reminder's id, which embeds a tool name and a file path). A turn id is its user
 * message's id, or its run's id when the turn has no user message. A tool-call id is minted by the model provider, in
 * whatever shape it chooses. History already holds every one of those shapes, and a history row is never refused for
 * an id: the format refuses only empty, over-long and control-character values.
 */
import { generatePrefixedId, idPrefix, idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/** The most characters a history id may have: the bound the agent host's wire already gives a tool-call id. */
const historyIdMaxLength = 512;

/**
 * One message in a chat's history: a user prompt, an assistant reply, a tool call's input or output, or a reminder the
 * agent host adds.
 *
 * @public
 */
export type MessageId = Id<'MessageId'>;

/**
 * A message id: 1 to 512 characters, none a control character or a line break.
 *
 * @public
 */
export const messageIdSchema: IdSchema<MessageId> = idSchema(
  opaqueIdFormat({ noun: 'message id', maxLength: historyIdMaxLength, alphabet: 'printable' }),
);

/**
 * Mint a message id.
 *
 * @returns A fresh `msg_` id.
 * @public
 */
export const generateMessageId = (): MessageId => messageIdSchema.parse(generatePrefixedId(idPrefix.message));

/**
 * One turn of a chat: the id of the user message that opened it, or of its run when it has none. A kind of its own,
 * so a turn id is never passed where a message id is meant, though the two share values.
 *
 * @public
 */
export type TurnId = Id<'TurnId'>;

/**
 * A turn id: 1 to 512 characters, none a control character or a line break.
 *
 * @public
 */
export const turnIdSchema: IdSchema<TurnId> = idSchema(
  opaqueIdFormat({ noun: 'turn id', maxLength: historyIdMaxLength, alphabet: 'printable' }),
);

/**
 * One tool call: the id the model provider gave it (`toolu_…`, `call_…` or any other shape), or the one the agent host
 * minted when the provider gave none.
 *
 * @public
 */
export type ToolCallId = Id<'ToolCallId'>;

/**
 * A tool-call id: 1 to 512 characters, none a control character or a line break.
 *
 * @public
 */
export const toolCallIdSchema: IdSchema<ToolCallId> = idSchema(
  opaqueIdFormat({ noun: 'tool-call id', maxLength: historyIdMaxLength, alphabet: 'printable' }),
);

/**
 * The turn a user message opens: a turn is named by its user message's id.
 *
 * @param messageId - The turn's user message.
 * @returns That turn's id.
 * @public
 */
export const turnIdOf = (messageId: MessageId): TurnId => turnIdSchema.parse(messageId);
