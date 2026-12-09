// @vitest-environment jsdom
/**
 * Page level (chat session turn reduction W6b, Q4 A): a rendered chat on the real store, read in R1's shape. One read
 * folds this page's turn's end and another tab's run's admission; the queued message waits in the strip behind that run,
 * leaves it and starts its turn when that run ends, and the composer offers Send, not Stop, once the log is quiet.
 */
import { useSyncExternalStore } from 'react';
import { act, render, screen } from '@testing-library/react';
import { createActor } from 'xstate';
import { beforeEach, expect, it, vi } from 'vitest';
import { KeyedMutex } from '@taucad/utils/keyed-mutex';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import type * as ChatMessageQueueModule from '@taucad/chat-ui/db/chat-message-queue-store';
import type { AgentHostClient } from '#services/agent-host-client.js';
import type { ChatTurnGesture } from '#machines/chat-session.machine.js';
import type { ChatSession, ChatSessionStore } from '#services/chat-session-store.js';
import { projectSessionMachine } from '#machines/project-session.machine.js';
import { selectCurrentRun } from '#machines/chat-projection.logic.js';
import { publishChatTurnAdmission } from '#chat-clients/_internal/chat-host-binding.js';
import { lifecycleRow, publishLogRows, writerOwnedCatchUp } from '#machines/chat-projection.fixture.js';
import { projectSessionsStandIn } from '#services/project-sessions.fixture.js';
import { admitted, applied, defaultAdmit, send } from '#services/chat-session-store.turn-release.fixture.js';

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
    activeChatKey: dependencies.activeSession?.key ?? { routeKey: 'project', chatId: 'mounted' },
    draftActorRef: dependencies.activeSession?.draftActorRef,
  }),
}));
vi.mock('#machines/inspector.js', () => ({ inspect: undefined }));
const { useChatSessionStore } = await import('#hooks/chat-session-store-provider.js');
const { MirroredChatSessionStoreProvider: ChatSessionStoreProvider } =
  await import('#hooks/chat-session-store.fixture.js');
const { useChatSession } = await import('#hooks/use-chat-session.js');
const { ChatMessageQueue } = await import('#components/chat/chat-message-queue.js');

/*
 * The composer's Stop, as `useChatTextareaLogic` decides it (`chat-textarea-types.ts`): the chat's status, or the
 * agent's activity as `useSessionAgentActivity` reads it from the store (the page's own turn awaiting its run, the log's
 * run admitted or running, a Stop pending, or a send leaving). The composer itself needs the whole page's providers.
 */
function ComposerButton({ store, session }: { readonly store: ChatSessionStore; readonly session: ChatSession }) {
  const status = useSyncExternalStore(
    (listener) => {
      const chat = store.subscribeChat(session.chatId, listener);
      const projection = store.subscribeProjection(session.chatId, listener);
      const machine = session.stateActorRef.subscribe(listener);
      return () => {
        chat();
        projection();
        machine.unsubscribe();
      };
    },
    () => store.getChatStatus(session.key),
  );
  const facts = store.getChatPageFacts(session.key);
  const run = facts?.projection === undefined ? undefined : selectCurrentRun(facts.projection);
  const working =
    facts?.awaiting === true ||
    run?.lifecycle === 'admitted' ||
    run?.lifecycle === 'running' ||
    store.isStopping(session.key) ||
    store.departingSendOf(session.key) !== undefined;
  const canStop = status === 'streaming' || status === 'submitted' || working;
  return <button type='button'>{canStop ? 'Stop' : 'Send'}</button>;
}

it('Q4 A: after R1’s reads the queued message leaves the strip as its turn starts, and the composer offers Send once the log is quiet', async () => {
  let store: ChatSessionStore | undefined;
  function Page(): React.JSX.Element {
    store = useChatSessionStore();
    const session = useChatSession('mounted', 'project');
    dependencies.activeSession = session;
    return session === undefined ? (
      <div />
    ) : (
      <>
        <ChatMessageQueue />
        <ComposerButton store={store} session={session} />
      </>
    );
  }
  const mounted = render(
    <TooltipProvider>
      <ChatSessionStoreProvider projectSessions={liveSessions}>
        <Page />
      </ChatSessionStoreProvider>
    </TooltipProvider>,
  );
  const current = store!;
  const session = current.get('mounted')!;
  const owner = createActor(projectSessionMachine, { input: { projectId: 'project' } });
  owner.start();
  liveSessions.set('project', owner);
  const hostCommand = vi.fn<AgentHostClient['hostCommand']>(async (command) => applied(command));
  const unconnect = current.publishProjectHostConnector('project', async () => ({
    hostCommand,
    catchUp: writerOwnedCatchUp,
    read: async () =>
      new Promise<never>(() => {
        /* The row answers the reads. */
      }),
    subscribe: () => vi.fn(),
    close: async () => undefined,
  }));
  const unadmit = publishChatTurnAdmission({ routeKey: 'project', chatId: 'mounted' }, async (gesture) =>
    defaultAdmit(gesture, 'mounted'),
  );
  const started = (): string[] =>
    hostCommand.mock.calls.flatMap(([command]) => (command.type === 'start' ? [command.commandId] : []));
  const read = (rows: readonly unknown[], cursor: number): void => {
    act(() => {
      publishLogRows(current, 'mounted', rows, cursor);
    });
  };
  const followUp: ChatTurnGesture = {
    ...send('q'),
    message: { id: 'q', role: 'user', parts: [{ type: 'text', text: 'The queued follow-up' }] },
  };
  try {
    await act(async () => {
      await vi.waitFor(() => {
        expect(session.persistenceActorRef.getSnapshot().context.isLoadingChat).toBe(false);
      });
    });
    read([], 0);
    await act(async () => {
      await current.requestTurn('mounted', send('s'));
    });
    await vi.waitFor(() => {
      expect(started()).toEqual(['req_s']);
    });
    await act(async () => {
      await current.requestTurn('mounted', followUp);
    });
    await vi.waitFor(() => {
      expect(screen.getByText('The queued follow-up')).toBeInTheDocument();
    });
    // R1's first read: this page's run S running.
    read([admitted(0, 'req_s', 's'), lifecycleRow(1, 'running', 'req_s')], 0);
    // R1's second read: S's end and another tab's run B admitted and running, in one read.
    read([lifecycleRow(2, 'completed', 'req_s'), admitted(3, 'run_b', 'b'), lifecycleRow(4, 'running', 'run_b')], 2);
    await act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 50);
      });
    });
    // Behind B the message stays in the strip; its turn has not started, and the composer offers Stop.
    expect(started()).toEqual(['req_s']);
    expect(screen.getByText('The queued follow-up')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument();
    // B ends: the message leaves the strip and its turn starts.
    read([lifecycleRow(5, 'completed', 'run_b')], 5);
    await vi.waitFor(() => {
      expect(started()).toEqual(['req_s', 'req_q']);
      expect(screen.queryByText('The queued follow-up')).not.toBeInTheDocument();
    });
    // Its run runs and ends: the log is quiet, so the composer offers Send, not Stop.
    read([admitted(6, 'req_q', 'q'), lifecycleRow(7, 'running', 'req_q'), lifecycleRow(8, 'completed', 'req_q')], 6);
    await vi.waitFor(() => {
      expect(screen.getByRole('button', { name: 'Send' })).toBeInTheDocument();
    });
    expect(started()).toEqual(['req_s', 'req_q']);
  } finally {
    unadmit();
    mounted.unmount();
    unconnect();
    owner.stop();
  }
});
