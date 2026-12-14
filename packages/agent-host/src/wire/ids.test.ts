import { describe, expect, it } from 'vitest';

import {
  chatIdSchema,
  commandIdFrom,
  commandIdSchema,
  generateChatId,
  generateCommandId,
  generateRunId,
  modelAttemptIdSchema,
  runIdSchema,
  startCommandIdOf,
} from '#wire/ids.js';
import { commandFrameSchema } from '#wire/commands.schema.js';
import { testRunId } from '#test/wire-ids.fixture.js';

/* Branded ids R6 (operator ruling OQ-B5): run and command ids each have their own prefix and accept only it. A run or
 * command minted under the `req_` prefix they once shared with requests is refused, with no fallback. */
describe('run and command ids', () => {
  it('should mint a run id and a command id that parse as their kind only', () => {
    const runId = generateRunId();
    const commandId = generateCommandId();

    expect(runId).toMatch(/^run_[\dA-Za-z]{21}$/u);
    expect(commandId).toMatch(/^cmd_[\dA-Za-z]{21}$/u);
    expect(runIdSchema.safeParse(commandId).success).toBe(false);
    expect(commandIdSchema.safeParse(runId).success).toBe(false);
  });

  it.each([
    ['a run id minted with the request prefix', 'req_0123456789ABCDEFGHijk'],
    ['a client-chosen uuid', '9b2c7a2e-5c1d-4f5e-8a5b-0c3d2e1f4a6b'],
    ['a short body', 'run_0123'],
  ])('should refuse %s as a run id', (_case, value) => {
    expect(runIdSchema.safeParse(value)).toMatchObject({
      success: false,
      error: {
        issues: [{ code: 'invalid_format', message: 'Expected a run id: run_ followed by 21 letters or digits.' }],
      },
    });
  });

  it('should refuse a command frame whose key was minted with the request prefix', () => {
    expect(commandFrameSchema.safeParse({ commandId: 'req_0123456789ABCDEFGHijk', payload: {} }).success).toBe(false);
    expect(commandFrameSchema.safeParse({ commandId: generateCommandId(), payload: {} }).success).toBe(true);
  });

  it("should key a keyless start by its run id's body under the command prefix", () => {
    const runId = testRunId('run-1');

    expect(startCommandIdOf(runId)).toBe(`cmd_${runId.slice('run_'.length)}`);
    expect(commandIdSchema.safeParse(startCommandIdOf(runId)).success).toBe(true);
  });

  it('should derive one command id per seed, and another for another seed', async () => {
    const first = await commandIdFrom('approval:run_a/1/call-1');

    expect(commandIdSchema.safeParse(first).success).toBe(true);
    await expect(commandIdFrom('approval:run_a/1/call-1')).resolves.toBe(first);
    await expect(commandIdFrom('approval:run_a/2/call-1')).resolves.not.toBe(first);
  });
});

/* A model attempt id joins a run id to its attempt and position (`run_…:1:0`), or is a portable hex id for a call no
 * run names, so it is opaque: bounded at the gateway's 128 and a kind of its own. */
describe('model attempt ids', () => {
  it.each([
    `${testRunId('run-1')}:1:0`,
    '3f2a9c0e8b7d4a1f9e6c5b4a3d2e1f0a',
    `${'9b2c7a2e-5c1d-4f5e-8a5b-0c3d2e1f4a6b'}:2:17`,
  ])('should accept %s, an attempt id the agent host mints', (attemptId) => {
    expect(modelAttemptIdSchema.parse(attemptId)).toBe(attemptId);
  });

  it.each([
    ['a space', 'attempt 1', ['invalid_format']],
    ['a path', 'a/b', ['invalid_format']],
    ['an empty id', '', ['too_small', 'invalid_format']],
    ['129 characters', 'a'.repeat(129), ['too_big']],
  ])('should refuse an attempt id with %s', (_case, attemptId, codes) => {
    const result = modelAttemptIdSchema.safeParse(attemptId);

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.code)).toEqual(codes);
  });
});

/* A chat id is chosen by its client (`tau agent run chat-1`) as often as a page mints one, so it is opaque: bounded,
 * one storage path segment, and a kind of its own. */
describe('chat ids', () => {
  it('should mint a chat id under the chat prefix that parses as a chat id', () => {
    const chatId = generateChatId();

    expect(chatId).toMatch(/^chat_[\dA-Za-z]{21}$/u);
    expect(chatIdSchema.safeParse(chatId).success).toBe(true);
  });

  it.each(['chat-1', 'tau-live-openai-m3x', '00000000-0000-4000-8000-000000000000', 'c'.repeat(128)])(
    'should accept a chat id a client chose: %s',
    (chatId) => {
      expect(chatIdSchema.parse(chatId)).toBe(chatId);
    },
  );

  it.each([
    ['a space', 'my chat', ['invalid_format']],
    ['a path', '../escape', ['invalid_format']],
    ['an empty id', '', ['too_small', 'invalid_format']],
    ['129 characters', 'c'.repeat(129), ['too_big']],
  ])('should refuse a chat id with %s', (_case, chatId, codes) => {
    const result = chatIdSchema.safeParse(chatId);

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.code)).toEqual(codes);
  });
});
