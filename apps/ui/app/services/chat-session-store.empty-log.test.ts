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
import { createTauCloudGatewayModelTransport } from '@taucad/agent-host';
import type { HostCommand } from '@taucad/agent-host/wire';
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

describe('the first read of an empty log, through the real launcher (difference 8)', () => {
  for (const catchUp of ['the host’s catch-up', 'a writer-owned catch-up, then the long-poll read'] as const) {
    it(`a new chat with no own log is read through ${catchUp}, and its first queued send is delivered`, async () => {
      const chatId = `chat_empty_log_${catchUp.startsWith('a writer') ? 'read' : 'catch_up'}`;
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
            expect(executed.map((command) => command.commandId)).toContain('req_s');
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
});
