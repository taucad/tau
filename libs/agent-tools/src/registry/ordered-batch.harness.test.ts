/**
 * A write followed by `evaluate_model` and `test_model` in one response answers for the new bytes.
 *
 * The chat tool registry declares the verdict tools sequential, so the agent session runs the response's calls in the
 * order the model wrote them: each verdict starts after the write before it has finished. This drives the real
 * registry, its freshness gate and a real in-memory project through one such response, holding the write until the
 * whole response has been received, and checks that neither verdict client is asked before the write lands, that each
 * reads the new bytes, and that the gate accepts each answer on its first dispatch.
 */
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { createAgentSession } from '@taucad/agent-host';
import { createNodeEventLog } from '@taucad/agent-host/node';
import type { AgentLogEvent, DurableEventLog } from '@taucad/agent-host';
import { testModelOutputSchema } from '@taucad/chat';
import type { RpcFileSystem, RpcGeoSpecClient, RpcRuntimeClient } from '@taucad/chat/rpc';
import { ResourceQueue } from '@taucad/filesystem';
import { MemoryProvider } from '@taucad/filesystem/backend';
import { composeView } from '@taucad/filesystem/composed-view';
import { tauPathPolicy } from '@taucad/filesystem/path-registry';

import { createProviderRpcFileSystem } from '#registry/provider-file-system.js';
import { createChatToolRegistry } from '#registry/tool-registry.js';
import { scriptedTransport } from '#registry/tau-host.fixture.js';

const digestOf = (content: string): string => `sha256:${createHash('sha256').update(content).digest('hex')}`;
const closure = (content: string) => ({ entry: 'main.ts', files: { 'main.ts': digestOf(content) } });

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

describe('a write, evaluate_model and test_model in one response', () => {
  let directory: string | undefined;
  let provider: MemoryProvider | undefined;

  afterEach(async () => {
    provider?.dispose();
    provider = undefined;
    if (directory !== undefined) {
      await rm(directory, { recursive: true, force: true });
      directory = undefined;
    }
  });

  it('should ask each verdict client only after the write has landed, and return verdicts for the new bytes', async () => {
    directory = await mkdtemp(join(tmpdir(), 'tau-ordered-batch-'));
    provider = new MemoryProvider();
    await provider.writeFile('main.ts', new TextEncoder().encode('v1'));
    const view = composeView({ filesystem: provider }, { consumer: 'agent', policy: tauPathPolicy });
    const mutations = new ResourceQueue();
    const events: string[] = [];
    const responseRecorded = Promise.withResolvers<void>();

    /* The project's filesystem, with every text write held until the whole response has been received and recorded.
     * A verdict started while the response was still arriving would read v1 here. */
    const fileSystemFor = (signal?: AbortSignal): RpcFileSystem => {
      const fileSystem = createProviderRpcFileSystem({ provider: view, mutations, signal });
      return {
        ...fileSystem,
        writeFile: async (path, content) => {
          events.push(`write started ${path}`);
          await responseRecorded.promise;
          await fileSystem.writeFile(path, content);
          events.push(`write landed ${path}`);
        },
      };
    };
    const source = async (): Promise<string> => new TextDecoder().decode(await view.readFile('main.ts'));
    /* Each client answers for the bytes it finds, and says which, as the kernel and the GeoSpec runner do. */
    const evaluateModel: RpcRuntimeClient['evaluateModel'] = async () => {
      const read = await source();
      events.push(`evaluate_model read ${read}`);
      // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- a hand-built RPC result stands in for the runtime's.
      return { success: true, status: 'ready', kernelIssues: [], sourceRevision: closure(read) } as unknown as Awaited<
        ReturnType<RpcRuntimeClient['evaluateModel']>
      >;
    };
    const runTests: RpcGeoSpecClient['runTests'] = async () => {
      const read = await source();
      events.push(`test_model read ${read}`);
      return {
        success: true,
        ...testModelOutputSchema.parse({
          passed: 1,
          total: 1,
          failures: [],
          passes: [],
          sourceRevisions: [closure(read)],
        }),
      };
    };

    const transport = scriptedTransport([
      {
        toolCalls: [
          { id: 'call-write', name: 'create_file', input: { targetFile: 'main.ts', content: 'v2' } },
          { id: 'call-evaluate', name: 'evaluate_model', input: { targetFile: 'main.ts' } },
          { id: 'call-test', name: 'test_model', input: {} },
        ],
      },
      { text: 'The model builds and its tests pass.' },
    ]);
    const session = await createAgentSession({
      chatId: 'chat-ordered',
      runId: 'run-ordered',
      leaderEpoch: 'epoch-1',
      systemPrompt: 'You are the ordered batch fixture.',
      model: { id: 'scripted-model', contextWindow: 200_000 },
      modelTransport: transport,
      toolRegistry: createChatToolRegistry({
        fileSystemFor,
        kernelClient: { evaluateModel },
        geospec: { runTests },
        testingEnabled: true,
      }),
      eventLog: notifyingAtToolUseReply(
        await createNodeEventLog({ filePath: join(directory, 'events.jsonl'), access: 'write' }),
        () => {
          events.push('response recorded');
          responseRecorded.resolve();
        },
      ),
    });

    try {
      const outcome = await session.prompt({ id: 'turn-1', role: 'user', content: 'Change the model and check it.' });
      const snapshot = await session.snapshot();

      expect(outcome).toEqual({ outcome: 'completed' });
      /* One dispatch each: the freshness gate found nothing to re-ask, because each verdict already read v2. */
      expect(events).toEqual([
        'write started main.ts',
        'response recorded',
        'write landed main.ts',
        'evaluate_model read v2',
        'test_model read v2',
      ]);
      const outputs = snapshot.messages.filter((message) => message.role === 'tool-output');
      expect(outputs).toMatchObject([
        {
          toolCallId: 'call-write',
          isError: false,
          content: { success: true, revision: { path: 'main.ts', digest: digestOf('v2') } },
        },
        {
          toolCallId: 'call-evaluate',
          isError: false,
          content: { status: 'ready', sourceRevision: closure('v2') },
        },
        {
          toolCallId: 'call-test',
          isError: false,
          content: { passed: 1, total: 1, sourceRevisions: [closure('v2')] },
        },
      ]);
      expect(transport.requests).toHaveLength(2);
    } finally {
      await session.close();
    }
  });
});
