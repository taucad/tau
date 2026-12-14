/**
 * Well-formed agent host chat, run and command ids for tests (testing policy: fixtures parse `examplePrefixedId`). A fixture
 * names an id by a readable seed, such as `testRunId('run-1')`: one seed always gives one id.
 */

import { idPrefix } from '@taucad/ids';
import { examplePrefixedId } from '@taucad/ids/testing';
import { chatIdSchema, commandIdSchema, runIdSchema } from '@taucad/agent-host/wire';
import type { ChatId, CommandId, RunId } from '@taucad/agent-host/wire';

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
