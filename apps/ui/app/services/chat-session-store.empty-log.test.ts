/**
 * The first read of an empty log, read through the real launcher (chat session turn reduction W6b, difference 8): a
 * queued send waits for the chat's first read, so that read must come for a new chat whose log holds nothing. The host
 * answers it whether the store reads by catch-up or, when the catch-up is writer-owned, by its long-poll read.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createAgentLauncher } from '@taucad/agent-host/launcher';
import { createNodeChatStore } from '@taucad/agent-host/node';
import { createBrowserChatStore } from '@taucad/agent-host/browser';
import { createTauCloudGatewayModelTransport } from '@taucad/agent-host';
import { chatScopeIdSchema, startCommandIdOf, agentWorkerIdSchema } from '@taucad/agent-host/wire';
import type { HostCommand } from '@taucad/agent-host/wire';
import { testChatId, testRunId } from '#services/agent-ids.fixture.js';
import type { AgentHostTransport } from '@taucad/chat-ui/services/agent-host-transport';
import { publishChatTurnAdmission } from '#chat-clients/_internal/chat-host-binding.js';
import { writerOwnedCatchUp } from '#machines/chat-projection.fixture.js';
import { createAgentHostClient } from '#services/agent-host-client.js';
import {
  createDevice,
  createStore,
  defaultAdmit,
  projectId,
  send,
} from '#services/chat-session-store.turn-release.fixture.js';

const model = { id: 'fixture-model', providerKind: 'vertexai', contextWindow: 200_000, maxTokens: 4096 } as const;

/* The real launcher over an empty workspace; a model call fails, which the row does not reach for its verdict. */
const createLauncher = (workspaceRoot: string) =>
  createAgentLauncher({
    chats: createNodeChatStore({ workspaceRoot }),
    modelTransport: createTauCloudGatewayModelTransport({
      baseUrl: 'https://gateway.example',
      model,
      auth: () => 'fixture',
      fetch: async () => {
        throw new Error('The empty-log row does not reach a model.');
      },
    }),
    credential: () => ({ mode: 'session' }),
    systemPrompt: 'Empty-log fixture',
    model,
    toolRegistry: { list: () => [], invoke: async () => ({ content: 'unused', isError: true }) },
  });

/* Two tabs of one origin, as `packages/agent-host/src/browser/leadership.fixture.ts` builds them: browser chat stores
 * over one in-memory provider filesystem, over Node's Web Locks and `BroadcastChannel`. */
const encoder = new TextEncoder();
const bytesOf = (data: Uint8Array<ArrayBuffer> | string): Uint8Array<ArrayBuffer> =>
  typeof data === 'string' ? encoder.encode(data) : new Uint8Array(data);
const memoryFileSystem = () => {
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  return {
    files,
    exists: async (path: string): Promise<boolean> => files.has(path),
    readFile: async (path: string): Promise<Uint8Array<ArrayBuffer>> => {
      const bytes = files.get(path);
      if (bytes === undefined) {
        throw Object.assign(new Error(`${path} does not exist.`), { code: 'ENOENT' });
      }
      return new Uint8Array(bytes);
    },
    writeFile: async (path: string, data: Uint8Array<ArrayBuffer> | string): Promise<void> => {
      files.set(path, bytesOf(data));
    },
    appendFile: async (path: string, data: Uint8Array<ArrayBuffer> | string): Promise<void> => {
      const previous = files.get(path) ?? new Uint8Array();
      const added = bytesOf(data);
      const next = new Uint8Array(previous.byteLength + added.byteLength);
      next.set(previous);
      next.set(added, previous.byteLength);
      files.set(path, next);
    },
    unlink: async (path: string): Promise<void> => {
      files.delete(path);
    },
  };
};
const launchTab = (fileSystem: ReturnType<typeof memoryFileSystem>, tabId: string) =>
  createAgentLauncher({
    chats: createBrowserChatStore({
      scopeId: chatScopeIdSchema.parse('project-empty-log-tabs'),
      tabId: agentWorkerIdSchema.parse(tabId),
      build: 'build-1',
      log: { kind: 'provider', fileSystem },
      delays: { heartbeatInterval: 100, heartbeatTimeout: 400, recoveryDelay: 400 },
    }),
    modelTransport: createTauCloudGatewayModelTransport({
      baseUrl: 'https://gateway.example',
      model,
      auth: () => 'fixture',
      fetch: async () => {
        throw new Error('The empty-log row does not reach a model.');
      },
    }),
    credential: () => ({ mode: 'session' }),
    systemPrompt: 'Empty-log fixture',
    model,
    toolRegistry: { list: () => [], invoke: async () => ({ content: 'unused', isError: true }) },
  });

describe('the first read of an empty log, through the real launcher (difference 8)', () => {
  for (const catchUp of ['the host’s catch-up', 'a writer-owned catch-up, then the long-poll read'] as const) {
    it(`a new chat with no own log is read through ${catchUp}, and its first queued send is delivered`, async () => {
      const chatId = testChatId(`chat_empty_log_${catchUp.startsWith('a writer') ? 'read' : 'catch_up'}`);
      const workspaceRoot = await mkdtemp(join(tmpdir(), 'tau-empty-log-'));
      const launcher = createLauncher(workspaceRoot);
      const executed: HostCommand[] = [];
      const transport: AgentHostTransport = {
        ready: Promise.resolve(),
        execute: async (command) => {
          executed.push(command);
          return launcher.execute(command);
        },
        catchUp: catchUp.startsWith('a writer') ? writerOwnedCatchUp : (input) => launcher.catchUp(input),
        liveEvents: (id, signal) => launcher.liveEvents({ chatId: id, signal }),
        close: () => undefined,
        read: async (input) => launcher.read(input),
      };
      const client = createAgentHostClient(transport);
      const store = createStore(createDevice(), chatId);
      const session = store.acquire(chatId, projectId);
      const unpublish = store.publishProjectHostConnector(projectId, async () => client);
      const unobserve = store.observe(chatId, projectId);
      const unadmit = publishChatTurnAdmission({ routeKey: projectId, chatId }, async (gesture) =>
        defaultAdmit(gesture, chatId),
      );
      try {
        await vi.waitFor(() => {
          expect(session.persistenceActorRef.getSnapshot().context.isLoadingChat).toBe(false);
        });
        await store.requestTurn(chatId, send('s'));
        await vi.waitFor(
          () => {
            expect(executed.map((command) => command.commandId)).toContain(startCommandIdOf(testRunId('s')));
          },
          { timeout: 5000 },
        );
      } finally {
        unadmit();
        store.release(chatId);
        unobserve();
        unpublish();
        await client.close();
        await launcher.close();
        await rm(workspaceRoot, { recursive: true, force: true });
      }
    });
  }
  it('a new chat with no own log, read in a second tab through its leadership binding, delivers its first queued send', async () => {
    const chatId = testChatId('chat_empty_log_tabs');
    const fileSystem = memoryFileSystem();
    const first = launchTab(fileSystem, 'tab-first');
    const second = launchTab(fileSystem, 'tab-second');
    const reads: string[] = [];
    const executed: HostCommand[] = [];
    const transport: AgentHostTransport = {
      ready: Promise.resolve(),
      execute: async (command) => {
        executed.push(command);
        return second.execute(command);
      },
      catchUp: (input) => second.catchUp(input),
      liveEvents: (id, signal) => second.liveEvents({ chatId: id, signal }),
      close: () => undefined,
      read: async (input) => {
        const answer = await second.read(input);
        reads.push(answer.status);
        return answer;
      },
    };
    const client = createAgentHostClient(transport);
    const store = createStore(createDevice(), chatId);
    const session = store.acquire(chatId, projectId);
    const unpublish = store.publishProjectHostConnector(projectId, async () => client);
    const unobserve = store.observe(chatId, projectId);
    const unadmit = publishChatTurnAdmission({ routeKey: projectId, chatId }, async (gesture) =>
      defaultAdmit(gesture, chatId),
    );
    try {
      // The first tab has read the chat too: it is open in both tabs, and its log holds nothing.
      await expect(
        first.read({ chatId, cursor: 0, limit: 16, maxBytes: 1_048_576, signal: AbortSignal.timeout(1000) }),
      ).resolves.toMatchObject({ status: 'batch', endCursor: 0 });
      await vi.waitFor(() => {
        expect(session.persistenceActorRef.getSnapshot().context.isLoadingChat).toBe(false);
      });
      await store.requestTurn(chatId, send('s'));
      await vi.waitFor(
        () => {
          expect(executed.map((command) => command.commandId)).toContain(startCommandIdOf(testRunId('s')));
        },
        { timeout: 5000 },
      );
      expect(fileSystem.files.size).toBe(0);
    } finally {
      unadmit();
      store.release(chatId);
      unobserve();
      unpublish();
      await client.close();
      await first.close();
      await second.close();
    }
  });
});
