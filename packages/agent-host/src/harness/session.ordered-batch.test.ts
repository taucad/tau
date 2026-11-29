/**
 * One response's tool calls run in the order the model wrote them once any of them is sequential.
 *
 * A call is dispatched the moment the stream completes it, before pi runs the batch, unless its tool is sequential. A
 * sequential call therefore starts after every call written before it has finished, which is what lets a verdict
 * (`evaluate_model`, `test_model`, `screenshot`) answer for the writes of its own response. The other half is the
 * guard these tests pin: a parallel call written after a sequential one is not started early either, so a write placed
 * after a verdict cannot land before the verdict reads its source.
 *
 * The same contract through the real chat tool registry and its freshness gate is proved in
 * `libs/agent-tools/src/registry/ordered-batch.harness.test.ts`.
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createMemoryEventLog } from '#harness/harness.fixture.js';
import { createAgentSession } from '#harness/session.js';
import type { AgentLogEvent, JsonValue } from '#log/event-types.js';
import type {
  DurableEventLog,
  HostToolDefinition,
  HostToolResult,
  ModelStreamEvent,
  ModelStreamRequest,
  ModelTransport,
  ToolRegistry,
} from '#waist/ports.js';

type Call = { readonly id: string; readonly name: string; readonly input: JsonValue };

/** A transport that answers its first request with the given calls, then in plain text. */
const scriptedTransport = (calls: readonly Call[]): ModelTransport & { readonly requests: ModelStreamRequest[] } => {
  const requests: ModelStreamRequest[] = [];
  return {
    funding: { type: 'unfunded' },
    requests,
    async *stream(request): AsyncGenerator<ModelStreamEvent> {
      requests.push(request);
      if (requests.length === 1) {
        for (const call of calls) {
          yield { type: 'tool-input', toolCallId: call.id, toolName: call.name, input: call.input };
        }
        yield { type: 'completed', stopReason: 'toolUse' };
        return;
      }
      yield { type: 'text-delta', text: 'Done.' };
      yield { type: 'completed', stopReason: 'stop' };
    },
  };
};

const digestOf = (content: string): string => `sha256:${createHash('sha256').update(content).digest('hex')}`;

const pathInput = { type: 'object', properties: { targetFile: { type: 'string' } } } as const;
const definitions: readonly HostToolDefinition[] = [
  { name: 'read_file', description: 'Read a file.', inputSchema: pathInput },
  {
    name: 'create_file',
    description: 'Write a file.',
    inputSchema: { type: 'object', properties: { targetFile: { type: 'string' }, content: { type: 'string' } } },
  },
  /* The verdict tools and the export are sequential, as the chat registry declares them. */
  { name: 'evaluate_model', description: 'Build the model.', inputSchema: pathInput, executionMode: 'sequential' },
  { name: 'test_model', description: 'Run the tests.', inputSchema: pathInput, executionMode: 'sequential' },
  { name: 'export_model', description: 'Export the model.', inputSchema: pathInput, executionMode: 'sequential' },
];

const inputSchema = (input: JsonValue): { readonly targetFile: string; readonly content?: string } =>
  // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- the scripted calls below are the only inputs.
  input as { readonly targetFile: string; readonly content?: string };

/**
 * A registry over an in-memory project. Every tool records when it starts and ends; a write waits for `writeGate`
 * between the two, and a verdict reports the bytes it read and their digest, as the kernel's `sourceRevision` does.
 */
const projectRegistry = (options: {
  readonly files: Map<string, string>;
  readonly events: string[];
  readonly writeGate?: Promise<void> | undefined;
}): ToolRegistry => ({
  list: () => definitions,
  invoke: async ({ toolName, toolCallId, input }): Promise<HostToolResult> => {
    const { targetFile, content } = inputSchema(input);
    options.events.push(`start ${toolCallId}`);
    try {
      if (toolName === 'create_file') {
        await options.writeGate;
        options.files.set(targetFile, content ?? '');
        return { content: { success: true }, isError: false };
      }
      const read = options.files.get(targetFile) ?? '';
      return {
        content: {
          success: true,
          read,
          sourceRevision: { entry: targetFile, files: { [targetFile]: digestOf(read) } },
        },
        isError: false,
      };
    } finally {
      options.events.push(`end ${toolCallId}`);
    }
  },
});

/** A log that calls `onToolUseReply` once, right after the completed tool-calling reply is written. */
const notifyingAtToolUseReply = (log: DurableEventLog, onToolUseReply: () => void): DurableEventLog => {
  let fired = false;
  return new Proxy(log, {
    get(target, property, receiver) {
      if (property === 'append') {
        return async (event: AgentLogEvent) => {
          const outcome = await target.append(event);
          const message =
            event.type === 'message.appended'
              ? event.message
              : event.type === 'message.envelope-replaced'
                ? event.replacement
                : undefined;
          if (!fired && message?.role === 'assistant' && message.metadata?.stopReason === 'toolUse') {
            fired = true;
            onToolUseReply();
          }
          return outcome;
        };
      }
      const value: unknown = Reflect.get(target, property, receiver);
      // oxlint-disable-next-line typescript/no-unsafe-return, typescript/no-unsafe-call, typescript/no-unsafe-member-access -- a transparent proxy binds whatever method the log has
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
};

const model = { id: 'stub', contextWindow: 200_000, providerKind: 'anthropic' } as const;

/**
 * Run one turn whose first response holds `calls`, over a project that holds `main.ts` at v1.
 *
 * @param calls - The response's tool calls, in the order the model wrote them.
 * @param holdWrites - Hold every write until the whole response has been received and recorded.
 * @returns What ran, in order, and what the model was handed back.
 */
const runBatch = async (
  calls: readonly Call[],
  holdWrites = false,
): Promise<{
  readonly events: string[];
  readonly files: Map<string, string>;
  readonly outputs: Array<{ readonly toolCallId: string; readonly content: JsonValue }>;
}> => {
  const files = new Map([['main.ts', 'v1']]);
  const events: string[] = [];
  const gate = Promise.withResolvers<void>();
  const transport = scriptedTransport(calls);
  const session = await createAgentSession({
    chatId: 'chat-1',
    runId: 'run-1',
    leaderEpoch: 'epoch-1',
    systemPrompt: 'system',
    model,
    modelTransport: transport,
    toolRegistry: projectRegistry({ files, events, writeGate: holdWrites ? gate.promise : undefined }),
    eventLog: notifyingAtToolUseReply(await createMemoryEventLog(), () => {
      events.push('response recorded');
      gate.resolve();
    }),
  });
  try {
    const outcome = await session.prompt({ id: 'user-1', role: 'user', content: 'Change the model and check it.' });
    expect(outcome).toEqual({ outcome: 'completed' });
    const snapshot = await session.snapshot();
    return {
      events,
      files,
      outputs: snapshot.messages.flatMap((message) =>
        message.role === 'tool-output' ? [{ toolCallId: message.toolCallId, content: message.content }] : [],
      ),
    };
  } finally {
    await session.close();
  }
};

const write: Call = { id: 'write', name: 'create_file', input: { targetFile: 'main.ts', content: 'v2' } };
const evaluate: Call = { id: 'evaluate', name: 'evaluate_model', input: { targetFile: 'main.ts' } };
const test: Call = { id: 'test', name: 'test_model', input: { targetFile: 'main.ts' } };

describe('a response whose tool calls include a sequential one', () => {
  it('should start a verdict only after the write before it has finished, so it answers for the new bytes', async () => {
    const { events, outputs } = await runBatch([write, evaluate, test], true);

    /* The write starts during the stream and is held past the end of the response; neither verdict starts until it
     * has finished, and the second waits for the first. */
    expect(events).toEqual([
      'start write',
      'response recorded',
      'end write',
      'start evaluate',
      'end evaluate',
      'start test',
      'end test',
    ]);
    const revision = { entry: 'main.ts', files: { 'main.ts': digestOf('v2') } };
    expect(outputs).toEqual([
      { toolCallId: 'write', content: { success: true } },
      { toolCallId: 'evaluate', content: { success: true, read: 'v2', sourceRevision: revision } },
      { toolCallId: 'test', content: { success: true, read: 'v2', sourceRevision: revision } },
    ]);
  });

  it('should hand the results back in call order when nothing is held', async () => {
    const second: Call = { id: 'write-2', name: 'create_file', input: { targetFile: 'part.ts', content: 'part' } };

    const { events, outputs } = await runBatch([write, second, evaluate, test]);

    expect(outputs.map((output) => output.toolCallId)).toEqual(['write', 'write-2', 'evaluate', 'test']);
    expect(events.indexOf('start evaluate')).toBeGreaterThan(events.indexOf('end write-2'));
    expect(events.indexOf('start test')).toBeGreaterThan(events.indexOf('end evaluate'));
  });

  it.each([
    { name: 'evaluate_model', verdict: evaluate },
    { name: 'export_model', verdict: { id: 'export', name: 'export_model', input: { targetFile: 'main.ts' } } },
  ])('should not start a write placed after $name until $name has finished', async ({ verdict }) => {
    const { events, files, outputs } = await runBatch([verdict, write]);

    /* Nothing starts while the response is still arriving; the batch then runs in the order it was written. */
    expect(events).toEqual([
      'response recorded',
      `start ${verdict.id}`,
      `end ${verdict.id}`,
      'start write',
      'end write',
    ]);
    /* The call answered for the bytes that were there when the model placed it, and the write still landed. */
    expect(outputs[0]).toMatchObject({ toolCallId: verdict.id, content: { read: 'v1' } });
    expect(outputs.map((output) => output.toolCallId)).toEqual([verdict.id, 'write']);
    expect(files.get('main.ts')).toBe('v2');
  });

  it('should still start a parallel call early when it is written before the sequential one', async () => {
    const read: Call = { id: 'read', name: 'read_file', input: { targetFile: 'main.ts' } };

    const { events } = await runBatch([read, evaluate, write]);

    /* The read ran while the response was still arriving; the write after the verdict waited for its turn. */
    expect(events.indexOf('end read')).toBeLessThan(events.indexOf('response recorded'));
    expect(events.indexOf('start write')).toBeGreaterThan(events.indexOf('end evaluate'));
  });
});

describe('a response whose tool calls are all parallel', () => {
  it('should start every call while the response is still arriving', async () => {
    const reads: Call[] = [
      { id: 'read-1', name: 'read_file', input: { targetFile: 'main.ts' } },
      { id: 'read-2', name: 'read_file', input: { targetFile: 'main.ts' } },
    ];

    const { events, outputs } = await runBatch(reads);

    expect(events.indexOf('start read-1')).toBeLessThan(events.indexOf('response recorded'));
    expect(events.indexOf('start read-2')).toBeLessThan(events.indexOf('response recorded'));
    expect(outputs.map((output) => output.toolCallId)).toEqual(['read-1', 'read-2']);
  });
});
