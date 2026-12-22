/**
 * The id kinds the agent host's wire names (TypeScript policy § 14; branded-ids blueprint ID2). A client mints a run
 * and a command id with the mints below; a host parses the ones it receives with the schemas. Each kind has its own
 * prefix and accepts only that prefix: a run or command id minted under the `req_` prefix they once shared is refused
 * (operator ruling OQ-B5, R6). A model attempt id joins a run id to its attempt and position, so it has a bounded opaque
 * format rather than a prefix. A log row's ids are read as stored ones (`#wire/stored-ids.js`), so no row an earlier build wrote is
 * refused for the shape of an id. The chat id kind is declared in `@taucad/project-core/chat-id`, the message, turn,
 * tool-call and run id kinds in `@taucad/project-core/chat-history-id`, and the placement request id kind, which the
 * revisions engine names too, in `@taucad/project-core/placement-request-id`.
 */

import {
  generatePrefixedId,
  idPrefix,
  idSchema,
  opaqueIdFormat,
  prefixedIdAlphabet,
  prefixedIdBodyLength,
  prefixedIdFormat,
} from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';
import { parseLeasedRunName, turnIdSchema } from '@taucad/project-core/chat-history-id';
import type { LeasedRunName, RunId, TurnId } from '@taucad/project-core/chat-history-id';
import { hostDeviceIdSchema } from '@taucad/project-core/host-device-id';
import type { HostDeviceId } from '@taucad/project-core/host-device-id';
import { recordDeviceIdSchema } from '@taucad/project-core/record-device-id';
import type { RecordDeviceId } from '@taucad/project-core/record-device-id';
import { z } from 'zod';

/**
 * No bound in practice: each id under it was any non-empty text before it had a kind, and one refused now would lose
 * the row, the approval or the frame that carries it.
 */
const unbounded = Number.MAX_SAFE_INTEGER;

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
  const body = Array.from(
    digest.subarray(0, prefixedIdBodyLength),
    (byte) => prefixedIdAlphabet[byte % prefixedIdAlphabet.length],
  ).join('');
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

/**
 * The turn a run names when its history holds no user message: the run's id, read as a turn id. Here so the host's
 * portable machines, which import values only from this package's modules, can name it.
 *
 * @param run - The run's id, as text: the machines' ledger keeps run ids as the log records them.
 * @returns Its turn id.
 * @internal
 */
export const runTurnIdOf = (run: string): TurnId => turnIdSchema.parse(run);

/**
 * A run the log names, read as the run an attempt key names: a run id, or the legacy run id an earlier build admitted it
 * under, whose lease still settles. Here so the host's portable machines, which import values only from this package's
 * modules, can name it.
 *
 * @param run - The run's id, as the log records it.
 * @returns The run name, or `undefined` for text no build wrote as a run.
 * @internal
 */
export const runNameOf = (run: string): LeasedRunName | undefined => parseLeasedRunName(run);

/**
 * One question a run asked a person: a tool's approval, an external agent's permission request or its question. The
 * host mints it, or takes the asking agent's own id for its request; the chat's log records the question and its answer
 * under it, and the client that answers sends it back.
 *
 * @public
 */
export type InterruptId = Id<'InterruptId'>;

/**
 * An interrupt id: any text that is not empty, as the log and the wire have always read it.
 *
 * @public
 */
export const interruptIdSchema: IdSchema<InterruptId> = idSchema(
  opaqueIdFormat({ noun: 'interrupt id', maxLength: unbounded, alphabet: 'any' }),
);

/**
 * One agent host worker among the page's tabs, as the leadership frames of a chat name their sender. Each worker makes
 * its own; the tabs compare it to tell whose frame they heard. It names the worker, not the tab: one tab may run two.
 *
 * @public
 */
export type AgentWorkerId = Id<'AgentWorkerId'>;

/**
 * An agent worker id: any text that is not empty, so a frame from another build's worker still reads.
 *
 * @public
 */
export const agentWorkerIdSchema: IdSchema<AgentWorkerId> = idSchema(
  opaqueIdFormat({ noun: 'agent worker id', maxLength: unbounded, alphabet: 'any' }),
);

/**
 * The device that wrote one segment of a chat's log, which the segment's file is named by: a working copy's record
 * device, or, in a segment written before record devices existed, the device its host said it ran on (`HostDeviceId`).
 *
 * @public
 */
export type SegmentDeviceId = RecordDeviceId | HostDeviceId;

/**
 * Parses a {@link SegmentDeviceId}. Every file name a platform allows is one, so no segment is left out for its name.
 *
 * @public
 */
export const segmentDeviceIdSchema: z.ZodType<SegmentDeviceId, string> = z.union([
  recordDeviceIdSchema,
  hostDeviceIdSchema,
]);

/**
 * What one page's chats coordinate under: the lock and channel of each chat, its append lock and its turn placements
 * are named by it, so two scopes never wait for each other. It names one project directory as the composition knows it.
 * The Tau page gives the directory's working-copy key, not the project's id, since two copies of one project on a device
 * lead apart; a composition that keeps one copy of each project can give the project's id.
 *
 * @public
 */
export type ChatScopeId = Id<'ChatScopeId'>;

/**
 * A chat scope id: any text that is not empty. Every page of one origin must give a directory the same one.
 *
 * @public
 */
export const chatScopeIdSchema: IdSchema<ChatScopeId> = idSchema(
  opaqueIdFormat({ noun: 'chat scope id', maxLength: unbounded, alphabet: 'any' }),
);
