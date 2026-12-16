/**
 * The id kinds the agent host's wire names (TypeScript policy § 14; branded-ids blueprint ID2). A client mints a run
 * and a command id with the mints below; a host parses the ones it receives with the schemas. Each kind has its own
 * prefix and accepts only that prefix: a run or command id minted under the `req_` prefix they once shared is refused
 * (operator ruling OQ-B5, R6). A placement request id is minted and kept by the agent host alone, so it has the strict
 * format of its own prefix too. A model attempt id joins a run id to its attempt and position, so it has a bounded opaque
 * format rather than a prefix. The chat id kind is declared in `@taucad/project-core/chat-id`, and the message, turn,
 * tool-call and run id kinds in `@taucad/project-core/chat-history-id`.
 */

import { generatePrefixedId, idPrefix, idSchema, opaqueIdFormat, prefixedIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';
import { parseLeasedRunName, turnIdSchema } from '@taucad/project-core/chat-history-id';
import type { LeasedRunName, RunId, TurnId } from '@taucad/project-core/chat-history-id';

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
 * One request an agent host sends a project's placement session (`TurnPlacementPort`): the id every answer echoes. The
 * host mints a fresh one for every request; nothing stores it, and a placement session never reads its parts.
 *
 * @public
 */
export type PlacementRequestId = Id<'PlacementRequestId'>;

/**
 * A placement request id: `plr_` and 21 letters or digits.
 *
 * @public
 */
export const placementRequestIdSchema: IdSchema<PlacementRequestId> = idSchema(
  prefixedIdFormat({ prefix: idPrefix.placementRequest, noun: 'placement request id' }),
);

/**
 * Mint a placement request id.
 *
 * @returns A fresh `plr_` id.
 * @public
 */
export const generatePlacementRequestId = (): PlacementRequestId =>
  placementRequestIdSchema.parse(generatePrefixedId(idPrefix.placementRequest));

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
