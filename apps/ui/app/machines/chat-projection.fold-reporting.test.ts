/* eslint-disable @typescript-eslint/naming-convention -- Sentry tag and context keys are wire names. */
/*
 * The fold's `settledWithoutInput` count reaches Sentry (chat tool part isolation blueprint R8, WP6): a tool output the
 * transcript fold settled before its input is one `chat.tool_output_before_input` warning per call, with no content.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentLiveEvent } from '@taucad/agent-host';
import { initialChatProjection, reduceChatProjection, selectTranscript } from '#machines/chat-projection.logic.js';
import type { ChatProjection } from '#machines/chat-projection.logic.js';
import { lifecycleRow, logRow } from '#machines/chat-projection.fixture.js';
import { exampleId } from '@taucad/ids/testing';
import { storedRunIdSchema } from '@taucad/agent-host/wire';

const mocks = vi.hoisted(() => ({ reportUiError: vi.fn(async () => undefined) }));

vi.mock('#environment.config.js', () => ({
  ENV: { SENTRY_DSN: 'https://public@o0.ingest.sentry.io/42', NODE_ENV: 'test' },
}));
vi.mock('#lib/error-reporting.js', () => ({ reportUiError: mocks.reportUiError }));

afterEach(() => {
  mocks.reportUiError.mockClear();
});

const sentinel = 'SENTINEL-chat-content-7f3a';

const fold = (state: ChatProjection, rows: readonly unknown[], cursor: number): ChatProjection =>
  reduceChatProjection(state, {
    type: 'batch',
    answer: {
      status: 'batch',
      cursor,
      nextCursor: cursor + rows.length,
      endCursor: cursor + rows.length,
      events: rows,
    },
  }).state;

const live = (state: ChatProjection, event: Readonly<Record<string, unknown>>): ChatProjection =>
  reduceChatProjection(state, { type: 'live', event: { chatId: 'chat_1', ...event } as unknown as AgentLiveEvent })
    .state;

/** A running run whose live overlay opened `toolCallId`'s input and streamed part of it. */
const streamingInput = (toolCallId: string, toolName = 'update_todos'): ChatProjection => {
  const running = fold(initialChatProjection, [lifecycleRow(0, 'admitted'), lifecycleRow(1, 'running')], 0);
  const identity = { runId: 'run_1', messageId: 'tool-message', contentIndex: 0, toolCallId, toolName };
  const started = live(running, { ...identity, type: 'tool-input-start' });
  return live(started, { ...identity, type: 'tool-input-delta', delta: `{"items":["${sentinel}` });
};

/** The durable output of `toolCallId`, with no durable input before it: the output-before-input sequence. */
const outputRow = (sequence: number, toolCallId: string, toolName = 'update_todos'): Record<string, unknown> =>
  logRow(sequence, {
    type: 'message.appended',
    message: {
      id: `output-${toolCallId}`,
      role: 'tool-output',
      toolCallId,
      toolName,
      content: sentinel,
      isError: false,
    },
  });

/** Let the lazily loaded reporter run. */
const settle = async (): Promise<void> => {
  await vi.waitFor(() => {
    expect(mocks.reportUiError).toHaveBeenCalled();
  });
};

describe('selectTranscript fold reporting (WP6)', () => {
  it('should report one content-free warning for a tool output the fold settled before its input', async () => {
    const state = fold(streamingInput('call-1'), [outputRow(2, 'call-1')], 2);

    const transcript = selectTranscript(state);
    await settle();

    expect(transcript.at(-1)?.parts).toContainEqual(
      expect.objectContaining({ toolCallId: 'call-1', state: 'output-error', input: undefined }),
    );
    expect(mocks.reportUiError).toHaveBeenCalledOnce();
    const [error, details] = mocks.reportUiError.mock.calls[0] as unknown as [Error, Record<string, unknown>];
    expect(error.message).toBe('Tool output arrived before its input');
    expect(details).toEqual({
      level: 'warning',
      fingerprint: ['chat.tool_output_before_input', 'update_todos'],
      tags: { tau_event: 'chat.tool_output_before_input', tool: 'update_todos', tool_kind: 'static' },
      contexts: {
        tau_chat_fold: { message_id: 'run_1', tool_call_id: 'call-1', settled_without_input: 1 },
      },
      dedupeKey: 'chat.tool_output_before_input:run_1:call-1',
    });
    expect(JSON.stringify([error.message, error.stack, details])).not.toContain(sentinel);
  });

  it('should not report the same call again when the fold is reduced again', async () => {
    const state = fold(streamingInput('call-2'), [outputRow(2, 'call-2')], 2);
    selectTranscript(state);
    await settle();
    mocks.reportUiError.mockClear();

    const terminal = fold(state, [lifecycleRow(3, 'completed')], 3);
    selectTranscript(terminal);
    const retired = reduceChatProjection(terminal, {
      type: 'clear-live',
      runId: exampleId(storedRunIdSchema, 'run_1'),
    }).state;
    selectTranscript(retired);
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });

    expect(mocks.reportUiError).not.toHaveBeenCalled();
  });

  it('should label a tool outside the registry without naming it', async () => {
    const state = fold(
      streamingInput('call-3', 'acme_customer_lookup'),
      [outputRow(2, 'call-3', 'acme_customer_lookup')],
      2,
    );

    selectTranscript(state);
    await settle();

    const [, details] = mocks.reportUiError.mock.calls[0] as unknown as [Error, Record<string, unknown>];
    expect(JSON.stringify(details)).not.toContain('acme');
    expect(details['fingerprint']).toEqual(['chat.tool_output_before_input', 'retired']);
  });

  it('should report nothing when every output follows its input', async () => {
    const streamed = live(streamingInput('call-4'), {
      runId: 'run_1',
      messageId: 'tool-message',
      contentIndex: 0,
      toolCallId: 'call-4',
      toolName: 'update_todos',
      type: 'tool-input-end',
      input: { items: [] },
    });
    const state = fold(streamed, [outputRow(2, 'call-4')], 2);

    const transcript = selectTranscript(state);
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });

    expect(transcript.at(-1)?.parts).toContainEqual(
      expect.objectContaining({ toolCallId: 'call-4', state: 'output-available' }),
    );

    expect(mocks.reportUiError).not.toHaveBeenCalled();
  });
});
