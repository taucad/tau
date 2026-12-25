import { normalizeContext } from '@earendil-works/pi-ai';
import { describe, expect, it, vi } from 'vitest';
import type { Api, Model, Usage } from '@earendil-works/pi-ai';
import type { AgentLogEvent, JsonObject, LogEventBase, ProviderMessage } from '#log/event-types.js';
import { parseEventLog, serializeLogEvent } from '#log/serialization.js';
import { reduceEventLog } from '#log/reducer.js';
import type {
  AgentLiveEvent,
  HostToolInvocation,
  InvocationFunding,
  ModelStreamEvent,
  ModelStreamRequest,
  ModelTransport,
  ToolRegistry,
} from '#waist/ports.js';
import {
  createMemoryEventLog,
  createMemoryEventLogFile,
  sharedRead,
  fundedFacet,
  stubModel,
} from '#harness/harness.fixture.js';
import type { InvocationResolution } from '#wire/gateway.js';
import { MessageIdentities, piMessageToProvider, providerMessageToPi } from '#harness/session-record.js';
import { createAgentSession, createTransportStreamFunction } from '#harness/session.js';
import type { AgentRunOutcome } from '#harness/session.js';
import {
  createCachedSystemPromptBlocks,
  createGatewayModelTransport,
  GatewayModelTransportError,
} from '#transport/gateway-model-transport.js';
import { testChatId, testMessageId, testModelAttemptId, testToolCallId, testTurnId } from '#test/wire-ids.fixture.js';
import type { ModelAttemptId } from '#wire/ids.js';
import { storedRunIdSchema, storedCreditOperationIdSchema } from '#wire/stored-ids.js';
import { modelRouteIdSchema } from '@taucad/project-core/model-route-id';

const usage = (input: number, output: number): Usage => ({
  input,
  output,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: input + output,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
});

const seedHistory = (): AgentLogEvent[] => {
  const events: AgentLogEvent[] = [];
  const base = (sequence: number): LogEventBase => ({
    version: 1,
    leaderEpoch: 'epoch-1',
    sequence,
    recordedAt: '2026-09-01T00:00:00.000Z',
    runId: storedRunIdSchema.parse('run-1'),
  });
  for (let index = 0; index < 7; index++) {
    const toolCallId = testToolCallId(`old-call-${index}`);
    const assistant: ProviderMessage = {
      id: testMessageId(`old-assistant-${index}`),
      role: 'assistant',
      content: [
        {
          type: 'toolCall',
          id: toolCallId,
          name: 'read_file',
          arguments: { targetFile: 'main.ts' },
        },
      ],
      metadata: {
        api: 'openai-responses',
        provider: 'stub',
        model: 'stub-model',
        stopReason: 'toolUse',
        timestamp: index,
      },
    };
    events.push(
      { ...base(events.length), type: 'message.appended', message: assistant },
      {
        ...base(events.length + 1),
        type: 'message.appended',
        message: {
          id: testMessageId(`old-input-${index}`),
          role: 'tool-input',
          toolCallId,
          toolName: 'read_file',
          content: { targetFile: 'main.ts' },
        },
      },
      {
        ...base(events.length + 2),
        type: 'message.appended',
        message: {
          id: testMessageId(`old-output-${index}`),
          role: 'tool-output',
          toolCallId,
          toolName: 'read_file',
          content: index < 2 ? 'x'.repeat(21_000) : `small-${index}`,
          isError: false,
          metadata: { timestamp: index },
        },
      },
    );
  }
  return events;
};

class DeterministicToolCallingTransport implements ModelTransport {
  public readonly funding = fundedFacet();
  public readonly requests: ModelStreamRequest[] = [];
  private primaryCalls = 0;

  public async *stream(request: ModelStreamRequest): AsyncGenerator<ModelStreamEvent> {
    this.requests.push(request);
    await request.onInvocationBound?.({
      operationId: storedCreditOperationIdSchema.parse(`operation-${request.attemptId}`),
    });
    if (request.systemPrompt.startsWith('You are a context summarization assistant')) {
      yield { type: 'text-delta', text: 'Earlier reads all targeted main.ts.' };
      yield { type: 'completed', stopReason: 'stop' };
      return;
    }

    this.primaryCalls++;
    if (this.primaryCalls === 1) {
      yield {
        type: 'tool-input',
        toolCallId: testToolCallId('new-call-1'),
        toolName: 'read_file',
        input: { targetFile: '/cached.ts' },
      };
      yield { type: 'usage', usage: usage(100, 10) };
      yield { type: 'completed', stopReason: 'toolUse' };
      return;
    }

    yield { type: 'text-delta', text: String.raw`Finished \(x\).` };
    yield { type: 'usage', usage: usage(80, 4) };
    yield { type: 'completed', stopReason: 'stop' };
  }
}

describe('pi full-turn parity fixture', () => {
  // EQ1: a terminal receipt continues the step under a new key (tau-agent-host.test.ts); a pending one never does.
  it('should wait, then end MODEL_ATTEMPT_PENDING and never redispatch a bound attempt the gateway has not finished', async () => {
    const log = await createMemoryEventLog([
      {
        version: 1,
        leaderEpoch: 'epoch-1',
        sequence: 0,
        recordedAt: '2026-09-01T00:00:00.000Z',
        runId: storedRunIdSchema.parse('run-lost-result'),
        type: 'model.invocation-prepared',
        attemptId: testModelAttemptId('attempt-lost-result'),
        purpose: 'generation',
        modelId: modelRouteIdSchema.parse('stub-model'),
      },
      {
        version: 1,
        leaderEpoch: 'epoch-1',
        sequence: 1,
        recordedAt: '2026-09-01T00:00:01.000Z',
        runId: storedRunIdSchema.parse('run-lost-result'),
        type: 'model.invocation-bound',
        attemptId: testModelAttemptId('attempt-lost-result'),
        operationId: storedCreditOperationIdSchema.parse('operation-lost-result'),
        status: 'pending',
      },
    ]);
    const stream = vi.fn(async function* () {
      yield { type: 'completed', stopReason: 'stop' } as const;
    });
    const resolveInvocation = vi.fn(async (): Promise<InvocationResolution> => ({ status: 'pending' }));
    const resume = async (resumedLog: typeof log, suffix: string): Promise<AgentRunOutcome> => {
      const session = await createAgentSession({
        chatId: testChatId('chat-lost-result'),
        runId: storedRunIdSchema.parse('run-lost-result'),
        leaderEpoch: 'epoch-1',
        systemPrompt: 'system',
        model: {
          id: 'stub-model',
          contextWindow: 8192,
          providerKind: 'openai',
        },
        modelTransport: { funding: fundedFacet(resolveInvocation), stream },
        toolRegistry: { list: () => [], invoke: vi.fn() },
        eventLog: resumedLog,
        // The waits between lookups pass at once.
        clock: { setTimeout: (callback: () => void) => setTimeout(callback), clearTimeout },
      });

      return session.prompt({
        id: testMessageId(`user-lost-result-${suffix}`),
        role: 'user',
        content: 'continue',
      });
    };
    await expect(resume(log, 'first')).resolves.toMatchObject({
      outcome: 'failed',
      failure: { code: 'MODEL_ATTEMPT_PENDING', details: { attemptId: testModelAttemptId('attempt-lost-result') } },
    });
    const firstEvents = await log.read();
    await resume(await createMemoryEventLog(firstEvents.slice(0, 2)), 'second');

    // Each run asks once, then six more times while it waits for the gateway to finish.
    expect(resolveInvocation).toHaveBeenCalledTimes(14);
    expect(stream).not.toHaveBeenCalled();
    const events = await log.read();
    expect(events.filter((event) => event.type === 'model.invocation-prepared')).toHaveLength(1);
  });

  it.each(['generation', 'compaction'] as const)(
    'should record a void and prepare the next key when admission refused the prepared %s attempt',
    async (purpose) => {
      const log = await createMemoryEventLog([
        {
          version: 1,
          leaderEpoch: 'epoch-1',
          sequence: 0,
          recordedAt: '2026-09-01T00:00:00.000Z',
          runId: storedRunIdSchema.parse('run-refused'),
          type: 'model.invocation-prepared',
          attemptId: testModelAttemptId('attempt-refused'),
          purpose,
          modelId: modelRouteIdSchema.parse('stub-model'),
        },
      ]);
      const attempts: string[] = [];
      const resolveInvocation = vi.fn(async (): Promise<InvocationResolution> => ({ status: 'voided' }));
      const session = await createAgentSession({
        chatId: testChatId('chat-refused'),
        runId: storedRunIdSchema.parse('run-refused'),
        leaderEpoch: 'epoch-1',
        systemPrompt: 'system',
        model: { id: 'stub-model', contextWindow: 8192, providerKind: 'openai' },
        modelTransport: {
          funding: fundedFacet(resolveInvocation),
          async *stream(request) {
            attempts.push(request.attemptId);
            await request.onInvocationBound?.({ operationId: storedCreditOperationIdSchema.parse('operation-funded') });
            yield { type: 'text-delta', text: 'resumed' };
            yield { type: 'completed', stopReason: 'stop' };
          },
        },
        toolRegistry: { list: () => [], invoke: vi.fn() },
        eventLog: log,
      });

      await session.prompt({ id: testMessageId('user-refused'), role: 'user', content: 'continue' });

      expect(resolveInvocation).toHaveBeenCalledWith('attempt-refused');
      /* The next key is deterministic: `${runId}:${attempt}:${position}` (RA-R11). */
      expect(attempts).toEqual(['run-refused:1:0']);
      const events = await log.read();
      expect(events.filter((event) => event.type === 'model.invocation-prepared')).toHaveLength(2);
      /* The void is recorded before the next prepared row (ChargeAfterRecordedLoss). */
      const settled = events.findIndex((event) => event.type === 'model.invocation-settled');
      expect(events[settled]).toMatchObject({ attemptId: testModelAttemptId('attempt-refused'), outcome: 'voided' });
      expect(settled).toBeLessThan(events.findLastIndex((event) => event.type === 'model.invocation-prepared'));
      expect(events.filter((event) => event.type === 'model.invocation-bound')).toHaveLength(1);
    },
  );

  // WP-10 step A item 3: the bound row is ordered when the gateway answers and awaited before the attempt settles.
  it('should read the reply while the bound row is still being written, and land it before the reply', async () => {
    const stored = await createMemoryEventLog();
    const binding = Promise.withResolvers<void>();
    const eventLog = {
      ...stored,
      append: async (event: AgentLogEvent) => {
        if (event.type === 'model.invocation-bound') {
          await binding.promise;
        }
        return stored.append(event);
      },
    };
    const session = await createAgentSession({
      chatId: testChatId('chat-bound'),
      runId: storedRunIdSchema.parse('run-bound'),
      leaderEpoch: 'epoch-1',
      systemPrompt: 'system',
      model: { id: 'stub-model', contextWindow: 8192, providerKind: 'openai' },
      modelTransport: {
        funding: fundedFacet(),
        async *stream(request) {
          /* Held until the body is read: were the bound row on the first-byte path, this would never return. */
          await request.onInvocationBound?.({ operationId: storedCreditOperationIdSchema.parse('operation-bound') });
          yield { type: 'text-delta', text: 'hello' };
          binding.resolve();
          yield { type: 'completed', stopReason: 'stop' };
        },
      },
      toolRegistry: { list: () => [], invoke: vi.fn() },
      eventLog,
    });

    await session.prompt({ id: testMessageId('user-bound'), role: 'user', content: 'hi' });

    const events = await stored.read();
    const bound = events.findIndex((event) => event.type === 'model.invocation-bound');
    const reply = events.findIndex((event) => event.type === 'message.appended' && event.message.role === 'assistant');
    expect(bound).toBeGreaterThan(events.findIndex((event) => event.type === 'model.invocation-prepared'));
    expect(bound).toBeLessThan(reply);
  });

  // WP-10 step B: the request leaves only once the rows before it are durable, and the outcome waits for its rows.
  it('should send no model request until the rows before it are durable', async () => {
    const eventLog = await createMemoryEventLog();
    const flush = Promise.withResolvers<void>();
    let flushed = false;
    const durable = vi.fn(async () => {
      await flush.promise;
      flushed = true;
    });
    const sent: boolean[] = [];
    const session = await createAgentSession({
      chatId: testChatId('chat-barrier'),
      runId: storedRunIdSchema.parse('run-barrier'),
      leaderEpoch: 'epoch-1',
      systemPrompt: 'system',
      model: { id: 'stub-model', contextWindow: 8192, providerKind: 'openai' },
      modelTransport: {
        funding: fundedFacet(),
        async *stream() {
          sent.push(flushed);
          yield { type: 'text-delta', text: 'hello' };
          yield { type: 'completed', stopReason: 'stop' };
        },
      },
      toolRegistry: { list: () => [], invoke: vi.fn() },
      eventLog,
      durable,
    });

    const ended = session.prompt({ id: testMessageId('user-barrier'), role: 'user', content: 'hi' });
    await vi.waitFor(() => {
      expect(durable).toHaveBeenCalled();
    });
    expect(sent).toEqual([]);
    flush.resolve();

    await expect(ended).resolves.toEqual({ outcome: 'completed' });
    expect(sent).toEqual([true]);
    /* Once before the request, once before the outcome is told. */
    expect(durable.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('should fail an attempt whose rows cannot be made durable', async () => {
    const eventLog = await createMemoryEventLog();
    let calls = 0;
    const session = await createAgentSession({
      chatId: testChatId('chat-undurable'),
      runId: storedRunIdSchema.parse('run-undurable'),
      leaderEpoch: 'epoch-1',
      systemPrompt: 'system',
      model: { id: 'stub-model', contextWindow: 8192, providerKind: 'openai' },
      modelTransport: {
        funding: fundedFacet(),
        async *stream() {
          yield { type: 'text-delta', text: 'hello' };
          yield { type: 'completed', stopReason: 'stop' };
        },
      },
      toolRegistry: { list: () => [], invoke: vi.fn() },
      eventLog,
      /* The request's barrier passes; the flush after the reply fails. */
      durable: async () => {
        calls += 1;
        if (calls > 1) {
          throw Object.assign(new Error('flush failed'), { code: 'LOG_POISONED' });
        }
      },
    });

    await expect(
      session.prompt({ id: testMessageId('user-undurable'), role: 'user', content: 'hi' }),
    ).resolves.toMatchObject({
      outcome: 'failed',
      failure: { code: 'LOG_POISONED' },
    });
  });

  it('should fail the attempt when its bound row cannot be written', async () => {
    const stored = await createMemoryEventLog();
    const eventLog = {
      ...stored,
      append: async (event: AgentLogEvent) => {
        if (event.type === 'model.invocation-bound') {
          throw new Error('simulated bound append failure');
        }
        return stored.append(event);
      },
    };
    const session = await createAgentSession({
      chatId: testChatId('chat-unbound'),
      runId: storedRunIdSchema.parse('run-unbound'),
      leaderEpoch: 'epoch-1',
      systemPrompt: 'system',
      model: { id: 'stub-model', contextWindow: 8192, providerKind: 'openai' },
      modelTransport: {
        funding: fundedFacet(),
        async *stream(request) {
          await request.onInvocationBound?.({ operationId: storedCreditOperationIdSchema.parse('operation-unbound') });
          yield { type: 'text-delta', text: 'hello' };
          yield { type: 'completed', stopReason: 'stop' };
        },
      },
      toolRegistry: { list: () => [], invoke: vi.fn() },
      eventLog,
    });

    await session.prompt({ id: testMessageId('user-unbound'), role: 'user', content: 'hi' });

    const events = await stored.read();
    expect(events.some((event) => event.type === 'model.invocation-bound')).toBe(false);
    const reply = events.findLast((event) => event.type === 'message.appended' && event.message.role === 'assistant');
    expect(reply?.type === 'message.appended' ? reply.message.metadata : undefined).toMatchObject({
      stopReason: 'error',
      errorMessage: 'simulated bound append failure',
    });
  });

  it('does not call the transport when the prepared marker cannot be durably appended', async () => {
    const stored = await createMemoryEventLog();
    const eventLog = {
      ...stored,
      append: vi.fn(async (event: AgentLogEvent) => {
        if (event.type === 'model.invocation-prepared') {
          throw new Error('simulated durable append failure');
        }
        return stored.append(event);
      }),
    };
    const stream = vi.fn(async function* () {
      yield { type: 'completed', stopReason: 'stop' } as const;
    });
    const session = await createAgentSession({
      chatId: testChatId('chat-append-failure'),
      runId: storedRunIdSchema.parse('run-append-failure'),
      leaderEpoch: 'epoch-1',
      systemPrompt: 'system',
      model: { id: 'stub-model', contextWindow: 8192, providerKind: 'openai' },
      modelTransport: {
        funding: fundedFacet(),
        stream,
      },
      toolRegistry: { list: () => [], invoke: vi.fn() },
      eventLog,
    });

    await session.prompt({
      id: testMessageId('user-append-failure'),
      role: 'user',
      content: 'continue',
    });

    expect(stream).not.toHaveBeenCalled();
    const storedEvents = await stored.read();
    expect(storedEvents.some((event) => event.type === 'model.invocation-prepared')).toBe(false);
  });

  it('uses fresh funded attempts for tool-loop steps and no financial events for a local provider', async () => {
    const fundedLog = await createMemoryEventLog();
    const attempts: string[] = [];
    let calls = 0;
    const funded: ModelTransport = {
      funding: fundedFacet(),
      async *stream(request) {
        attempts.push(request.attemptId);
        calls++;
        await request.onInvocationBound?.({
          operationId: storedCreditOperationIdSchema.parse(`operation-${calls}`),
        });
        if (calls === 1) {
          yield {
            type: 'tool-input',
            toolCallId: testToolCallId('call-1'),
            toolName: 'inspect',
            input: {},
          };
          yield { type: 'completed', stopReason: 'toolUse' };
          return;
        }
        yield { type: 'text-delta', text: 'done' };
        yield { type: 'completed', stopReason: 'stop' };
      },
    };
    const fundedSession = await createAgentSession({
      chatId: testChatId('chat-funded-steps'),
      runId: storedRunIdSchema.parse('run-funded-steps'),
      leaderEpoch: 'epoch-1',
      systemPrompt: 'system',
      model: { id: 'stub-model', contextWindow: 8192, providerKind: 'openai' },
      modelTransport: funded,
      toolRegistry: {
        list: () => [
          {
            name: 'inspect',
            description: 'Inspect.',
            inputSchema: { type: 'object' },
            ...sharedRead,
          },
        ],
        invoke: async () => ({ content: {}, isError: false }),
      },
      eventLog: fundedLog,
    });
    await fundedSession.prompt({
      id: testMessageId('user-funded-steps'),
      role: 'user',
      content: 'inspect',
    });
    expect(new Set(attempts).size).toBe(2);
    const fundedEvents = await fundedLog.read();
    expect(fundedEvents.filter((event) => event.type === 'model.invocation-bound')).toHaveLength(2);

    const localLog = await createMemoryEventLog();
    const localRequests: ModelStreamRequest[] = [];
    const localSession = await createAgentSession({
      chatId: testChatId('chat-local'),
      runId: storedRunIdSchema.parse('run-local'),
      leaderEpoch: 'epoch-1',
      systemPrompt: 'system',
      model: { id: 'local-model', contextWindow: 8192, providerKind: 'ollama' },
      modelTransport: {
        funding: fundedFacet(undefined, (providerKind) => providerKind !== 'ollama'),
        async *stream(request) {
          localRequests.push(request);
          yield { type: 'text-delta', text: 'local' };
          yield { type: 'completed', stopReason: 'stop' };
        },
      },
      toolRegistry: { list: () => [], invoke: vi.fn() },
      eventLog: localLog,
    });
    await localSession.prompt({
      id: testMessageId('user-local'),
      role: 'user',
      content: 'local',
    });
    expect(localRequests[0]?.onInvocationBound).toBeUndefined();
    const localEvents = await localLog.read();
    expect(localEvents.some((event) => event.type.startsWith('model.invocation-'))).toBe(false);
  });

  it('starts a complete valid tool while a later tool input is still streaming', async () => {
    const held = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let calls = 0;
    const live: AgentLiveEvent[] = [];
    const invoke = vi.fn(async (invocation: HostToolInvocation) => {
      invocation.onUpdate?.({ content: `${invocation.toolCallId}:halfway`, isError: false });
      return { content: 'ok', isError: false };
    });
    const session = await createAgentSession({
      chatId: testChatId('eager-chat'),
      runId: storedRunIdSchema.parse('eager-run'),
      leaderEpoch: 'eager-epoch',
      systemPrompt: 'system',
      model: { id: 'stub-model', contextWindow: 8192, providerKind: 'openai' },
      modelTransport: {
        funding: { type: 'unfunded' },
        async *stream(): AsyncGenerator<ModelStreamEvent> {
          calls++;
          if (calls > 1) {
            yield { type: 'completed', stopReason: 'stop' };
            return;
          }
          yield {
            type: 'tool-input-start',
            contentIndex: 0,
            toolCallId: testToolCallId('call-a'),
            toolName: 'read_file',
          };
          yield {
            type: 'tool-input',
            contentIndex: 0,
            toolCallId: testToolCallId('call-a'),
            toolName: 'read_file',
            input: { targetFile: 'a.ts' },
          };
          yield {
            type: 'tool-input-start',
            contentIndex: 1,
            toolCallId: testToolCallId('call-b'),
            toolName: 'read_file',
          };
          held.resolve();
          await release.promise;
          yield {
            type: 'tool-input',
            contentIndex: 1,
            toolCallId: testToolCallId('call-b'),
            toolName: 'read_file',
            input: { targetFile: 'b.ts' },
          };
          yield { type: 'completed', stopReason: 'toolUse' };
        },
      },
      toolRegistry: {
        list: () => [
          {
            name: 'read_file',
            description: 'Read a file.',
            inputSchema: {
              type: 'object',
              properties: { targetFile: { type: 'string' } },
              required: ['targetFile'],
              additionalProperties: false,
            },
            ...sharedRead,
          },
        ],
        invoke,
      },
      onLiveEvent: (event) => {
        live.push(event);
      },
      eventLog: await createMemoryEventLog(),
    });

    const prompt = session.prompt({ id: testMessageId('eager-user'), role: 'user', content: 'read both' });
    await held.promise;
    await vi.waitFor(() => {
      expect(invoke).toHaveBeenCalledWith(expect.objectContaining({ toolCallId: testToolCallId('call-a') }));
    });
    expect(live).toContainEqual(
      expect.objectContaining({
        type: 'tool-output-update',
        toolCallId: testToolCallId('call-a'),
        toolName: 'read_file',
        output: 'call-a:halfway',
        isError: false,
      }),
    );
    expect(invoke).not.toHaveBeenCalledWith(expect.objectContaining({ toolCallId: testToolCallId('call-b') }));
    release.resolve();
    await prompt;

    expect(invoke.mock.calls.map(([call]) => call.toolCallId)).toEqual(['call-a', 'call-b']);
    const liveTypes = live.map((event) => event.type);
    expect(liveTypes.indexOf('tool-output-update')).toBeGreaterThan(liveTypes.indexOf('tool-input-end'));
    await session.close();
  });

  it('commits the eager-dispatch assistant row as a checkpoint and the message end as final', async () => {
    const log = await createMemoryEventLog();
    let calls = 0;
    const session = await createAgentSession({
      chatId: testChatId('prestart-checkpoint'),
      runId: storedRunIdSchema.parse('prestart-checkpoint'),
      leaderEpoch: 'prestart-checkpoint',
      systemPrompt: 'system',
      model: { id: 'stub-model', contextWindow: 8192, providerKind: 'openai' },
      modelTransport: {
        funding: { type: 'unfunded' },
        async *stream() {
          calls++;
          if (calls === 1) {
            yield { type: 'text-delta', text: 'Reading.' } as const;
            yield {
              type: 'tool-input',
              toolCallId: testToolCallId('eager-call'),
              toolName: 'read_file',
              input: { targetFile: 'main.ts' },
            } as const;
            yield { type: 'completed', stopReason: 'toolUse' } as const;
            return;
          }
          yield { type: 'completed', stopReason: 'stop' } as const;
        },
      },
      toolRegistry: {
        list: () => [
          {
            name: 'read_file',
            description: 'Read a file.',
            inputSchema: {
              type: 'object',
              properties: { targetFile: { type: 'string' } },
              required: ['targetFile'],
              additionalProperties: false,
            },
            ...sharedRead,
          },
        ],
        invoke: async () => ({ content: 'source', isError: false }),
      },
      eventLog: log,
    });
    await session.prompt({ id: testMessageId('prestart-user'), role: 'user', content: 'read' });
    const events = await log.read();
    await session.close();

    const rows = events.flatMap((event) => {
      if (event.type === 'message.appended' && event.message.role === 'assistant') {
        return [event.message];
      }
      return event.type === 'message.envelope-replaced' && event.replacement.role === 'assistant'
        ? [event.replacement]
        : [];
    });
    const eager = rows.filter((row) => JSON.stringify(row.content).includes('eager-call'));
    const streamState = (row: ProviderMessage): unknown => {
      const marker = row.metadata?.tauInternal;
      return marker !== undefined && typeof marker === 'object' && !Array.isArray(marker)
        ? marker['streamState']
        : undefined;
    };
    // The early row lets the tool start before the block ends; the message end closes it.
    expect(eager.map((row) => streamState(row))).toEqual(['checkpoint', undefined]);
  });

  it('never eagerly invokes invalid arguments or work whose durable input append failed', async () => {
    const definition = {
      name: 'read_file',
      description: 'Read a file.',
      inputSchema: {
        type: 'object',
        properties: { targetFile: { type: 'string' } },
        required: ['targetFile'],
        additionalProperties: false,
      },
      ...sharedRead,
    } as const;
    const run = async (input: JsonObject, eventLog?: Awaited<ReturnType<typeof createMemoryEventLog>>) => {
      const invoke = vi.fn(async () => ({ content: 'source', isError: false }));
      let calls = 0;
      const log = eventLog ?? (await createMemoryEventLog());
      const session = await createAgentSession({
        chatId: testChatId('eager-guard'),
        runId: storedRunIdSchema.parse(`eager-guard-${JSON.stringify(input)}`),
        leaderEpoch: 'eager-guard',
        systemPrompt: 'system',
        model: { id: 'stub-model', contextWindow: 8192, providerKind: 'openai' },
        modelTransport: {
          funding: { type: 'unfunded' },
          async *stream() {
            calls++;
            if (calls === 1) {
              yield {
                type: 'tool-input',
                toolCallId: testToolCallId('guarded-call'),
                toolName: 'read_file',
                input,
              } as const;
              yield { type: 'completed', stopReason: 'toolUse' } as const;
              return;
            }
            yield { type: 'completed', stopReason: 'stop' } as const;
          },
        },
        toolRegistry: { list: () => [definition], invoke },
        eventLog: log,
      });
      await session.prompt({ id: testMessageId('guard-user'), role: 'user', content: 'read' });
      await session.close();
      return invoke;
    };

    expect(await run({})).not.toHaveBeenCalled();

    const stored = await createMemoryEventLog();
    const failingLog = {
      ...stored,
      append: async (event: AgentLogEvent) => {
        if (
          event.type === 'message.appended' &&
          event.message.role === 'assistant' &&
          JSON.stringify(event.message.content).includes('guarded-call')
        ) {
          throw new Error('simulated eager input persistence failure');
        }
        return stored.append(event);
      },
    };
    expect(await run({ targetFile: 'main.ts' }, failingLog)).not.toHaveBeenCalled();
  });

  it('drives middleware, substituted tools, and byte-identical A1 replay through one real pi turn', async () => {
    const log = await createMemoryEventLog(seedHistory());
    const transport = new DeterministicToolCallingTransport();
    const invoke = vi.fn(async () => ({
      content: { source: 'real' },
      isError: false,
    }));
    const tools: ToolRegistry = {
      list: () => [
        {
          name: 'read_file',
          description: 'Read one workspace file',
          inputSchema: {
            type: 'object',
            properties: { targetFile: { type: 'string' } },
            required: ['targetFile'],
            additionalProperties: false,
          },
          ...sharedRead,
        },
      ],
      invoke,
    };
    let id = 0;
    let tick = 0;
    const compactions: string[] = [];
    const session = await createAgentSession({
      chatId: testChatId('chat-1'),
      runId: storedRunIdSchema.parse('run-1'),
      leaderEpoch: 'epoch-1',
      systemPrompt: 'You are a CAD agent.',
      model: { id: 'stub-model', contextWindow: 8192 },
      modelTransport: transport,
      toolRegistry: tools,
      eventLog: log,
      /* The seeded reads came before the person spoke, so they no longer count toward a nudge; the fixture still
       * carries one safeguard row through the turn, fired by this turn's own read. */
      safeguardThresholds: { identicalCall: 1 },
      substituteToolResult: async (invocation) => ({
        content: { source: 'cache', input: invocation.input },
        isError: false,
      }),
      createId: () => `generated-${id++}`,
      now: () => new Date(Date.UTC(2026, 8, 1, 0, 0, tick++)),
      onCompaction: (outcome) => {
        if (outcome.tier) {
          compactions.push(outcome.tier);
        }
      },
    });

    await session.prompt({
      id: testMessageId('turn-1'),
      role: 'user',
      content: 'Read the cached file and finish.',
    });

    const events = await log.read();
    const snapshot = await session.snapshot();
    const replay = reduceEventLog(parseEventLog(events.map((event) => serializeLogEvent(event)).join('')));
    const toolInput = snapshot.messages.find(
      (message) => message.role === 'tool-input' && message.toolCallId === testToolCallId('new-call-1'),
    );
    const toolOutput = snapshot.messages.find(
      (message) => message.role === 'tool-output' && message.toolCallId === testToolCallId('new-call-1'),
    );
    const final = snapshot.messages.findLast((message) => message.role === 'assistant');
    const healedAssistant = snapshot.messages.find(
      (message) => message.role === 'assistant' && JSON.stringify(message.content).includes('new-call-1'),
    );
    const replayedAssistant = transport.requests[1]?.messages.find(
      (message) => message.role === 'assistant' && JSON.stringify(message.content).includes('new-call-1'),
    );

    expect(invoke).not.toHaveBeenCalled();
    expect(toolInput?.content).toEqual({ targetFile: 'cached.ts' });
    expect(JSON.stringify(healedAssistant?.content)).toContain('"targetFile":"cached.ts"');
    expect(JSON.stringify(replayedAssistant?.content)).toContain('"targetFile":"cached.ts"');
    expect(JSON.stringify(replayedAssistant?.content)).not.toContain('"targetFile":"/cached.ts"');
    expect(toolOutput).toMatchObject({
      content: { source: 'cache' },
      isError: false,
    });
    expect(JSON.stringify(toolOutput?.content)).toContain('cached.ts');
    /* The reply is stored as the provider wrote it; the renderer owns the `$` delimiters. */
    expect(final?.content).toMatchObject([{ type: 'text', text: String.raw`Finished \(x\).` }]);
    const safeguardEvents = events.filter((event) => event.type === 'safeguard.recorded');
    const safeguardMessage = snapshot.messages.find((message) => message.id.startsWith('tau:safeguard:'));
    expect(safeguardEvents).toHaveLength(1);
    expect(safeguardEvents[0]?.type === 'safeguard.recorded' && safeguardEvents[0].action).toBe('nudge');
    expect(
      safeguardEvents[0]?.type === 'safeguard.recorded' && safeguardEvents[0].action === 'nudge'
        ? safeguardEvents[0].message.id
        : '',
    ).toMatch(/^tau:safeguard:[\da-f]{16}:/u);
    expect(safeguardMessage?.role).toBe('user');
    expect(JSON.stringify(safeguardMessage?.metadata?.tauInternal)).toContain('"kind":"safeguard"');
    expect(JSON.stringify(safeguardMessage?.metadata?.tauInternal)).toContain('"pruning":"preserve-until-compaction"');
    /* The nudge answers this turn's read: the turn's first request carries none for what an earlier turn did. */
    expect(JSON.stringify(transport.requests[0]?.messages)).not.toContain('<system-reminder>');
    expect(JSON.stringify(transport.requests[1]?.messages)).toContain('<system-reminder>');
    expect(compactions).toContain('tool_result_clearing');
    expect(new Set(transport.requests.map((request) => request.attemptId)).size).toBe(transport.requests.length);
    expect(events.filter((event) => event.type === 'model.invocation-bound')).toHaveLength(transport.requests.length);
    expect(
      events.filter(
        (event) =>
          event.type === 'message.envelope-replaced' &&
          event.replacement.role === 'tool-output' &&
          event.replacement.content === '[Old tool result content cleared]',
      ),
    ).toHaveLength(2);
    expect(
      transport.requests[0]?.messages.some(
        (message) => message.role === 'tool-output' && message.content === '[Old tool result content cleared]',
      ),
    ).toBe(true);
    /* The session never writes `run.lifecycle`: M1 maps its outcome to the ending row (RA-S4). */
    expect(events.filter((event) => event.type === 'run.lifecycle')).toEqual([]);
    expect(snapshot.messages.some((message) => message.role === 'tool-input')).toBe(true);
    expect(snapshot.messages.some((message) => message.role === 'tool-output')).toBe(true);
    expect(JSON.stringify(replay)).toBe(JSON.stringify(snapshot.messages));
    expect(snapshot).toMatchObject({
      chatId: 'chat-1',
      runId: 'run-1',
      turnId: testTurnId('turn-1'),
      state: 'completed',
    });
    await session.close();
  });

  it('should close and reopen one chat log for two independently admitted runs', async () => {
    const file = createMemoryEventLogFile();
    const requests: ModelStreamRequest[] = [];
    const transport = (text: string): ModelTransport => ({
      funding: { type: 'unfunded' },
      async *stream(request): AsyncGenerator<ModelStreamEvent> {
        requests.push(request);
        yield { type: 'text-delta', text };
        yield { type: 'usage', usage: usage(3, 1) };
        yield { type: 'completed', stopReason: 'stop' };
      },
    });
    const noTools: ToolRegistry = {
      list: () => [],
      invoke: async () => ({ content: null, isError: false }),
    };
    const first = await createAgentSession({
      chatId: testChatId('chat-consecutive'),
      runId: storedRunIdSchema.parse('run-1'),
      leaderEpoch: 'epoch-1',
      systemPrompt: 'committed system',
      model: { id: 'stub', contextWindow: 200_000 },
      modelTransport: transport('first answer'),
      toolRegistry: noTools,
      eventLog: await file.open(),
      createId: () => 'run-1-message-0',
      now: () => new Date('2026-09-01T00:00:00.000Z'),
    });
    await first.prompt({ id: testMessageId('turn-1'), role: 'user', content: 'first turn' });
    await first.close();

    const second = await createAgentSession({
      chatId: testChatId('chat-consecutive'),
      runId: storedRunIdSchema.parse('run-2'),
      leaderEpoch: 'epoch-2',
      systemPrompt: 'committed system',
      model: { id: 'stub', contextWindow: 200_000 },
      modelTransport: transport('second answer'),
      toolRegistry: noTools,
      eventLog: await file.open(),
      createId: () => 'run-2-message-0',
      now: () => new Date('2026-09-01T00:00:01.000Z'),
    });
    await second.prompt({ id: testMessageId('turn-2'), role: 'user', content: 'second turn' });

    expect(requests[1]?.systemPrompt).toBe('committed system');
    const priorTimestamp = requests[1]?.messages[1]?.metadata?.timestamp;
    expect(typeof priorTimestamp).toBe('number');
    expect(requests[1]?.messages).toEqual([
      {
        id: testMessageId('turn-1'),
        role: 'user',
        content: 'first turn',
        metadata: { timestamp: 0 },
      },
      {
        id: testMessageId('run-1-message-0'),
        role: 'assistant',
        content: [{ type: 'text', text: 'first answer' }],
        metadata: {
          api: 'openai-completions',
          provider: 'tau-gateway',
          model: 'stub',
          usage: {
            input: 3,
            output: 1,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 4,
            cost: {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              total: 0,
            },
          },
          stopReason: 'stop',
          timestamp: priorTimestamp,
        },
      },
      {
        id: testMessageId('turn-2'),
        role: 'user',
        content: 'second turn',
        metadata: { timestamp: 0 },
      },
    ]);
    await second.close();
    const reopened = await file.open();
    const events = await reopened.read();
    expect(
      events.some(
        (event) =>
          event.runId === storedRunIdSchema.parse('run-2') && event.type === 'turn.history-projection-committed',
      ),
    ).toBe(true);
    await reopened.close();
  });

  it('should report the typed gateway reason in its failed outcome', async () => {
    const log = await createMemoryEventLog();
    const failure = new GatewayModelTransportError({
      code: 'PROVIDER_UNAVAILABLE',
      message: 'Tau model gateway returned HTTP 503 Service Unavailable.',
      status: 503,
    });
    const session = await createAgentSession({
      chatId: testChatId('chat-failed'),
      runId: storedRunIdSchema.parse('run-failed'),
      leaderEpoch: 'epoch-failed',
      systemPrompt: 'You are a CAD agent.',
      model: { id: 'stub', contextWindow: 200_000 },
      modelTransport: {
        funding: { type: 'unfunded' },
        // oxlint-disable-next-line require-yield -- The transport rejects before emitting a provider event.
        async *stream(): AsyncGenerator<ModelStreamEvent> {
          throw failure;
        },
      },
      toolRegistry: {
        list: () => [],
        invoke: async () => ({ content: null, isError: false }),
      },
      eventLog: log,
      createId: () => 'run-failed-message-0',
      now: () => new Date('2026-09-01T00:00:00.000Z'),
    });

    const outcome = await session.prompt({
      id: testMessageId('turn-failed'),
      role: 'user',
      content: 'build a drone',
    });
    const events = await log.read();

    expect(outcome).toEqual({
      outcome: 'failed',
      failure: {
        code: 'PROVIDER_UNAVAILABLE',
        message: 'Tau model gateway returned HTTP 503 Service Unavailable.',
        status: 503,
      },
    });
    const assistant = events.findLast((event) => event.type === 'message.appended');
    expect(assistant?.type === 'message.appended' && assistant.message.metadata?.stopReason).toBe('error');
    expect(assistant?.type === 'message.appended' && assistant.message.metadata?.errorMessage).toBe(failure.message);
    await session.close();
  });

  it('should report an abort with no failure detail so the UI keeps its own abort copy', async () => {
    const log = await createMemoryEventLog();
    const session = await createAgentSession({
      chatId: testChatId('chat-cancelled'),
      runId: storedRunIdSchema.parse('run-cancelled'),
      leaderEpoch: 'epoch-cancelled',
      systemPrompt: 'You are a CAD agent.',
      model: { id: 'stub', contextWindow: 200_000 },
      modelTransport: {
        funding: { type: 'unfunded' },
        async *stream(request): AsyncGenerator<ModelStreamEvent> {
          yield { type: 'text-delta', text: 'partial' };
          await new Promise((resolve) => {
            request.signal.addEventListener('abort', resolve, { once: true });
          });
          yield { type: 'usage', usage: usage(1, 1) };
          yield { type: 'completed', stopReason: 'aborted' };
        },
      },
      toolRegistry: {
        list: () => [],
        invoke: async () => ({ content: null, isError: false }),
      },
      eventLog: log,
      createId: () => 'run-cancelled-message-0',
      now: () => new Date('2026-09-01T00:00:00.000Z'),
    });

    const pending = session.prompt({
      id: testMessageId('turn-cancelled'),
      role: 'user',
      content: 'build a drone',
    });
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
    session.abort();

    expect(await pending).toEqual({ outcome: 'aborted' });
    await session.close();
  });

  it('should commit the user and exact client context before the first model call', async () => {
    const log = await createMemoryEventLog();
    const requests: ModelStreamRequest[] = [];
    const session = await createAgentSession({
      chatId: testChatId('chat-context'),
      runId: storedRunIdSchema.parse('run-context'),
      leaderEpoch: 'epoch-context',
      systemPrompt: 'static system\n\ndynamic system',
      systemPromptBlocks: createCachedSystemPromptBlocks({
        staticPrompt: 'static system',
        dynamicPrompt: 'dynamic system',
      }),
      model: { id: 'stub', contextWindow: 200_000 },
      modelTransport: {
        funding: { type: 'unfunded' },
        async *stream(request): AsyncGenerator<ModelStreamEvent> {
          requests.push(request);
          yield { type: 'completed', stopReason: 'stop' };
        },
      },
      toolRegistry: {
        list: () => [],
        invoke: async () => ({ content: null, isError: false }),
      },
      eventLog: log,
      clientContext: {
        skills: [
          {
            name: 'brep',
            description: 'Build native BRep geometry',
            fingerprint: 'skill-v1',
          },
        ],
        memory: { 'AGENTS.md': 'Use millimetres.' },
      },
      recentSkills: {
        load: async () => [
          {
            skillName: 'brep',
            resourceUri: 'skill://brep',
            fingerprint: 'skill-v1',
            content: 'Exact BRep instructions.',
          },
        ],
      },
      now: () => new Date('2026-09-01T00:00:00.000Z'),
    });
    await session.prompt({
      id: testMessageId('turn-context'),
      role: 'user',
      content: 'Build it.',
    });

    const events = await log.read();
    const projectionIndex = events.findIndex((event) => event.type === 'turn.history-projection-committed');
    expect(projectionIndex).toBeGreaterThanOrEqual(0);
    expect(events.findIndex((event) => event.type === 'message.appended')).toBeGreaterThan(projectionIndex);
    const projection = events[projectionIndex];
    if (projection?.type !== 'turn.history-projection-committed') {
      throw new Error('The committed turn projection is missing.');
    }
    expect(projection.message.id).toBe('turn-context');
    expect(projection.message.content).toBe('Build it.');
    expect(projection.context.version).toBe(1);
    expect(projection.context.systemPrompt).toContain('**brep**');
    expect(projection.context.systemPromptBlocks).toEqual([
      {
        type: 'text',
        text: 'static system',
        cacheControl: { type: 'ephemeral' },
      },
      expect.objectContaining({
        type: 'text',
        text: expect.stringContaining('**brep**') as string,
        cacheControl: { type: 'ephemeral' },
      }),
      { type: 'text', text: 'dynamic system' },
    ]);
    expect(
      projection.context.initialMessages.find((message) => message.id === testMessageId('tau:client-memory'))?.content,
    ).toContain('Use millimetres.');
    expect(
      projection.context.initialMessages.find(
        (message) => message.id === testMessageId('tau:recent-skills:chat-context:summary'),
      )?.content,
    ).toContain('skill://brep');
    expect(
      projection.context.postCompactionMessages.find(
        (message) => message.id === testMessageId('tau:recent-skills:chat-context:content'),
      )?.content,
    ).toContain('Exact BRep instructions.');
    expect(requests[0]?.systemPrompt).toContain('**brep**');
    expect(requests[0]?.systemPromptBlocks).toEqual(projection.context.systemPromptBlocks);
    expect(JSON.stringify(requests[0]?.messages)).toContain('Use millimetres.');
    expect(JSON.stringify(requests[0]?.messages)).toContain('skill://brep');
    await session.close();
  });

  it('should rebuild the first model call from its committed context instead of ambient options', async () => {
    const contextMessage: ProviderMessage = {
      id: testMessageId('tau:client-memory'),
      role: 'user',
      content: '<system-reminder>committed memory</system-reminder>',
      metadata: {
        tauInternal: { kind: 'client-memory', pruning: 'replace-by-id' },
      },
    };
    const eventBase = {
      version: 1,
      leaderEpoch: 'epoch-1',
      recordedAt: '2026-09-01T00:00:00.000Z',
      runId: 'run-1',
    } as const;
    const seeded = [
      { ...eventBase, type: 'run.lifecycle', sequence: 0, state: 'admitted' },
      {
        ...eventBase,
        type: 'turn.history-projection-committed',
        sequence: 1,
        retainedMessageIds: [],
        message: {
          id: testMessageId('committed-turn'),
          role: 'user',
          content: 'continue committed turn',
        },
        context: {
          version: 1,
          systemPrompt: 'committed system',
          initialMessages: [contextMessage],
          postCompactionMessages: [contextMessage],
        },
      },
      { ...eventBase, type: 'run.lifecycle', sequence: 2, state: 'running' },
    ] as AgentLogEvent[];
    const log = await createMemoryEventLog(seeded);
    const requests: ModelStreamRequest[] = [];
    const session = await createAgentSession({
      chatId: testChatId('chat-1'),
      runId: storedRunIdSchema.parse('run-1'),
      leaderEpoch: 'epoch-1',
      systemPrompt: 'ambient replacement system',
      clientContext: { memory: { 'AGENTS.md': 'ambient replacement memory' } },
      model: { id: 'stub', contextWindow: 200_000 },
      modelTransport: {
        funding: { type: 'unfunded' },
        async *stream(request): AsyncGenerator<ModelStreamEvent> {
          requests.push(request);
          yield { type: 'completed', stopReason: 'stop' };
        },
      },
      toolRegistry: {
        list: () => [],
        invoke: async () => ({ content: null, isError: false }),
      },
      eventLog: log,
    });
    await session.agent.continue();

    expect(requests[0]?.systemPrompt).toBe('committed system');
    expect(requests[0]?.messages).toEqual([
      contextMessage,
      {
        id: testMessageId('committed-turn'),
        role: 'user',
        content: 'continue committed turn',
        metadata: { timestamp: 0 },
      },
    ]);
    expect(JSON.stringify(requests[0])).not.toContain('ambient replacement');
    await session.close();
  });

  /* RA-S10: whether the projection holds a summary is a fold over the history, not a session latch, so a resumed
   * session sends the committed post-compaction context. */
  it('should send the post-compaction context when a resumed history already holds a summary', async () => {
    const context = (text: string): ProviderMessage => ({
      id: testMessageId('tau:client-memory'),
      role: 'user',
      content: `<system-reminder>${text}</system-reminder>`,
      metadata: { tauInternal: { kind: 'client-memory', pruning: 'replace-by-id' } },
    });
    const eventBase = {
      version: 1,
      leaderEpoch: 'epoch-1',
      recordedAt: '2026-09-01T00:00:00.000Z',
      runId: 'run-1',
    } as const;
    const seeded = [
      { ...eventBase, type: 'run.lifecycle', sequence: 0, state: 'admitted' },
      {
        ...eventBase,
        type: 'turn.history-projection-committed',
        sequence: 1,
        retainedMessageIds: [],
        message: { id: testMessageId('committed-turn'), role: 'user', content: 'continue committed turn' },
        context: {
          version: 1,
          systemPrompt: 'committed system',
          initialMessages: [context('initial context')],
          postCompactionMessages: [context('post-compaction context')],
        },
      },
      { ...eventBase, type: 'run.lifecycle', sequence: 2, state: 'running' },
      {
        ...eventBase,
        type: 'history.compacted',
        sequence: 3,
        evictedMessageIds: [testMessageId('committed-turn')],
        summary: { id: testMessageId('summary-1'), role: 'user', content: '<summary>\nEarlier work.\n</summary>' },
      },
    ] as AgentLogEvent[];
    const requests: ModelStreamRequest[] = [];
    const session = await createAgentSession({
      chatId: testChatId('chat-1'),
      runId: storedRunIdSchema.parse('run-1'),
      leaderEpoch: 'epoch-1',
      systemPrompt: 'ambient system',
      model: { id: 'stub', contextWindow: 200_000 },
      modelTransport: {
        funding: { type: 'unfunded' },
        async *stream(request): AsyncGenerator<ModelStreamEvent> {
          requests.push(request);
          yield { type: 'completed', stopReason: 'stop' };
        },
      },
      toolRegistry: { list: () => [], invoke: async () => ({ content: null, isError: false }) },
      eventLog: await createMemoryEventLog(seeded),
    });

    await session.agent.continue();

    expect(JSON.stringify(requests[0]?.messages)).toContain('post-compaction context');
    expect(JSON.stringify(requests[0]?.messages)).not.toContain('initial context');
    await session.close();
  });

  it('should resume with every execution knob from the durable model config', async () => {
    const base = {
      version: 1,
      leaderEpoch: 'durable-model-epoch',
      recordedAt: '2026-09-01T00:00:00.000Z',
      runId: storedRunIdSchema.parse('durable-model-run'),
    } as const;
    const history = Array.from(
      { length: 8 },
      (_, sequence): AgentLogEvent => ({
        ...base,
        type: 'message.appended',
        sequence,
        message: {
          id: testMessageId(`history-${sequence}`),
          role: 'user',
          content: String(sequence).repeat(4000),
        },
      }),
    );
    const durableCost = {
      input: 3,
      output: 15,
      cacheRead: 0.3,
      cacheWrite: 3.75,
    };
    const log = await createMemoryEventLog([
      ...history,
      { ...base, type: 'run.lifecycle', sequence: 8, state: 'admitted' },
      {
        ...base,
        type: 'turn.history-projection-committed',
        sequence: 9,
        retainedMessageIds: history.map((event) =>
          event.type === 'message.appended' ? event.message.id : testMessageId('unreachable'),
        ),
        message: {
          id: testMessageId('durable-turn'),
          role: 'user',
          content: 'resume this turn',
        },
        context: {
          version: 1,
          systemPrompt: 'durable system',
          model: {
            id: 'durable-anthropic-model',
            providerKind: 'anthropic',
            contextWindow: 4096,
            maxTokens: 1024,
            cost: durableCost,
            reasoning: { effort: 'high', display: 'summarized' },
          },
          initialMessages: [],
          postCompactionMessages: [],
        },
      },
      { ...base, type: 'run.lifecycle', sequence: 10, state: 'running' },
    ]);
    const requests: ModelStreamRequest[] = [];
    const session = await createAgentSession({
      chatId: testChatId('durable-model-chat'),
      runId: storedRunIdSchema.parse('durable-model-run'),
      leaderEpoch: 'durable-model-epoch',
      systemPrompt: 'ambient system',
      model: {
        id: 'ambient-openai-model',
        providerKind: 'openai',
        contextWindow: 200_000,
        maxTokens: 8192,
        reasoning: { effort: 'low', summary: 'concise' },
      },
      modelTransport: {
        funding: { type: 'unfunded' },
        async *stream(request): AsyncGenerator<ModelStreamEvent> {
          requests.push(request);
          if (request.systemPrompt.startsWith('You are a context summarization assistant')) {
            yield { type: 'text-delta', text: 'durable summary' };
          }
          yield { type: 'completed', stopReason: 'stop' };
        },
      },
      toolRegistry: {
        list: () => [],
        invoke: async () => ({ content: null, isError: false }),
      },
      eventLog: log,
      createId: (() => {
        let next = 0;
        return () => `durable-model-${next++}`;
      })(),
    });

    await session.agent.continue();

    expect(
      requests.some((request) => request.systemPrompt.startsWith('You are a context summarization assistant')),
    ).toBe(true);
    expect(requests).not.toHaveLength(0);
    expect(
      requests.every(
        (request) =>
          request.modelId === modelRouteIdSchema.parse('durable-anthropic-model') &&
          request.providerKind === 'anthropic' &&
          request.modelCost !== undefined &&
          request.modelCost.input === durableCost.input &&
          request.modelCost.output === durableCost.output &&
          request.modelCost.cacheRead === durableCost.cacheRead &&
          request.modelCost.cacheWrite === durableCost.cacheWrite &&
          request.reasoning?.effort === 'high' &&
          request.reasoning.display === 'summarized',
      ),
    ).toBe(true);
    expect(requests.at(-1)?.maxTokens).toBe(1024);
    await session.close();
  });

  it('should replace a length-terminated compaction summary with a durable placeholder', async () => {
    const initial: AgentLogEvent[] = Array.from({ length: 8 }, (_, sequence) => ({
      version: 1,
      leaderEpoch: 'history-epoch',
      sequence,
      recordedAt: '2026-09-01T00:00:00.000Z',
      runId: storedRunIdSchema.parse('history-run'),
      type: 'message.appended',
      message: {
        id: testMessageId(`history-${sequence}`),
        role: 'user',
        content: String(sequence).repeat(4000),
      },
    }));
    const log = await createMemoryEventLog(initial);
    const requests: ModelStreamRequest[] = [];
    const session = await createAgentSession({
      chatId: testChatId('chat-summary-stop'),
      runId: storedRunIdSchema.parse('run-summary-stop'),
      leaderEpoch: 'summary-epoch',
      systemPrompt: 'system',
      model: { id: 'stub', contextWindow: 8192 },
      modelTransport: {
        funding: fundedFacet(),
        async *stream(request): AsyncGenerator<ModelStreamEvent> {
          requests.push(request);
          await request.onInvocationBound?.({
            operationId: storedCreditOperationIdSchema.parse(`operation-${request.attemptId}`),
          });
          if (request.systemPrompt.startsWith('You are a context summarization assistant')) {
            yield { type: 'text-delta', text: 'partial summary' };
            yield { type: 'completed', stopReason: 'length' };
            return;
          }
          yield { type: 'completed', stopReason: 'stop' };
        },
      },
      toolRegistry: {
        list: () => [],
        invoke: async () => ({ content: null, isError: false }),
      },
      eventLog: log,
    });

    await session.prompt({
      id: testMessageId('summary-turn'),
      role: 'user',
      content: 'continue after summary',
    });
    const snapshot = await session.snapshot();
    const events = await log.read();
    // A truncated summary is not trustworthy, so compaction persists the same
    // deterministic placeholder used for every summarizer failure and lets the
    // provider turn proceed.
    expect(snapshot.state).toBe('completed');
    expect(JSON.stringify(snapshot.messages)).not.toContain('partial summary');
    expect(JSON.stringify(snapshot.messages)).toContain(
      'The project files are the source of truth for the current work.',
    );
    const compacted = events.filter((event) => event.type === 'history.compacted');
    expect(compacted).toHaveLength(1);
    expect(compacted[0]?.type === 'history.compacted' && compacted[0].details?.summary).toBe('placeholder');
    expect(requests).toHaveLength(2);
    expect(requests[0]?.invocationPurpose).toBe('compaction');
    expect(requests[1]?.invocationPurpose).toBe('generation');
    // Compaction spend belongs to the chat that caused it, like its generation.
    expect(requests[0]?.chatId).toBe('chat-summary-stop');
    expect(events.filter((event) => event.type === 'model.invocation-prepared')).toHaveLength(2);
    expect(events.filter((event) => event.type === 'model.invocation-bound')).toHaveLength(2);
    await session.close();
  });

  it('should cancel funded compaction before its first model request', async () => {
    const initial: AgentLogEvent[] = Array.from({ length: 8 }, (_, sequence) => ({
      version: 1,
      leaderEpoch: 'history-epoch',
      sequence,
      recordedAt: '2026-09-01T00:00:00.000Z',
      runId: storedRunIdSchema.parse('history-run'),
      type: 'message.appended',
      message: { id: testMessageId(`history-${sequence}`), role: 'user', content: String(sequence).repeat(4000) },
    }));
    const stored = await createMemoryEventLog(initial);
    const preparing = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const stream = vi.fn(async function* (request: ModelStreamRequest): AsyncGenerator<ModelStreamEvent> {
      await request.onInvocationBound?.({ operationId: storedCreditOperationIdSchema.parse('should-not-charge') });
      yield { type: 'text-delta', text: 'Should not summarize.' };
      yield { type: 'completed', stopReason: 'stop' };
    });
    const session = await createAgentSession({
      chatId: testChatId('chat-cancel-compaction'),
      runId: storedRunIdSchema.parse('run-cancel-compaction'),
      leaderEpoch: 'cancel-epoch',
      systemPrompt: 'system',
      model: { id: 'stub', contextWindow: 8192, providerKind: 'openai' },
      modelTransport: { funding: fundedFacet(), stream },
      toolRegistry: { list: () => [], invoke: vi.fn() },
      eventLog: {
        ...stored,
        append: async (event: AgentLogEvent) => {
          if (event.type === 'model.invocation-prepared' && event.purpose === 'compaction') {
            preparing.resolve();
            await release.promise;
          }
          return stored.append(event);
        },
      },
    });

    const running = session.prompt({ id: testMessageId('cancel-turn'), role: 'user', content: 'Stop.' });
    await preparing.promise;
    session.abort();
    release.resolve();
    await expect(running).resolves.toMatchObject({ outcome: 'aborted' });
    expect(stream).not.toHaveBeenCalled();
    const events = await stored.read();
    expect(events.filter((event) => event.type === 'model.invocation-bound')).toHaveLength(0);
    expect(events.filter((event) => event.type === 'history.compacted')).toHaveLength(0);
    await session.close();
  });
});

/* W7.r1 finding 11 (RV5-F2): the funding account is read, and checked against every open attempt, before any lookup. */
describe('model attempts another account funded', () => {
  const prepared = (sequence: number, attemptId: ModelAttemptId, principal: string): AgentLogEvent => ({
    version: 1,
    leaderEpoch: 'epoch-1',
    sequence,
    recordedAt: '2026-09-01T00:00:00.000Z',
    runId: storedRunIdSchema.parse('run-accounts'),
    type: 'model.invocation-prepared',
    attemptId,
    purpose: 'generation',
    modelId: modelRouteIdSchema.parse('stub-model'),
    principal,
  });
  const prompt = async (log: Awaited<ReturnType<typeof createMemoryEventLog>>, principal: () => Promise<string>) => {
    const resolveInvocation = vi.fn(
      async (): Promise<InvocationResolution> => ({
        status: 'terminal',
        operationId: storedCreditOperationIdSchema.parse('operation-own'),
        outcome: 'settled',
        chargedCreditAtoms: '10',
      }),
    );
    const stream = vi.fn(async function* () {
      yield { type: 'completed', stopReason: 'stop' } as const;
    });
    const funding: InvocationFunding = {
      type: 'funded',
      usesBillingAttempt: () => true,
      principal,
      resolveInvocation: async () => resolveInvocation(),
    };
    const session = await createAgentSession({
      chatId: testChatId('chat-accounts'),
      runId: storedRunIdSchema.parse('run-accounts'),
      leaderEpoch: 'epoch-1',
      systemPrompt: 'system',
      model: { id: 'stub-model', contextWindow: 8192, providerKind: 'openai' },
      modelTransport: { funding, stream },
      toolRegistry: { list: () => [], invoke: vi.fn() },
      eventLog: log,
    });
    const outcome = await session.prompt({ id: testMessageId('user-accounts'), role: 'user', content: 'continue' });
    return { outcome, resolveInvocation, stream };
  };

  it('should refuse MODEL_ATTEMPT_OTHER_ACCOUNT before recording an earlier attempt of its own', async () => {
    const log = await createMemoryEventLog([
      prepared(0, testModelAttemptId('attempt-own'), 'account-a'),
      prepared(1, testModelAttemptId('attempt-other'), 'account-b'),
    ]);

    const { outcome, resolveInvocation, stream } = await prompt(log, async () => 'account-a');

    expect(outcome).toMatchObject({
      outcome: 'failed',
      failure: { code: 'MODEL_ATTEMPT_OTHER_ACCOUNT', details: { attemptId: testModelAttemptId('attempt-other') } },
    });
    expect(resolveInvocation).not.toHaveBeenCalled();
    expect(stream).not.toHaveBeenCalled();
    const events = await log.read();
    expect(events.filter((event) => event.type === 'model.invocation-settled')).toEqual([]);
  });

  it('should refuse UNAUTHENTICATED when the funding account cannot be read', async () => {
    const log = await createMemoryEventLog([prepared(0, testModelAttemptId('attempt-own'), 'account-a')]);

    const { outcome, resolveInvocation } = await prompt(log, async () => {
      throw new Error('The session expired.');
    });

    expect(outcome).toMatchObject({ outcome: 'failed', failure: { code: 'UNAUTHENTICATED' } });
    expect(resolveInvocation).not.toHaveBeenCalled();
  });
});

describe('transport stream state', () => {
  it('should stop before requesting a model when cancellation lands during invocation preparation', async () => {
    const preparing = Promise.withResolvers<void>();
    const release = Promise.withResolvers<ModelAttemptId>();
    const controller = new AbortController();
    const stream = vi.fn(async function* (): AsyncGenerator<ModelStreamEvent> {
      yield { type: 'completed', stopReason: 'stop' };
    });
    const output = await createTransportStreamFunction({
      transport: { funding: fundedFacet(), stream },
      providerKind: 'openai',
      identities: new MessageIdentities(() => 'cancel-message'),
      toolInputIds: new Map(),
      createId: () => 'cancel-id',
      prepareInvocation: async () => {
        preparing.resolve();
        return release.promise;
      },
    })(stubModel, normalizeContext({ messages: [] }), { signal: controller.signal });
    const reading = (async (): Promise<void> => {
      for await (const event of output) {
        void event;
      }
    })();

    await preparing.promise;
    controller.abort();
    release.resolve(testModelAttemptId('attempt-cancelled'));
    await reading;
    expect(stream).not.toHaveBeenCalled();
  });

  const streamFor = async (
    events: readonly ModelStreamEvent[],
    onLiveDelta?: Parameters<typeof createTransportStreamFunction>[0]['onLiveDelta'],
  ) =>
    createTransportStreamFunction({
      transport: {
        funding: { type: 'unfunded' },
        async *stream(): AsyncGenerator<ModelStreamEvent> {
          yield* events;
        },
      },
      identities: new MessageIdentities(() => 'stream-message'),
      toolInputIds: new Map(),
      createId: () => 'stream-id',
      onLiveDelta,
    })(stubModel, normalizeContext({ messages: [] }));

  it('should preserve interleaved text, tool, and thinking blocks in arrival order', async () => {
    const stream = await streamFor([
      { type: 'text-delta', text: 'before' },
      {
        type: 'tool-input',
        toolCallId: testToolCallId('call-1'),
        toolName: 'read_file',
        input: { targetFile: 'main.ts' },
      },
      { type: 'text-delta', text: 'after' },
      { type: 'thinking-delta', text: 'consider' },
      { type: 'text-delta', text: 'final' },
      { type: 'completed', stopReason: 'stop' },
    ]);
    const eventTypes: string[] = [];
    for await (const event of stream) {
      eventTypes.push(event.type);
    }
    const result = await stream.result();

    expect(result.content).toEqual([
      { type: 'text', text: 'before' },
      {
        type: 'toolCall',
        id: 'call-1',
        name: 'read_file',
        arguments: { targetFile: 'main.ts' },
      },
      { type: 'text', text: 'after' },
      { type: 'thinking', thinking: 'consider' },
      { type: 'text', text: 'final' },
    ]);
    expect(eventTypes).toEqual([
      'start',
      'text_start',
      'text_delta',
      'text_end',
      'toolcall_start',
      'toolcall_delta',
      'toolcall_end',
      'text_start',
      'text_delta',
      'text_end',
      'thinking_start',
      'thinking_delta',
      'thinking_end',
      'text_start',
      'text_delta',
      'text_end',
      'done',
    ]);
  });

  it('should preserve provider block identity, partial tool input, and terminal corrections', async () => {
    const live: unknown[] = [];
    const stream = await streamFor(
      [
        { type: 'text-start', contentIndex: 0 },
        { type: 'text-delta', contentIndex: 0, text: 'be' },
        {
          type: 'tool-input-start',
          contentIndex: 1,
          toolCallId: testToolCallId('call-streamed'),
          toolName: 'read_file',
        },
        { type: 'text-delta', contentIndex: 0, text: 'for' },
        {
          type: 'tool-input-delta',
          contentIndex: 1,
          toolCallId: testToolCallId('call-streamed'),
          toolName: 'read_file',
          delta: '{"target',
        },
        { type: 'text-end', contentIndex: 0, content: 'before' },
        {
          type: 'tool-input',
          contentIndex: 1,
          toolCallId: testToolCallId('call-streamed'),
          toolName: 'read_file',
          input: { targetFile: 'main.ts' },
        },
        { type: 'completed', stopReason: 'toolUse' },
      ],
      (event) => {
        live.push(event);
      },
    );
    const updates: unknown[] = [];
    for await (const event of stream) {
      updates.push(event);
    }

    await expect(stream.result()).resolves.toMatchObject({
      content: [
        { type: 'text', text: 'before' },
        {
          type: 'toolCall',
          id: 'call-streamed',
          name: 'read_file',
          arguments: { targetFile: 'main.ts' },
        },
      ],
    });
    expect(live).toEqual([
      { type: 'text-start', messageId: testMessageId('stream-id'), contentIndex: 0 },
      { type: 'text-delta', messageId: testMessageId('stream-id'), contentIndex: 0, delta: 'be' },
      {
        type: 'tool-input-start',
        messageId: testMessageId('stream-id'),
        contentIndex: 1,
        toolCallId: testToolCallId('call-streamed'),
        toolName: 'read_file',
      },
      { type: 'text-delta', messageId: testMessageId('stream-id'), contentIndex: 0, delta: 'for' },
      {
        type: 'tool-input-delta',
        messageId: testMessageId('stream-id'),
        contentIndex: 1,
        toolCallId: testToolCallId('call-streamed'),
        toolName: 'read_file',
        delta: '{"target',
      },
      { type: 'text-end', messageId: testMessageId('stream-id'), contentIndex: 0, content: 'before' },
      {
        type: 'tool-input-end',
        messageId: testMessageId('stream-id'),
        contentIndex: 1,
        toolCallId: testToolCallId('call-streamed'),
        toolName: 'read_file',
        input: { targetFile: 'main.ts' },
      },
    ]);
    expect(updates).toMatchObject([
      { type: 'start' },
      { type: 'text_start', contentIndex: 0 },
      { type: 'text_delta', contentIndex: 0, delta: 'be' },
      { type: 'toolcall_start', contentIndex: 1 },
      { type: 'text_delta', contentIndex: 0, delta: 'for' },
      { type: 'toolcall_delta', contentIndex: 1, delta: '{"target' },
      { type: 'text_end', contentIndex: 0, content: 'before' },
      { type: 'toolcall_end', contentIndex: 1 },
      { type: 'done' },
    ]);
  });

  it('should preserve a tool-call thought signature in pi content', async () => {
    const stream = await streamFor([
      {
        type: 'tool-input',
        toolCallId: testToolCallId('call-signed'),
        toolName: 'read_file',
        input: { targetFile: 'main.ts' },
        thoughtSignature: 'opaque-Gemini+/=signature',
      },
      { type: 'completed', stopReason: 'toolUse' },
    ]);

    await expect(stream.result()).resolves.toMatchObject({
      content: [
        {
          type: 'toolCall',
          id: 'call-signed',
          name: 'read_file',
          arguments: { targetFile: 'main.ts' },
          thoughtSignature: 'opaque-Gemini+/=signature',
        },
      ],
    });
  });

  it('retains reasoning timing in the durable provider envelope', async () => {
    const stream = await streamFor([
      { type: 'thinking-start', contentIndex: 0 },
      { type: 'thinking-delta', contentIndex: 0, text: 'inspect' },
      { type: 'thinking-end', contentIndex: 0, content: 'inspect' },
      { type: 'completed', stopReason: 'stop' },
    ]);

    const result = await stream.result();
    const durable = piMessageToProvider(result, new MessageIdentities(() => 'durable-reasoning'));
    const timing = (durable.metadata?.['reasoningTimings'] as Array<Record<string, unknown>> | undefined)?.[0];
    expect(timing?.['contentIndex']).toBe(0);
    expect(typeof timing?.['startedAtMs']).toBe('number');
    expect(typeof timing?.['endedAtMs']).toBe('number');
  });

  it('should reject transport events emitted after completion', async () => {
    const live: string[] = [];
    const stream = await streamFor(
      [
        { type: 'text-delta', text: 'complete' },
        { type: 'completed', stopReason: 'stop' },
        { type: 'text-delta', text: 'too late' },
      ],
      (event) => {
        if ('delta' in event) {
          live.push(event.delta);
        }
      },
    );

    const result = await stream.result();
    expect(result.stopReason).toBe('error');
    expect(result.errorMessage).toContain('after a completed event');
    expect(live).toEqual(['complete']);
  });

  const sizedModel: Model<Api> = {
    id: 'fixture-model',
    name: 'fixture-model',
    api: 'openai-completions',
    provider: 'vertexai',
    baseUrl: '',
    reasoning: true,
    input: ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 200_000,
    maxTokens: 128_000,
  };

  // Reads the completions wire's own output-maximum field (`max_completion_tokens`)
  // out of the serialized request body, so the assertion is on the bytes the
  // gateway receives rather than on the harness's internal request record.
  const wireMaxTokensFor = async (streamOptions?: { readonly maxTokens: number }): Promise<unknown> => {
    let body: Record<string, unknown> = {};
    const transport = createGatewayModelTransport({
      baseUrl: 'https://gateway.example',
      fetch: vi.fn(async (_input, init) => {
        body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return new Response(
          'data: {"id":"sized","choices":[{"delta":{"content":"ok"}}]}\n\n' +
            'data: {"id":"sized","choices":[{"delta":{},"finish_reason":"stop"}]}\n\n' +
            'data: [DONE]\n\n',
          { status: 200, headers: { 'content-type': 'text/event-stream' } },
        );
      }),
    });
    const stream = await createTransportStreamFunction({
      transport,
      providerKind: 'vertexai',
      identities: new MessageIdentities(() => 'sized-message'),
      toolInputIds: new Map(),
      createId: () => 'sized-id',
    })(sizedModel, normalizeContext({ messages: [] }), streamOptions);
    for await (const event of stream) {
      void event;
    }
    await stream.result();
    return body['max_completion_tokens'];
  };

  it('should request the ratified output maximum instead of the catalog ceiling', async () => {
    await expect(wireMaxTokensFor()).resolves.toBe(16_384);
  });

  it('should honour an explicit per-call output maximum up to the catalog ceiling', async () => {
    await expect(wireMaxTokensFor({ maxTokens: 65_536 })).resolves.toBe(65_536);
    await expect(wireMaxTokensFor({ maxTokens: 256_000 })).resolves.toBe(128_000);
  });

  it('rehydrates a persisted deferred stop without coercing it to stop', () => {
    const hydrated = providerMessageToPi(
      {
        id: testMessageId('deferred-assistant'),
        role: 'assistant',
        content: [],
        metadata: { stopReason: 'deferred' },
      },
      stubModel,
      new MessageIdentities(() => 'unused'),
    );

    expect(hydrated).toMatchObject({
      role: 'assistant',
      stopReason: 'deferred',
    });
  });

  it('repairs the historical Claude completions codec label during replay', () => {
    const anthropicModel: Model<Api> = {
      ...stubModel,
      api: 'anthropic-messages',
      provider: 'anthropic',
    };
    const hydrated = providerMessageToPi(
      {
        id: testMessageId('historical-claude'),
        role: 'assistant',
        content: [{ type: 'thinking', thinking: 'prior', thinkingSignature: 'opaque-signature' }],
        metadata: {
          api: 'openai-completions',
          provider: 'anthropic',
          model: 'claude-sonnet-5',
          stopReason: 'stop',
        },
      },
      anthropicModel,
      new MessageIdentities(() => 'unused'),
    );

    expect(hydrated).toMatchObject({
      api: 'anthropic-messages',
      provider: 'anthropic',
      content: [{ type: 'thinking', thinkingSignature: 'opaque-signature' }],
    });
  });
});
