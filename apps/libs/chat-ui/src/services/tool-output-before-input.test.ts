/**
 * A tool call is settled only with its input (interrupted tool-call contract, rule 2; WP6).
 *
 * The incident build followed a watched run by handing the SDK reader each new suffix of the run's chunks, counted
 * by position (`run-watch.ts` at `abe90d9c8`: `chunksSince(chunks, sent)`). Its source was the live overlay while one
 * existed and the run's durable chunks once it was gone. The overlay is dropped, without being rebased, for a batch
 * that admits another run (`chat-projection.logic.ts`, `parsedRows.some(... 'admitted' ...)`), such as a queued message
 * admitted as the watched run completes. The overlay's live-only chunks sat where the durable chunks hold the call's
 * input, so the suffix counted from the overlay's length began past that input: the reader saw the live
 * `tool-input-start` and then the durable output, and settled an `update_todos` call with no input.
 *
 * The fold of today's transcript reduces each source whole, so it no longer skips the input, but the fold itself still
 * settled whatever stream reached it. These tests drive that delivered stream through the real projection and fold.
 */

import { chatIdSchema } from '@taucad/project-core/chat-id';
import { messageIdSchema, toolCallIdSchema } from '@taucad/project-core/chat-history-id';
import { describe, expect, it } from 'vitest';
import type { AgentLogEvent } from '@taucad/agent-host';
import type { UIMessageChunk } from 'ai';
import { parseChatTurnRequest, parseToolErrorText } from '@taucad/chat';
import type { MyUIMessage } from '@taucad/chat';
import { projectAgentHostEvent, projectAgentHostLiveEvent } from '#services/agent-host-event-projection.js';
import type { AgentHostLiveBlocks } from '#services/agent-host-event-projection.js';
import { reduceChunks } from '#services/ui-message-reducer.js';
import { generateProjectId } from '@taucad/project-core/project-id';
import { storedRunIdSchema } from '@taucad/agent-host/wire';

const todoInput = { items: [{ id: 'todo-1', content: 'Sketch the base plate', status: 'pending' }] };
const todoOutput = { counts: { pending: 1, done: 0 } };

let sequence = 0;
const row = (fields: Record<string, unknown>, runId = 'run-1'): AgentLogEvent =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- Fixture rows carry each variant's own fields by name.
  ({
    version: 1,
    leaderEpoch: 'leader-1',
    sequence: sequence++,
    recordedAt: '2026-12-06T00:00:00.000Z',
    runId,
    ...fields,
  }) as AgentLogEvent;

const lifecycle = (state: string, runId = 'run-1'): AgentLogEvent =>
  row({ type: 'run.lifecycle', state, attempt: 1 }, runId);
const appended = (message: Record<string, unknown>): AgentLogEvent => row({ type: 'message.appended', message });

/**
 * The chunks the incident build's watch handed its reader, from the real projections.
 *
 * @returns The delivered stream and the run's durable chunks.
 */
const incidentDelivery = (): Readonly<{ delivered: UIMessageChunk[]; durable: UIMessageChunk[] }> => {
  sequence = 0;
  const durableBlocks: AgentHostLiveBlocks = new Map();
  const durable: UIMessageChunk[] = [];
  const fold = (event: AgentLogEvent): void => {
    durable.push(...projectAgentHostEvent(event, durableBlocks));
  };
  fold(lifecycle('admitted'));
  fold(lifecycle('running'));

  // The live overlay starts from the durable view and its blocks, then the model starts the call.
  const liveBlocks: AgentHostLiveBlocks = new Map(durableBlocks);
  const live = [
    ...durable,
    ...projectAgentHostLiveEvent(
      {
        type: 'tool-input-start',
        chatId: chatIdSchema.parse('chat-1'),
        runId: storedRunIdSchema.parse('run-1'),
        messageId: messageIdSchema.parse('assistant-1'),
        contentIndex: 0,
        toolCallId: toolCallIdSchema.parse('call-1'),
        toolName: 'update_todos',
      },
      liveBlocks,
    ),
  ];
  const sent = live.length;

  // One batch carries the call's rows, the run's end and the queued message's admission, which drops the overlay.
  fold(
    appended({
      id: 'assistant-1',
      role: 'assistant',
      content: [{ type: 'toolCall', id: 'call-1', name: 'update_todos', arguments: todoInput }],
      metadata: { tauInternal: { kind: 'stream-checkpoint', streamState: 'checkpoint' } },
    }),
  );
  fold(
    appended({ id: 'input-1', role: 'tool-input', toolCallId: 'call-1', toolName: 'update_todos', content: todoInput }),
  );
  fold(
    appended({
      id: 'output-1',
      role: 'tool-output',
      toolCallId: 'call-1',
      toolName: 'update_todos',
      content: todoOutput,
      isError: false,
    }),
  );
  fold(appended({ id: 'assistant-2', role: 'assistant', content: 'The plan is ready.' }));
  fold(lifecycle('completed'));

  // The watch's next drain reads the durable chunks from the overlay's length.
  return { delivered: [...live, ...durable.slice(sent)], durable };
};

const toolPart = (message: MyUIMessage | undefined) => message?.parts.find((part) => part.type === 'tool-update_todos');

describe('a tool output that reaches the fold before its input', () => {
  it('should skip the durable input when the watch resumes the durable chunks at the overlay length', () => {
    const { delivered, durable } = incidentDelivery();

    expect(durable.map((chunk) => chunk.type)).toContain('tool-input-available');
    expect(delivered.filter((chunk) => 'toolCallId' in chunk).map((chunk) => chunk.type)).toEqual([
      'tool-input-start',
      'tool-output-available',
    ]);
  });

  it('should settle the call as failed, not as available without its input', () => {
    const reduction = reduceChunks(incidentDelivery().delivered);
    const part = toolPart(reduction.message);

    expect(part).toMatchObject({ type: 'tool-update_todos', toolCallId: 'call-1', state: 'output-error' });
    expect(part?.input).toBeUndefined();
    expect(part?.state === 'output-error' ? parseToolErrorText(part.errorText) : undefined).toMatchObject({
      errorCode: 'ORPHANED_TOOL_CALL',
      toolCallId: 'call-1',
      toolName: 'update_todos',
    });
    expect(reduction.settledWithoutInput).toBe(1);
    expect(reduction.skipped).toBe(0);
  });

  it('should settle the same call with its input when the durable chunks are reduced whole', () => {
    const reduction = reduceChunks(incidentDelivery().durable);

    expect(toolPart(reduction.message)).toMatchObject({
      state: 'output-available',
      input: todoInput,
      output: todoOutput,
    });
    expect(reduction.settledWithoutInput).toBe(0);
  });
});

describe('the next turn after an output that arrived before its input', () => {
  const turnRequest = (assistant: MyUIMessage) => ({
    id: 'chat-1',
    projectId: generateProjectId(),
    messages: [
      { id: 'user-1', role: 'user', parts: [{ type: 'text', text: 'Plan the part.' }] },
      assistant,
      { id: 'user-2', role: 'user', parts: [{ type: 'text', text: 'Continue.' }] },
    ],
    agent: { profile: 'project_name' },
    admission: { version: 1, idempotencyKey: 'idempotency-key-0001' },
  });

  it('should refuse a transcript that carries the call as available without its input', async () => {
    const settled: MyUIMessage = {
      id: 'assistant-1',
      role: 'assistant',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- The incident part: the shape the type forbids.
      parts: [
        { type: 'tool-update_todos', toolCallId: 'call-1', state: 'output-available', output: todoOutput },
      ] as MyUIMessage['parts'],
    };

    await expect(parseChatTurnRequest(turnRequest(settled))).rejects.toThrow('Invalid chat messages.');
  });

  it('should accept the transcript once the fold settles the call as failed', async () => {
    const message = reduceChunks(incidentDelivery().delivered).message!;

    await expect(parseChatTurnRequest(turnRequest(message))).resolves.toMatchObject({
      messages: [{ id: 'user-1' }, { id: 'run-1' }, { id: 'user-2' }],
    });
  });
});
