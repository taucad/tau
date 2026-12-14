/**
 * Well-formed agent host chat, run and command ids, and chat startup request ids, for tests (testing policy: fixtures parse `examplePrefixedId`). A fixture
 * names an id by a readable seed, such as `testRunId('run-1')`: one seed always gives one id.
 */

import { idPrefix } from '@taucad/ids';
import { examplePrefixedId } from '@taucad/ids/testing';
import {
  chatIdSchema,
  commandIdSchema,
  messageIdSchema,
  runIdSchema,
  toolCallIdSchema,
  turnIdSchema,
} from '@taucad/agent-host/wire';
import type { ChatId, CommandId, MessageId, RunId, ToolCallId, TurnId } from '@taucad/agent-host/wire';
import { chatStartupRequestIdSchema } from '@taucad/project-core/chat-id';
import type { ChatStartupRequestId } from '@taucad/project-core/chat-id';

/** A short, stable tag for a seed too long to keep whole. */
const tagOf = (seed: string): string => {
  let hash = 0;
  for (const character of seed) {
    hash = (hash * 31 + (character.codePointAt(0) ?? 0)) % 2_147_483_647;
  }
  return hash.toString(36);
};

/** The seed as `examplePrefixedId` takes it: up to 20 letters and digits, then `z`, so it never ends in 0. */
const seedOf = (seed: string): string => {
  const letters = seed.replaceAll(/[^\dA-Za-z]/gu, '');
  const kept = letters.length > 20 ? `${letters.slice(0, 13)}${tagOf(letters)}`.slice(0, 20) : letters;
  return kept === '' || kept.endsWith('0') ? `${kept}z` : kept;
};

/**
 * A chat startup request id named by `seed`.
 *
 * @param seed - A readable name, such as `'seed'`.
 * @returns The startup request id.
 */
export const testStartupRequestId = (seed: string): ChatStartupRequestId =>
  chatStartupRequestIdSchema.parse(examplePrefixedId(idPrefix.chatStartupRequest, seedOf(seed)));

/**
 * A run id named by `seed`.
 *
 * @param seed - A readable name, such as `'run-1'`.
 * @returns The run id.
 */
export const testRunId = (seed: string): RunId => runIdSchema.parse(examplePrefixedId(idPrefix.run, seedOf(seed)));

/**
 * A command id named by `seed`.
 *
 * @param seed - A readable name, such as `'cmd-1'`.
 * @returns The command id.
 */
export const testCommandId = (seed: string): CommandId =>
  commandIdSchema.parse(examplePrefixedId(idPrefix.command, seedOf(seed)));

/**
 * The run a start command keys: the inverse of `startCommandIdOf`, for fixtures that name a start by its command.
 *
 * @param commandId - A start's command id.
 * @returns The run it starts.
 */
export const runOfStart = (commandId: CommandId): RunId =>
  runIdSchema.parse(`${idPrefix.run}_${commandId.slice(idPrefix.command.length + 1)}`);

/**
 * A chat id. A chat id is opaque, so a readable name such as `'chat-1'` is itself well formed; this parses it.
 *
 * @param name - The chat's id, such as `'chat-1'`.
 * @returns The chat id.
 */
export const testChatId = (name: string): ChatId => chatIdSchema.parse(name);

/**
 * A message id. A message id is opaque, so a readable name such as `'user-1'` is itself well formed; this parses it.
 *
 * @param name - The message's id, such as `'user-1'`.
 * @returns The message id.
 */
export const testMessageId = (name: string): MessageId => messageIdSchema.parse(name);

/**
 * A turn id: the id of the user message that opened the turn, parsed as the turn id kind.
 *
 * @param name - The turn's id, such as `'user-1'`.
 * @returns The turn id.
 */
export const testTurnId = (name: string): TurnId => turnIdSchema.parse(name);

/**
 * A tool-call id. A tool-call id is opaque, so a readable name such as `'call-1'` is itself well formed; this parses it.
 *
 * @param name - The call's id, such as `'call-1'`.
 * @returns The tool-call id.
 */
export const testToolCallId = (name: string): ToolCallId => toolCallIdSchema.parse(name);
