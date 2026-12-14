// @vitest-environment jsdom
import { routeKeyFixture } from '#machines/route-key.fixture.js';
import { act, render, screen } from '@testing-library/react';
import { createActor } from 'xstate';
import { beforeEach, expect, it, vi } from 'vitest';
import { KeyedMutex } from '@taucad/utils/keyed-mutex';
import type * as ChatMessageQueueModule from '@taucad/chat-ui/db/chat-message-queue-store';
import type { AgentHostClient } from '#services/agent-host-client.js';
import type { ChatSession, ChatSessionStore } from '#services/chat-session-store.js';
import { projectSessionMachine } from '#machines/project-session.machine.js';
import { publishChatTurnAdmission } from '#chat-clients/_internal/chat-host-binding.js';
import { lifecycleRow, logRow, writerOwnedCatchUp } from '#machines/chat-projection.fixture.js';
import { projectSessionsStandIn } from '#services/project-sessions.fixture.js';
import { testChatId, testMessageId, testRunId } from '#services/agent-ids.fixture.js';
import { startCommandIdOf } from '@taucad/agent-host/wire';

const keyProject = routeKeyFixture('project');

/** The live project sessions every store in this file follows, as the runtime hands it the registry's (A7c). */
const liveSessions = projectSessionsStandIn();

const queueMutex = new KeyedMutex<string>();
vi.mock('@taucad/chat-ui/db/chat-message-queue-store', async (importOriginal) => {
  const original = await importOriginal<typeof ChatMessageQueueModule>();
  return {
    ...original,
    createChatMessageQueueStore: (...[client, path]: Parameters<typeof original.createChatMessageQueueStore>) =>
      original.createChatMessageQueueStore(client, path, queueMutex.run.bind(queueMutex)),
  };
});

const dependencies = vi.hoisted(() => {
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  return {
    clear: () => {
      files.clear();
    },
    activeSession: undefined as ChatSession | undefined,
    getChat: async () => ({ id: 'mounted', resourceId: 'project', name: '', messages: [], createdAt: 0, updatedAt: 0 }),
    patchChat: async () => undefined,
    touchChatRecency: async () => undefined,
    consumeChatStartupRequest: async () => undefined,
    commitCancelledDraftRestore: async () => undefined,
    client: {
      async readFile(path: string) {
        const bytes = files.get(path);
        if (bytes === undefined) {
          throw Object.assign(new Error(`Missing record: ${path}`), { code: 'ENOENT' });
        }
        return bytes;
      },
      readdir: async (path: string) =>
        [...files.keys()].filter((entry) => entry.startsWith(`${path}/`)).map((entry) => entry.slice(path.length + 1)),
      exists: async (path: string) => files.has(path),
      async writeFile(path: string, data: Uint8Array<ArrayBuffer>) {
        files.set(path, data);
      },
      async rmdir(path: string) {
        for (const entry of files.keys()) {
          if (entry.startsWith(`${path}/`)) {
            files.delete(entry);
          }
        }
      },
      async unlink(path: string) {
        files.delete(path);
      },
    },
  };
});
beforeEach(() => {
  dependencies.clear();
  dependencies.activeSession = undefined;
});

vi.mock('#hooks/use-project-manager.js', () => ({ useProjectManager: () => dependencies }));
vi.mock('#hooks/use-file-manager.js', () => ({ useFileManager: () => ({ recordFiles: dependencies.client }) }));
vi.mock('#hooks/active-chat-provider.js', () => ({
  useActiveChatSession: () => ({
    activeChatId: 'mounted',
    activeChatKey: dependencies.activeSession?.key,
    draftActorRef: dependencies.activeSession?.draftActorRef,
  }),
}));
vi.mock('#machines/inspector.js', () => ({ inspect: undefined }));
const { useChatSessionStore } = await import('#hooks/chat-session-store-provider.js');
/* The pre-A2 mirror over the mocked project and file managers; production's store is the runtime's. */
const { MirroredChatSessionStoreProvider: ChatSessionStoreProvider } =
  await import('#hooks/chat-session-store.fixture.js');
const { useChatSession, useChatSessionSnapshot } = await import('#hooks/use-chat-session.js');
const { useChatSelector } = await import('#hooks/use-chat.js');

it('should deliver a reply through the retained active session without a sidebar observation', async () => {
  let store: ChatSessionStore | undefined;
  function Transcript(): React.JSX.Element {
    store = useChatSessionStore();
    useChatSession(testChatId('mounted'), 'project');
    const messages = useChatSessionSnapshot(testChatId('mounted'), (session) => session?.messages);
    return (
      <div data-testid='transcript'>
        {messages
          ?.flatMap((message) => message.parts.flatMap((part) => (part.type === 'text' ? [part.text] : [])))
          .join('|')}
      </div>
    );
  }
  const mounted = render(
    <ChatSessionStoreProvider projectSessions={liveSessions}>
      <Transcript />
    </ChatSessionStoreProvider>,
  );
  const current = store!;
  const session = current.get(testChatId('mounted'))!;
  const owner = createActor(projectSessionMachine, { input: { routeKey: keyProject } });
  owner.start();
  liveSessions.set(keyProject, owner);
  let rows: unknown[] = [];
  let deliver: (() => void) | undefined;
  const detach = vi.fn();
  // oxlint-disable-next-line eslint/max-params -- The production subscription contract has four independently meaningful callbacks.
  const subscribe = vi.fn<AgentHostClient['subscribe']>((input, _event, _ended, batch) => {
    deliver = () =>
      batch?.({
        status: 'batch',
        sourceHealth: { historyIntact: true, newerHistory: false, quarantined: false },
        sourceGeneration: 'writer-mounted',
        chatId: testChatId('mounted'),
        cursor: input.cursor,
        nextCursor: rows.length,
        endCursor: rows.length,
        events: rows.slice(input.cursor),
      });
    queueMicrotask(() => deliver?.());
    return detach;
  });
  const hostCommand = vi.fn<AgentHostClient['hostCommand']>(async (command) => {
    rows = [
      {
        ...lifecycleRow(0, 'admitted', testRunId('run')),
        admission: { kind: 'tau', turnId: 'u', message: { id: 'u', role: 'user', content: 'hi' } },
      },
      lifecycleRow(1, 'running', testRunId('run')),
      logRow(2, {
        runId: testRunId('run'),
        type: 'message.appended',
        message: { id: 'a', role: 'assistant', content: [{ type: 'text', text: 'Unique mounted reply' }] },
      }),
      lifecycleRow(3, 'completed', testRunId('run')),
    ];
    queueMicrotask(() => deliver?.());
    return { commandId: command.commandId, generation: 1, status: 'applied', effect: 'durable', cursor: 2 };
  });
  const unconnect = current.publishProjectHostConnector('project', async () => ({
    hostCommand,
    catchUp: writerOwnedCatchUp,
    read: vi.fn(),
    subscribe,
    close: async () => undefined,
  }));
  const message = { id: 'u', role: 'user', parts: [{ type: 'text', text: 'hi' }] } as const;
  const unadmit = publishChatTurnAdmission({ routeKey: 'project', chatId: testChatId('mounted') }, async (gesture) => ({
    runId: testRunId('run'),
    attempt: 0,
    leaseTurnId: undefined,
    request: {
      kind: 'send',
      queueId: gesture.kind === 'send' ? gesture.queueId : undefined,
      message: { ...message, parts: [...message.parts] },
      command: {
        type: 'start',
        commandId: startCommandIdOf(testRunId('run')),
        payload: {
          chatId: testChatId('mounted'),
          runId: testRunId('run'),
          message: { id: testMessageId('u'), role: 'user', content: 'hi' },
          trigger: 'submit',
        },
      },
    },
  }));
  try {
    await act(async () => {
      await vi.waitFor(() => {
        expect(session.persistenceActorRef.getSnapshot().context.isLoadingChat).toBe(false);
      });
      await current.requestTurn(testChatId('mounted'), {
        kind: 'send',
        requestId: testRunId('run'),
        message: { ...message, parts: [...message.parts] },
      });
    });
    await vi.waitFor(() => {
      expect(screen.getByTestId('transcript')).toHaveTextContent('hi|Unique mounted reply');
    });
    expect(current.get(testChatId('mounted'))).toBe(session);
    expect(hostCommand).toHaveBeenCalledTimes(1);
    expect(subscribe).toHaveBeenCalledTimes(1);
    const releaseSidebar = current.observe(testChatId('mounted'), 'project');
    releaseSidebar();
    expect(detach).not.toHaveBeenCalled();
  } finally {
    unadmit();
    mounted.unmount();
    unconnect();
    owner.stop();
  }
  expect(detach).toHaveBeenCalledTimes(1);
});

it('should publish the first held live reasoning chunk through the actual SDK before durable completion', async () => {
  let store: ChatSessionStore | undefined;
  function IndexedMessage({ id }: { readonly id: string }): React.JSX.Element {
    const message = useChatSelector((state) => state.messagesById.get(id));
    return (
      <span>
        {message?.parts
          .flatMap((part) => (part.type === 'text' || part.type === 'reasoning' ? [part.text] : []))
          .join('|')}
      </span>
    );
  }
  function IndexedTranscript(): React.JSX.Element {
    const groups = useChatSelector((state) => state.turnGroups);
    return (
      <div data-testid='transcript'>
        {groups.flatMap((group) => group.messageIds.map((id) => <IndexedMessage key={id} id={id} />))}
      </div>
    );
  }
  function Transcript(): React.JSX.Element {
    store = useChatSessionStore();
    const acquired = useChatSession(testChatId('mounted'), 'project');
    dependencies.activeSession = acquired;
    return acquired === undefined ? <div /> : <IndexedTranscript />;
  }
  const mounted = render(
    <ChatSessionStoreProvider projectSessions={liveSessions}>
      <Transcript />
    </ChatSessionStoreProvider>,
  );
  const current = store!;
  const session = current.get(testChatId('mounted'))!;
  const owner = createActor(projectSessionMachine, { input: { routeKey: keyProject } });
  owner.start();
  liveSessions.set(keyProject, owner);
  let rows: unknown[] = [];
  let deliver: (() => void) | undefined;
  const detach = vi.fn();
  let deliverLive: Parameters<AgentHostClient['subscribeLive']>[1] | undefined;
  // oxlint-disable-next-line eslint/max-params -- The production subscription contract has four independently meaningful callbacks.
  const subscribe = vi.fn<AgentHostClient['subscribe']>((input, _event, _ended, batch) => {
    deliver = () =>
      batch?.({
        status: 'batch',
        sourceHealth: { historyIntact: true, newerHistory: false, quarantined: false },
        sourceGeneration: 'writer-mounted',
        chatId: testChatId('mounted'),
        cursor: input.cursor,
        nextCursor: rows.length,
        endCursor: rows.length,
        events: rows.slice(input.cursor),
      });
    queueMicrotask(() => deliver?.());
    return detach;
  });
  const hostCommand = vi.fn<AgentHostClient['hostCommand']>(async (command) => {
    rows = [
      {
        ...lifecycleRow(0, 'admitted', testRunId('run')),
        admission: { kind: 'tau', turnId: 'u', message: { id: 'u', role: 'user', content: 'hi' } },
      },
      lifecycleRow(1, 'running', testRunId('run')),
    ];
    queueMicrotask(() => deliver?.());
    return { commandId: command.commandId, generation: 1, status: 'applied', effect: 'durable', cursor: 2 };
  });
  const unconnect = current.publishProjectHostConnector('project', async () => ({
    hostCommand,
    subscribeLive: (_chatId: string, listener: Parameters<AgentHostClient['subscribeLive']>[1]) => {
      deliverLive = listener;
      return vi.fn();
    },
    catchUp: writerOwnedCatchUp,
    read: vi.fn(),
    subscribe,
    close: async () => undefined,
  }));
  const message = { id: 'u', role: 'user', parts: [{ type: 'text', text: 'hi' }] } as const;
  const unadmit = publishChatTurnAdmission({ routeKey: 'project', chatId: testChatId('mounted') }, async (gesture) => ({
    runId: testRunId('run'),
    attempt: 0,
    leaseTurnId: undefined,
    request: {
      kind: 'send',
      queueId: gesture.kind === 'send' ? gesture.queueId : undefined,
      message: { ...message, parts: [...message.parts] },
      command: {
        type: 'start',
        commandId: startCommandIdOf(testRunId('run')),
        payload: {
          chatId: testChatId('mounted'),
          runId: testRunId('run'),
          message: { id: testMessageId('u'), role: 'user', content: 'hi' },
          trigger: 'submit',
        },
      },
    },
  }));
  try {
    await act(async () => {
      await vi.waitFor(() => {
        expect(session.persistenceActorRef.getSnapshot().context.isLoadingChat).toBe(false);
      });
      await current.requestTurn(testChatId('mounted'), {
        kind: 'send',
        requestId: testRunId('run'),
        message: { ...message, parts: [...message.parts] },
      });
    });
    await vi.waitFor(() => {
      expect(hostCommand).toHaveBeenCalledTimes(1);
      expect(deliverLive).toBeDefined();
    });
    await act(async () => {
      rows = [
        ...rows,
        logRow(2, {
          runId: testRunId('run'),
          type: 'turn.history-projection-committed',
          retainedMessageIds: [],
          message: { id: 'u', role: 'user', content: 'hi' },
          context: { version: 1, systemPrompt: 'system', initialMessages: [], postCompactionMessages: [] },
        }),
      ];
      deliver?.();
    });
    await act(async () => {
      deliverLive?.(testChatId('mounted'), {
        sourceGeneration: 'writer-mounted',
        type: 'thinking-start',
        chatId: testChatId('mounted'),
        runId: testRunId('run'),
        messageId: testMessageId('live-a'),
        contentIndex: 0,
      });
      deliverLive?.(testChatId('mounted'), {
        sourceGeneration: 'writer-mounted',
        type: 'thinking-delta',
        chatId: testChatId('mounted'),
        runId: testRunId('run'),
        messageId: testMessageId('live-a'),
        contentIndex: 0,
        delta: 'Unique mounted held reasoning',
      });
    });
    await vi.waitFor(() => {
      expect(screen.getByTestId('transcript')).toHaveTextContent('hiUnique mounted held reasoning');
    });
    const presentation = current.getMessagePresentation(testChatId('mounted'));
    expect([...presentation.messagesById.values()].flatMap((entry) => entry.parts)).toContainEqual(
      expect.objectContaining({ type: 'reasoning', text: 'Unique mounted held reasoning' }),
    );
    expect(current.getLivenessSnapshot().chats['mounted']?.phase).toBe('running');
    expect(current.get(testChatId('mounted'))).toBe(session);
    expect(hostCommand).toHaveBeenCalledTimes(1);
    expect(subscribe).toHaveBeenCalledTimes(1);
    const releaseSidebar = current.observe(testChatId('mounted'), 'project');
    releaseSidebar();
    expect(detach).not.toHaveBeenCalled();
  } finally {
    unadmit();
    mounted.unmount();
    unconnect();
    owner.stop();
  }
  expect(detach).toHaveBeenCalledTimes(1);
});
