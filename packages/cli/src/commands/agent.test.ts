import { runCommand } from 'citty';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { generateRunId } from '@taucad/agent-host/wire';

import { agentCommand } from '#commands/agent.js';
import { asChatId, asRunId } from '#commands/agent/client.js';
import { exitCodes } from '#output.js';

const dial = vi.hoisted(() => ({ openAgentChannel: vi.fn(), readPrompt: vi.fn() }));

vi.mock('#commands/agent/client.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  openAgentChannel: dial.openAgentChannel,
  readPrompt: dial.readPrompt,
}));

afterEach(() => {
  vi.clearAllMocks();
});

describe('asRunId', () => {
  it('should take a run id as the host minted it', () => {
    const runId = generateRunId();

    expect(asRunId(runId)).toBe(runId);
  });

  it.each(['req_V1StGXR8Z5jdHi6BmyTzz', '3b241101-e2bb-4255-8caf-4136c566a962', 'run-1'])(
    'should refuse %s as a usage error, before any host is asked',
    (value) => {
      expect(() => asRunId(value)).toThrow(expect.objectContaining({ code: 'RUN_ID_INVALID', exit: exitCodes.usage }));
      expect(() => asRunId(value)).toThrow('Pass the run id `tau agent run` printed.');
    },
  );
});

describe('asChatId', () => {
  it.each(['chat-1', 'chat_V1StGXR8Z5jdHi6BmyTzz', '3b241101-e2bb-4255-8caf-4136c566a962'])(
    'should take %s, a chat id a client chose or a page minted',
    (value) => {
      expect(asChatId(value)).toBe(value);
    },
  );

  it.each(['my chat', '../escape', '', 'c'.repeat(129)])(
    'should refuse %j as a usage error, before any host is asked',
    (value) => {
      expect(() => asChatId(value)).toThrow(
        expect.objectContaining({ code: 'CHAT_ID_INVALID', exit: exitCodes.usage }),
      );
    },
  );
});

describe('agentCommand', () => {
  const runId = 'run_V1StGXR8Z5jdHi6BmyTzz';

  it.each([
    ['show', ['my chat']],
    ['tail', ['my chat']],
    ['run', ['my chat', '-']],
    ['cancel', ['my chat', runId]],
    ['steer', ['my chat', runId, 'go on']],
    ['respond', ['my chat', runId, 'interrupt-1', 'approved']],
  ])('should refuse a malformed chat id to `%s` before it reads a prompt or dials a host', async (verb, rest) => {
    await expect(runCommand(agentCommand, { rawArgs: [verb, ...rest] })).rejects.toMatchObject({
      code: 'CHAT_ID_INVALID',
      exit: exitCodes.usage,
    });
    expect(dial.openAgentChannel).not.toHaveBeenCalled();
    expect(dial.readPrompt).not.toHaveBeenCalled();
  });
});
