/**
 * A Tau MCP call an external agent names before its arguments arrive (Claude's announcement carries `{}` and an empty
 * `content`) is the tool's own part, still streaming its input, until its arguments meet the tool's schema. On staging
 * (0.6.0-staging.2438) such a row was shown as `input-available` with the placeholder, and the live progress for its
 * empty `content` as a preliminary output, so the gate fell back to the generic card and reported
 * `chat.tool_part_unreadable` for `input-available` and `output-available`. These tests drive the host's rows through
 * the real projection, fold and gate.
 */

import { chatIdSchema } from '@taucad/project-core/chat-id';
import { messageIdSchema, toolCallIdSchema } from '@taucad/project-core/chat-history-id';
import { describe, expect, it } from 'vitest';
import type { AgentLiveEvent, AgentLogEvent } from '@taucad/agent-host';
import type { UIMessageChunk } from 'ai';
import { admitToolPart, isToolMessagePart } from '@taucad/chat/schemas/tool-part-admission';
import { projectAgentHostEvent, projectAgentHostLiveEvent } from '#services/agent-host-event-projection.js';
import type { AgentHostLiveBlocks } from '#services/agent-host-event-projection.js';
import { reduceChunks } from '#services/ui-message-reducer.js';
import { storedRunIdSchema } from '@taucad/agent-host/wire';

const toolCallId = toolCallIdSchema.parse('call-1');
const tauInternal = { kind: 'external-tool', origin: 'external', agentId: 'claude', presentation: 'tau-mcp' };
const streamingInternal = { ...tauInternal, inputStreaming: true };

let sequence = 0;
const row = (fields: Record<string, unknown>): AgentLogEvent =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- Fixture rows carry each variant's fields by name.
  ({
    version: 1,
    leaderEpoch: 'leader-1',
    sequence: sequence++,
    recordedAt: '2026-12-14T00:00:00.000Z',
    runId: 'run-1',
    ...fields,
  }) as AgentLogEvent;

const inputRow = (content: unknown, internal: Record<string, unknown>): Record<string, unknown> => ({
  id: 'input-1',
  role: 'tool-input',
  toolCallId,
  toolName: 'screenshot',
  call: { toolCallId: 'vendor-1', kind: 'other', nativeName: 'mcp__tau__screenshot' },
  content,
  metadata: { tauInternal: internal },
});

const progress: AgentLiveEvent = {
  type: 'tool-output-update',
  chatId: chatIdSchema.parse('chat-1'),
  runId: storedRunIdSchema.parse('run-1'),
  messageId: messageIdSchema.parse('input-1'),
  contentIndex: 0,
  toolCallId,
  toolName: 'screenshot',
  output: [],
  isError: false,
};

const input = { targetFile: 'main.ts', angles: ['isometric'] };
const output = { images: [{ view: 'isometric', dataUrl: 'data:image/webp;base64,AQ==' }] };

/** The host's rows for one streamed call, in the order it writes and publishes them. */
const steps: ReadonlyArray<AgentLogEvent | AgentLiveEvent> = [
  row({ type: 'run.lifecycle', state: 'admitted', attempt: 1 }),
  row({ type: 'run.lifecycle', state: 'running', attempt: 1 }),
  row({ type: 'message.appended', message: inputRow({}, streamingInternal) }),
  progress,
  row({
    type: 'message.envelope-replaced',
    messageId: 'input-1',
    replacement: inputRow({ angles: ['isometric'] }, streamingInternal),
  }),
  row({ type: 'message.envelope-replaced', messageId: 'input-1', replacement: inputRow(input, tauInternal) }),
  progress,
  row({
    type: 'message.appended',
    message: {
      id: 'output-1',
      role: 'tool-output',
      toolCallId,
      toolName: 'screenshot',
      content: output,
      isError: false,
      metadata: { tauInternal },
    },
  }),
];

describe('a Tau MCP call named before its arguments arrive', () => {
  it('should show the native card, valid for its state, at every step', () => {
    sequence = 0;
    const blocks: AgentHostLiveBlocks = new Map();
    const chunks: UIMessageChunk[] = [];
    const states: string[] = [];
    for (const step of steps) {
      chunks.push(
        ...('leaderEpoch' in step ? projectAgentHostEvent(step, blocks) : projectAgentHostLiveEvent(step, blocks)),
      );
      const parts = reduceChunks(chunks).message?.parts.filter((part) => isToolMessagePart(part)) ?? [];
      for (const part of parts) {
        expect(admitToolPart(part)).toMatchObject({
          demotion: undefined,
          rendering: { kind: 'tool', name: 'screenshot' },
        });
        states.push(String(Reflect.get(part, 'state')));
      }
    }

    expect(new Set(states)).toEqual(new Set(['input-streaming', 'input-available', 'output-available']));
    expect(reduceChunks(chunks).message?.parts.find((part) => isToolMessagePart(part))).toMatchObject({
      state: 'output-available',
      input,
      output,
    });
  });
});
