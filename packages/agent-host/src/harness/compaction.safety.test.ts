import { normalizeContext } from '@earendil-works/pi-ai';
import { describe, expect, it, vi } from 'vitest';
import { estimateContextTokens, estimateMessageTokens as estimateTokens } from '@earendil-works/pi-ai/utils/estimate';
import type { Api, Context, Model, Usage } from '@earendil-works/pi-ai';
import { createMemoryEventLogFile, sharedRead, fundedFacet } from '#harness/harness.fixture.js';
import type { CompactionOutcome, CompactionSummarizer } from '#harness/compaction.js';
import { createAgentSession } from '#harness/session.js';
import type { AgentSession } from '#harness/session.js';
import type { EventLogAppender } from '#log/event-log-appender.js';
import type { AgentLogEvent, JsonValue, ProviderMessage } from '#log/event-types.js';
import { reduceEventLog } from '#log/reducer.js';
import { serializeLogEvent } from '#log/serialization.js';
import type { ModelStreamEvent, ModelStreamRequest, ModelTransport, ToolRegistry } from '#waist/ports.js';
import { testChatId, testMessageId, testToolCallId } from '#test/wire-ids.fixture.js';
import { storedCreditOperationIdSchema, storedRunIdSchema } from '#wire/stored-ids.js';

const contextWindow = 8192;
const compactionBudget = Math.floor(contextWindow * 0.8);

const usage = (totalTokens: number): Usage => ({
  input: totalTokens,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
});

class ScriptedTransport implements ModelTransport {
  public readonly funding = { type: 'unfunded' } as const;
  public readonly requests: ModelStreamRequest[] = [];
  // oxlint-disable-next-line typescript/parameter-properties -- TypeScript's erasableSyntaxOnly forbids parameter properties.
  private readonly eventsFor: (call: number, request: ModelStreamRequest) => readonly ModelStreamEvent[] | Error;

  public constructor(eventsFor: (call: number, request: ModelStreamRequest) => readonly ModelStreamEvent[] | Error) {
    this.eventsFor = eventsFor;
  }

  public async *stream(request: ModelStreamRequest): AsyncGenerator<ModelStreamEvent> {
    this.requests.push(request);
    const events = this.eventsFor(this.requests.length, request);
    if (events instanceof Error) {
      throw events;
    }
    for (const event of events) {
      yield event;
    }
  }
}

/** A provider's context-overflow refusal: the only overflow the retry sends again (RV5-F1). */
const overflowRefusal = (): Error => new Error('prompt is too long: the request exceeds the context window');

const toolRegistry = (name: string, result: (call: number) => JsonValue = (call) => ({ call })): ToolRegistry => {
  let calls = 0;
  return {
    list: () => [
      {
        name,
        description: `Run ${name}.`,
        inputSchema: { type: 'object' },
        ...sharedRead,
      },
    ],
    invoke: vi.fn(async () => ({ content: result(++calls), isError: false })),
  };
};

const seedMessages = async (
  file: ReturnType<typeof createMemoryEventLogFile>,
  messages: readonly ProviderMessage[],
): Promise<void> => {
  const log = await file.open();
  for (const [sequence, message] of messages.entries()) {
    // oxlint-disable-next-line no-await-in-loop -- The fixture seeds one physical JSONL sequence.
    await log.append({
      version: 1,
      leaderEpoch: 'seed-epoch',
      sequence,
      recordedAt: '2026-09-20T00:00:00.000Z',
      runId: storedRunIdSchema.parse('seed-run'),
      type: 'message.appended',
      message,
    });
  }
  await log.close();
};

const serializedEvents = (events: readonly AgentLogEvent[]): string =>
  events.map((event) => serializeLogEvent(event)).join('');

const createSession = async (options: {
  readonly file: ReturnType<typeof createMemoryEventLogFile>;
  readonly transport: ModelTransport;
  readonly tools?: ToolRegistry | undefined;
  readonly summarize?: CompactionSummarizer | undefined;
  readonly onCompaction?: ((outcome: CompactionOutcome) => void) | undefined;
  readonly eventLog?: EventLogAppender | undefined;
}) => {
  let id = 0;
  let tick = 0;
  return createAgentSession({
    chatId: testChatId('compaction-safety'),
    runId: storedRunIdSchema.parse('safety-run'),
    leaderEpoch: 'safety-epoch',
    systemPrompt: 'system',
    model: { id: 'stub', contextWindow },
    modelTransport: options.transport,
    toolRegistry: options.tools ?? { list: () => [], invoke: vi.fn() },
    eventLog: options.eventLog ?? (await options.file.open()),
    ...(options.summarize === undefined ? {} : { summarize: options.summarize }),
    ...(options.onCompaction === undefined
      ? {}
      : {
          onCompaction: (outcome) => {
            if (outcome.tier) {
              options.onCompaction?.(outcome);
            }
          },
        }),
    createId: () => `generated-${id++}`,
    now: () => new Date(Date.UTC(2026, 8, 20, 0, 0, tick++)),
  });
};

const toolCall = (call: number, text = ''): readonly ModelStreamEvent[] => [
  ...(text === '' ? [] : ([{ type: 'text-delta', text }] satisfies ModelStreamEvent[])),
  {
    type: 'tool-input',
    toolCallId: testToolCallId(`call-${call}`),
    toolName: 'inspect',
    input: { call },
  },
  { type: 'usage', usage: usage(call === 1 ? 3000 : 7000) },
  { type: 'completed', stopReason: 'toolUse' },
];

const assistant = (id: string, content: ProviderMessage['content'], totalTokens?: number): ProviderMessage => ({
  id: testMessageId(id),
  role: 'assistant',
  content,
  metadata: {
    api: 'openai-completions',
    provider: 'stub',
    model: 'stub',
    stopReason: Array.isArray(content) && content.some((block) => block.type === 'toolCall') ? 'toolUse' : 'stop',
    ...(totalTokens === undefined ? {} : { usage: usage(totalTokens) }),
  },
});

const tierOneAndTwoHistory = (): ProviderMessage[] => {
  const messages: ProviderMessage[] = [{ id: testMessageId('old-user'), role: 'user', content: 'Earlier work.' }];
  for (let index = 0; index < 7; index++) {
    const callId = testToolCallId(`old-call-${index}`);
    messages.push(
      assistant(
        `old-assistant-${index}`,
        [{ type: 'toolCall', id: callId, name: 'read_file', arguments: { targetFile: `${index}.ts` } }],
        index === 6 ? 9000 : undefined,
      ),
      {
        id: testMessageId(`old-input-${index}`),
        role: 'tool-input',
        toolCallId: callId,
        toolName: 'read_file',
        content: { targetFile: `${index}.ts` },
      },
      {
        id: testMessageId(`old-output-${index}`),
        role: 'tool-output',
        toolCallId: callId,
        toolName: 'read_file',
        content: 'x'.repeat(3000),
        isError: false,
      },
    );
  }
  return messages;
};

const oversizedNewestToolResultHistory = (): ProviderMessage[] => {
  const messages: ProviderMessage[] = [
    { id: testMessageId('tail-summary'), role: 'user', content: '<summary>\nEarlier durable work.\n</summary>' },
  ];
  for (let index = 0; index < 4; index++) {
    messages.push(
      { id: testMessageId(`tail-user-${index}`), role: 'user', content: `Ordinary turn ${index}.` },
      assistant(`tail-assistant-${index}`, [{ type: 'text', text: `Ordinary answer ${index}.` }]),
    );
  }
  messages.push(
    assistant('tail-tool-call', [{ type: 'toolCall', id: 'tail-call', name: 'inspect', arguments: {} }]),
    {
      id: testMessageId('tail-tool-input'),
      role: 'tool-input',
      toolCallId: testToolCallId('tail-call'),
      toolName: 'inspect',
      content: {},
    },
    {
      id: testMessageId('tail-tool-output'),
      role: 'tool-output',
      toolCallId: testToolCallId('tail-call'),
      toolName: 'inspect',
      content: 'r'.repeat(Math.floor(contextWindow * 1.2 * 4)),
      isError: false,
    },
  );
  return messages;
};

const expectToolPairs = (messages: readonly ProviderMessage[]): void => {
  const callIds = new Set<string>();
  for (const message of messages) {
    if (message.role !== 'assistant' || !Array.isArray(message.content)) {
      continue;
    }
    for (const block of message.content) {
      if (
        typeof block === 'object' &&
        block !== null &&
        !Array.isArray(block) &&
        block['type'] === 'toolCall' &&
        typeof block['id'] === 'string'
      ) {
        callIds.add(block['id']);
      }
    }
  }
  for (const message of messages) {
    if (message.role === 'tool-output') {
      expect(callIds).toContain(message.toolCallId);
    }
  }
};

describe('compaction safety regressions', () => {
  it('should compact between agent turns after live assistant messages', async () => {
    const file = createMemoryEventLogFile();
    const transport = new ScriptedTransport((call) =>
      call < 3
        ? toolCall(call, call === 1 ? 'large-live-assistant-'.repeat(220) : 'second-live-assistant-'.repeat(250))
        : [
            { type: 'text-delta', text: 'finished' },
            { type: 'usage', usage: usage(200) },
            { type: 'completed', stopReason: 'stop' },
          ],
    );
    const session = await createSession({
      file,
      transport,
      tools: toolRegistry('inspect'),
      summarize: async () => 'Earlier live work.',
    });

    await session.prompt({ id: testMessageId('live-user'), role: 'user', content: 'inspect twice' });

    const snapshot = await session.snapshot();
    expect(snapshot.failure).toBeUndefined();
    const log = await file.open();
    const events = await log.read();
    const compactedIndex = events.findIndex((event) => event.type === 'history.compacted');
    const compacted = events[compactedIndex];
    /* The session never writes `run.lifecycle`: its owner (M1) maps the outcome to the ending row (RA-S4). */
    expect(events.some((event) => event.type === 'run.lifecycle')).toBe(false);
    const terminal = await session.snapshot();
    expect(compacted?.type).toBe('history.compacted');
    if (compacted?.type === 'history.compacted') {
      const before = reduceEventLog(events.slice(0, compactedIndex));
      const after = reduceEventLog(events.slice(0, compactedIndex + 1));
      const afterIds = new Set(after.map((message) => message.id));
      expect(compacted.evictedMessageIds).toEqual(
        before.filter((message) => !afterIds.has(message.id)).map((message) => message.id),
      );
    }
    expect(terminal).toMatchObject({ state: 'completed' });
    const compactedRequest = transport.requests.find((request) =>
      request.messages.some((message) => JSON.stringify(message.content).includes('<summary>')),
    );
    const userIndex =
      compactedRequest?.messages.findIndex((message) => message.id === testMessageId('live-user')) ?? -1;
    const summaryIndex =
      compactedRequest?.messages.findIndex((message) => JSON.stringify(message.content).includes('<summary>')) ?? -1;
    expect(userIndex).toBeGreaterThanOrEqual(0);
    expect(summaryIndex).toBeGreaterThan(userIndex);
    await log.close();
    await session.close();
  });

  it('should keep every live message durable-addressable after a full turn', async () => {
    const file = createMemoryEventLogFile();
    const transport = new ScriptedTransport((call) =>
      call === 1
        ? [
            ...toolCall(1, 'parity-assistant-'.repeat(250)).filter(
              (event) => event.type !== 'usage' && event.type !== 'completed',
            ),
            { type: 'usage', usage: usage(3000) },
            { type: 'completed', stopReason: 'toolUse' },
          ]
        : [
            { type: 'text-delta', text: 'final-parity-assistant-'.repeat(250) },
            { type: 'usage', usage: usage(7000) },
            { type: 'completed', stopReason: 'stop' },
          ],
    );
    const session = await createSession({
      file,
      transport,
      tools: toolRegistry('inspect'),
      summarize: async () => 'Earlier complete turn.',
    });
    await session.prompt({ id: testMessageId('parity-user'), role: 'user', content: 'inspect once' });

    session.agent.state.messages = [
      ...session.agent.state.messages,
      { role: 'user', content: 'next turn', timestamp: Date.UTC(2026, 8, 20, 0, 1) },
    ];
    expect(estimateContextTokens(session.agent.state.messages).tokens).toBeGreaterThan(compactionBudget);
    await session.agent.prepareNextTurn?.();
    const parityStream = await session.agent.streamFunction(
      session.agent.state.model as Model<Api>,
      normalizeContext({
        systemPrompt: session.agent.state.systemPrompt,
        messages: session.agent.state.messages as Context['messages'],
        tools: session.agent.state.tools,
      }),
    );
    const parityResult = await parityStream.result();
    expect(parityResult.errorMessage).toBeUndefined();
    const log = await file.open();
    const events = await log.read();
    const compacted = events.findLast((event) => event.type === 'history.compacted');
    expect(compacted?.type).toBe('history.compacted');
    if (compacted?.type === 'history.compacted') {
      const durableIds = new Set(
        events.flatMap((event) =>
          event.type === 'message.appended'
            ? [event.message.id]
            : event.type === 'message.envelope-replaced'
              ? [event.messageId]
              : event.type === 'turn.history-projection-committed'
                ? [event.message.id]
                : [],
        ),
      );
      expect(compacted.evictedMessageIds.every((id) => durableIds.has(id))).toBe(true);
    }
    await log.close();
    await session.close();
  });

  it('should compact an overflow retry without retaining trimmer clones in agent state', async () => {
    const file = createMemoryEventLogFile();
    const marker = 'untrimmed-kernel-payload';
    const transport = new ScriptedTransport((call) => {
      if (call === 1) {
        return [
          { type: 'text-delta', text: 'overflow-prefix-'.repeat(350) },
          {
            type: 'tool-input',
            toolCallId: testToolCallId('kernel-call'),
            toolName: 'evaluate_model',
            input: {},
          },
          { type: 'usage', usage: usage(1000) },
          { type: 'completed', stopReason: 'toolUse' },
        ];
      }
      if (call === 2) {
        return [
          /* Short enough that this step and its result fit what the pass retains (a fifth of the window). */
          { type: 'text-delta', text: 'second-overflow-prefix-'.repeat(30) },
          {
            type: 'tool-input',
            toolCallId: testToolCallId('kernel-call-2'),
            toolName: 'evaluate_model',
            input: {},
          },
          { type: 'usage', usage: usage(1500) },
          { type: 'completed', stopReason: 'toolUse' },
        ];
      }
      if (call === 3) {
        return overflowRefusal();
      }
      return [
        { type: 'text-delta', text: 'recovered' },
        { type: 'completed', stopReason: 'stop' },
      ];
    });
    const session = await createSession({
      file,
      transport,
      tools: toolRegistry('evaluate_model', () => ({
        status: 'ok',
        payload: `${marker}-${'x'.repeat(3000)}`,
      })),
      summarize: async () => 'Overflow prefix.',
    });

    await session.prompt({ id: testMessageId('overflow-user'), role: 'user', content: 'u'.repeat(5000) });

    const snapshot = await session.snapshot();
    expect(snapshot.failure).toBeUndefined();
    expect(JSON.stringify(session.agent.state.messages)).toContain(marker);
    expect(transport.requests).toHaveLength(4);
    await session.close();
  });

  it('should leave the event log byte-identical when the compaction append fails', async () => {
    const file = createMemoryEventLogFile();
    await seedMessages(file, tierOneAndTwoHistory());
    const eventLog = await file.open();
    let rejectedCompaction = false;
    const session = await createSession({
      file,
      transport: new ScriptedTransport(() => [{ type: 'completed', stopReason: 'stop' }]),
      summarize: async () => 'Successful summary.',
      eventLog: {
        ...eventLog,
        append: async (event) => {
          if (event.type === 'history.compacted') {
            rejectedCompaction = true;
            throw new Error('compaction append rejected');
          }
          return eventLog.append(event);
        },
      },
    });
    const beforeLog = await file.open();
    const before = serializedEvents(await beforeLog.read());
    await beforeLog.close();

    const prepared = await session.agent.prepareNextTurn?.();
    expect(rejectedCompaction).toBe(true);
    const failureStream = await session.agent.streamFunction(
      session.agent.state.model as Model<Api>,
      normalizeContext({
        systemPrompt: session.agent.state.systemPrompt,
        messages: (prepared?.context?.messages ?? []) as Context['messages'],
        tools: session.agent.state.tools,
      }),
    );
    /* The failed reply carries no words of its own: a host error never reads as the agent's answer (rule 14). */
    expect(await failureStream.result()).toMatchObject({
      content: [],
      stopReason: 'error',
      errorMessage: 'compaction append rejected',
    });

    const afterLog = await file.open();
    expect(serializedEvents(await afterLog.read())).toBe(before);
    await afterLog.close();
    await session.close();
  });

  it('should not write a clearing for a tool result evicted by the same compaction', async () => {
    const file = createMemoryEventLogFile();
    await seedMessages(file, tierOneAndTwoHistory());
    const session = await createSession({
      file,
      transport: new ScriptedTransport(() => [{ type: 'completed', stopReason: 'stop' }]),
      summarize: async () => 'Older reads.',
    });
    await session.prompt({ id: testMessageId('clearing-user'), role: 'user', content: 'continue' });

    const log = await file.open();
    const events = await log.read();
    const compacted = events.find((event) => event.type === 'history.compacted');
    if (compacted?.type !== 'history.compacted') {
      throw new Error('Expected tier-two compaction.');
    }
    const evicted = new Set(compacted.evictedMessageIds);
    const clearedAndEvicted = events.flatMap((event) =>
      event.type === 'message.envelope-replaced' && evicted.has(event.messageId) ? [event.messageId] : [],
    );
    expect(clearedAndEvicted).toEqual([]);
    await log.close();
    await session.close();
  });

  it('should clear one oversized newest tool result before summarizing older turns', async () => {
    const file = createMemoryEventLogFile();
    await seedMessages(file, oversizedNewestToolResultHistory());
    const summarize = vi.fn(async () => 'must not summarize an oversized result');
    const transport = new ScriptedTransport(() => [
      { type: 'text-delta', text: 'continued after clearing' },
      { type: 'completed', stopReason: 'stop' },
    ]);
    const session = await createSession({
      file,
      transport,
      summarize,
    });
    await session.prompt({ id: testMessageId('tail-user-next'), role: 'user', content: 'continue' });

    const snapshot = await session.snapshot();
    expectToolPairs(snapshot.messages);
    expect(snapshot.failure).toBeUndefined();
    expect(snapshot.messages.map((message) => message.id)).toEqual(
      expect.arrayContaining(['tail-summary', 'tail-user-0', 'tail-tool-output']),
    );
    expect(snapshot.messages.find((message) => message.id === testMessageId('tail-tool-output'))).toMatchObject({
      content: '[Tool result exceeded the context window and was cleared; re-run with a narrower request]',
    });
    expect(summarize).not.toHaveBeenCalled();
    expect(JSON.stringify(transport.requests[0]?.messages)).toContain('re-run with a narrower request');
    const log = await file.open();
    const events = await log.read();
    expect(events.filter((event) => event.type === 'message.envelope-replaced')).toHaveLength(1);
    expect(events.some((event) => event.type === 'history.compacted')).toBe(false);
    expect(await session.snapshot()).toMatchObject({ state: 'completed' });
    await log.close();
    await session.close();
  });

  /*
   * The live provider-switch compaction row: the fixed overhead fills about half
   * the window, so a read the model has already answered is larger than the
   * message budget without being larger than a request. Its turn is ordinary
   * history, so it is summarized away rather than cleared as oversized.
   */
  it('should summarize an oversized tool result the model already answered instead of clearing it', async () => {
    const file = createMemoryEventLogFile();
    await seedMessages(file, [
      { id: testMessageId('ledger-user'), role: 'user', content: 'Read ledger.ts and reply with its marker.' },
      assistant('ledger-call', [
        { type: 'toolCall', id: 'ledger-read', name: 'read_file', arguments: { targetFile: 'ledger.ts' } },
      ]),
      {
        id: testMessageId('ledger-input'),
        role: 'tool-input',
        toolCallId: testToolCallId('ledger-read'),
        toolName: 'read_file',
        content: { targetFile: 'ledger.ts' },
      },
      {
        id: testMessageId('ledger-output'),
        role: 'tool-output',
        toolCallId: testToolCallId('ledger-read'),
        toolName: 'read_file',
        content: `${'row\n'.repeat(Math.floor(contextWindow * 0.36))}export const marker = 'TAU-LEDGER';`,
        isError: false,
      },
      assistant('ledger-answer', [{ type: 'text', text: 'TAU-LEDGER' }]),
      { id: testMessageId('ack-user'), role: 'user', content: 'Reply with ACKNOWLEDGED.' },
      assistant('ack-answer', [{ type: 'text', text: 'ACKNOWLEDGED' }], Math.floor(contextWindow * 0.85)),
    ]);
    const summarize = vi.fn<CompactionSummarizer>(async () => 'The ledger marker is TAU-LEDGER.');
    const compactions: CompactionOutcome[] = [];
    const transport = new ScriptedTransport(() => [
      { type: 'text-delta', text: 'READY' },
      { type: 'completed', stopReason: 'stop' },
    ]);
    const session = await createSession({
      file,
      transport,
      summarize,
      onCompaction: (outcome) => compactions.push(outcome),
    });
    await session.prompt({ id: testMessageId('ready-user'), role: 'user', content: 'Reply with READY.' });

    const snapshot = await session.snapshot();
    expect(snapshot.failure).toBeUndefined();
    expect(compactions.map(({ tier, cleared, evicted }) => ({ tier, cleared, evicted }))).toEqual([
      { tier: 'summarization', cleared: 0, evicted: 3 },
    ]);
    expect(JSON.stringify(summarize.mock.calls[0]?.[0].messages)).toContain('TAU-LEDGER');
    expect(snapshot.messages.map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'user',
      'assistant',
      'user',
      'assistant',
    ]);
    expect(snapshot.messages[0]).toMatchObject({
      content: [{ type: 'text', text: '<summary>\nThe ledger marker is TAU-LEDGER.\n</summary>' }],
    });
    expect(JSON.stringify(transport.requests[0]?.messages)).not.toContain('narrower request');
    const log = await file.open();
    const events = await log.read();
    expect(events.some((event) => event.type === 'message.envelope-replaced')).toBe(false);
    expect(events.find((event) => event.type === 'history.compacted')).toMatchObject({
      evictedMessageIds: [
        testMessageId('ledger-user'),
        testMessageId('ledger-call'),
        testMessageId('ledger-input'),
        testMessageId('ledger-output'),
      ],
    });
    expect(await session.snapshot()).toMatchObject({ state: 'completed' });
    await log.close();
    await session.close();
  });

  /* A switch from a larger-window model can leave an answered result no summarizer on this window can read. */
  it('should clear an answered tool result that is larger than a whole request', async () => {
    const file = createMemoryEventLogFile();
    await seedMessages(file, [
      { id: testMessageId('wide-user'), role: 'user', content: 'Inspect the model.' },
      assistant('wide-call', [{ type: 'toolCall', id: 'wide-inspect', name: 'inspect', arguments: {} }]),
      {
        id: testMessageId('wide-input'),
        role: 'tool-input',
        toolCallId: testToolCallId('wide-inspect'),
        toolName: 'inspect',
        content: {},
      },
      {
        id: testMessageId('wide-output'),
        role: 'tool-output',
        toolCallId: testToolCallId('wide-inspect'),
        toolName: 'inspect',
        content: 'r'.repeat(Math.floor(contextWindow * 1.2 * 4)),
        isError: false,
      },
      assistant('wide-answer', [{ type: 'text', text: 'Inspected.' }]),
    ]);
    const summarize = vi.fn<CompactionSummarizer>(async () => 'must not summarize an unreadable result');
    const session = await createSession({
      file,
      transport: new ScriptedTransport(() => [
        { type: 'text-delta', text: 'continued' },
        { type: 'completed', stopReason: 'stop' },
      ]),
      summarize,
    });
    await session.prompt({ id: testMessageId('wide-next'), role: 'user', content: 'continue' });

    const snapshot = await session.snapshot();
    expect(snapshot.failure).toBeUndefined();
    expect(summarize).not.toHaveBeenCalled();
    expect(snapshot.messages.find((message) => message.id === testMessageId('wide-output'))).toMatchObject({
      content: '[Tool result exceeded the context window and was cleared; re-run with a narrower request]',
    });
    await session.close();
  });

  it('should evict and restore budget when fixed overhead exceeds the recent-token budget', async () => {
    const file = createMemoryEventLogFile();
    let compacted: CompactionOutcome | undefined;
    const transport = new ScriptedTransport((call) =>
      call === 1
        ? [
            {
              type: 'tool-input',
              toolCallId: testToolCallId('overhead-call'),
              toolName: 'inspect',
              input: {},
            },
            { type: 'usage', usage: usage(7000) },
            { type: 'completed', stopReason: 'toolUse' },
          ]
        : [
            { type: 'text-delta', text: 'continued' },
            { type: 'completed', stopReason: 'stop' },
          ],
    );
    const session = await createSession({
      file,
      transport,
      tools: toolRegistry('inspect', () => 'x'.repeat(400)),
      summarize: async () => 'Earlier fixed-overhead turn.',
      onCompaction: (outcome) => {
        compacted = outcome;
      },
    });
    await session.prompt({ id: testMessageId('overhead-user'), role: 'user', content: 'x'.repeat(1900) });

    const snapshot = await session.snapshot();
    expect(snapshot.failure).toBeUndefined();
    expect(compacted?.tier).toBe('summarization');
    expect(compacted?.messages.reduce((total, message) => total + estimateTokens(message), 0)).toBeLessThan(
      compactionBudget,
    );
    const log = await file.open();
    const events = await log.read();
    expect(events.some((event) => event.type === 'history.compacted')).toBe(true);
    expect(JSON.stringify(events)).not.toContain('Tool result exceeded the context window');
    await log.close();
    await session.close();
  });

  it('should persist maximal compaction when a large usage anchor leaves no attainable message budget', async () => {
    const file = createMemoryEventLogFile();
    await seedMessages(file, [
      { id: testMessageId('anchored-user'), role: 'user', content: 'u'.repeat(400) },
      assistant('usage-anchor', [{ type: 'text', text: 'Done.' }], 7900),
    ]);
    const summarize = vi.fn(async () => 'Paid maximal summary. '.repeat(40));
    const transport = new ScriptedTransport(() => [
      { type: 'text-delta', text: 'provider accepted the reduced request' },
      { type: 'completed', stopReason: 'stop' },
    ]);
    const session = await createSession({ file, transport, summarize });

    await session.prompt({ id: testMessageId('anchored-next'), role: 'user', content: 'continue' });

    const snapshot = await session.snapshot();
    expect(snapshot.failure).toBeUndefined();
    expect(transport.requests).toHaveLength(1);
    const log = await file.open();
    const events = await log.read();
    const compacted = events.find((event) => event.type === 'history.compacted');
    expect(compacted).toMatchObject({
      type: 'history.compacted',
      details: { summary: 'generated', overBudget: true },
    });
    expect(compacted?.type === 'history.compacted' ? compacted.evictedMessageIds.length : 0).toBeGreaterThan(0);
    expect(await session.snapshot()).toMatchObject({ state: 'completed' });
    await log.close();
    await session.close();
  });

  it('should compact at most once before retrying one overflowing model call', async () => {
    const file = createMemoryEventLogFile();
    await seedMessages(
      file,
      Array.from(
        { length: 5 },
        (_, index): ProviderMessage => ({
          id: testMessageId(`double-user-${index}`),
          role: 'user',
          content: `${index}-${'x'.repeat(3000)}`,
        }),
      ),
    );
    const tiers: string[] = [];
    const transport = new ScriptedTransport((call) =>
      call === 1
        ? overflowRefusal()
        : [
            { type: 'text-delta', text: 'recovered once' },
            { type: 'completed', stopReason: 'stop' },
          ],
    );
    const session = await createSession({
      file,
      transport,
      summarize: async () => 'One compacted prefix.',
      onCompaction: (outcome) => {
        if (outcome.tier) {
          tiers.push(outcome.tier);
        }
      },
    });
    await session.prompt({ id: testMessageId('double-user-new'), role: 'user', content: 'n'.repeat(12_000) });

    const snapshot = await session.snapshot();
    expect(snapshot.failure).toBeUndefined();
    expect(tiers).toEqual(['summarization']);
    expect(transport.requests).toHaveLength(2);
    await session.close();
  });

  it.each([
    {
      failure: 'rejects',
      summarize: async () => {
        throw new Error('summary provider rejected');
      },
    },
    { failure: 'returns empty', summarize: async () => '' },
    {
      failure: 'aborts',
      summarize: async () => {
        throw new DOMException('summary aborted', 'AbortError');
      },
    },
    {
      failure: 'cannot fit its input',
      summarize: async () => {
        throw Object.assign(new Error('summary input exceeds the model context window'), {
          code: 'INVALID_REQUEST',
        });
      },
    },
  ])('should use a placeholder eviction when the summarizer $failure', async ({ failure, summarize }) => {
    const file = createMemoryEventLogFile();
    await seedMessages(
      file,
      Array.from(
        { length: 8 },
        (_, index): ProviderMessage => ({
          id: testMessageId(`summary-user-${index}`),
          role: 'user',
          content: `${index}-${'s'.repeat(4000)}`,
        }),
      ),
    );
    const session = await createSession({
      file,
      transport: new ScriptedTransport(() => [{ type: 'completed', stopReason: 'stop' }]),
      summarize,
    });
    let rejection: unknown;
    try {
      await session.prompt({ id: testMessageId('summary-user-next'), role: 'user', content: 'continue' });
    } catch (error) {
      rejection = error;
    }

    expect(rejection).toBeUndefined();
    const log = await file.open();
    const events = await log.read();
    const compacted = events.find((event) => event.type === 'history.compacted');
    if (compacted?.type !== 'history.compacted') {
      throw new Error('Expected placeholder compaction.');
    }
    const placeholder = JSON.stringify(compacted.summary.content);
    expect(placeholder).toContain(`${compacted.evictedMessageIds.length} message`);
    expect(placeholder).toMatch(/turn/iu);
    expect(placeholder).toMatch(/project files/iu);
    if (placeholder.includes('summary provider rejected')) {
      throw new Error('The placeholder must not expose the provider failure in model-visible history.');
    }
    if (failure === 'rejects') {
      expect(compacted.details?.summarizerError).toBe('summary provider rejected');
    }
    expect(await session.snapshot()).toMatchObject({ state: 'completed' });
    await log.close();
    await session.close();
  });

  it('should use a placeholder eviction when the summarizer emits a tool call', async () => {
    const file = createMemoryEventLogFile();
    await seedMessages(
      file,
      Array.from(
        { length: 8 },
        (_, index): ProviderMessage => ({
          id: testMessageId(`tool-summary-user-${index}`),
          role: 'user',
          content: `${index}-${'t'.repeat(4000)}`,
        }),
      ),
    );
    const transport = new ScriptedTransport((_call, request) =>
      request.systemPrompt.startsWith('You are a context summarization assistant')
        ? [
            {
              type: 'tool-input',
              toolCallId: testToolCallId('summary-tool-call'),
              toolName: 'read_file',
              input: { targetFile: 'main.ts' },
            },
            { type: 'completed', stopReason: 'toolUse' },
          ]
        : [{ type: 'completed', stopReason: 'stop' }],
    );
    const session = await createSession({ file, transport });

    await session.prompt({ id: testMessageId('tool-summary-next'), role: 'user', content: 'continue' });

    const log = await file.open();
    const events = await log.read();
    const compacted = events.find((event) => event.type === 'history.compacted');
    expect(compacted).toMatchObject({ type: 'history.compacted' });
    expect(compacted?.details?.summarizerError).toBe('Summarization failed: Compaction summary emitted a tool call.');
    expect(JSON.stringify(compacted)).toMatch(/project files/iu);
    expect(await session.snapshot()).toMatchObject({ state: 'completed' });
    await log.close();
    await session.close();
  });

  it.each(['prompt', 'resume'] as const)(
    'should cancel a %s while its start-of-turn transport summarizer is in flight',
    async (operation) => {
      const file = createMemoryEventLogFile();
      await seedMessages(
        file,
        Array.from(
          { length: 8 },
          (_, index): ProviderMessage => ({
            id: testMessageId(`abort-user-${index}`),
            role: 'user',
            content: `${index}-${'a'.repeat(4000)}`,
          }),
        ),
      );
      const started = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      let summarizerSignal: AbortSignal | undefined;
      const transport: ModelTransport = {
        funding: { type: 'unfunded' },
        async *stream(request): AsyncGenerator<ModelStreamEvent> {
          if (request.invocationPurpose === 'compaction') {
            summarizerSignal = request.signal;
            started.resolve();
            await release.promise;
            yield { type: 'completed', stopReason: 'aborted' };
            return;
          }
          yield { type: 'completed', stopReason: 'stop' };
        },
      };
      const session = await createSession({ file, transport });

      const running =
        operation === 'prompt'
          ? session.prompt({ id: testMessageId('abort-user-next'), role: 'user', content: 'continue' })
          : session.continue();
      await started.promise;
      session.abort();
      release.resolve();
      await running;

      expect(summarizerSignal?.aborted).toBe(true);
      const snapshot = await session.snapshot();
      expect(snapshot.state).toBe('cancelled');
      expect(
        snapshot.messages.filter(
          (message) => message.role === 'assistant' && Array.isArray(message.content) && message.content.length === 0,
        ),
      ).toEqual([]);
      const log = await file.open();
      const events = await log.read();
      expect(events.some((event) => event.type === 'history.compacted')).toBe(false);
      expect(await session.snapshot()).toMatchObject({ state: 'cancelled' });
      await log.close();
      await session.close();
    },
  );

  it('should re-check a run abort immediately before appending a compaction', async () => {
    const file = createMemoryEventLogFile();
    await seedMessages(
      file,
      Array.from(
        { length: 8 },
        (_, index): ProviderMessage => ({
          id: testMessageId(`late-abort-user-${index}`),
          role: 'user',
          content: `${index}-${'a'.repeat(4000)}`,
        }),
      ),
    );
    const stored = await file.open();
    const current: { session?: AgentSession } = {};
    let abortOnRead = false;
    const abortOnce = (): void => {
      if (abortOnRead) {
        abortOnRead = false;
        current.session?.abort();
      }
    };
    /* The history is read through `messages()` (RA-S10), the rows through `read()`: either read may be the last. */
    const eventLog: EventLogAppender = {
      ...stored,
      read: async () => {
        abortOnce();
        return stored.read();
      },
      messages: async () => {
        abortOnce();
        return stored.messages();
      },
    };
    const session = await createSession({
      file,
      eventLog,
      transport: new ScriptedTransport(() => [{ type: 'completed', stopReason: 'stop' }]),
      summarize: async () => {
        abortOnRead = true;
        return 'Summary completed before the stop.';
      },
    });
    current.session = session;

    await session.prompt({ id: testMessageId('late-abort-user-next'), role: 'user', content: 'continue' });

    const events = await stored.read();
    expect(events.some((event) => event.type === 'history.compacted')).toBe(false);
    expect(await session.snapshot()).toMatchObject({ state: 'cancelled' });
    await session.close();
  });

  it('should propagate a run abort returned by the transport summarizer', async () => {
    const file = createMemoryEventLogFile();
    await seedMessages(
      file,
      Array.from(
        { length: 8 },
        (_, index): ProviderMessage => ({
          id: testMessageId(`transport-abort-user-${index}`),
          role: 'user',
          content: `${index}-${'a'.repeat(4000)}`,
        }),
      ),
    );
    const controller = new AbortController();
    const transport = new ScriptedTransport((_call, request) => {
      if (request.systemPrompt.startsWith('You are a context summarization assistant')) {
        controller.abort();
        return [{ type: 'completed', stopReason: 'aborted' }];
      }
      return [{ type: 'completed', stopReason: 'stop' }];
    });
    const session = await createSession({ file, transport });

    await expect(session.agent.prepareNextTurn?.(controller.signal)).rejects.toMatchObject({ name: 'AbortError' });

    const log = await file.open();
    const events = await log.read();
    expect(events.some((event) => event.type === 'history.compacted')).toBe(false);
    await log.close();
    await session.close();
  });

  it('should complete a funded overflow retry and settle its prestarted tool pair', async () => {
    const file = createMemoryEventLogFile();
    await seedMessages(
      file,
      Array.from(
        { length: 4 },
        (_, index): ProviderMessage => ({
          id: testMessageId(`funded-overflow-user-${index}`),
          role: 'user',
          content: `${index}-${'f'.repeat(1000)}`,
        }),
      ),
    );
    const requests: ModelStreamRequest[] = [];
    let generationCalls = 0;
    const transport: ModelTransport = {
      // The refused attempt was bound, so the retry resolves and records it first; a refusal settles uncharged (W0.19).
      funding: fundedFacet(async (attemptId) => ({
        status: 'terminal',
        operationId: storedCreditOperationIdSchema.parse(`operation-${attemptId}`),
        outcome: 'released',
        chargedCreditAtoms: '0',
      })),
      async *stream(request): AsyncGenerator<ModelStreamEvent> {
        requests.push(request);
        await request.onInvocationBound?.({
          operationId: storedCreditOperationIdSchema.parse(`operation-${request.attemptId}`),
        });
        if (request.invocationPurpose === 'compaction') {
          yield { type: 'text-delta', text: 'Earlier funded work.' };
          yield { type: 'completed', stopReason: 'stop' };
          return;
        }
        generationCalls++;
        if (generationCalls === 1) {
          yield {
            type: 'tool-input',
            toolCallId: testToolCallId('overflow-tool-call'),
            toolName: 'inspect',
            input: { targetFile: 'overflow.ts' },
          };
          throw overflowRefusal();
        }
        yield { type: 'text-delta', text: 'Recovered after compaction.' };
        yield { type: 'completed', stopReason: 'stop' };
      },
    };
    const session = await createSession({
      file,
      transport,
      tools: toolRegistry('inspect', () => ({ inspected: true })),
    });

    await session.prompt({ id: testMessageId('funded-overflow-next'), role: 'user', content: 'continue' });

    const snapshot = await session.snapshot();
    expect(snapshot.failure).toBeUndefined();
    expect(requests.map((request) => request.invocationPurpose)).toEqual(['generation', 'compaction', 'generation']);
    const toolInputs = snapshot.messages.filter(
      (message) => message.role === 'tool-input' && message.toolCallId === testToolCallId('overflow-tool-call'),
    );
    const toolOutputs = snapshot.messages.filter(
      (message) => message.role === 'tool-output' && message.toolCallId === testToolCallId('overflow-tool-call'),
    );
    expect(toolInputs).toHaveLength(1);
    expect(toolOutputs).toHaveLength(1);
    const log = await file.open();
    const events = await log.read();
    expect(await session.snapshot()).toMatchObject({ state: 'completed' });
    expect(events.some((event) => event.type === 'history.compacted')).toBe(true);
    /* The refused attempt's answer is recorded before the retry is prepared (ChargeAfterRecordedLoss, RA-S11). */
    const settled = events.findIndex((event) => event.type === 'model.invocation-settled');
    expect(events[settled]).toMatchObject({ outcome: 'released', chargedCreditAtoms: '0' });
    expect(settled).toBeLessThan(
      events.findLastIndex((event) => event.type === 'model.invocation-prepared' && event.purpose === 'generation'),
    );
    await log.close();
    await session.close();
  });

  it('should not duplicate live messages when the between-turn projection rejects once', async () => {
    const file = createMemoryEventLogFile();
    const stored = await file.open();
    let readsBeforeFailure: number | undefined;
    const failOnce = (): void => {
      if (readsBeforeFailure === 0) {
        readsBeforeFailure = undefined;
        throw new Error('projection read rejected once');
      }
      if (readsBeforeFailure !== undefined) {
        readsBeforeFailure--;
      }
    };
    /* The history is read through `messages()` (RA-S10), the rows through `read()`. */
    const eventLog: EventLogAppender = {
      ...stored,
      read: async () => {
        failOnce();
        return stored.read();
      },
      messages: async () => {
        failOnce();
        return stored.messages();
      },
    };
    const transport = new ScriptedTransport((call) =>
      call === 1
        ? [
            {
              type: 'tool-input',
              toolCallId: testToolCallId('projection-call'),
              toolName: 'inspect',
              input: {},
            },
            { type: 'completed', stopReason: 'toolUse' },
          ]
        : [{ type: 'completed', stopReason: 'stop' }],
    );
    const baseTools = toolRegistry('inspect');
    const tools: ToolRegistry = {
      list: baseTools.list,
      invoke: vi.fn(async (invocation: Parameters<ToolRegistry['invoke']>[0]) => {
        const result = await baseTools.invoke(invocation);
        readsBeforeFailure = 1;
        return result;
      }),
    };
    const session = await createSession({ file, transport, tools, eventLog });

    await session.prompt({ id: testMessageId('projection-user'), role: 'user', content: 'inspect once' });

    const liveFailureMessages = session.agent.state.messages.filter(
      (message) => message.role === 'assistant' && message.errorMessage === 'projection read rejected once',
    );
    expect(liveFailureMessages).toHaveLength(1);
    expect(await session.snapshot()).toMatchObject({
      state: 'failed',
      failure: { code: 'SESSION_LOG_INTEGRITY', message: 'projection read rejected once' },
    });
    await session.close();
  });
});
