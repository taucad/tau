/**
 * One response's tool calls through the real chat tool registry and a real agent session.
 *
 * The registry declares what each call touches (`tool-claims.ts`) and the session runs the calls as if one at a time
 * in the order the model wrote them, overlapping two calls exactly when their claims do not conflict. This drives the
 * real registry, its freshness gate and a real in-memory project through one such response and checks that a
 * verdict written after a write answers for the new bytes on its first dispatch, that same-file edits compose, and
 * that a read sees the edit before it. It is also the proof that a registry wrapped by the session (its tool mask
 * and its read de-duplication) keeps each tool's claims: with the claims dropped every call here would run alone,
 * and the overlap cases would not hold.
 *
 * Tau Brain `research/chat-parallel-tool-calls-blueprint.md`, WP-2 and WP-4 (guard G8).
 */
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { createAgentSession } from '@taucad/agent-host';
import { createNodeEventLog } from '@taucad/agent-host/node';
import type { AgentLogEvent, DurableEventLog, JsonValue } from '@taucad/agent-host';
import { testModelOutputSchema } from '@taucad/chat';
import { projectManifestSchemaUrl } from '@taucad/types';
import type { RpcFileSystem, RpcGeoSpecClient, RpcRuntimeClient } from '@taucad/chat/rpc';
import { ResourceQueue } from '@taucad/filesystem';
import { MemoryProvider } from '@taucad/filesystem/backend';
import { composeView } from '@taucad/filesystem/composed-view';
import { tauPathPolicy } from '@taucad/filesystem/path-registry';

import { createProviderRpcFileSystem } from '#registry/provider-file-system.js';
import { createChatToolRegistry } from '#registry/tool-registry.js';
import { scriptedTransport } from '#registry/tau-host.fixture.js';
import { createEntryAdoptionLatch, withEntryAdoption } from '#runtime/entry-adoption.js';
import type { EntryAdoptionLatch } from '#runtime/entry-adoption.js';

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

type ToolCall = { readonly id: string; readonly name: string; readonly input: JsonValue };

describe('one response through the chat tool registry', () => {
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

  /**
   * A project in memory, the real registry over it, and one turn whose first response holds `calls`.
   *
   * @param options - The project's files, the response's calls, and how the test holds or observes them.
   * @returns What happened, in order, and the results recorded.
   */
  const drive = async (options: {
    readonly files: Readonly<Record<string, string>>;
    readonly calls: readonly ToolCall[];
    /** Wraps the project's file system, to hold a write or record it. */
    readonly wrap?: (
      fileSystem: RpcFileSystem,
      context: { readonly events: string[]; readonly responseRecorded: Promise<void> },
    ) => RpcFileSystem;
    /** Builds the registry's remaining options from the project's file system. */
    readonly clients?: (context: {
      readonly events: string[];
      readonly read: (path: string) => Promise<string>;
      readonly fileSystem: RpcFileSystem;
    }) => Partial<Parameters<typeof createChatToolRegistry>[0]>;
  }) => {
    directory = await mkdtemp(join(tmpdir(), 'tau-ordered-batch-'));
    provider = new MemoryProvider();
    for (const [path, content] of Object.entries(options.files)) {
      // oxlint-disable-next-line no-await-in-loop -- a handful of fixture files, written in order.
      await provider.writeFile(path, new TextEncoder().encode(content));
    }
    const view = composeView({ filesystem: provider }, { consumer: 'agent', policy: tauPathPolicy });
    const mutations = new ResourceQueue();
    const events: string[] = [];
    const responseRecorded = Promise.withResolvers<void>();
    const read = async (path: string): Promise<string> => new TextDecoder().decode(await view.readFile(path));
    const fileSystemFor = (signal?: AbortSignal): RpcFileSystem => {
      const fileSystem = createProviderRpcFileSystem({ provider: view, mutations, signal });
      return options.wrap?.(fileSystem, { events, responseRecorded: responseRecorded.promise }) ?? fileSystem;
    };
    const transport = scriptedTransport([{ toolCalls: options.calls.map((call) => ({ ...call })) }, { text: 'Done.' }]);
    const session = await createAgentSession({
      chatId: 'chat-ordered',
      runId: 'run-ordered',
      leaderEpoch: 'epoch-1',
      systemPrompt: 'You are the ordered batch fixture.',
      model: { id: 'scripted-model', contextWindow: 200_000 },
      modelTransport: transport,
      toolRegistry: createChatToolRegistry({
        fileSystemFor,
        testingEnabled: true,
        ...options.clients?.({
          events,
          read,
          fileSystem: createProviderRpcFileSystem({ provider: view, mutations }),
        }),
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
      expect(transport.requests).toHaveLength(2);
      /* The recorded results, in the order the model is handed them back on its next request. */
      const recorded = snapshot.messages.filter((message) => message.role === 'tool-output');
      const outputs = (transport.requests[1]?.messages ?? []).flatMap((message) =>
        message.role === 'tool-output'
          ? recorded.filter((candidate) => candidate.toolCallId === message.toolCallId)
          : [],
      );
      expect(outputs).toHaveLength(recorded.length);
      return { events, outputs, read };
    } finally {
      await session.close();
    }
  };

  const mainEdit = (
    id: string,
    [oldString, newString]: readonly [string, string],
    targetFile = 'main.ts',
  ): ToolCall => ({
    id,
    name: 'edit_file',
    input: { targetFile, oldString, newString },
  });

  it('should ask each verdict client only after the write has landed, and return verdicts for the new bytes', async () => {
    const { events, outputs } = await drive({
      files: { 'main.ts': 'v1' },
      calls: [
        { id: 'call-write', name: 'create_file', input: { targetFile: 'main.ts', content: 'v2' } },
        { id: 'call-evaluate', name: 'evaluate_model', input: { targetFile: 'main.ts' } },
        { id: 'call-test', name: 'test_model', input: {} },
      ],
      /* Every text write is held until the whole response has been received and recorded. A verdict started while
       * the response was still arriving would read v1 here. */
      wrap: (fileSystem, context) => ({
        ...fileSystem,
        writeFile: async (path, content) => {
          context.events.push(`write started ${path}`);
          await context.responseRecorded;
          await fileSystem.writeFile(path, content);
          context.events.push(`write landed ${path}`);
        },
      }),
      /* Each client answers for the bytes it finds, and says which, as the kernel and the GeoSpec runner do. */
      clients: (context) => ({
        kernelClient: {
          evaluateModel: async () => {
            const source = await context.read('main.ts');
            context.events.push(`evaluate_model read ${source}`);
            // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- a hand-built RPC result stands in for the runtime's.
            return {
              success: true,
              status: 'ready',
              kernelIssues: [],
              sourceRevision: closure(source),
            } as unknown as Awaited<ReturnType<RpcRuntimeClient['evaluateModel']>>;
          },
        },
        geospec: {
          runTests: (async () => {
            const source = await context.read('main.ts');
            context.events.push(`test_model read ${source}`);
            return {
              success: true,
              ...testModelOutputSchema.parse({
                passed: 1,
                total: 1,
                failures: [],
                passes: [],
                sourceRevisions: [closure(source)],
              }),
            };
          }) satisfies RpcGeoSpecClient['runTests'],
        },
      }),
    });

    /* One dispatch each: the freshness gate found nothing to re-ask, because each verdict already read v2. The two
     * verdicts only read, so they overlap each other and their order is not fixed. */
    expect(events.slice(0, 3)).toEqual(['write started main.ts', 'response recorded', 'write landed main.ts']);
    expect(events.slice(3).toSorted()).toEqual(['evaluate_model read v2', 'test_model read v2']);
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
  });

  /* The staging incident, one level up: five edits to one file in one response, with a dependent pair among them.
   * The first edit is held until the whole response has arrived, so every later edit has been dispatched by then. */
  it('should apply every edit_file on one file in call order, each to the result of the one before', async () => {
    let first = true;
    const { outputs, read } = await drive({
      files: { 'main.ts': 'const roof = 1;\nconst door = 1;\nconst wall = 1;\n' },
      calls: [
        mainEdit('edit-1', ['const roof = 1;', 'const roof = 1; // pitch']),
        /* Matches only text the first edit wrote. */
        mainEdit('edit-2', ['1; // pitch', '35; // pitch']),
        mainEdit('edit-3', ['const door = 1;', 'const door = 2;']),
        mainEdit('edit-4', ['const wall = 1;', 'const wall = 2;']),
        mainEdit('edit-5', ['roof = 35;', 'roof = 40;']),
      ],
      wrap: (fileSystem, context) => ({
        ...fileSystem,
        editFile: async (input) => {
          if (first) {
            first = false;
            await context.responseRecorded;
          }
          return fileSystem.editFile(input);
        },
      }),
    });

    expect(outputs.map((output) => [output.toolCallId, output.isError])).toEqual([
      ['edit-1', false],
      ['edit-2', false],
      ['edit-3', false],
      ['edit-4', false],
      ['edit-5', false],
    ]);
    /* No edit needed the outside-writer re-plan: none saw a sibling's commit between its read and its write. */
    expect(JSON.stringify(outputs)).not.toContain('staleRecovered');
    expect(await read('main.ts')).toBe('const roof = 40; // pitch\nconst door = 2;\nconst wall = 2;\n');
  });

  it('should hand a read_file placed after an edit_file of the same path the new bytes', async () => {
    const { outputs } = await drive({
      files: { 'main.ts': 'const roof = 1;\n' },
      calls: [
        mainEdit('edit', ['roof = 1;', 'roof = 2;']),
        { id: 'read', name: 'read_file', input: { targetFile: 'main.ts' } },
      ],
      wrap: (fileSystem, context) => ({
        ...fileSystem,
        editFile: async (input) => {
          await context.responseRecorded;
          return fileSystem.editFile(input);
        },
      }),
    });

    expect(outputs.map((output) => output.toolCallId)).toEqual(['edit', 'read']);
    expect(JSON.stringify(outputs[1]?.content)).toContain('const roof = 2;');
  });

  it('should overlap edits to different files', async () => {
    let entered = 0;
    const both = Promise.withResolvers<void>();
    const { outputs, read } = await drive({
      files: { 'main.ts': 'const roof = 1;\n', 'part.ts': 'const part = 1;\n' },
      calls: [
        mainEdit('edit-main', ['roof = 1;', 'roof = 2;']),
        mainEdit('edit-part', ['part = 1;', 'part = 2;'], 'part.ts'),
      ],
      /* Neither edit proceeds until both are running: serialised, the first would wait here for ever. */
      wrap: (fileSystem) => ({
        ...fileSystem,
        editFile: async (input) => {
          entered += 1;
          if (entered === 2) {
            both.resolve();
          }
          await both.promise;
          return fileSystem.editFile(input);
        },
      }),
    });

    expect(outputs.map((output) => [output.toolCallId, output.isError])).toEqual([
      ['edit-main', false],
      ['edit-part', false],
    ]);
    expect(await read('main.ts')).toBe('const roof = 2;\n');
    expect(await read('part.ts')).toBe('const part = 2;\n');
  });

  /* WP-4: verdicts and the adoption of an entry-less project's first model. */
  describe('verdicts and entry adoption', () => {
    type Evaluation = Awaited<ReturnType<RpcRuntimeClient['evaluateModel']>>;
    // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- a hand-built RPC result stands in for the runtime's.
    const ready = { success: true, status: 'ready', kernelIssues: [] } as unknown as Evaluation;
    const manifest = (assets: Record<string, unknown>): string =>
      JSON.stringify({
        $schema: projectManifestSchemaUrl,
        name: 'Bracket',
        description: 'A bracket.',
        tags: [],
        assets,
      });
    const entryless = manifest({});
    const mainOf = (manifest: string): unknown =>
      // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- the fixture's own manifest.
      (JSON.parse(manifest) as { assets: { main?: { entryPath?: string } } }).assets.main?.entryPath;

    /** The registry options of a host that adopts: its kernel client behind the adoption wrapper, and the latch. */
    const adopting = (
      fileSystem: RpcFileSystem,
      latch: EntryAdoptionLatch,
      evaluateModel: RpcRuntimeClient['evaluateModel'],
    ): Partial<Parameters<typeof createChatToolRegistry>[0]> => ({
      ...withEntryAdoption({ kernelClient: { evaluateModel } }, { fileSystem, latch }),
      entryAdoption: latch,
    });

    it.each([
      ['a host that does not adopt', false],
      ['a host that adopts, on a project whose entry resolves', true],
    ])('should overlap evaluate_model and screenshot when nothing writes: %s', async (_name, adopts) => {
      let entered = 0;
      const both = Promise.withResolvers<void>();
      /* Neither proceeds until both are running: serialised, the first would wait here for ever. */
      const together = async (): Promise<void> => {
        entered += 1;
        if (entered === 2) {
          both.resolve();
        }
        await both.promise;
      };
      const latch = createEntryAdoptionLatch();
      latch.settle('main.ts');
      const { outputs } = await drive({
        files: {
          'main.ts': 'v1',
          'tau.json': manifest({ main: { entryPath: 'main.ts' } }),
        },
        calls: [
          { id: 'call-evaluate', name: 'evaluate_model', input: { targetFile: 'main.ts' } },
          { id: 'call-capture', name: 'screenshot', input: { targetFile: 'main.ts' } },
        ],
        clients: (context) => {
          const evaluateModel: RpcRuntimeClient['evaluateModel'] = async () => {
            await together();
            return ready;
          };
          return {
            ...(adopts ? adopting(context.fileSystem, latch, evaluateModel) : { kernelClient: { evaluateModel } }),
            images: {
              captureImages: async () => {
                await together();
                return {
                  success: false,
                  errorCode: 'FILE_NOT_FOUND',
                  message: 'No renderer in this fixture.',
                } as const;
              },
            },
          };
        },
      });

      expect(entered).toBe(2);
      expect(outputs.map((output) => output.toolCallId)).toEqual(['call-evaluate', 'call-capture']);
    });

    it('should adopt the first verdict written on an entry-less project, even when the second finishes first', async () => {
      const second = Promise.withResolvers<void>();
      const { read } = await drive({
        files: { 'tau.json': entryless, 'a.ts': 'a', 'b.ts': 'b' },
        calls: [
          { id: 'evaluate-a', name: 'evaluate_model', input: { targetFile: 'a.ts' } },
          { id: 'evaluate-b', name: 'evaluate_model', input: { targetFile: 'b.ts' } },
        ],
        clients: (context) =>
          adopting(context.fileSystem, createEntryAdoptionLatch(), async (input) => {
            if (input.targetFile === 'b.ts') {
              second.resolve();
              return ready;
            }
            /* The first evaluation is the slow one. It gives the second every chance to finish and adopt first:
             * it waits for it, and gives up only when the second has plainly not been allowed to start. */
            await Promise.race([
              second.promise,
              new Promise((resolve) => {
                setTimeout(resolve, 100);
              }),
            ]);
            await new Promise((resolve) => {
              setTimeout(resolve, 20);
            });
            return ready;
          }),
      });

      expect(mainOf(await read('tau.json'))).toBe('a.ts');
    });

    it('should hand a read_file of tau.json written after evaluate_model the adopted entry', async () => {
      const { outputs } = await drive({
        files: { 'tau.json': entryless, 'a.ts': 'a' },
        calls: [
          { id: 'evaluate', name: 'evaluate_model', input: { targetFile: 'a.ts' } },
          { id: 'read', name: 'read_file', input: { targetFile: 'tau.json' } },
        ],
        clients: (context) =>
          adopting(context.fileSystem, createEntryAdoptionLatch(), async () => {
            /* Long enough for an unordered read to finish first. */
            await new Promise((resolve) => {
              setTimeout(resolve, 50);
            });
            return ready;
          }),
      });

      expect(outputs.map((output) => output.toolCallId)).toEqual(['evaluate', 'read']);
      expect(JSON.stringify(outputs[1]?.content)).toContain('a.ts');
    });
  });
});
