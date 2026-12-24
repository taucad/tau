// @vitest-environment jsdom
/**
 * Page level (chat session turn reduction W6b, Q4 A): a rendered chat on the real store, read in R1's shape. One read
 * folds this page's turn's end and another tab's run's admission; the queued message waits in the strip behind that run,
 * leaves it and starts its turn when that run ends, and the composer offers Send, not Stop, once the log is quiet.
 */
import { testChatId, testRunId } from '#services/agent-ids.fixture.js';
import { routeKeyFixture } from '#machines/route-key.fixture.js';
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
import { composerOffersStop, sessionAgentActivityOf, sessionRunActivityOf } from '#utils/session-agent-activity.js';
import { publishChatTurnAdmission } from '#chat-clients/_internal/chat-host-binding.js';
import { lifecycleRow, publishLogRows, writerOwnedCatchUp } from '#machines/chat-projection.fixture.js';
import { projectSessionsStandIn } from '#services/project-sessions.fixture.js';
import { admitted, applied, defaultAdmit, send } from '#services/chat-session-store.turn-release.fixture.js';
import { startCommandIdOf, storedRunIdSchema } from '@taucad/agent-host/wire';
import { exampleId } from '@taucad/ids/testing';

const project = routeKeyFixture('project');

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
 * The composer's Send or Stop, by the rules `useChatTextareaLogic` and `useSessionAgentActivity` read
 * (`#utils/session-agent-activity.js`), over the store's facts those hooks subscribe to.
 */
function ComposerButton({ store, session }: { readonly store: ChatSessionStore; readonly session: ChatSession }) {
  /* The snapshot is the button itself, so a change of activity under an unchanged status renders too. */
  const label = useSyncExternalStore(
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
    () =>
      composerOffersStop(
        store.getChatStatus(session.key),
        sessionAgentActivityOf({
          run: sessionRunActivityOf(store.getChatPageFacts(session.key)),
          stopping: store.isStopping(session.key),
          sending: store.departingSendOf(session.key) !== undefined,
        }),
      )
        ? 'Stop'
        : 'Send',
  );
  return <button type='button'>{label}</button>;
}

it('Q4 A: after R1’s reads the queued message leaves the strip as its turn starts, and the composer offers Send once the log is quiet', async () => {
  let store: ChatSessionStore | undefined;
  function Page(): React.JSX.Element {
    store = useChatSessionStore();
    const session = useChatSession(testChatId('mounted'), project);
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
  const session = current.get(testChatId('mounted'))!;
  const owner = createActor(projectSessionMachine, { input: { routeKey: project } });
  owner.start();
  liveSessions.set(project, owner);
  const hostCommand = vi.fn<AgentHostClient['hostCommand']>(async (command) => applied(command));
  const unconnect = current.publishProjectHostConnector(project, async () => ({
    hostCommand,
    catchUp: writerOwnedCatchUp,
    read: async () =>
      new Promise<never>(() => {
        /* The row answers the reads. */
      }),
    subscribe: () => vi.fn(),
    close: async () => undefined,
  }));
  const unadmit = publishChatTurnAdmission({ routeKey: project, chatId: testChatId('mounted') }, async (gesture) =>
    defaultAdmit(gesture, testChatId('mounted')),
  );
  const started = (): string[] =>
    hostCommand.mock.calls.flatMap(([command]) => (command.type === 'start' ? [command.commandId] : []));
  const read = (rows: readonly unknown[], cursor: number): void => {
    act(() => {
      publishLogRows(current, testChatId('mounted'), rows, cursor);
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
      await current.requestTurn(testChatId('mounted'), send('s'));
    });
    await vi.waitFor(() => {
      expect(started()).toEqual([startCommandIdOf(testRunId('s'))]);
    });
    await act(async () => {
      await current.requestTurn(testChatId('mounted'), followUp);
    });
    await vi.waitFor(() => {
      expect(screen.getByText('The queued follow-up')).toBeInTheDocument();
    });
    // R1's first read: this page's run S running.
    read([admitted(0, testRunId('s'), 's'), lifecycleRow(1, 'running', testRunId('s'))], 0);
    // R1's second read: S's end and another tab's run B admitted and running, in one read.
    read(
      [
        lifecycleRow(2, 'completed', testRunId('s')),
        admitted(3, exampleId(storedRunIdSchema, 'run_b'), 'b'),
        lifecycleRow(4, 'running', 'run_b'),
      ],
      2,
    );
    await act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 50);
      });
    });
    // Behind B the message stays in the strip; its turn has not started, and the composer offers Stop.
    expect(started()).toEqual([startCommandIdOf(testRunId('s'))]);
    expect(screen.getByText('The queued follow-up')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument();
    // B ends: the message leaves the strip and its turn starts.
    read([lifecycleRow(5, 'completed', 'run_b')], 5);
    await vi.waitFor(() => {
      expect(started()).toEqual([startCommandIdOf(testRunId('s')), startCommandIdOf(testRunId('q'))]);
      expect(screen.queryByText('The queued follow-up')).not.toBeInTheDocument();
    });
    // Its run runs and ends: the log is quiet, so the composer offers Send, not Stop.
    read(
      [
        admitted(6, testRunId('q'), 'q'),
        lifecycleRow(7, 'running', testRunId('q')),
        lifecycleRow(8, 'completed', testRunId('q')),
      ],
      6,
    );
    await vi.waitFor(() => {
      expect(screen.getByRole('button', { name: 'Send' })).toBeInTheDocument();
    });
    expect(started()).toEqual([startCommandIdOf(testRunId('s')), startCommandIdOf(testRunId('q'))]);
  } finally {
    unadmit();
    mounted.unmount();
    unconnect();
    owner.stop();
  }
});
