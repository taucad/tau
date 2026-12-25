/**
 * Well-formed chat, run, command, placement request, model attempt, message, turn and tool-call ids for tests (testing policy: fixtures parse `examplePrefixedId`). A
 * fixture names an id by a readable seed, such as `testRunId('run-1')`: one seed always gives one id, and two seeds
 * that differ only in punctuation give the same one.
 */

import { placementRequestIdSchema } from '@taucad/project-core/placement-request-id';
import { idPrefix } from '@taucad/ids';
import { examplePrefixedId } from '@taucad/ids/testing';
import { commandIdSchema, modelAttemptIdSchema } from '#wire/ids.js';
import { chatIdSchema } from '@taucad/project-core/chat-id';
import type { PlacementRequestId } from '@taucad/project-core/placement-request-id';
import type { CommandId, ModelAttemptId } from '#wire/ids.js';
import type { ChatId } from '@taucad/project-core/chat-id';
import { messageIdSchema, runIdSchema, toolCallIdSchema, turnIdSchema } from '@taucad/project-core/chat-history-id';
import type { MessageId, RunId, ToolCallId, TurnId } from '@taucad/project-core/chat-history-id';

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
 * A placement request id named by `seed`.
 *
 * @param seed - A readable name, such as `'admit-1'`.
 * @returns The placement request id.
 */
export const testPlacementRequestId = (seed: string): PlacementRequestId =>
  placementRequestIdSchema.parse(examplePrefixedId(idPrefix.placementRequest, seedOf(seed)));

/**
 * A model attempt id. A model attempt id is opaque, so a readable name such as `'attempt-1'` is itself well formed;
 * this parses it.
 *
 * @param name - The attempt's id, such as `'attempt-1'` or `'run_…:1:0'`.
 * @returns The model attempt id.
 */
export const testModelAttemptId = (name: string): ModelAttemptId => modelAttemptIdSchema.parse(name);

/**
 * A chat id. A chat id is opaque, so a readable name such as `'chat-1'` is itself well formed; this parses it.
 *
 * @param name - The chat's id, such as `'chat-1'`.
 * @returns The chat id.
 */
export const testChatId = (name: string): ChatId => chatIdSchema.parse(name);

/**
 * A message id. A message id is opaque, so a readable name such as `'u1'` is itself well formed; this parses it.
 *
 * @param name - The message's id, such as `'u1'`.
 * @returns The message id.
 */
export const testMessageId = (name: string): MessageId => messageIdSchema.parse(name);

/**
 * A turn id. A turn id is opaque, so a readable name such as `'turn-1'` is itself well formed; this parses it.
 *
 * @param name - The turn's id, such as `'turn-1'`.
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
