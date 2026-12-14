import { describe, expect, it } from 'vitest';

import {
  commandIdFrom,
  commandIdSchema,
  generateCommandId,
  generateRunId,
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
