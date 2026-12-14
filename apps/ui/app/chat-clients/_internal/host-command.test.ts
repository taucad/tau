import { describe, expect, it, vi } from 'vitest';
import type { CommandAnswer, HostCommand } from '@taucad/agent-host/wire';
import { ownerWaitOf, sendHostCommand } from '#chat-clients/_internal/host-command.js';
import type { AgentHostClient } from '#services/agent-host-client.js';
import { testChatId, testMessageId, testRunId } from '#services/agent-ids.fixture.js';
import { startCommandIdOf } from '@taucad/agent-host/wire';

const start: HostCommand = {
  type: 'start',
  commandId: startCommandIdOf(testRunId('gesture-1')),
  payload: {
    chatId: testChatId('chat-1'),
    runId: testRunId('gesture-1'),
    message: { id: testMessageId('user-1'), role: 'user', content: 'Make a cube' },
    trigger: 'submit',
  },
};

const answer = (status: 'applied' | 'replayed'): CommandAnswer => ({
  commandId: start.commandId,
  generation: 1,
  status,
  effect: 'durable',
  cursor: 1,
});

describe('sendHostCommand', () => {
  it('marks the connection, the send and the answer on the page timeline with the verb and status only', async () => {
    const mark = vi.spyOn(performance, 'mark');
    const connect = vi.fn(
      async () =>
        ({ hostCommand: async () => answer('applied'), close: async () => undefined }) as unknown as AgentHostClient,
    );
    await sendHostCommand(connect, start);
    expect(mark.mock.calls.filter(([name]) => name.startsWith('tau.chat.'))).toEqual([
      ['tau.chat.host-command-connected', { detail: { type: 'start' } }],
      ['tau.chat.host-command-sent', { detail: { type: 'start' } }],
      ['tau.chat.host-command-answered', { detail: { type: 'start', status: 'applied' } }],
    ]);
    mark.mockRestore();
  });

  it('reopens after a rejected channel close and resends the identical gesture', async () => {
    const hostCommand = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error('The channel closed.'), { code: 'PEER_UNRESPONSIVE' }))
      .mockResolvedValueOnce(answer('replayed'));
    const close = vi.fn(async () => undefined);
    const connect = vi.fn(async () => ({ hostCommand, close }) as unknown as AgentHostClient);

    await expect(sendHostCommand(connect, start, { retryDelay: async () => undefined })).resolves.toEqual(
      answer('replayed'),
    );
    expect(hostCommand.mock.calls).toEqual([[start], [start]]);
    expect(close).toHaveBeenCalledTimes(2);
  });

  it.each(['PEER_GONE', 'PEER_CLOSED'] as const)('redials after %s with the same command', async (code) => {
    const hostCommand = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error(code), { code }))
      .mockResolvedValueOnce(answer('replayed'));
    const connect = vi.fn(async () => ({ hostCommand, close: async () => undefined }) as unknown as AgentHostClient);
    await expect(sendHostCommand(connect, start, { retryDelay: async () => undefined })).resolves.toEqual(
      answer('replayed'),
    );
    expect(hostCommand.mock.calls).toEqual([[start], [start]]);
  });

  it('closes an asynchronously opened client without dispatching after abort', async () => {
    const controller = new AbortController();
    let open!: (client: Pick<AgentHostClient, 'hostCommand' | 'close'>) => void;
    const connect = vi.fn(
      async () =>
        new Promise<Pick<AgentHostClient, 'hostCommand' | 'close'>>((resolve) => {
          open = resolve;
        }),
    );
    const sending = sendHostCommand(connect, start, { signal: controller.signal });
    controller.abort();
    const hostCommand = vi.fn();
    const close = vi.fn(async () => undefined);
    open({ hostCommand, close });

    await expect(sending).rejects.toMatchObject({ name: 'AbortError' });
    expect(hostCommand).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
  });

  it('does not redial after the gesture is aborted', async () => {
    const controller = new AbortController();
    const hostCommand = vi.fn().mockResolvedValue({
      commandId: start.commandId,
      generation: 1,
      status: 'refused',
      effect: 'unknown',
      code: 'PEER_UNRESPONSIVE',
      message: 'The owner did not answer.',
    });
    const connect = vi.fn(async () => ({ hostCommand, close: async () => undefined }) as unknown as AgentHostClient);
    const retryDelay = vi.fn(async () => {
      controller.abort();
    });

    await expect(sendHostCommand(connect, start, { retryDelay, signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(hostCommand).toHaveBeenCalledOnce();
  });
  it('resends a start with its original command id after a coded unknown-effect close', async () => {
    const hostCommand = vi
      .fn()
      .mockResolvedValueOnce({
        commandId: start.commandId,
        generation: 1,
        status: 'refused',
        effect: 'unknown',
        code: 'PEER_UNRESPONSIVE',
        message: 'The owner did not answer.',
      })
      .mockResolvedValueOnce(answer('replayed'));
    const close = vi.fn(async () => undefined);
    const connect = vi.fn(async () => ({ hostCommand, close }) as unknown as AgentHostClient);

    await expect(sendHostCommand(connect, start, { retryDelay: async () => undefined })).resolves.toEqual(
      answer('replayed'),
    );
    expect(connect).toHaveBeenCalledTimes(2);
    expect(hostCommand).toHaveBeenNthCalledWith(1, start);
    expect(hostCommand).toHaveBeenNthCalledWith(2, start);
    expect(close).toHaveBeenCalledTimes(2);
  });

  it('holds the same start behind a settling run and refuses a permanent code', async () => {
    const hostCommand = vi
      .fn()
      .mockResolvedValueOnce({
        commandId: start.commandId,
        generation: 1,
        status: 'refused',
        effect: 'not-applied',
        code: 'CHAT_RUN_LIVE',
        message: 'The earlier run is settling.',
        details: { state: 'settling' },
      })
      .mockResolvedValueOnce(answer('applied'));
    const retryDelay = vi.fn(async () => undefined);
    const connect = vi.fn(async () => ({ hostCommand, close: async () => undefined }) as unknown as AgentHostClient);

    await expect(sendHostCommand(connect, start, { retryDelay })).resolves.toEqual(answer('applied'));
    expect(hostCommand).toHaveBeenNthCalledWith(2, start);
    expect(retryDelay).toHaveBeenCalledOnce();

    hostCommand.mockResolvedValueOnce({
      commandId: start.commandId,
      generation: 1,
      status: 'refused',
      effect: 'not-applied',
      code: 'LEADER_VERSION_MISMATCH',
      message: 'Another build owns this chat.',
    });
    await expect(sendHostCommand(connect, start, { retryDelay })).resolves.toMatchObject({
      status: 'refused',
      code: 'LEADER_VERSION_MISMATCH',
    });
    expect(retryDelay).toHaveBeenCalledOnce();
  });
});

describe('ownerWaitOf', () => {
  const refusal = (code: string, effect: 'not-applied' | 'unknown' = 'not-applied'): CommandAnswer => ({
    commandId: start.commandId,
    generation: 1,
    status: 'refused',
    effect,
    code,
    message: code,
  });

  it.each(['WRITER_LOCKED', 'LOG_FENCED', 'LOG_CLOSED', 'HOST_CLOSED', 'LEADERSHIP_LOST', 'LEADER_VERSION_MISMATCH'])(
    'should read a %s refusal that applied nothing as a wait for the chat’s writer (PERF-5)',
    (code) => {
      expect(ownerWaitOf(refusal(code))?.code).toBe(code);
    },
  );

  it.each([
    { name: 'a live run, which the outbox gate waits behind', answer: refusal('CHAT_RUN_LIVE') },
    { name: 'a refusal the person must act on', answer: refusal('HOST_MODEL_UNAVAILABLE') },
    { name: 'an unknown effect, which is re-sent at once', answer: refusal('WRITER_LOCKED', 'unknown') },
    { name: 'an accepted command', answer: answer('applied') },
  ])('should not read $name as a wait', ({ answer: given }) => {
    expect(ownerWaitOf(given)).toBeUndefined();
  });
});
