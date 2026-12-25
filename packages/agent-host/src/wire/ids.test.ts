import { generatePlacementRequestId, placementRequestIdSchema } from '@taucad/project-core/placement-request-id';
import { describe, expect, it } from 'vitest';

import {
  commandIdFrom,
  commandIdSchema,
  generateCommandId,
  modelAttemptIdSchema,
  startCommandIdOf,
} from '#wire/ids.js';
import { chatIdSchema, generateChatId } from '@taucad/project-core/chat-id';
import {
  chatIdSchema as wireChatIdSchema,
  generateChatId as wireGenerateChatId,
  generateRunId as wireGenerateRunId,
  runIdSchema as wireRunIdSchema,
} from '#wire/index.js';
import { commandFrameSchema } from '#wire/commands.schema.js';
import { testRunId } from '#test/wire-ids.fixture.js';
import { generateRunId, runIdSchema } from '@taucad/project-core/chat-history-id';

/* Branded ids R6: a placement request id is minted fresh by the agent host for every request and stored nowhere, so it
 * has the strict format of its own prefix; the `reconcile:…` and `publish:…` ids older builds composed are refused. */
describe('placement request ids', () => {
  it('should mint a placement request id that parses as its kind only', () => {
    const requestId = generatePlacementRequestId();

    expect(requestId).toMatch(/^plr_[\dA-Za-z]{21}$/u);
    expect(placementRequestIdSchema.safeParse(requestId).success).toBe(true);
    expect(runIdSchema.safeParse(requestId).success).toBe(false);
    expect(commandIdSchema.safeParse(requestId).success).toBe(false);
  });

  it.each([
    ['a composed reconcile request', 'reconcile:chat-1:epoch-1'],
    ['a composed attempt request', 'admit:run_0123456789ABCDEFGHijk:1'],
    ['a request id minted with the request prefix', 'req_0123456789ABCDEFGHijk'],
  ])('should refuse %s', (_case, value) => {
    expect(placementRequestIdSchema.safeParse(value).success).toBe(false);
  });
});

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

/* The chat id kind is declared in `@taucad/project-core/chat-id` (whose tests hold its format); the wire re-exports that
 * one kind, so a host and a page that import it from either place name the same chats. */
describe('chat ids', () => {
  it("should re-export the project core's chat id kind from the wire", () => {
    expect(wireChatIdSchema).toBe(chatIdSchema);
    expect(wireGenerateChatId).toBe(generateChatId);
    expect(wireChatIdSchema.parse('chat-1')).toBe('chat-1');
  });
});

/* The run id kind is declared in `@taucad/project-core/chat-history-id`, so the revisions engine can name a run; the wire
 * re-exports that one kind, and its format and mint are unchanged. */
describe('run id home', () => {
  it("should re-export the project core's run id kind from the wire", () => {
    expect(wireRunIdSchema).toBe(runIdSchema);
    expect(wireGenerateRunId).toBe(generateRunId);
  });
});
