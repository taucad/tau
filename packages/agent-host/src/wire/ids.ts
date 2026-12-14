/**
 * The id kinds the agent host's wire names (TypeScript policy § 14; branded-ids blueprint ID2). A client mints a run
 * and a command id with the mints below; a host parses the ones it receives with the schemas. Each kind has its own
 * prefix and accepts only that prefix: a run or command id minted under the `req_` prefix they once shared is refused
 * (operator ruling OQ-B5, R6). A chat id is chosen by its client (`tau agent run chat-1`) and a model attempt id joins a
 * run id to its attempt and position, so each has a bounded opaque format rather than a prefix.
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
 * that name, so the wire refuses an id a launcher could not store before anything counts it (W6.r1 round 5).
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
 * The key of one host command (`HostCommand.commandId`): minted once per gesture and re-sent with every retry, so the
 * owner applies the command at most once.
 *
 * @public
 */
export type CommandId = Id<'CommandId'>;

/**
 * A command id: `cmd_` and 21 letters or digits.
 *
 * @public
 */
export const commandIdSchema: IdSchema<CommandId> = idSchema(
  prefixedIdFormat({ prefix: idPrefix.command, noun: 'command id' }),
);

/**
 * Mint a command id.
 *
 * @returns A fresh `cmd_` id.
 * @public
 */
export const generateCommandId = (): CommandId => commandIdSchema.parse(generatePrefixedId(idPrefix.command));

/**
 * One run: the agent's work on one turn, minted by the client that starts it and named by every command about it.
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

/** The letters and digits a command id's body holds, as `generatePrefixedId` mints them. */
const bodyAlphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
/** The length of a prefixed id's body. */
const bodyLength = 21;

/**
 * The key of a run's `start` when its client sends none: the run id's body under the command prefix. A start is the
 * one command a run id identifies, so every re-send of a keyless start carries one key, and each kind keeps its prefix.
 *
 * @param runId - The run the start admits.
 * @returns Its start's command id.
 * @public
 */
export const startCommandIdOf = (runId: RunId): CommandId =>
  commandIdSchema.parse(`${idPrefix.command}_${runId.slice(idPrefix.run.length + 1)}`);

/**
 * A command id that one seed always gives: SHA-256 of the seed, read as 21 letters or digits. A host that sends the
 * same command again, such as the approval a tool call asks for, keys it by what it is about rather than a fresh mint.
 *
 * @param seed - What the command is about, unique to it.
 * @returns The command id for that seed.
 * @internal
 */
export const commandIdFrom = async (seed: string): Promise<CommandId> => {
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(seed)));
  const body = Array.from(digest.subarray(0, bodyLength), (byte) => bodyAlphabet[byte % bodyAlphabet.length]).join('');
  return commandIdSchema.parse(`${idPrefix.command}_${body}`);
};

/**
 * One model invocation attempt: the gateway's attempt key (`x-tau-attempt-id`), recorded by the
 * `model.invocation-*` rows and asked about again until the gateway settles it.
 *
 * @public
 */
export type ModelAttemptId = Id<'ModelAttemptId'>;

/**
 * A model attempt id: 1 to 128 letters, digits and `. _ : -`, such as `run_…:1:0`, the gateway's attempt key bound.
 *
 * @public
 */
export const modelAttemptIdSchema: IdSchema<ModelAttemptId> = idSchema(
  opaqueIdFormat({ noun: 'model attempt id', maxLength: 128 }),
);
