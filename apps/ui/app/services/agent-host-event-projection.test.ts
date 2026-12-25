import { describe, expect, it, vi } from 'vitest';
import { agentHostIdSchema, desktopAgentHostId, originAgentHostId } from '@taucad/project-core/agent-host-id';
import { parseLogEvent, userProviderMessageSchema } from '@taucad/agent-host';
import type { AgentLiveEvent, AgentLogEvent } from '@taucad/agent-host';
import type { MyUIMessage } from '@taucad/chat';
import { getReasoningEndedAtMs } from '@taucad/chat';
import { readUIMessageStream } from 'ai';
import type { ReasoningUIPart, UIMessageChunk } from 'ai';
import { isRecord } from '@taucad/utils/schema';
import {
  agentApprovalToolName,
  projectAgentHostEvent,
  projectAgentHostLiveEvent,
  projectAgentHostUserMessage,
  projectAgentHostUserTurn,
  projectTurnFinalized,
  latestAcpSessionData,
  parseAgentHostApproval,
  projectTurnSettlement,
} from '@taucad/chat-ui/services/agent-host-event-projection';
import type { AgentHostLiveBlocks } from '@taucad/chat-ui/services/agent-host-event-projection';
import { selectChatActivityCue } from '@taucad/chat-ui/utils/chat-activity-cue';
import { chatTooLongMessage, parseErrorForPersistence } from '@taucad/chat-ui/utils/error.utils';
import { buildUserMessage } from '#utils/chat.utils.js';
import { userProviderMessageOf } from '@taucad/chat-ui/chat-clients/turn-intent';
import hexagonalNutLog from '#services/__fixtures__/daemon-reattach-hexnut.jsonl?raw';
import hexagonalNutFourRunLog from '#services/__fixtures__/daemon-reattach-hexnut-4runs.jsonl?raw';
import { initialChatProjection, reduceChatProjection, selectTranscript } from '#machines/chat-projection.logic.js';
import type { ChatProjection } from '#machines/chat-projection.logic.js';
import { testChatId, testMessageId, testToolCallId, testTurnId } from '#services/agent-ids.fixture.js';
import { storedRunIdSchema, interruptIdSchema } from '@taucad/agent-host/wire';

const base = {
  version: 1,
  leaderEpoch: 'leader-1',
  sequence: 1,
  recordedAt: '2026-09-01T00:00:00.000Z',
  runId: storedRunIdSchema.parse('run-1'),
} as const;

it('should preserve unverified provider scope without turning a recorded response into a saved permission', () => {
  const providerPermission = {
    owner: 'provider',
    persistence: 'unverified',
    options: [
      { optionId: 'allow_session', requestedScope: 'session' },
      { optionId: 'allow_always', requestedScope: 'persistent' },
    ],
  };
  const [part] = projectAgentHostEvent({
    ...base,
    type: 'interrupt.recorded',
    interruptId: interruptIdSchema.parse('provider-permission'),
    phase: 'requested',
    reason: 'Allow tool?',
    payload: {
      agentId: 'codex',
      context: {
        providerPermission,
        options: [
          { optionId: 'allow_session', name: 'Session', kind: 'allow_always' },
          { optionId: 'allow_always', name: 'Always', kind: 'allow_always' },
        ],
      },
    },
  });
  expect(part).toMatchObject({ type: 'tool-input-available', input: { providerPermission } });
  if (part?.type !== 'tool-input-available') {
    throw new Error('Expected the permission presentation input.');
  }
  expect(parseAgentHostApproval(part.input)).toMatchObject({ providerPermission });
  expect(
    projectAgentHostEvent({
      ...base,
      type: 'interrupt.recorded',
      interruptId: interruptIdSchema.parse('provider-permission'),
      phase: 'resolved',
      reason: 'approved',
      payload: { outcome: 'approved', optionId: 'allow_always' },
    }),
  ).toEqual([
    {
      type: 'tool-output-available',
      toolCallId: testToolCallId('provider-permission'),
      output: { outcome: 'approved', optionId: 'allow_always' },
    },
  ]);
});

it('should retain offered choices when unsupported provider status claims are omitted', () => {
  const options = [{ optionId: 'once', name: 'Allow once', kind: 'allow_once' }];
  const [part] = projectAgentHostEvent({
    ...base,
    type: 'interrupt.recorded',
    interruptId: interruptIdSchema.parse('unverified'),
    phase: 'requested',
    reason: 'Allow tool?',
    payload: {
      agentId: 'codex',
      context: { options, providerPermission: { owner: 'provider', persistence: 'saved', options: [] } },
    },
  });
  expect(part).toMatchObject({ type: 'tool-input-available', input: { agentId: 'codex', options } });
  if (part?.type !== 'tool-input-available') {
    throw new Error('Expected the permission presentation input.');
  }
  expect(parseAgentHostApproval(part.input)?.providerPermission).toBeUndefined();
});

it('should keep external reasoning open across an interleaved tool result', async () => {
  const blocks = new Map();
  const live = { chatId: testChatId('chat'), runId: base.runId, messageId: testMessageId('thought'), contentIndex: 0 };
  const chunks: UIMessageChunk[] = [
    ...projectAgentHostLiveEvent({ ...live, type: 'thinking-start' }, blocks),
    ...projectAgentHostLiveEvent({ ...live, type: 'thinking-delta', delta: 'checking' }, blocks),
    ...projectAgentHostEvent(
      {
        ...base,
        type: 'message.appended',
        message: {
          id: testMessageId('input'),
          role: 'tool-input',
          toolCallId: testToolCallId('call'),
          toolName: 'read',
          content: {},
          metadata: { tauInternal: { origin: 'external' } },
        },
      },
      blocks,
    ),
    ...projectAgentHostEvent(
      {
        ...base,
        type: 'message.appended',
        message: {
          id: testMessageId('output'),
          role: 'tool-output',
          toolCallId: testToolCallId('call'),
          toolName: 'read',
          isError: false,
          content: 'done',
          metadata: { tauInternal: { origin: 'external' } },
        },
      },
      blocks,
    ),
    ...projectAgentHostLiveEvent({ ...live, type: 'thinking-delta', delta: ' complete' }, blocks),
    ...projectAgentHostLiveEvent({ ...live, type: 'thinking-end', content: 'checking complete' }, blocks),
  ];
  const errors: unknown[] = [];
  let parts: MyUIMessage['parts'] = [];
  const stream = new ReadableStream<UIMessageChunk>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk);
      }
      controller.close();
    },
  });
  for await (const message of readUIMessageStream<MyUIMessage>({
    stream,
    onError: (error) => {
      errors.push(error);
    },
  })) {
    parts = message.parts;
  }
  expect(errors).toEqual([]);
  expect(parts.filter((part) => part.type === 'reasoning').map((part) => part.text)).toEqual(['checking complete']);
});

it.each(['text', 'thinking'] as const)(
  'should reconcile %s checkpoints and live frames in either delivery order',
  async (kind) => {
    const identity = {
      chatId: testChatId('chat'),
      runId: base.runId,
      messageId: testMessageId('block'),
      contentIndex: 0,
    };
    const live: AgentLiveEvent[] = [
      { ...identity, type: kind === 'text' ? 'text-start' : 'thinking-start' },
      { ...identity, type: kind === 'text' ? 'text-delta' : 'thinking-delta', delta: 'hello', offset: 0 },
      { ...identity, type: kind === 'text' ? 'text-delta' : 'thinking-delta', delta: ' world', offset: 5 },
      { ...identity, type: kind === 'text' ? 'text-end' : 'thinking-end', content: 'hello world' },
    ];
    const durable = (text: string, final = false): AgentLogEvent => ({
      ...base,
      type: 'message.appended',
      message: {
        id: testMessageId('block'),
        role: 'assistant',
        content: [kind === 'text' ? { type: 'text', text } : { type: 'thinking', thinking: text }],
        metadata: { tauInternal: { origin: 'external', streamState: final ? 'final' : 'checkpoint' } },
      },
    });
    // The daemon delivers durable and live frames on independent subscriptions.
    for (const events of [
      [live[0], durable('hello'), live[1], live[2], durable('hello world', true), live[3]],
      [live[0], live[1], live[2], durable('hello'), durable('hello world', true), live[3]],
      [durable('hello world', true), ...live],
      [...live, durable('hello world', true), durable('hello world', true)],
    ]) {
      const blocks = new Map();
      const chunks = events.flatMap((event) => {
        if (!event) {
          throw new Error('Missing fixture frame');
        }
        return 'leaderEpoch' in event ? projectAgentHostEvent(event, blocks) : projectAgentHostLiveEvent(event, blocks);
      });
      const errors: unknown[] = [];
      let parts: MyUIMessage['parts'] = [];
      const stream = new ReadableStream<UIMessageChunk>({
        start(controller) {
          for (const chunk of chunks) {
            controller.enqueue(chunk);
          }
          controller.close();
        },
      });
      // oxlint-disable-next-line no-await-in-loop -- consume each independent arrival-order fixture to its terminal SDK state.
      for await (const message of readUIMessageStream<MyUIMessage>({
        stream,
        onError: (error) => errors.push(error),
      })) {
        parts = message.parts;
      }
      expect(errors).toEqual([]);
      const text = parts.flatMap((part) =>
        (part.type === 'text' && kind === 'text') || (part.type === 'reasoning' && kind === 'thinking')
          ? [part.text]
          : [],
      );
      expect(text).toEqual(['hello world']);
    }
  },
);

describe('projectAgentHostEvent', () => {
  it('reconstructs the durable user turn from append and history-commit events', () => {
    const message = {
      id: testMessageId('user-durable'),
      role: 'user',
      content: [
        { type: 'image', mimeType: 'image/png', data: 'aW1hZ2U=' },
        { type: 'text', text: 'Build it.' },
      ],
    } as const;
    const expected = {
      id: testMessageId('user-durable'),
      role: 'user',
      parts: [
        { type: 'file', mediaType: 'image/png', url: 'data:image/png;base64,aW1hZ2U=' },
        { type: 'text', text: 'Build it.' },
      ],
      metadata: { status: 'success', createdAt: 1_788_220_800_000 },
    };

    expect(projectAgentHostUserTurn({ ...base, type: 'message.appended', message })).toEqual(expected);
    expect(
      projectAgentHostUserTurn({
        ...base,
        type: 'turn.history-projection-committed',
        retainedMessageIds: [],
        message,
        context: { version: 1, systemPrompt: 'system', initialMessages: [], postCompactionMessages: [] },
      }),
    ).toEqual(expected);
  });

  /* A takeover says another device's turn as data (XD3); an external turn's copy keeps its marker, and is no new turn. */
  it('projects no user turn from a copy of an abandoned turn, an external agent’s included', () => {
    const external = { kind: 'external-agent', runKind: 'acp', agentId: 'claude' };
    for (const tauInternal of [{ kind: 'abandoned-turn' }, { ...external, abandoned: true }]) {
      const message = {
        id: testMessageId('user-copy'),
        role: 'user',
        content: 'Go on.',
        metadata: { tauInternal },
      } as const;
      expect(projectAgentHostUserTurn({ ...base, type: 'message.appended', message })).toBeUndefined();
    }
    const turn = {
      id: testMessageId('user-own'),
      role: 'user',
      content: 'Go on.',
      metadata: { tauInternal: external },
    } as const;
    expect(projectAgentHostUserTurn({ ...base, type: 'message.appended', message: turn })).toMatchObject({
      id: 'user-own',
    });
  });

  it('streams each block once and lets its matching durable message close it without replay', () => {
    const streamedBlocks = new Map();
    const live = {
      type: 'text-delta',
      chatId: testChatId('chat-1'),
      runId: storedRunIdSchema.parse('run-1'),
      messageId: testMessageId('assistant-live'),
      contentIndex: 0,
      delta: 'Browser host started',
    } satisfies AgentLiveEvent;

    expect(projectAgentHostLiveEvent(live, streamedBlocks)).toEqual([
      { type: 'text-start', id: 'assistant-live:text:0' },
      { type: 'text-delta', id: 'assistant-live:text:0', delta: 'Browser host started' },
    ]);
    expect(projectAgentHostLiveEvent({ ...live, delta: ' the change.' }, streamedBlocks)).toEqual([
      { type: 'text-delta', id: 'assistant-live:text:0', delta: ' the change.' },
    ]);
    const thinking = { ...live, type: 'thinking-delta', contentIndex: 1, delta: 'Inspecting' } satisfies AgentLiveEvent;
    expect(projectAgentHostLiveEvent(thinking, streamedBlocks)).toEqual([
      { type: 'reasoning-start', id: 'assistant-live:thinking:1' },
      { type: 'reasoning-delta', id: 'assistant-live:thinking:1', delta: 'Inspecting' },
    ]);
    expect(projectAgentHostLiveEvent({ ...thinking, delta: ' the workspace.' }, streamedBlocks)).toEqual([
      { type: 'reasoning-delta', id: 'assistant-live:thinking:1', delta: ' the workspace.' },
    ]);

    expect(
      projectAgentHostEvent(
        {
          ...base,
          type: 'message.appended',
          message: {
            id: testMessageId('assistant-live'),
            role: 'assistant',
            content: [
              { type: 'text', text: 'Browser host started the change.' },
              { type: 'thinking', thinking: 'Inspecting the workspace.' },
            ],
          },
        },
        streamedBlocks,
      ),
    ).toEqual([
      { type: 'text-end', id: 'assistant-live:text:0' },
      { type: 'reasoning-end', id: 'assistant-live:thinking:1' },
      { type: 'finish-step' },
    ]);
    expect([...streamedBlocks.values()]).toEqual([
      { type: 'text', content: 'Browser host started the change.', closed: true },
      { type: 'thinking', content: 'Inspecting the workspace.', closed: true },
    ]);
  });

  it('keeps an ACP checkpoint open and continues one block after an unseen prefix', () => {
    const streamedBlocks = new Map();
    const checkpoint = {
      ...base,
      type: 'message.appended',
      message: {
        id: testMessageId('assistant-acp'),
        role: 'assistant',
        content: [{ type: 'text', text: 'prefix ' }],
        metadata: { tauInternal: { origin: 'external', agentId: 'codex', streamState: 'checkpoint' } },
      },
    } as const satisfies AgentLogEvent;

    expect(projectAgentHostEvent(checkpoint, streamedBlocks)).toEqual([
      { type: 'text-start', id: 'assistant-acp:text:0' },
      {
        type: 'text-delta',
        id: 'assistant-acp:text:0',
        delta: 'prefix ',
        providerMetadata: { common: { streamState: 'checkpoint' } },
      },
    ]);
    expect(
      projectAgentHostLiveEvent(
        {
          type: 'text-delta',
          chatId: testChatId('chat-1'),
          runId: storedRunIdSchema.parse('run-1'),
          messageId: testMessageId('assistant-acp'),
          contentIndex: 0,
          delta: 'suffix',
        },
        streamedBlocks,
      ),
    ).toEqual([
      {
        type: 'text-delta',
        id: 'assistant-acp:text:0',
        delta: 'suffix',
        providerMetadata: { common: { streamState: 'live' } },
      },
    ]);
  });

  it('projects explicit reasoning, text, and partial tool lifecycle events', () => {
    const streamedBlocks = new Map();
    const event = {
      chatId: testChatId('chat-1'),
      runId: storedRunIdSchema.parse('run-1'),
      messageId: testMessageId('assistant-live'),
      contentIndex: 0,
    } as const;

    expect(
      [
        { ...event, type: 'thinking-start', timestamp: 100 },
        { ...event, type: 'thinking-delta', delta: 'Inspecting' },
        { ...event, type: 'thinking-end', content: 'Inspecting.', timestamp: 2100 },
        {
          ...event,
          type: 'tool-input-start',
          contentIndex: 1,
          toolCallId: testToolCallId('call-live'),
          toolName: 'read_file',
        },
        {
          ...event,
          type: 'tool-input-delta',
          contentIndex: 1,
          toolCallId: testToolCallId('call-live'),
          toolName: 'read_file',
          delta: '{"target',
        },
        {
          ...event,
          type: 'tool-input-end',
          contentIndex: 1,
          toolCallId: testToolCallId('call-live'),
          toolName: 'read_file',
          input: { targetFile: 'main.ts' },
        },
        {
          ...event,
          type: 'tool-output-update',
          contentIndex: 1,
          toolCallId: testToolCallId('call-live'),
          toolName: 'read_file',
          output: { progress: 0.5 },
          isError: false,
        },
      ].flatMap((live) => projectAgentHostLiveEvent(live as AgentLiveEvent, streamedBlocks)),
    ).toEqual([
      {
        type: 'reasoning-start',
        id: 'assistant-live:thinking:0',
        providerMetadata: { common: { reasoningStartedAtMs: 100 } },
      },
      { type: 'reasoning-delta', id: 'assistant-live:thinking:0', delta: 'Inspecting' },
      { type: 'reasoning-delta', id: 'assistant-live:thinking:0', delta: '.' },
      {
        type: 'reasoning-end',
        id: 'assistant-live:thinking:0',
        providerMetadata: { common: { reasoningStartedAtMs: 100, reasoningEndedAtMs: 2100 } },
      },
      { type: 'tool-input-start', toolCallId: testToolCallId('call-live'), toolName: 'read_file' },
      { type: 'tool-input-delta', toolCallId: testToolCallId('call-live'), inputTextDelta: '{"target' },
      {
        type: 'tool-input-available',
        toolCallId: testToolCallId('call-live'),
        toolName: 'read_file',
        input: { targetFile: 'main.ts' },
      },
      {
        type: 'tool-output-available',
        toolCallId: testToolCallId('call-live'),
        output: { progress: 0.5 },
        preliminary: true,
      },
    ]);
  });

  it('retains both reasoning timestamps through the AI SDK reducer', async () => {
    const streamedBlocks = new Map();
    const identity = {
      chatId: testChatId('chat-1'),
      runId: storedRunIdSchema.parse('run-1'),
      messageId: testMessageId('assistant-live'),
      contentIndex: 0,
    } as const;
    const chunks = [
      ...projectAgentHostLiveEvent({ ...identity, type: 'thinking-start', timestamp: 100 }, streamedBlocks),
      ...projectAgentHostLiveEvent({ ...identity, type: 'thinking-delta', delta: 'Inspecting' }, streamedBlocks),
      ...projectAgentHostLiveEvent(
        { ...identity, type: 'thinking-end', content: 'Inspecting.', timestamp: 2100 },
        streamedBlocks,
      ),
    ];
    const stream = new ReadableStream<UIMessageChunk>({
      start(controller) {
        for (const chunk of chunks) {
          controller.enqueue(chunk);
        }
        controller.close();
      },
    });
    let part: ReasoningUIPart | undefined;
    for await (const message of readUIMessageStream<MyUIMessage>({ stream })) {
      part = message.parts.find((candidate): candidate is ReasoningUIPart => candidate.type === 'reasoning');
    }

    expect(part).toEqual({
      type: 'reasoning',
      text: 'Inspecting.',
      id: 'assistant-live:thinking:0',
      state: 'done',
      providerMetadata: { common: { reasoningStartedAtMs: 100, reasoningEndedAtMs: 2100 } },
    });
  });

  it('projects rich external assistant content through native file and source parts', () => {
    const message = {
      id: testMessageId('assistant-rich'),
      role: 'assistant',
      content: [
        { type: 'image', mimeType: 'image/png', data: 'aW1hZ2U=' },
        { type: 'audio', mimeType: 'audio/wav', data: 'YXVkaW8=' },
        { type: 'resource_link', uri: 'tau://result', name: 'Kernel result' },
        {
          type: 'resource',
          resource: { uri: 'tau://report', mimeType: 'text/markdown', text: '# Report' },
        },
      ],
    } as const;

    expect(projectAgentHostEvent({ ...base, type: 'message.appended', message })).toEqual([
      { type: 'file', mediaType: 'image/png', url: 'data:image/png;base64,aW1hZ2U=' },
      { type: 'file', mediaType: 'audio/wav', url: 'data:audio/wav;base64,YXVkaW8=' },
      { type: 'source-url', sourceId: 'assistant-rich:source:2', url: 'tau://result', title: 'Kernel result' },
      {
        type: 'source-document',
        sourceId: 'assistant-rich:source:3',
        mediaType: 'text/markdown',
        title: 'tau://report',
        filename: 'tau://report',
      },
      { type: 'finish-step' },
    ]);
  });

  it("projects an agent's media recorded by attachment reference as a file part the chat resolves", () => {
    const path = `attachments/${'e'.repeat(64)}.png`;
    const message = {
      id: testMessageId('assistant-render'),
      role: 'assistant',
      content: [
        { type: 'file-ref', path, mimeType: 'image/png', byteLength: 4, filename: 'exec-1.png' },
        // Not a path any attachment store could have written: dropped, never rendered as a broken source.
        { type: 'file-ref', path: 'attachments/../../tau.json', mimeType: 'image/png' },
      ],
    } as const;

    expect(projectAgentHostEvent({ ...base, type: 'message.appended', message })).toEqual([
      { type: 'file', mediaType: 'image/png', url: path },
      { type: 'finish-step' },
    ]);
  });

  it('projects text, thinking, usage, and tool calls from an assistant message', () => {
    const chunks = projectAgentHostEvent({
      ...base,
      type: 'message.appended',
      message: {
        id: testMessageId('assistant-1'),
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'Inspecting the model.' },
          { type: 'text', text: 'I updated the model.' },
          { type: 'toolCall', id: 'call-1', name: 'create_file', arguments: { targetFile: 'proof.txt' } },
        ],
        metadata: {
          model: 'openai-gpt-5.5',
          usage: {
            input: 12,
            output: 7,
            cacheRead: 3,
            cacheWrite: 2,
            totalTokens: 24,
            cost: { input: 0.12, output: 0.07, cacheRead: 0.03, cacheWrite: 0.02, total: 0.24 },
          },
          stopReason: 'toolUse',
          tauInternal: { kind: 'billing-invocation', attemptId: 'att_1', operationId: 'op_1', status: 'terminal' },
        },
      },
    });

    expect(chunks.map((chunk) => chunk.type)).toEqual([
      'reasoning-start',
      'reasoning-delta',
      'reasoning-end',
      'text-start',
      'text-delta',
      'text-end',
      'data-usage',
    ]);
    expect(chunks).toContainEqual({
      type: 'reasoning-delta',
      id: 'assistant-1:thinking:0',
      delta: 'Inspecting the model.',
    });
    expect(chunks).toContainEqual({ type: 'text-delta', id: 'assistant-1:text:1', delta: 'I updated the model.' });
    expect(chunks).toContainEqual({
      type: 'data-usage',
      id: 'assistant-1:usage',
      data: {
        type: 'usage',
        id: 'assistant-1:usage',
        model: 'openai-gpt-5.5',
        inputTokens: 12,
        outputTokens: 7,
        cacheReadTokens: 3,
        cacheWriteTokens: 2,
        operationId: 'op_1',
        attemptId: 'att_1',
        billingStatus: 'terminal',
      },
    });
  });

  it('projects the latest ACP session presentation as a typed data part without a false step boundary', () => {
    const chunks = projectAgentHostEvent({
      ...base,
      type: 'message.appended',
      message: {
        id: testMessageId('acp-session-1'),
        role: 'assistant',
        content: [
          {
            type: 'acp-session',
            agentId: 'codex',
            sessionId: 'vendor-session-1',
            commands: [{ name: '$brep-design', description: 'Design native BRep geometry' }],
            configOptions: [],
            plan: {
              type: 'items',
              planId: 'plan-1',
              entries: [{ content: 'Inspect the model', priority: 'high', status: 'in_progress' }],
            },
          },
        ],
      },
    });

    expect(chunks).toEqual([
      {
        type: 'data-acp-session',
        id: 'acp-session-1:acp-session:0',
        data: {
          type: 'acp-session',
          id: 'acp-session-1:acp-session:0',
          agentId: 'codex',
          sessionId: 'vendor-session-1',
          commands: [{ name: '$brep-design', description: 'Design native BRep geometry' }],
          configOptions: [],
          plan: {
            type: 'items',
            planId: 'plan-1',
            entries: [{ content: 'Inspect the model', priority: 'high', status: 'in_progress' }],
          },
        },
      },
    ]);
  });

  it('projects one complete tool interaction in stream order', () => {
    const events: readonly AgentLogEvent[] = [
      { ...base, type: 'run.lifecycle', state: 'running' },
      {
        ...base,
        type: 'message.appended',
        message: {
          id: testMessageId('assistant-tool-1'),
          role: 'assistant',
          content: [
            { type: 'text', text: 'I will create it.' },
            { type: 'toolCall', id: 'call-1', name: 'create_file', arguments: { targetFile: 'proof.txt' } },
          ],
        },
      },
      {
        ...base,
        type: 'message.appended',
        message: {
          id: testMessageId('input-1'),
          role: 'tool-input',
          toolCallId: testToolCallId('call-1'),
          toolName: 'create_file',
          content: { targetFile: 'proof.txt', content: 'browser host' },
        },
      },
      {
        ...base,
        type: 'message.appended',
        message: {
          id: testMessageId('output-1'),
          role: 'tool-output',
          toolCallId: testToolCallId('call-1'),
          toolName: 'create_file',
          content: { success: true },
          isError: false,
        },
      },
      {
        ...base,
        type: 'message.appended',
        message: { id: testMessageId('assistant-final'), role: 'assistant', content: 'Done.' },
      },
      { ...base, type: 'run.lifecycle', state: 'completed' },
    ];

    expect(events.flatMap((event) => projectAgentHostEvent(event)).map((chunk) => chunk.type)).toEqual([
      'start-step',
      'text-start',
      'text-delta',
      'text-end',
      'tool-input-available',
      'tool-output-available',
      'finish-step',
      'start-step',
      'text-start',
      'text-delta',
      'text-end',
      'finish-step',
      'finish',
    ]);
  });

  it('projects a replaced tool envelope onto the existing part identity', () => {
    expect(
      projectAgentHostEvent({
        ...base,
        type: 'message.envelope-replaced',
        messageId: testMessageId('input-1'),
        replacement: {
          id: testMessageId('input-1'),
          role: 'tool-input',
          toolCallId: testToolCallId('call-1'),
          toolName: 'applyPatch',
          content: { patch: 'updated' },
          call: { toolCallId: testToolCallId('vendor-1'), status: 'in_progress', title: 'Editing main.ts' },
          metadata: { tauInternal: { kind: 'external-tool', origin: 'external', agentId: 'codex' } },
        },
      }),
    ).toEqual([
      {
        type: 'tool-input-available',
        toolCallId: testToolCallId('call-1'),
        toolName: 'applyPatch',
        input: { patch: 'updated' },
        dynamic: true,
        title: 'Editing main.ts',
        toolMetadata: {
          tau: {
            toolCallId: testToolCallId('vendor-1'),
            title: 'Editing main.ts',
            origin: 'external',
            agentId: 'codex',
          },
        },
      },
    ]);
  });

  it('projects tool errors', () => {
    expect(
      projectAgentHostEvent({
        ...base,
        type: 'message.appended',
        message: {
          id: testMessageId('output-2'),
          role: 'tool-output',
          toolCallId: testToolCallId('call-2'),
          toolName: 'create_file',
          content: { message: 'write failed' },
          isError: true,
        },
      }),
    ).toEqual([
      { type: 'tool-output-error', toolCallId: testToolCallId('call-2'), errorText: 'write failed' },
      { type: 'finish-step' },
      { type: 'start-step' },
    ]);
  });

  it('preserves a durable interruption code for the tool error card', () => {
    const [chunk] = projectAgentHostEvent({
      ...base,
      type: 'message.appended',
      message: {
        id: testMessageId('stopped-output'),
        role: 'tool-output',
        toolCallId: testToolCallId('stopped-call'),
        toolName: 'screenshot',
        content: { errorCode: 'USER_INTERRUPTED', message: 'Interrupted by user.' },
        isError: true,
      },
    });
    expect(chunk).toMatchObject({
      type: 'tool-output-error',
      errorText: '{"errorCode":"USER_INTERRUPTED","message":"Interrupted by user."}',
    });
  });

  it.each([
    [
      'a shell call',
      // eslint-disable-next-line @typescript-eslint/naming-convention -- Codex's own `rawOutput` field names.
      { formatted_output: 'zsh: command not found: dotnet\n', exit_code: 1 },
      'zsh: command not found: dotnet\n\n\nExit code 1',
    ],
    [
      'an MCP call',
      { result: { content: [{ type: 'text', text: 'Computer Use permissions are not granted' }] } },
      'Computer Use permissions are not granted',
    ],
  ])("renders a failed %s's output as text, never as JSON", (_name, content, expected) => {
    const [chunk] = projectAgentHostEvent({
      ...base,
      type: 'message.appended',
      message: {
        id: testMessageId('output-3'),
        role: 'tool-output',
        toolCallId: testToolCallId('call-3'),
        toolName: 'shell',
        content,
        isError: true,
      },
    });
    expect(chunk).toMatchObject({ type: 'tool-output-error', errorText: expected });
  });

  it('opens a self-contained approval part carrying the options the host recorded', () => {
    expect(
      projectAgentHostEvent({
        ...base,
        type: 'interrupt.recorded',
        interruptId: interruptIdSchema.parse('approval-1'),
        phase: 'requested',
        reason: 'write hello.txt',
        payload: {
          kind: 'approval',
          prompt: 'write hello.txt',
          context: {
            toolCall: { toolCallId: testToolCallId('write-1'), title: 'write hello.txt' },
            options: [
              { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
              { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
            ],
          },
        },
      }),
    ).toEqual([
      {
        type: 'tool-input-available',
        toolCallId: testToolCallId('approval-1'),
        toolName: agentApprovalToolName,
        dynamic: true,
        input: {
          interruptId: 'approval-1',
          kind: 'approval',
          prompt: 'write hello.txt',
          request: { title: 'write hello.txt', input: undefined },
          options: [
            { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
            { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
          ],
        },
      },
      { type: 'tool-approval-request', approvalId: 'approval-1', toolCallId: testToolCallId('approval-1') },
    ]);
  });

  it('retains full input and readable elicitation content instead of only an opaque ID', () => {
    const input = { serverName: 'cua_repl', schema: { type: 'object', properties: {} } };
    const [part] = projectAgentHostEvent({
      ...base,
      type: 'interrupt.recorded',
      interruptId: interruptIdSchema.parse('app-permission'),
      phase: 'requested',
      reason: 'Allow elicitation:opaque?',
      payload: {
        prompt: 'Allow elicitation:opaque?',
        context: {
          toolCall: {
            rawInput: input,
            content: [{ type: 'content', content: { type: 'text', text: 'Allow Computer Use to use Tau?' } }],
          },
        },
      },
    });
    expect(part).toMatchObject({
      type: 'tool-input-available',
      input: { request: { title: 'Allow Computer Use to use Tau?', input } },
    });
  });

  it('carries the job a request attaches, and nothing else from its context', () => {
    const [part] = projectAgentHostEvent({
      ...base,
      type: 'interrupt.recorded',
      interruptId: interruptIdSchema.parse('approval-print'),
      phase: 'requested',
      reason: 'Print pyramid.gcode.3mf on Simulated X1C',
      payload: {
        kind: 'approval',
        prompt: 'Print pyramid.gcode.3mf on Simulated X1C',
        context: { requestId: 'req-7f3a', machineId: 'bambu-simulator', fileName: 'pyramid.gcode.3mf', extra: 1 },
      },
    });
    expect(part).toMatchObject({
      type: 'tool-input-available',
      input: {
        interruptId: 'approval-print',
        context: { jobId: 'req-7f3a', machineId: 'bambu-simulator', fileName: 'pyramid.gcode.3mf' },
      },
    });
    expect(parseAgentHostApproval((part as { input: unknown }).input)?.context?.jobId).toBe('req-7f3a');
  });

  it('carries the exact intent a machine action pauses on', () => {
    const context = {
      machineId: 'machine-1',
      componentId: 'controller',
      action: 'run.cancel',
      operationId: 'operation-1',
      label: 'Cancel print',
    };
    const [part] = projectAgentHostEvent({
      ...base,
      type: 'interrupt.recorded',
      interruptId: interruptIdSchema.parse('approval-action'),
      phase: 'requested',
      reason: 'Cancel print on Workshop X1C',
      payload: { kind: 'approval', prompt: 'Cancel print on Workshop X1C', context },
    });
    expect(parseAgentHostApproval((part as { input: unknown }).input)?.context).toStrictEqual(context);
  });

  it('keeps the parameters and version of the intent a machine action pauses on, so the person approves exactly it', () => {
    const [part] = projectAgentHostEvent({
      ...base,
      type: 'interrupt.recorded',
      interruptId: interruptIdSchema.parse('approval-speed'),
      phase: 'requested',
      reason: 'Set speed on Workshop X1C',
      payload: {
        kind: 'approval',
        prompt: 'Set speed ({"ratio":1.5}) on Workshop X1C?',
        context: {
          machineId: 'machine-1',
          componentId: 'speed',
          action: 'level.set',
          operationId: 'operation-2',
          label: 'Set speed',
          intent: { machineId: 'machine-1', version: 2, expectedRunId: 'run-7', parameters: { ratio: 1.5 } },
        },
      },
    });
    expect(parseAgentHostApproval((part as { input: unknown }).input)?.context).toMatchObject({
      parameters: { ratio: 1.5 },
      version: 2,
      expectedRunId: 'run-7',
    });
  });

  it('keeps an intent that saw no run as null, so the approval admits it only while no run is in progress', () => {
    const [part] = projectAgentHostEvent({
      ...base,
      type: 'interrupt.recorded',
      interruptId: interruptIdSchema.parse('approval-light'),
      phase: 'requested',
      reason: 'Chamber light on Workshop X1C',
      payload: {
        kind: 'approval',
        prompt: 'Chamber light ({"on":true}) on Workshop X1C?',
        context: {
          machineId: 'machine-1',
          componentId: 'chamber-light',
          action: 'switch.set',
          operationId: 'operation-3',
          intent: { version: 1, expectedRunId: null, parameters: { on: true } },
        },
      },
    });
    expect(parseAgentHostApproval((part as { input: unknown }).input)?.context).toHaveProperty('expectedRunId', null);
  });

  it('projects a login an external agent is waiting on as facts, not a decision', () => {
    expect(
      projectAgentHostEvent({
        ...base,
        type: 'interrupt.recorded',
        interruptId: interruptIdSchema.parse('login-1'),
        phase: 'requested',
        reason: 'Open the verification page and enter FAKE-CODE.',
        payload: {
          kind: 'external-agent-login',
          agentId: 'codex',
          authMethods: [{ id: 'codex-login', name: 'Log in with Codex', terminalCommand: 'codex login' }],
          url: 'https://example.invalid/device',
          code: 'FAKE-CODE',
        },
      })[0],
    ).toMatchObject({
      type: 'tool-input-available',
      input: {
        interruptId: 'login-1',
        prompt: 'Open the verification page and enter FAKE-CODE.',
        options: [],
        login: {
          agentId: 'codex',
          methods: [{ id: 'codex-login', name: 'Log in with Codex', terminalCommand: 'codex login' }],
          url: 'https://example.invalid/device',
          code: 'FAKE-CODE',
        },
      },
    });
  });

  it('falls back to the durable reason when a host records no structured payload', () => {
    expect(
      projectAgentHostEvent({
        ...base,
        type: 'interrupt.recorded',
        interruptId: interruptIdSchema.parse('approval-2'),
        phase: 'requested',
        reason: 'Write main.scad?',
      }),
    ).toEqual([
      {
        type: 'tool-input-available',
        toolCallId: testToolCallId('approval-2'),
        toolName: agentApprovalToolName,
        dynamic: true,
        input: { interruptId: 'approval-2', kind: 'approval', prompt: 'Write main.scad?', options: [] },
      },
      { type: 'tool-approval-request', approvalId: 'approval-2', toolCallId: testToolCallId('approval-2') },
    ]);
  });

  it('replays a resolved approval as open-then-settle, so a reload leaves nothing pending', () => {
    const interrupt = { type: 'interrupt.recorded', interruptId: interruptIdSchema.parse('approval-3') } as const;
    const replayed = [
      ...projectAgentHostEvent({ ...base, ...interrupt, phase: 'requested', reason: 'Write main.scad?' }),
      ...projectAgentHostEvent({ ...base, ...interrupt, phase: 'resolved', reason: 'approved' }),
    ];

    expect(replayed.map((chunk) => chunk.type)).toEqual([
      'tool-input-available',
      'tool-approval-request',
      'tool-output-available',
    ]);
  });

  it.each([['approved'], ['denied'], ['cancelled']] as const)('settles a %s approval from the log', (outcome) => {
    expect(
      projectAgentHostEvent({
        ...base,
        type: 'interrupt.recorded',
        interruptId: interruptIdSchema.parse('approval-1'),
        phase: 'resolved',
        reason: outcome,
        payload: { outcome },
      }),
    ).toEqual([{ type: 'tool-output-available', toolCallId: testToolCallId('approval-1'), output: { outcome } }]);
  });

  it.each([
    [
      'admitted',
      [
        {
          type: 'start',
          messageId: testMessageId('run-1'),
          messageMetadata: { createdAt: 1_788_220_800_000, status: 'pending' },
        },
      ],
    ],
    ['running', [{ type: 'start-step' }]],
    ['paused', [{ type: 'finish-step' }]],
    [
      'completed',
      [{ type: 'finish', finishReason: 'stop', messageMetadata: { status: 'success', endedAt: 1_788_220_800_000 } }],
    ],
    [
      'failed',
      [
        { type: 'message-metadata', messageMetadata: { endedAt: 1_788_220_800_000 } },
        { type: 'error', errorText: 'gateway refused' },
      ],
    ],
    [
      'cancelled',
      [
        { type: 'message-metadata', messageMetadata: { endedAt: 1_788_220_800_000 } },
        { type: 'abort', reason: 'cancelled' },
      ],
    ],
  ] as const)('projects the %s lifecycle', (state, expected) => {
    expect(
      projectAgentHostEvent({
        ...base,
        type: 'run.lifecycle',
        state,
        ...(state === 'failed' ? { detail: { message: 'gateway refused' } } : {}),
      }),
    ).toEqual(expected);
  });

  it.each([
    {
      code: 'FUNDED_OPERATION_LIMIT',
      status: 429,
      message: 'The funded-operation failsafe is active.',
      category: 'rate_limit',
    },
    {
      code: 'BILLING_RECOVERY_UNAVAILABLE',
      status: 503,
      message: 'Tau is finalizing earlier funded work.',
      category: 'overloaded',
    },
    {
      code: 'PROVIDER_UNAVAILABLE',
      status: 503,
      message: 'The model provider is unavailable.',
      category: 'overloaded',
    },
  ] as const)('projects typed $code failure as a persistent ChatError', ({ code, status, message, category }) => {
    const chunk = projectAgentHostEvent({
      ...base,
      type: 'run.lifecycle',
      state: 'failed',
      detail: { code, message, status },
    }).at(-1);
    if (chunk?.type !== 'error') {
      throw new Error('Expected an error projection');
    }
    expect(JSON.parse(chunk.errorText)).toEqual({
      category,
      title: category === 'rate_limit' ? 'Rate Limit Exceeded' : 'Service Temporarily Unavailable',
      message,
      code,
      httpStatus: status,
    });
  });

  it('carries a credit denial shortfall through to the persisted ChatError', () => {
    const details = {
      requiredCreditAtoms: '4244000',
      availableCreditAtoms: '300000',
      routeId: 'anthropic-claude-astra-5',
    };
    const chunk = projectAgentHostEvent({
      ...base,
      type: 'run.lifecycle',
      state: 'failed',
      detail: {
        code: 'INSUFFICIENT_CREDIT',
        status: 402,
        message: 'Insufficient Tau credit for this model request.',
        details,
      },
    }).at(-1);
    if (chunk?.type !== 'error') {
      throw new Error('Expected an error projection');
    }
    expect(JSON.parse(chunk.errorText)).toEqual({
      category: 'credits',
      title: 'Credit Limit Reached',
      message: 'Insufficient Tau credit for this model request.',
      code: 'INSUFFICIENT_CREDIT',
      httpStatus: 402,
      details,
    });
    expect(parseErrorForPersistence(new Error(chunk.errorText))).toMatchObject({
      category: 'credits',
      code: 'INSUFFICIENT_CREDIT',
      httpStatus: 402,
      details,
    });
  });

  /* The gateway rewrites the provider's in-stream error frame, so the relayed
   * response is still HTTP 200: only the code can say the provider account
   * refused, and the card is keyed on that code. */
  it('should project a provider-account refusal as overloaded with its details, whatever the status', () => {
    const details = { providerId: 'openai', providerCode: 'credit_balance_exhausted', accountOwner: 'tau' };
    const chunk = projectAgentHostEvent({
      ...base,
      type: 'run.lifecycle',
      state: 'failed',
      detail: {
        code: 'PROVIDER_ACCOUNT_EXHAUSTED',
        status: 200,
        message: "The model provider's account is unavailable.",
        details,
      },
    }).at(-1);
    if (chunk?.type !== 'error') {
      throw new Error('Expected an error projection');
    }
    expect(JSON.parse(chunk.errorText)).toEqual({
      category: 'overloaded',
      title: 'Service Temporarily Unavailable',
      message: "The model provider's account is unavailable.",
      code: 'PROVIDER_ACCOUNT_EXHAUSTED',
      httpStatus: 200,
      details,
    });
    expect(parseErrorForPersistence(new Error(chunk.errorText))).toMatchObject({
      category: 'overloaded',
      code: 'PROVIDER_ACCOUNT_EXHAUSTED',
      details,
    });
  });

  /* The same rewrite carries every classified provider failure now, not only an
   * exhausted account: a live stream Vertex cuts on quota arrives as
   * `RATE_LIMITED` behind the relayed 200. Both halves of the table matter —
   * the 200 rows are the cards a mid-stream frame must reach, and the failure
   * statuses beside them are the pre-stream cards this must leave alone. */
  it.each([
    { code: 'RATE_LIMITED', status: 200, category: 'rate_limit' },
    { code: 'RATE_LIMITED', status: 429, category: 'rate_limit' },
    { code: 'UPSTREAM_REJECTED', status: 200, category: 'server' },
    { code: 'UPSTREAM_REJECTED', status: 502, category: 'server' },
    { code: 'PROVIDER_UNAVAILABLE', status: 503, category: 'overloaded' },
    /* The gateway answers this code 503 when it classified the refusal and 502
     * for a body-less provider response; the code names the same card for both,
     * so a 499 or 5xx cut mid-stream reaches it too. */
    { code: 'PROVIDER_UNAVAILABLE', status: 502, category: 'overloaded' },
    { code: 'PROVIDER_UNAVAILABLE', status: 200, category: 'overloaded' },
  ])('should project $code behind HTTP $status as the $category card', ({ code, status, category }) => {
    const chunk = projectAgentHostEvent({
      ...base,
      type: 'run.lifecycle',
      state: 'failed',
      detail: { code, status, message: 'Resource exhausted. Please try again later.' },
    }).at(-1);
    if (chunk?.type !== 'error') {
      throw new Error('Expected an error projection');
    }
    expect(JSON.parse(chunk.errorText)).toMatchObject({ category, code, httpStatus: status });
  });

  it("should carry an external agent's stop details through to the persisted ChatError without a status", () => {
    const details = {
      agentId: 'codex',
      failure: { category: 'limit', title: "You've hit your usage limit.", actions: [] },
    };
    const chunk = projectAgentHostEvent({
      ...base,
      type: 'run.lifecycle',
      state: 'failed',
      detail: { code: 'EXTERNAL_AGENT_LIMIT_REACHED', message: "You've hit your usage limit.", details },
    }).at(-1);
    if (chunk?.type !== 'error') {
      throw new Error('Expected an error projection');
    }
    expect(parseErrorForPersistence(new Error(chunk.errorText))).toEqual({
      category: 'rate_limit',
      title: 'Rate Limit Exceeded',
      message: "You've hit your usage limit.",
      code: 'EXTERNAL_AGENT_LIMIT_REACHED',
      details,
    });
  });

  /*
   * The same code, refused before the adapter classified anything — an
   * admission-time limit carries the code and nothing else. `rateLimit` is the
   * agent-stop card's category, and that card is keyed on the stop details:
   * without them the surface falls through to the bare rate-limit card, which
   * has no "Try again" (R3-F4). A category a card cannot honour is not this
   * projection's to claim.
   */
  it('should project a detail-less agent limit as a generic card', () => {
    const chunk = projectAgentHostEvent({
      ...base,
      type: 'run.lifecycle',
      state: 'failed',
      detail: { code: 'EXTERNAL_AGENT_LIMIT_REACHED', message: "You've hit your usage limit." },
    }).at(-1);
    if (chunk?.type !== 'error') {
      throw new Error('Expected an error projection');
    }
    expect(JSON.parse(chunk.errorText)).toEqual({
      category: 'generic',
      title: 'Error',
      message: "You've hit your usage limit.",
      code: 'EXTERNAL_AGENT_LIMIT_REACHED',
    });
  });

  it('should carry a host failure code that has no status or details', () => {
    const chunk = projectAgentHostEvent({
      ...base,
      type: 'run.lifecycle',
      state: 'failed',
      detail: { code: 'NO_EVICTABLE_HISTORY', message: 'Context is oversized but has no safe history to evict.' },
    }).at(-1);
    if (chunk?.type !== 'error') {
      throw new Error('Expected an error projection');
    }
    expect(JSON.parse(chunk.errorText)).toEqual({
      category: 'generic',
      title: 'Error',
      message: 'Context is oversized but has no safe history to evict.',
      code: 'NO_EVICTABLE_HISTORY',
    });
    /* The code is the only thing that reaches the card's copy: without it the
     * person reads the host's own sentence about evicting history. */
    expect(parseErrorForPersistence(new Error(chunk.errorText))).toMatchObject({
      code: 'NO_EVICTABLE_HISTORY',
      message: chatTooLongMessage,
      raw: chunk.errorText,
    });
  });

  it('falls back to the generic host failure only when the run recorded no reason', () => {
    expect(projectAgentHostEvent({ ...base, type: 'run.lifecycle', state: 'failed' })).toEqual([
      { type: 'message-metadata', messageMetadata: { endedAt: 1_788_220_800_000 } },
      { type: 'error', errorText: 'The agent host failed.' },
    ]);
  });

  it('handles every durable event type and projects unknown ones to nothing', () => {
    const events = [
      {
        ...base,
        type: 'message.appended',
        message: { id: testMessageId('user-1'), role: 'user', content: 'Build it.' },
      },
      {
        ...base,
        type: 'message.envelope-replaced',
        messageId: testMessageId('user-1'),
        replacement: { id: testMessageId('user-1'), role: 'user', content: 'Build it safely.' },
      },
      {
        ...base,
        type: 'history.rewound',
        trigger: 'retry',
        retainedMessageIds: [testMessageId(testMessageId('user-1'))],
      },
      {
        ...base,
        type: 'history.compacted',
        evictedMessageIds: [testMessageId(testMessageId('user-1'))],
        summary: { id: testMessageId('summary-1'), role: 'user', content: 'Prior context.' },
      },
      { ...base, type: 'snapshot-context.refreshed', messageId: testMessageId('snapshot-1'), content: 'new snapshot' },
      {
        ...base,
        type: 'safeguard.recorded',
        safeguardId: 'safe-1',
        action: 'terminate',
        reason: 'limit reached',
      },
      {
        ...base,
        type: 'interrupt.recorded',
        interruptId: interruptIdSchema.parse('interrupt-1'),
        phase: 'requested',
        reason: 'approval needed',
      },
      { ...base, type: 'run.lifecycle', state: 'running' },
      {
        ...base,
        type: 'turn.history-projection-committed',
        retainedMessageIds: [],
        message: { id: testMessageId('turn-1'), role: 'user', content: 'Build it.' },
        context: { version: 1, systemPrompt: 'system', initialMessages: [], postCompactionMessages: [] },
      },
    ] satisfies readonly AgentLogEvent[];

    const projected = events.map((event) => projectAgentHostEvent(event));
    expect(projected).toHaveLength(9);
    expect(projected[1]).toEqual([]);
    expect(projectAgentHostEvent({ ...base, type: 'future.event' } as unknown as AgentLogEvent)).toEqual([]);
  });

  /*
   * FIX-REATTACH-DUP: a reattached rung-2 transcript rendered every assistant
   * turn twice. The projection is not where that happened — replaying the
   * daemon's own log from cursor 0 emits each durable text block once, under an
   * id derived from the message id the log carries. The second copy came from
   * the AI SDK continuing the trailing assistant message on a resume (see
   * the since-deleted `browser-agent-host-transport.ts`, `registerAgentHostRunReset`); this pins
   * the layer it did *not* come from, on the real log.
   */
  it('projects each assistant text of a real daemon log exactly once from cursor 0', () => {
    const events = hexagonalNutLog
      .trim()
      .split('\n')
      .map((line) => parseLogEvent(JSON.parse(line)));
    const chunks = events.flatMap((event) => [...projectAgentHostEvent(event)]);
    const durableTexts = events.flatMap((event) =>
      event.type === 'message.appended' && event.message.role === 'assistant' && Array.isArray(event.message.content)
        ? event.message.content.flatMap((value) =>
            isRecord(value) && value['type'] === 'text' && typeof value['text'] === 'string' ? [value['text']] : [],
          )
        : [],
    );
    const openings = chunks.flatMap((chunk) => (chunk.type === 'text-start' ? [chunk.id] : []));

    expect(events).toHaveLength(92);
    expect(durableTexts).toHaveLength(20);
    expect(chunks.flatMap((chunk) => (chunk.type === 'text-delta' ? [chunk.delta] : []))).toEqual(durableTexts);
    // Each block opens under its own message's id, so no two can collide.
    expect(new Set(openings).size).toBe(openings.length);
  });

  /*
   * `text` is a *content-block* discriminator, never an event type. Counting
   * `"type":"..."` across a log's raw JSON mixes the two and reads as though the
   * log carried `text` events beside `message.appended` — the four-run log's 47
   * `text` occurrences are 29 assistant blocks, 11 inside the committed turn
   * contexts, and 7 in tool output. `agentLogEventSchema` has no `text` member,
   * so `parseLogEvent` over every line is the proof: a durable log carries only
   * completed messages. The streamed deltas (`AgentLiveEvent`) are non-durable
   * and reach the transcript through `projectAgentHostLiveEvent` on the live
   * path alone, which is why a replay never has to reconcile the two.
   */
  it('carries no streamed text events in a real four-run log, only content blocks', () => {
    const events = hexagonalNutFourRunLog
      .trim()
      .split('\n')
      .map((line) => parseLogEvent(JSON.parse(line)));
    const occurrences = [...hexagonalNutFourRunLog.matchAll(/"type":"(?<name>[\w.-]+)"/gu)].filter(
      (match) => match.groups?.['name'] === 'text',
    );

    expect(events).toHaveLength(157);
    expect(new Set(events.map((event) => event.type))).toEqual(
      new Set(['message.appended', 'run.lifecycle', 'safeguard.recorded', 'turn.history-projection-committed']),
    );
    expect(occurrences).toHaveLength(47);
    expect(new Set(events.map((event) => event.runId)).size).toBe(4);
  });
});

describe('latestAcpSessionData', () => {
  it('returns only the newest session record for the active agent', () => {
    const messages: MyUIMessage[] = [
      {
        id: testMessageId('a1'),
        role: 'assistant',
        parts: [
          {
            type: 'data-acp-session',
            data: { type: 'acp-session', id: 's1', agentId: 'codex', commands: [], configOptions: [] },
          },
        ],
      },
      {
        id: testMessageId('a2'),
        role: 'assistant',
        parts: [
          {
            type: 'data-acp-session',
            data: {
              type: 'acp-session',
              id: 's2',
              agentId: 'codex',
              commands: [{ name: '$brep-design', description: 'BRep' }],
              configOptions: [],
            },
          },
        ],
      },
      {
        id: testMessageId('a3'),
        role: 'assistant',
        parts: [
          {
            type: 'data-acp-session',
            data: { type: 'acp-session', id: 's3', agentId: 'claude', commands: [], configOptions: [] },
          },
        ],
      },
    ];

    expect(latestAcpSessionData(messages, 'codex')?.id).toBe('s2');
    expect(latestAcpSessionData(messages, 'missing')).toBeUndefined();
  });
});

describe('projectTurnFinalized', () => {
  /* Exactly what a host writes: `packages/host/src/revisions.ts` appends this
     record to the chat's own log from its settlement, and `parseLogEvent` is
     what the client's log reader validates it with — so the fixture goes
     through it. The browser's worker root emits the same shape from the same
     machines, which is what makes one projection serve both hosts (S9). */
  const record = parseLogEvent({
    ...base,
    type: 'turn.finalized',
    turnId: testTurnId('user-turn-1'),
    runId: storedRunIdSchema.parse('run-1'),
    chatId: testChatId('chat-1'),
    projectId: 'project-1',
    checkoutId: 'live',
    revisionId: 'rev-1',
    branch: 'main',
    changedPaths: ['main.scad'],
    treeId: 'a3c1f0e9b2d4c6e8f0a1b3c5d7e9f1a2b4c6d8e0',
    trigger: 'turn',
    runIds: ['run-1', 'run-2'],
  });

  it('becomes the card the turn on screen carries, in the one schema every host publishes', () => {
    expect(projectTurnFinalized(record)).toEqual({
      type: 'turn.finalized',
      turnId: testTurnId('user-turn-1'),
      runId: 'run-1',
      chatId: testChatId('chat-1'),
      checkoutId: 'live',
      revisionId: 'rev-1',
      branch: 'main',
      changedPaths: ['main.scad'],
      treeId: 'a3c1f0e9b2d4c6e8f0a1b3c5d7e9f1a2b4c6d8e0',
      trigger: 'turn',
      runIds: ['run-1', 'run-2'],
    });
  });

  it('carries a turn that changed nothing without inventing a revision for it', () => {
    const nothing = parseLogEvent({
      ...base,
      type: 'turn.finalized',
      turnId: testTurnId('user-turn-2'),
      runId: 'run-3',
      chatId: testChatId('chat-1'),
      projectId: 'project-1',
      changedPaths: [],
      trigger: 'turn',
      runIds: ['run-3'],
    });
    const card = projectTurnFinalized(nothing);
    expect(card?.revisionId).toBeUndefined();
    expect(card?.changedPaths).toEqual([]);
  });

  it('sets aside a stored revision or tree id that is not one, and keeps the rest of the card (ID3)', () => {
    const unreadable = parseLogEvent({
      ...base,
      type: 'turn.finalized',
      turnId: testTurnId('user-turn-5'),
      runId: 'run-6',
      chatId: testChatId('chat-1'),
      projectId: 'project-1',
      checkoutId: 'live',
      revisionId: '-not a revision',
      changedPaths: ['main.scad'],
      treeId: 'tree-1',
      trigger: 'turn',
      runIds: ['run-6'],
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const card = projectTurnFinalized(unreadable);
    expect(card?.revisionId).toBeUndefined();
    expect(card?.treeId).toBeUndefined();
    expect(card?.changedPaths).toEqual(['main.scad']);
    expect(warn).toHaveBeenCalledWith(
      '[chat] A settled turn names a revisionId and treeId this build does not read; it is dropped from the turn.',
    );
    warn.mockRestore();
  });

  it('sets aside a stored checkout id that is not one, and keeps the rest of each settlement (ID3)', () => {
    const settled = {
      ...base,
      turnId: testTurnId('user-turn-6'),
      runId: 'run-7',
      chatId: testChatId('chat-1'),
      checkoutId: '../not a checkout',
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const card = projectTurnFinalized(
      parseLogEvent({
        ...settled,
        type: 'turn.finalized',
        projectId: 'project-1',
        changedPaths: ['main.scad'],
        trigger: 'turn',
        runIds: ['run-7'],
      }),
    );
    expect(card?.checkoutId).toBeUndefined();
    expect(card?.changedPaths).toEqual(['main.scad']);
    expect(projectTurnSettlement(parseLogEvent({ ...settled, type: 'turn.conflicted' }))).toMatchObject({
      type: 'turn.conflicted',
      checkoutId: undefined,
    });
    expect(warn).toHaveBeenCalledWith(
      '[chat] A settled turn names a checkoutId this build does not read; it is dropped from the turn.',
    );
    warn.mockRestore();
  });

  it('renders no transcript chunk of its own, and reads nothing out of another record', () => {
    expect(projectAgentHostEvent(record)).toEqual([]);
    expect(projectTurnFinalized({ ...base, type: 'run.lifecycle', state: 'completed' })).toBe(undefined);
  });

  it('renders no chunk for the two sibling outcomes either', () => {
    const conflicted = parseLogEvent({
      ...base,
      type: 'turn.conflicted',
      turnId: testTurnId('user-turn-3'),
      runId: 'run-4',
      chatId: testChatId('chat-1'),
    });
    const failed = parseLogEvent({
      ...base,
      type: 'turn.failed',
      turnId: testTurnId('user-turn-4'),
      runId: 'run-5',
      chatId: testChatId('chat-1'),
      reason: 'The turn ended before it recorded a revision.',
    });
    expect(projectAgentHostEvent(conflicted)).toEqual([]);
    expect(projectAgentHostEvent(failed)).toEqual([]);
  });

  /* The page phrases a failed turn from its code (P4, E5); a reload that
     rebuilt the settlement without it would show the generic sentence for a
     failure the live page had named. */
  it('carries a failed turn’s code through a replayed settlement', () => {
    const failed = parseLogEvent({
      ...base,
      type: 'turn.failed',
      turnId: testTurnId('user-turn-4'),
      runId: 'run-5',
      chatId: testChatId('chat-1'),
      reason: 'The checkout could not record its earlier edits before the turn.',
      code: 'BASE_CUT_FAILED',
    });
    expect(projectTurnSettlement(failed)).toMatchObject({ type: 'turn.failed', code: 'BASE_CUT_FAILED' });
  });
});

describe('external tool-call chunks', () => {
  const externalMetadata = { tauInternal: { kind: 'external-tool', origin: 'external', agentId: 'codex' } } as const;
  const chunksOf = (message: unknown, blocks?: AgentHostLiveBlocks): readonly UIMessageChunk[] =>
    projectAgentHostEvent({ ...base, type: 'message.appended', message } as AgentLogEvent, blocks);

  it("marks every external call dynamic, and carries the emitter's own facts", () => {
    const [chunk] = chunksOf({
      id: testMessageId('external-input'),
      role: 'tool-input',
      toolCallId: testToolCallId('call-1'),
      toolName: 'listFiles',
      call: {
        toolCallId: testToolCallId('list-1'),
        kind: 'read',
        title: 'List files',
        status: 'pending',
        nativeName: 'listFiles',
      },
      content: { path: '.' },
      metadata: externalMetadata,
    });

    expect(chunk).toMatchObject({
      type: 'tool-input-available',
      toolName: 'listFiles',
      dynamic: true,
      title: 'List files',
      toolMetadata: { tau: { kind: 'read', nativeName: 'listFiles', origin: 'external', agentId: 'codex' } },
    });
  });

  it('leaves no external tool chunk static, whatever the row carries', () => {
    const rows = [
      {
        role: 'tool-input',
        toolCallId: testToolCallId('a'),
        toolName: 'shell',
        content: {},
        metadata: externalMetadata,
      },
      {
        role: 'tool-input',
        toolCallId: testToolCallId('b'),
        toolName: 'ls -la',
        call: { toolCallId: testToolCallId('b') },
        content: {},
        metadata: externalMetadata,
      },
      {
        role: 'tool-output',
        toolCallId: testToolCallId('a'),
        toolName: 'shell',
        content: {},
        isError: false,
        metadata: externalMetadata,
      },
      {
        role: 'tool-output',
        toolCallId: testToolCallId('b'),
        toolName: 'ls -la',
        content: 'boom',
        isError: true,
        metadata: externalMetadata,
      },
    ];
    const chunks = rows.flatMap((row, index) => [...chunksOf({ id: `external-${String(index)}`, ...row })]);
    const toolChunks = chunks.filter((chunk) => chunk.type.startsWith('tool-'));

    expect(toolChunks).toHaveLength(4);
    /* This is what makes the red unknown-part card unreachable by construction:
     * with `dynamic` set, no `tool-${title}` part type can ever be minted. */
    expect(toolChunks.every((chunk) => 'dynamic' in chunk && chunk.dynamic === true)).toBe(true);
  });

  it("keeps Tau's own call static, and still carries its kind", () => {
    const [chunk] = chunksOf({
      id: testMessageId('tau-input'),
      role: 'tool-input',
      toolCallId: testToolCallId('call-2'),
      toolName: 'list_directory',
      call: { toolCallId: testToolCallId('call-2'), kind: 'read', nativeName: 'list_directory' },
      content: { path: '.' },
    });

    expect(chunk).toMatchObject({ type: 'tool-input-available', toolName: 'list_directory' });
    expect(chunk).not.toHaveProperty('dynamic');
    expect(chunk).toMatchObject({ toolMetadata: { tau: { kind: 'read', nativeName: 'list_directory' } } });
  });

  it.each([false, true])(
    'merges sparse results (isError=%s) without leaking facts or retaining replaced content',
    (isError) => {
      const blocks: AgentHostLiveBlocks = new Map();
      const input = {
        id: testMessageId('input'),
        role: 'tool-input',
        toolCallId: testToolCallId('shared-id'),
        toolName: 'shell',
        call: {
          toolCallId: testToolCallId('vendor-id'),
          title: 'Run script',
          content: [{ type: 'text', text: 'Old content' }],
        },
        content: { command: 'script' },
        metadata: externalMetadata,
      } as const;
      const output = {
        id: testMessageId('output'),
        role: 'tool-output',
        toolCallId: testToolCallId('shared-id'),
        toolName: 'shell',
        call: { toolCallId: testToolCallId('vendor-id'), status: isError ? 'failed' : 'completed', content: [] },
        content: 'Captured output',
        isError,
        metadata: externalMetadata,
      } as const;
      projectAgentHostEvent({ ...base, type: 'message.appended', message: input }, blocks);
      const [sameRun] = projectAgentHostEvent({ ...base, type: 'message.appended', message: output }, blocks);
      expect(sameRun).toMatchObject({
        type: isError ? 'tool-output-error' : 'tool-output-available',
        ...(isError ? { errorText: 'Captured output' } : { output: 'Captured output' }),
        toolMetadata: {
          tau: {
            toolCallId: testToolCallId('vendor-id'),
            title: 'Run script',
            status: isError ? 'failed' : 'completed',
            content: [],
          },
        },
      });
      const { call: _call, ...outputWithoutCall } = output;
      const [otherRun] = projectAgentHostEvent(
        {
          ...base,
          runId: storedRunIdSchema.parse('another-run'),
          type: 'message.appended',
          message: outputWithoutCall,
        },
        blocks,
      );
      expect(otherRun).toMatchObject({
        toolMetadata: {
          tau: { origin: 'external', agentId: 'codex' },
        },
      });
      expect(otherRun).not.toHaveProperty('toolMetadata.tau.title');
      expect(otherRun).not.toHaveProperty('toolMetadata.tau.toolCallId');
      const [otherCall] = projectAgentHostEvent(
        {
          ...base,
          type: 'message.appended',
          message: { ...outputWithoutCall, toolCallId: testToolCallId('another-call') },
        },
        blocks,
      );
      expect(otherCall).not.toHaveProperty('toolMetadata.tau.title');
      expect(otherCall).not.toHaveProperty('toolMetadata.tau.toolCallId');
    },
  );

  it.each(['codex', 'grok', 'claude'])(
    'keeps a normalized %s Tau MCP call on one dynamic SDK identity',
    async (agentId) => {
      const blocks: AgentHostLiveBlocks = new Map();
      /* Each adapter spells the native name its own way; durable Claude rows from
       * before the host canonicalised it carry `mcp__tau__screenshot`. */
      const nativeName = agentId === 'codex' ? 'screenshot' : agentId === 'claude' ? 'mcp__tau__screenshot' : undefined;
      const metadata = {
        tauInternal: { kind: 'external-tool', origin: 'external', agentId, presentation: 'tau-mcp' },
      } as const;
      const [input] = chunksOf(
        {
          id: testMessageId('tau-mcp-input'),
          role: 'tool-input',
          toolCallId: testToolCallId('call-mcp'),
          toolName: 'screenshot',
          call: {
            toolCallId: testToolCallId('vendor-call'),
            kind: 'execute',
            ...(nativeName === undefined ? {} : { nativeName }),
            content: [{ type: 'content', content: { type: 'image', mimeType: 'image/png', data: 'cHJldmlldw==' } }],
          },
          content: { targetFile: 'main.ts', angles: ['isometric'] },
          metadata,
        },
        blocks,
      );
      const [output] = chunksOf(
        {
          id: testMessageId('tau-mcp-output'),
          role: 'tool-output',
          toolCallId: testToolCallId('call-mcp'),
          toolName: 'screenshot',
          content: { images: [{ view: 'isometric', dataUrl: 'data:image/webp;base64,AQ==' }] },
          isError: false,
          call: {
            toolCallId: testToolCallId('vendor-call'),
            kind: 'execute',
            ...(nativeName === undefined ? {} : { nativeName }),
          },
          metadata,
        },
        blocks,
      );

      expect(input).toMatchObject({ type: 'tool-input-available', toolName: 'screenshot' });
      expect(input).toHaveProperty('dynamic', true);
      expect(input).toMatchObject({
        toolMetadata: { tau: { origin: 'external', agentId, presentation: 'tau-mcp' } },
      });
      expect(output).toMatchObject({ type: 'tool-output-available', output: { images: [{ view: 'isometric' }] } });
      expect(output).toHaveProperty('dynamic', true);
      let parts: MyUIMessage['parts'] = [];
      const stream = new ReadableStream<UIMessageChunk>({
        start(controller) {
          controller.enqueue(input);
          controller.enqueue(output);
          controller.close();
        },
      });
      for await (const message of readUIMessageStream<MyUIMessage>({ stream })) {
        parts = message.parts;
      }
      expect(parts.filter((part) => part.type === 'dynamic-tool')).toHaveLength(1);
      expect(parts.find((part) => part.type === 'dynamic-tool')).toMatchObject({
        type: 'dynamic-tool',
        state: 'output-available',
        toolMetadata: {
          tau: {
            toolCallId: testToolCallId('vendor-call'),
            origin: 'external',
            agentId,
            presentation: 'tau-mcp',
            nativeName: 'screenshot',
            content: [{ type: 'content', content: { type: 'image', mimeType: 'image/png', data: 'cHJldmlldw==' } }],
          },
        },
      });
    },
  );
});

describe('external attribution', () => {
  const base = {
    version: 1,
    leaderEpoch: 'epoch-1',
    sequence: 1,
    recordedAt: '2026-01-01T00:00:00.000Z',
    runId: storedRunIdSchema.parse('run-1'),
  } as const;

  /*
   * V6. The vendor's own token report reaches the same `data-usage` part a Tau
   * turn produces, with no Tau operation — Tau did not sell this turn — and the
   * agent named so the reader knows the missing charge is a fact.
   */
  it('carries the external agent and the model it ran on, with no Tau operation', () => {
    const chunks = projectAgentHostEvent({
      ...base,
      type: 'message.appended',
      message: {
        id: testMessageId('assistant-ext'),
        role: 'assistant',
        content: [{ type: 'text', text: 'Done.' }],
        metadata: {
          model: 'gpt-5.3-codex',
          responseModel: 'gpt-5.3-codex',
          usage: {
            input: 1200,
            output: 300,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 1500,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
          tauInternal: {
            kind: 'external-tool',
            origin: 'external',
            agentId: 'codex',
            vendorCost: { amount: 0.01, currency: 'USD', reportedBy: 'codex' },
          },
        },
      },
    });

    expect(chunks).toContainEqual({
      type: 'data-usage',
      id: 'assistant-ext:usage',
      data: {
        type: 'usage',
        id: 'assistant-ext:usage',
        agent: 'codex',
        model: 'gpt-5.3-codex',
        inputTokens: 1200,
        outputTokens: 300,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
    });
  });

  /* B4 R2: the catalog price the model row quotes never becomes a charge, so
   * the projection drops `usage.cost.*` entirely and carries the operation the
   * account's own receipt answers for instead. */
  it('carries the funded operation identity and no priced field', () => {
    const chunks = projectAgentHostEvent({
      ...base,
      type: 'message.appended',
      message: {
        id: testMessageId('assistant-funded'),
        role: 'assistant',
        content: [{ type: 'text', text: 'Done.' }],
        metadata: {
          model: 'openai-gpt-5.5',
          usage: {
            input: 10,
            output: 4,
            reasoning: 3,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 14,
            cost: { input: 9.99, output: 9.99, cacheRead: 0, cacheWrite: 0, total: 19.98 },
          },
          tauInternal: {
            kind: 'billing-invocation',
            attemptId: 'att_funded',
            operationId: 'op_funded',
            status: 'pending',
          },
        },
      },
    });

    expect(chunks).toContainEqual({
      type: 'data-usage',
      id: 'assistant-funded:usage',
      data: {
        type: 'usage',
        id: 'assistant-funded:usage',
        model: 'openai-gpt-5.5',
        inputTokens: 10,
        outputTokens: 4,
        reasoningTokens: 3,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        operationId: 'op_funded',
        attemptId: 'att_funded',
        billingStatus: 'pending',
      },
    });
    expect(JSON.stringify(chunks)).not.toContain('9.99');
  });

  it("leaves a Tau turn's usage unattributed", () => {
    const chunks = projectAgentHostEvent({
      ...base,
      type: 'message.appended',
      message: {
        id: testMessageId('assistant-tau'),
        role: 'assistant',
        content: [{ type: 'text', text: 'Done.' }],
        metadata: {
          model: 'openai-gpt-5.5',
          usage: {
            input: 1,
            output: 1,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 2,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.01 },
          },
        },
      },
    });

    const usage = chunks.find((chunk) => chunk.type === 'data-usage');
    expect(usage).toBeDefined();
    expect(usage && 'data' in usage ? usage.data : {}).not.toHaveProperty('agent');
  });

  /* The banner reads the requester from the record, so the projection has to
   * carry it out of the durable interrupt payload. */
  it('projects the agent that raised a durable interrupt', () => {
    const [request] = projectAgentHostEvent({
      ...base,
      type: 'interrupt.recorded',
      interruptId: interruptIdSchema.parse('interrupt-1'),
      phase: 'requested',
      reason: 'write hello.txt',
      payload: {
        kind: 'approval',
        prompt: 'write hello.txt',
        agentId: 'claude',
        context: { options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }] },
      },
    });

    expect(request).toMatchObject({
      type: 'tool-input-available',
      input: { agentId: 'claude', options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }] },
    });
  });
});

/* W9: a transcript rebuilt from the log has to render the same attachment the
   composer sent, whether the row references the bytes (`file-ref`) or still
   inlines them (the legacy `image` arm, D14). */
describe('projectAgentHostUserMessage attachments', () => {
  const attachmentHash = 'd'.repeat(64);

  it("should round-trip a composed message's geometry references through the host log", () => {
    const reference = {
      resource: { kind: 'workspace-file', path: 'gears/main.ts' },
      target: { kind: 'component', componentId: 'component:sun_gear', label: 'Sun gear', componentKind: 'part' },
    } as const;
    const recorded = userProviderMessageOf([
      buildUserMessage({ text: 'Widen @cad[gears/main.ts#component:sun_gear]', references: [reference] }),
    ]);
    expect(recorded.metadata).toEqual({ references: [reference] });
    expect(projectAgentHostUserMessage(userProviderMessageSchema.parse(recorded)).metadata?.references).toEqual([
      reference,
    ]);
  });

  it('should round-trip a file-ref image block to its attachment file part', () => {
    const message = projectAgentHostUserMessage({
      id: testMessageId('user-image-ref'),
      role: 'user',
      content: [
        { type: 'text', text: 'Match this.' },
        { type: 'file-ref', path: `attachments/${attachmentHash}.png`, mimeType: 'image/png', byteLength: 1234 },
      ],
    });

    expect(message.parts).toEqual([
      { type: 'text', text: 'Match this.' },
      {
        type: 'file',
        mediaType: 'image/png',
        url: `attachments/${attachmentHash}.png`,
        providerMetadata: { common: { byteLength: 1234 } },
      },
    ]);
  });

  it('should round-trip a file-ref document block with its filename', () => {
    const message = projectAgentHostUserMessage({
      id: testMessageId('user-document-ref'),
      role: 'user',
      content: [
        {
          type: 'file-ref',
          path: `attachments/${attachmentHash}.pdf`,
          mimeType: 'application/pdf',
          byteLength: 20_480,
          filename: 'bracket-spec.pdf',
        },
      ],
    });

    expect(message.parts).toEqual([
      {
        type: 'file',
        mediaType: 'application/pdf',
        url: `attachments/${attachmentHash}.pdf`,
        filename: 'bracket-spec.pdf',
        providerMetadata: { common: { byteLength: 20_480 } },
      },
    ]);
  });

  /* P29: the size is optional in the durable row, so the part it projects to
     carries no `providerMetadata` at all rather than a fabricated zero. W13
     renders that as an unknown size. */
  it('should round-trip a file-ref block that names no byte length, without provider metadata', () => {
    const message = projectAgentHostUserMessage({
      id: testMessageId('user-sizeless-ref'),
      role: 'user',
      content: [{ type: 'file-ref', path: `attachments/${attachmentHash}.pdf`, mimeType: 'application/pdf' }],
    });

    expect(message.parts).toEqual([
      { type: 'file', mediaType: 'application/pdf', url: `attachments/${attachmentHash}.pdf` },
    ]);
  });

  it('should still re-synthesize a data URL from a legacy inline image block', () => {
    const message = projectAgentHostUserMessage({
      id: testMessageId('user-legacy-image'),
      role: 'user',
      content: [{ type: 'image', mimeType: 'image/png', data: 'AAAA' }],
    });

    expect(message.parts).toEqual([{ type: 'file', mediaType: 'image/png', url: 'data:image/png;base64,AAAA' }]);
  });

  it('should drop a file-ref block whose path is not a resolvable attachment', () => {
    const message = projectAgentHostUserMessage({
      id: testMessageId('user-bad-ref'),
      role: 'user',
      content: [
        { type: 'text', text: 'Still readable.' },
        { type: 'file-ref', path: '../escape.png', mimeType: 'image/png', byteLength: 1 },
      ],
    });

    expect(message.parts).toEqual([{ type: 'text', text: 'Still readable.' }]);
  });
});

describe('chat activity indicator closeout: projection seams', () => {
  type AnyEvent = AgentLogEvent | AgentLiveEvent;
  const external = { tauInternal: { origin: 'external', agentId: 'codex' } } as const;
  const checkpoint = { tauInternal: { kind: 'stream-checkpoint', streamState: 'checkpoint' } } as const;

  const reduce = async (events: readonly AnyEvent[]): Promise<{ message?: MyUIMessage; error?: unknown }> => {
    const blocks = new Map();
    const chunks = events.flatMap((event) =>
      'leaderEpoch' in event ? projectAgentHostEvent(event, blocks) : projectAgentHostLiveEvent(event, blocks),
    );
    const stream = new ReadableStream<UIMessageChunk>({
      start(controller) {
        for (const chunk of chunks) {
          controller.enqueue(chunk);
        }
        controller.close();
      },
    });
    let message: MyUIMessage | undefined;
    let error: unknown;
    for await (const next of readUIMessageStream<MyUIMessage>({
      stream,
      onError: (reason) => {
        error ??= reason;
      },
    })) {
      message = next;
    }
    return { message, error };
  };

  const live = (event: Record<string, unknown>): AgentLiveEvent =>
    // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- compact live-event fixtures
    ({ chatId: testChatId('chat'), runId: base.runId, ...event }) as AgentLiveEvent;
  const lifecycle = (state: 'admitted' | 'running' | 'paused'): AgentLogEvent => ({
    ...base,
    type: 'run.lifecycle',
    state,
  });
  const interrupt = (phase: 'requested' | 'resolved'): AgentLogEvent =>
    // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- compact interrupt fixture
    ({
      ...base,
      type: 'interrupt.recorded',
      interruptId: interruptIdSchema.parse('int-1'),
      phase,
      reason: phase === 'requested' ? 'Run npm test?' : 'approved',
      payload:
        phase === 'requested'
          ? { kind: 'approval', prompt: 'Run npm test?', agentId: 'codex' }
          : { outcome: 'approved' },
    }) as AgentLogEvent;
  const acpThought = (thinking: string, streamState: 'checkpoint' | 'final'): AgentLogEvent => ({
    ...base,
    type: 'message.appended',
    message: {
      id: testMessageId('thought-1'),
      role: 'assistant',
      content: [{ type: 'thinking', thinking }],
      metadata: { tauInternal: { ...external.tauInternal, streamState } },
    },
  });
  const states = (message: MyUIMessage | undefined): string[] =>
    (message?.parts ?? []).map((part) => `${part.type}:${String(Reflect.get(part, 'state') ?? '-')}`);

  it.each(['grok', 'codex'])(
    'keeps %s tool identity across an approval pause and input refinement',
    async (agentId) => {
      const input = {
        id: testMessageId('screenshot-input'),
        role: 'tool-input',
        toolCallId: testToolCallId('screenshot-call'),
        toolName: 'screenshot',
        content: { targetFile: 'main.py', angles: ['front', 'back', 'right', 'left', 'top', 'bottom'] },
        metadata: { tauInternal: { origin: 'external', agentId, presentation: 'tau-mcp' } },
      } as const;
      const result = await reduce([
        lifecycle('admitted'),
        lifecycle('running'),
        { ...base, type: 'message.appended', message: input },
        interrupt('requested'),
        lifecycle('paused'),
        interrupt('resolved'),
        lifecycle('running'),
        { ...base, type: 'message.envelope-replaced', messageId: input.id, replacement: input },
        {
          ...base,
          type: 'message.appended',
          message: {
            ...input,
            id: testMessageId('screenshot-output'),
            role: 'tool-output',
            content: { images: [] },
            isError: false,
          },
        },
      ]);

      expect(result.error).toBeUndefined();
      const calls = result.message?.parts.filter(
        (part) => part.type === 'dynamic-tool' && part.toolCallId === input.toolCallId,
      );
      expect(calls).toEqual([expect.objectContaining({ state: 'output-available', output: { images: [] } })]);
    },
  );

  it('should resume a checkpointed ACP thought after an approval pause without a reducer error', async () => {
    const thought = { messageId: testMessageId('thought-1'), contentIndex: 0 };
    const result = await reduce([
      lifecycle('admitted'),
      lifecycle('running'),
      live({ ...thought, type: 'thinking-start' }),
      live({ ...thought, type: 'thinking-delta', delta: 'Plan' }),
      acpThought('Plan', 'checkpoint'),
      interrupt('requested'),
      lifecycle('paused'),
      interrupt('resolved'),
      lifecycle('running'),
      live({ ...thought, type: 'thinking-delta', delta: ' more', offset: 4 }),
      acpThought('Plan more', 'final'),
    ]);

    expect(result.error).toBeUndefined();
    const reasoning = result.message?.parts.filter((part) => part.type === 'reasoning');
    expect(reasoning?.map((part) => [part.text, part.state])).toEqual([['Plan more', 'done']]);
  });

  it('should keep a native thought open through a checkpoint prestart row and close it on its live end', async () => {
    const thought = { messageId: testMessageId('run-1'), contentIndex: 0 };
    const result = await reduce([
      lifecycle('admitted'),
      lifecycle('running'),
      live({ ...thought, type: 'thinking-start', timestamp: 1000 }),
      live({ ...thought, type: 'thinking-delta', delta: 'Plan' }),
      {
        ...base,
        type: 'message.appended',
        message: {
          id: testMessageId('run-1'),
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'Plan' },
            { type: 'toolCall', id: 'call-1', name: 'read_file', arguments: { path: 'a.ts' } },
          ],
          metadata: { ...checkpoint, reasoningTimings: [{ contentIndex: 0, startedAtMs: 1000 }] },
        },
      },
      live({ ...thought, type: 'thinking-end', content: 'Plan', timestamp: 9000 }),
    ]);

    expect(result.error).toBeUndefined();
    const reasoning = result.message?.parts.find((part) => part.type === 'reasoning');
    expect(reasoning?.state).toBe('done');
    expect(reasoning && getReasoningEndedAtMs(reasoning)).toBe(9000);
    expect(states(result.message)).toContain('reasoning:done');
  });

  it('should keep later text of a checkpoint prestart row on reattach', async () => {
    const assistant = (
      text: string,
      metadata?: typeof checkpoint,
    ): Extract<AgentLogEvent, { type: 'message.appended' }>['message'] => ({
      id: testMessageId('run-1'),
      role: 'assistant',
      content: [
        { type: 'text', text },
        { type: 'toolCall', id: 'call-1', name: 'read_file', arguments: { path: 'a.ts' } },
      ],
      ...(metadata ? { metadata } : {}),
    });
    const result = await reduce([
      lifecycle('admitted'),
      lifecycle('running'),
      { ...base, type: 'message.appended', message: assistant('Hello', checkpoint) },
      live({ messageId: testMessageId('run-1'), contentIndex: 0, type: 'text-delta', delta: ' world', offset: 5 }),
      {
        ...base,
        type: 'message.envelope-replaced',
        messageId: testMessageId('run-1'),
        replacement: assistant('Hello world'),
      },
    ]);

    const text = result.message?.parts.find((part) => part.type === 'text');
    expect(text?.type === 'text' ? [text.text, text.state] : undefined).toEqual(['Hello world', 'done']);
  });
});

describe('chat activity indicator resting block: text rest on the part', () => {
  type AnyEvent = AgentLogEvent | AgentLiveEvent;
  const external = { origin: 'external', agentId: 'codex' } as const;
  const block = { messageId: testMessageId('text-1'), contentIndex: 0 };

  const live = (event: Record<string, unknown>): AgentLiveEvent =>
    // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- compact live-event fixtures
    ({ chatId: testChatId('chat'), runId: base.runId, ...block, ...event }) as AgentLiveEvent;
  const acpText = (
    text: string,
    streamState: 'checkpoint' | 'final',
    type: 'message.appended' | 'message.envelope-replaced' = 'message.appended',
  ): AgentLogEvent => {
    const message = {
      id: testMessageId('text-1'),
      role: 'assistant',
      content: [{ type: 'text', text }],
      metadata: { tauInternal: { ...external, streamState } },
    } as const;
    return type === 'message.appended'
      ? { ...base, type, message }
      : { ...base, type, messageId: testMessageId('text-1'), replacement: message };
  };
  const acpThought = (thinking: string): AgentLogEvent => ({
    ...base,
    type: 'message.appended',
    message: {
      id: testMessageId('thought-1'),
      role: 'assistant',
      content: [{ type: 'thinking', thinking }],
      metadata: { tauInternal: { ...external, streamState: 'checkpoint' } },
    },
  });

  const reduce = async (events: readonly AnyEvent[]): Promise<{ message?: MyUIMessage; error?: unknown }> => {
    const blocks = new Map();
    const chunks = events.flatMap((event) =>
      'leaderEpoch' in event ? projectAgentHostEvent(event, blocks) : projectAgentHostLiveEvent(event, blocks),
    );
    const stream = new ReadableStream<UIMessageChunk>({
      start(controller) {
        for (const chunk of chunks) {
          controller.enqueue(chunk);
        }
        controller.close();
      },
    });
    let message: MyUIMessage | undefined;
    let error: unknown;
    for await (const next of readUIMessageStream<MyUIMessage>({
      stream,
      onError: (reason) => {
        error ??= reason;
      },
    })) {
      message = next;
    }
    return { message, error };
  };

  const textFacts = (message: MyUIMessage | undefined): unknown =>
    message?.parts.flatMap((part) =>
      part.type === 'text' ? [[part.text, part.state, part.providerMetadata?.['common']?.['streamState']]] : [],
    );

  const paragraph = 'The reference shows two broad finger scallops.';
  const opening: AnyEvent[] = [
    { ...base, type: 'run.lifecycle', state: 'admitted' },
    { ...base, type: 'run.lifecycle', state: 'running' },
    live({ type: 'text-start' }),
    live({ type: 'text-delta', delta: paragraph, offset: 0 }),
  ];

  it('marks a text block resting when its checkpoint row lands and nothing follows (timeline rows 80–81)', async () => {
    const result = await reduce([
      ...opening,
      acpText(paragraph, 'checkpoint'),
      acpText(paragraph, 'checkpoint', 'message.envelope-replaced'),
    ]);

    expect(result.error).toBeUndefined();
    expect(textFacts(result.message)).toEqual([[paragraph, 'streaming', 'checkpoint']]);
  });

  it('marks the block live again on the next delta that adds bytes', async () => {
    const result = await reduce([
      ...opening,
      acpText(paragraph, 'checkpoint'),
      live({ type: 'text-delta', delta: ' More.', offset: paragraph.length }),
    ]);

    expect(result.error).toBeUndefined();
    expect(textFacts(result.message)).toEqual([[`${paragraph} More.`, 'streaming', 'live']]);
  });

  it('leaves a resting block resting when a stale live frame repeats covered bytes (G06)', () => {
    const blocks = new Map();
    for (const event of [...opening, acpText(paragraph, 'checkpoint')]) {
      if ('leaderEpoch' in event) {
        projectAgentHostEvent(event, blocks);
      } else {
        projectAgentHostLiveEvent(event, blocks);
      }
    }

    expect(projectAgentHostLiveEvent(live({ type: 'text-delta', delta: paragraph, offset: 0 }), blocks)).toEqual([]);
  });

  it('flips to resting for one gap when a checkpoint row lands after a resumed delta, then back to live (G07)', async () => {
    const result = await reduce([
      ...opening,
      live({ type: 'text-delta', delta: ' More.', offset: paragraph.length }),
      acpText(paragraph, 'checkpoint'),
    ]);
    expect(result.error).toBeUndefined();
    expect(textFacts(result.message)).toEqual([[`${paragraph} More.`, 'streaming', 'checkpoint']]);

    const resumed = await reduce([
      ...opening,
      live({ type: 'text-delta', delta: ' More.', offset: paragraph.length }),
      acpText(paragraph, 'checkpoint'),
      live({ type: 'text-delta', delta: ' Again.', offset: paragraph.length + 6 }),
    ]);
    expect(resumed.error).toBeUndefined();
    expect(textFacts(resumed.message)).toEqual([[`${paragraph} More. Again.`, 'streaming', 'live']]);
  });

  it('opens a replayed checkpoint row as resting when no live frame preceded it (F4 reload)', async () => {
    const result = await reduce([
      { ...base, type: 'run.lifecycle', state: 'admitted' },
      { ...base, type: 'run.lifecycle', state: 'running' },
      acpText(paragraph, 'checkpoint'),
    ]);

    expect(result.error).toBeUndefined();
    expect(textFacts(result.message)).toEqual([[paragraph, 'streaming', 'checkpoint']]);
  });

  it('stamps nothing on a thought checkpoint and nothing on a final text row', async () => {
    const result = await reduce([
      ...opening,
      acpThought('**Refining blade geometry**'),
      acpText(paragraph, 'final', 'message.envelope-replaced'),
    ]);

    expect(result.error).toBeUndefined();
    const reasoning = result.message?.parts.find((part) => part.type === 'reasoning');
    expect(reasoning?.providerMetadata?.['common']?.['streamState']).toBeUndefined();
    expect(textFacts(result.message)).toEqual([[paragraph, 'done', undefined]]);
  });

  it('guard: a native prestart checkpoint row on a block its live end already closed emits nothing', () => {
    const blocks = new Map();
    const native = { messageId: testMessageId('run-1'), contentIndex: 0 };
    for (const event of [
      live({ ...native, type: 'text-start' }),
      live({ ...native, type: 'text-delta', delta: 'Hello', offset: 0 }),
      live({ ...native, type: 'text-end', content: 'Hello' }),
    ]) {
      projectAgentHostLiveEvent(event, blocks);
    }

    expect(
      projectAgentHostEvent(
        {
          ...base,
          type: 'message.appended',
          message: {
            id: testMessageId('run-1'),
            role: 'assistant',
            content: [
              { type: 'text', text: 'Hello' },
              { type: 'toolCall', id: 'call-1', name: 'read_file', arguments: { path: 'a.ts' } },
            ],
            metadata: { tauInternal: { kind: 'stream-checkpoint', streamState: 'checkpoint' } },
          },
        },
        blocks,
      ),
    ).toEqual([]);
  });
});

it.each(['commentary', 'final_answer', 'partial_answer', 'future_phase', undefined])(
  'should preserve phase %s through live/checkpoint reconciliation and reload into the activity cue',
  async (phase) => {
    const identity = {
      chatId: testChatId('chat'),
      runId: base.runId,
      messageId: testMessageId('phase-message'),
      contentIndex: 0,
    };
    const live: AgentLiveEvent[] = [
      { ...identity, type: 'text-start', phase },
      { ...identity, type: 'text-delta', delta: 'Checking ', offset: 0, phase },
      { ...identity, type: 'text-delta', delta: 'geometry.', offset: 9, phase },
      { ...identity, type: 'text-end', content: 'Checking geometry.', phase },
    ];
    const durable = (text: string, checkpoint: boolean): AgentLogEvent =>
      parseLogEvent({
        ...base,
        type: 'message.appended',
        message: {
          id: identity.messageId,
          role: 'assistant',
          content: [{ type: 'text', text }],
          metadata: {
            ...(phase === undefined ? {} : { phase }),
            tauInternal: { kind: 'external', origin: 'external', streamState: checkpoint ? 'checkpoint' : 'final' },
          },
        },
      });
    await Promise.all(
      [
        [live[0], live[1], durable('Checking ', true), live[2], live[3], durable('Checking geometry.', false)],
        [durable('Checking ', true), ...live, durable('Checking geometry.', false)],
        [durable('Checking geometry.', false), ...live],
        [durable('Checking geometry.', false)],
        live,
      ].map(async (events) => {
        const blocks = new Map();
        const chunks = events.flatMap((event) => {
          if (!event) {
            throw new Error('Missing phase fixture');
          }
          return 'leaderEpoch' in event
            ? projectAgentHostEvent(event, blocks)
            : projectAgentHostLiveEvent(event, blocks);
        });
        const stream = new ReadableStream<UIMessageChunk>({
          start(controller) {
            for (const chunk of chunks) {
              controller.enqueue(chunk);
            }
            controller.close();
          },
        });
        let parts: MyUIMessage['parts'] = [];
        for await (const message of readUIMessageStream<MyUIMessage>({
          stream,
          onError(error) {
            throw error;
          },
        })) {
          parts = message.parts;
          const text = parts.find((part) => part.type === 'text');
          if (text?.type === 'text' && text.text !== '') {
            expect(text.providerMetadata?.['common']?.['messagePhase']).toBe(phase);
          }
        }
        expect(parts.filter((part) => part.type === 'text').map((part) => part.text)).toEqual(['Checking geometry.']);
        /* The phase survives for the transcript; the live line never echoes the paragraph sitting right above it. */
        expect(selectChatActivityCue({ runState: 'working', chatStatus: 'streaming', parts })?.sentence).toBe(
          'Planning next moves',
        );
      }),
    );
  },
);

it('should keep the latest structured summary through live, checkpoint, duplicate and durable-only replay', async () => {
  const identity = {
    chatId: testChatId('chat'),
    runId: base.runId,
    messageId: testMessageId('summary'),
    contentIndex: 0,
  };
  const first = '**Preparing supplemental CAD details**';
  const last = '**Checking plot quality**';
  const full = `${first}\n\n${last}`;
  const live: AgentLiveEvent[] = [
    { ...identity, type: 'thinking-start', timestamp: 100, reasoningSummary: first },
    { ...identity, type: 'thinking-delta', delta: first, offset: 0, reasoningSummary: first },
    { ...identity, type: 'thinking-delta', delta: `\n\n${last}`, offset: first.length, reasoningSummary: last },
    { ...identity, type: 'thinking-end', content: full, timestamp: 200, reasoningSummary: last },
  ];
  const durable = (text: string, summary: string, checkpoint: boolean): AgentLogEvent =>
    parseLogEvent({
      ...base,
      type: 'message.appended',
      message: {
        id: identity.messageId,
        role: 'assistant',
        content: [{ type: 'thinking', thinking: text }],
        metadata: {
          reasoningSummary: summary,
          reasoningTimings: [{ contentIndex: 0, startedAtMs: 100, endedAtMs: 200 }],
          tauInternal: { kind: 'external', origin: 'external', streamState: checkpoint ? 'checkpoint' : 'final' },
        },
      },
    });
  await Promise.all(
    [
      live,
      [
        live[0],
        live[1],
        durable(first, first, true),
        live[2],
        live[1],
        durable(first, first, true),
        live[3],
        durable(full, last, false),
      ],
      [durable(first, first, true), ...live, durable(full, last, false)],
      [durable(full, last, false), ...live],
      [durable(full, last, false)],
    ].map(async (events) => {
      const blocks: AgentHostLiveBlocks = new Map();
      const chunks = events.flatMap((event) => {
        if (!event) {
          throw new Error('Missing reasoning fixture');
        }
        return 'leaderEpoch' in event ? projectAgentHostEvent(event, blocks) : projectAgentHostLiveEvent(event, blocks);
      });
      const stream = new ReadableStream<UIMessageChunk>({
        start(controller) {
          for (const chunk of chunks) {
            controller.enqueue(chunk);
          }
          controller.close();
        },
      });
      let parts: MyUIMessage['parts'] = [];
      let sawLatest = false;
      for await (const message of readUIMessageStream<MyUIMessage>({
        stream,
        onError(error) {
          throw error;
        },
      })) {
        parts = message.parts;
        const part = parts.find((candidate) => candidate.type === 'reasoning');
        if (part?.type === 'reasoning' && part.text === full) {
          expect(part.providerMetadata?.['common']?.['reasoningSummary']).toBe(last);
          sawLatest = true;
        }
        if (sawLatest) {
          expect(selectChatActivityCue({ runState: 'working', chatStatus: 'streaming', parts })?.sentence).toBe(
            'Checking plot quality',
          );
        }
      }
      expect(parts.filter((part) => part.type === 'reasoning').map((part) => part.text)).toEqual([full]);
      expect(selectChatActivityCue({ runState: 'working', chatStatus: 'streaming', parts })?.sentence).toBe(
        'Checking plot quality',
      );
    }),
  );
});

it('should keep Grok activity beside its turn and preserve vendor accounting without a Tau charge', () => {
  const chunks = projectAgentHostEvent({
    ...base,
    type: 'message.appended',
    message: {
      id: testMessageId('grok-turn-activity'),
      role: 'assistant',
      content: [
        {
          type: 'acp-activity',
          agentId: 'grok',
          servedModel: 'Actual Grok',
          subagents: [{ id: 'child', status: 'completed', toolCalls: 1, output: 'Fixture inspected' }],
        },
      ],
      metadata: {
        responseModel: 'Actual Grok',
        usage: {
          input: 50,
          output: 20,
          cacheRead: 40,
          cacheWrite: 10,
          totalTokens: 120,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        tauInternal: {
          origin: 'external',
          agentId: 'grok',
          vendorPromptUsage: {
            inputTokens: 100,
            outputTokens: 20,
            totalTokens: 120,
            costUsdTicks: 1,
            costIsPartial: false,
            usageIsIncomplete: false,
            modelCalls: 2,
          },
        },
      },
    },
  });
  expect(chunks).toMatchObject([
    {
      type: 'data-acp-activity',
      id: 'grok-turn-activity:acp-activity:0',
      data: {
        agentId: 'grok',
        servedModel: 'Actual Grok',
        subagents: [{ id: 'child', status: 'completed' }],
      },
    },
    {
      type: 'data-usage',
      data: {
        agent: 'grok',
        model: 'Actual Grok',
        inputTokens: 50,
        cacheReadTokens: 40,
        vendorReport: { costUsdTicks: 1, costIsPartial: false, usageIsIncomplete: false, modelCalls: 2 },
      },
    },
  ]);
  expect(chunks.some((chunk) => chunk.type === 'finish-step' || chunk.type === 'data-acp-session')).toBe(false);
});

it('should use only the selected host session controls for the same agent', () => {
  const messages: MyUIMessage[] = ['A', 'B'].map((hostId) => ({
    id: testMessageId(`session-${hostId}`),
    role: 'assistant',
    parts: [
      {
        type: 'data-acp-session',
        data: {
          type: 'acp-session',
          id: hostId,
          agentId: 'grok',
          hostId: agentHostIdSchema.parse(hostId),
          commands: [],
          configOptions: [],
        },
      },
    ],
  }));
  expect(latestAcpSessionData(messages, 'grok', agentHostIdSchema.parse('A'))?.hostId).toBe('A');
  expect(latestAcpSessionData(messages, 'grok', agentHostIdSchema.parse('B'))?.hostId).toBe('B');
  expect(latestAcpSessionData(messages, 'grok', agentHostIdSchema.parse('C'))).toBeUndefined();
});

it('should read an unstamped session record for the desktop placement only', () => {
  const messages: MyUIMessage[] = [
    {
      id: testMessageId('session-local'),
      role: 'assistant',
      parts: [
        {
          type: 'data-acp-session',
          data: { type: 'acp-session', id: 'local', agentId: 'claude', commands: [], configOptions: [] },
        },
      ],
    },
  ];
  /* The desktop launcher records no host, while the composer names `desktop`; the label read the requested mode. */
  expect(latestAcpSessionData(messages, 'claude', desktopAgentHostId)?.id).toBe('local');
  expect(latestAcpSessionData(messages, 'claude', originAgentHostId)).toBeUndefined();
});

it('should preserve the selected provider option when replaying a resolved permission', () => {
  expect(
    projectAgentHostEvent({
      ...base,
      type: 'interrupt.recorded',
      interruptId: interruptIdSchema.parse('saved-choice'),
      phase: 'resolved',
      reason: 'approved',
      payload: { outcome: 'approved', optionId: 'allow_session' },
    }),
  ).toEqual([
    {
      type: 'tool-output-available',
      toolCallId: testToolCallId('saved-choice'),
      output: {
        outcome: 'approved',
        optionId: 'allow_session',
      },
    },
  ]);
});

it('should replay a host-bound settings readback into the original permission output', async () => {
  const resolution = {
    outcome: 'approved',
    optionId: 'allow_always',
    observation: {
      version: 1,
      provider: 'codex',
      optionId: 'allow_always',
      toolCallId: testToolCallId('native-call'),
      requestedScope: 'persistent',
      stored: 'present',
      effective: 'allowed',
      preexisting: false,
      observation: 'config-readback',
      reason: 'policy-observed',
    },
  };
  const observed: AgentLogEvent = {
    ...base,
    type: 'message.appended',
    message: {
      id: testMessageId('readback-observation'),
      role: 'assistant',
      content: [{ type: 'provider-permission-observation', interruptId: 'saved-choice', resolution }],
      metadata: { tauInternal: { kind: 'provider-permission-observation', origin: 'external', agentId: 'codex' } },
    },
  };
  const events: AgentLogEvent[] = [
    {
      ...base,
      type: 'interrupt.recorded',
      interruptId: interruptIdSchema.parse('saved-choice'),
      phase: 'requested',
      reason: 'Allow?',
      payload: { kind: 'approval' },
    },
    {
      ...base,
      type: 'interrupt.recorded',
      interruptId: interruptIdSchema.parse('saved-choice'),
      phase: 'resolved',
      reason: 'approved',
      payload: { outcome: 'approved', optionId: 'allow_always' },
    },
    observed,
  ];
  const chunks = events.flatMap((event) => projectAgentHostEvent(event));
  let result: MyUIMessage | undefined;
  const errors: unknown[] = [];
  const stream = new ReadableStream<UIMessageChunk>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk);
      }
      controller.close();
    },
  });
  for await (const message of readUIMessageStream<MyUIMessage>({ stream, onError: (error) => errors.push(error) })) {
    result = message;
  }
  expect(errors).toEqual([]);
  expect(result?.parts).toContainEqual(
    expect.objectContaining({ type: 'dynamic-tool', toolCallId: testToolCallId('saved-choice'), output: resolution }),
  );
  expect(projectAgentHostEvent({ ...observed, message: { ...observed.message, metadata: {} } })).toEqual([]);
  expect(
    projectAgentHostEvent({
      ...observed,
      message: {
        ...observed.message,
        content: [
          {
            type: 'provider-permission-observation',
            interruptId: 'saved-choice',
            resolution: { ...resolution, optionId: 'allow_once' },
          },
        ],
      },
    }),
  ).toEqual([]);
});

describe('a tool call whose live start the next run admission cuts off (WP6)', () => {
  it('should show the call with its input once the overlay is dropped, since the transcript folds the durable chunks whole', () => {
    const input = { items: [{ id: 'todo-1', content: 'Sketch the base plate', status: 'pending' }] };
    const row = (sequence: number, fields: Record<string, unknown>, runId = 'run-1') => ({
      version: 1,
      leaderEpoch: 'leader-1',
      sequence,
      recordedAt: '2026-12-06T00:00:00.000Z',
      runId,
      ...fields,
    });
    let state: ChatProjection = initialChatProjection;
    const batch = (rows: readonly unknown[], cursor: number): void => {
      ({ state } = reduceChatProjection(state, {
        type: 'batch',
        answer: {
          status: 'batch',
          cursor,
          nextCursor: cursor + rows.length,
          endCursor: cursor + rows.length,
          events: rows,
        },
      }));
    };
    batch(
      [
        row(0, { type: 'run.lifecycle', state: 'admitted', attempt: 1 }),
        row(1, { type: 'run.lifecycle', state: 'running', attempt: 1 }),
      ],
      0,
    );
    ({ state } = reduceChatProjection(state, {
      type: 'live',
      event: {
        type: 'tool-input-start',
        chatId: testChatId('chat-1'),
        runId: storedRunIdSchema.parse('run-1'),
        messageId: testMessageId('assistant-1'),
        contentIndex: 0,
        toolCallId: testToolCallId('call-1'),
        toolName: 'update_todos',
      },
    }));
    expect(state.live?.runId).toBe('run-1');
    batch(
      [
        row(2, {
          type: 'message.appended',
          message: {
            id: testMessageId('assistant-1'),
            role: 'assistant',
            content: [{ type: 'toolCall', id: 'call-1', name: 'update_todos', arguments: input }],
            metadata: { tauInternal: { kind: 'stream-checkpoint', streamState: 'checkpoint' } },
          },
        }),
        row(3, {
          type: 'message.appended',
          message: {
            id: testMessageId('input-1'),
            role: 'tool-input',
            toolCallId: testToolCallId('call-1'),
            toolName: 'update_todos',
            content: input,
          },
        }),
        row(4, {
          type: 'message.appended',
          message: {
            id: testMessageId('output-1'),
            role: 'tool-output',
            toolCallId: testToolCallId('call-1'),
            toolName: 'update_todos',
            content: { counts: { pending: 1 } },
            isError: false,
          },
        }),
        row(5, { type: 'run.lifecycle', state: 'completed', attempt: 1 }),
        row(6, { type: 'run.lifecycle', state: 'admitted', attempt: 1 }, 'run-2'),
      ],
      2,
    );

    expect(state.live).toBeUndefined();
    expect(selectTranscript(state).flatMap((message) => message.parts)).toContainEqual(
      expect.objectContaining({ type: 'tool-update_todos', state: 'output-available', input }),
    );
  });
});
