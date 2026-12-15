/*
 * The id kinds a chat's history holds (TypeScript policy § 14; branded ids ID2): its messages, its turns, its tool
 * calls and its runs. Declared here, beside the chat id kind, because the page's chat libraries and the revisions engine
 * name them and cannot depend on the agent host. `@taucad/agent-host/wire` re-exports them.
 *
 * All three are opaque: any characters, 1 to 8192 of them. A message id is chosen by the client that sends it (the
 * page mints `msg_` and 21 letters or digits, a terminal client a UUID) or minted by the agent host (32 hex digits, or
 * a reminder's id, which older builds built from a tool name and a whole file path). A turn id is its user message's
 * id, or its run's id when the turn has no user message. A tool-call id is minted by the model provider, in whatever
 * shape it chooses. Older builds wrote them as any non-empty string with no bound, so every stored id of 1 to 8192
 * characters parses. The bound holds a safeguard reminder's id naming a path as long as a path can be, or an answer's
 * id naming hundreds of approval interrupts; a stored id over it is not expected in practice, and such a row is kept
 * opaque and the chat reports RUN_UNREADABLE. Ids Tau mints stay short by construction.
 *
 * A run id is strict, `run_` and 21 letters or digits: the agent host's client mints it and only Tau stores it (R6,
 * operator ruling OQ-B5). A run an earlier build admitted under the `req_` prefix it once shared is no run id; a store
 * that must keep reading such a record reads it as its own legacy name (`@taucad/revisions`' `LeasedRunName`).
 */
import { generatePrefixedId, idPrefix, idSchema, opaqueIdFormat, prefixedIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';
import { z } from 'zod';

/** The most characters a history id may have: room for every id stored history is expected to hold. */
const historyIdMaxLength = 8192;

/**
 * One message in a chat's history: a user prompt, an assistant reply, a tool call's input or output, or a reminder the
 * agent host adds.
 *
 * @public
 */
export type MessageId = Id<'MessageId'>;

/**
 * A message id: any characters, 1 to 8192 of them.
 *
 * @public
 */
export const messageIdSchema: IdSchema<MessageId> = idSchema(
  opaqueIdFormat({
    noun: 'message id',
    maxLength: historyIdMaxLength,
    alphabet: 'any',
  }),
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
 * A turn id: any characters, 1 to 8192 of them.
 *
 * @public
 */
export const turnIdSchema: IdSchema<TurnId> = idSchema(
  opaqueIdFormat({
    noun: 'turn id',
    maxLength: historyIdMaxLength,
    alphabet: 'any',
  }),
);

/**
 * One tool call: the id the model provider gave it (`toolu_…`, `call_…` or any other shape), or the one the agent host
 * minted when the provider gave none.
 *
 * @public
 */
export type ToolCallId = Id<'ToolCallId'>;

/**
 * A tool-call id: any characters, 1 to 8192 of them.
 *
 * @public
 */
export const toolCallIdSchema: IdSchema<ToolCallId> = idSchema(
  opaqueIdFormat({
    noun: 'tool-call id',
    maxLength: historyIdMaxLength,
    alphabet: 'any',
  }),
);

/**
 * The turn a user message opens: a turn is named by its user message's id.
 *
 * @param messageId - The turn's user message.
 * @returns That turn's id.
 * @public
 */
export const turnIdOf = (messageId: MessageId): TurnId => turnIdSchema.parse(messageId);

/**
 * One run: the agent's work on one turn, minted by the client that starts it and named by every command about it, the
 * lease that holds its checkout and the revisions it records.
 *
 * @public
 */
export type RunId = Id<'RunId'>;

/**
 * A run id: `run_` and 21 letters or digits.
 *
 * @public
 */
export const runIdSchema: IdSchema<RunId> = idSchema(prefixedIdFormat({ prefix: idPrefix.run, noun: 'run id' }));

/**
 * Mint a run id.
 *
 * @returns A fresh `run_` id.
 * @public
 */
export const generateRunId = (): RunId => runIdSchema.parse(generatePrefixedId(idPrefix.run));

/**
 * A run name an earlier build wrote that is not a run id: 1 to 94 printable ASCII characters, such as a `req_` run. No
 * current run is named by one; it is carried as text so its records are kept and its lease still settles.
 *
 * @public
 */
export type LegacyRunId = Id<'LegacyRunId'>;

/**
 * The name a run's stored records carry, and the run an attempt key names: a run id, or a {@link LegacyRunId}.
 *
 * @public
 */
export type LeasedRunName = RunId | LegacyRunId;

/**
 * The most characters a legacy run id has: the agent-host wire's bound before R6, so a model attempt key
 * (`${runId}:${attempt}:${position}`) fits the gateway's 128.
 */
const legacyRunIdMaxLength = 94;

/**
 * A legacy run id: what the agent-host wire accepted as a run id before R6 (`/^[!-~]{1,94}$/`).
 *
 * @public
 */
export const legacyRunIdSchema: IdSchema<LegacyRunId> = idSchema(
  opaqueIdFormat({
    noun: 'legacy run id',
    maxLength: legacyRunIdMaxLength,
    alphabet: 'any',
  }).regex(/^[!-~]+$/u, 'A legacy run id is printable ASCII.'),
);

/**
 * A run name, as a schema: a run id, or a legacy run id. For readers that parse a whole record at once.
 *
 * @public
 */
export const leasedRunIdSchema: z.ZodType<LeasedRunName, string> = z.union([runIdSchema, legacyRunIdSchema]);

/**
 * Read a stored run name: as a run id when it is one, otherwise as the legacy run id an earlier build wrote.
 *
 * @param value - The stored value.
 * @returns The run name, or `undefined` when the value is no run name at all (not text, empty, longer than 94
 *   characters, or holding a space, a control character or a character outside ASCII).
 * @public
 */
export const parseLeasedRunName = (value: unknown): LeasedRunName | undefined => {
  const run = runIdSchema.safeParse(value);
  if (run.success) {
    return run.data;
  }
  const legacy = legacyRunIdSchema.safeParse(value);
  return legacy.success ? legacy.data : undefined;
};
