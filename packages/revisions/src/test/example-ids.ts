/*
 * Well-formed ids for this package's tests (testing policy: a fixture parses its kind, never casts). A tree id is a
 * git object id, so a test names one by a readable seed and gets forty hex digits that stay the same every run.
 */
import { idPrefix } from '@taucad/ids';
import { examplePrefixedId } from '@taucad/ids/testing';
import { legacyRunIdSchema, runIdSchema, turnIdSchema } from '@taucad/project-core/chat-history-id';
import type { LegacyRunId, RunId, TurnId } from '@taucad/project-core/chat-history-id';
import { chatIdSchema } from '@taucad/project-core/chat-id';
import type { ChatId } from '@taucad/project-core/chat-id';
import { checkoutIdSchema, treeIdSchema } from '@taucad/project-core/checkout-id';
import type { CheckoutId, TreeId } from '@taucad/project-core/checkout-id';
import { projectIdSchema } from '@taucad/project-core/project-id';
import type { ProjectId } from '@taucad/project-core/project-id';

/**
 * A tree id named by `seed`: the seed's bytes in hex, padded to a SHA-1 object id. Two seeds give two ids, up to 20
 * characters of seed.
 *
 * @param seed - A readable name for the tree (`'tree-main-1'`).
 * @returns The tree id.
 */
export const exampleTreeId = (seed: string): TreeId =>
  treeIdSchema.parse(
    [...new TextEncoder().encode(seed)]
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('')
      .padEnd(40, '0')
      .slice(0, 40),
  );

/**
 * A checkout id: `live`, or any other word a test names a linked checkout by (the format is opaque, at most 64
 * letters, digits and `. _ : -`).
 *
 * @param value - The checkout's name in the test (`'checkout-1'`).
 * @returns The checkout id.
 */
export const exampleCheckoutId = (value: string): CheckoutId => checkoutIdSchema.parse(value);

/**
 * A chat id: any word a test names a chat by (the format is opaque, at most 128 letters, digits and `. _ : -`).
 *
 * @param value - The chat's name in the test (`'chat-1'`).
 * @returns The chat id.
 */
export const exampleChatId = (value: string): ChatId => chatIdSchema.parse(value);

/**
 * A turn id: any text a test names a turn by (the format is opaque, 1 to 8192 characters).
 *
 * @param value - The turn's name in the test (`'turn-1'`).
 * @returns The turn id.
 */
export const exampleTurnId = (value: string): TurnId => turnIdSchema.parse(value);

/**
 * A run id named by `seed`: the seed's letters and digits as the body of a `run_` id, padded, so `'run-1'` gives
 * `run_run100000000000000000`. One seed always gives one id, and a run id given as the seed is answered as it is, so a
 * helper that takes a seed also takes the id it made.
 *
 * @param seed - A readable name, such as `'run-1'`: at most 20 letters and digits once punctuation is dropped.
 * @returns The run id.
 */
export const exampleRunId = (seed: string): RunId => {
  const run = runIdSchema.safeParse(seed);
  if (run.success) {
    return run.data;
  }
  const letters = seed.replaceAll(/[^\dA-Za-z]/gu, '');
  return runIdSchema.parse(examplePrefixedId(idPrefix.run, letters.endsWith('0') ? `${letters}z` : letters));
};

/**
 * A legacy run id, as an earlier build wrote one (`req_` and 21 letters or digits, or any 1 to 94 printable ASCII).
 *
 * @param value - The run's stored name (`'req_dEqkkdxpPXcHoK4NPXuTK'`).
 * @returns The legacy run id.
 */
export const exampleLegacyRunId = (value: string): LegacyRunId => legacyRunIdSchema.parse(value);

/**
 * A project id for a test: `proj_` and the seed's letters and digits, padded to the kind's length, so `'project-1'`
 * reads as `proj_project1000000000000`. A seed that already is a project id is kept.
 *
 * @param seed - Up to 21 letters or digits; other characters are dropped.
 * @returns The project id.
 */
export const exampleProjectId = (seed: string): ProjectId => {
  const project = projectIdSchema.safeParse(seed);
  if (project.success) {
    return project.data;
  }
  const letters = seed.replaceAll(/[^\dA-Za-z]/gu, '');
  return projectIdSchema.parse(examplePrefixedId(idPrefix.project, letters.endsWith('0') ? `${letters}z` : letters));
};
