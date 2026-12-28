// @vitest-environment jsdom
/**
 * What a chat is doing, selected from its log (chat reconnect charter W6a; Brain
 * `research/chat-session-turn-reduction-blueprint.md`, TD4 and W6a's rows).
 *
 * Every row drives the real store over one device's disk and chat records (two stores over one device are two tabs,
 * a new store is a reload), the log as a live host's read answers, and the sidebar's own hook rendered for the row. The
 * session machine is the real one with the store's own admission; nothing is injected into it. A row that states a
 * difference from the build fails on `main`; a row that states the build passes on both.
 */
import type { WorkingCopyId } from '@taucad/project-core/project-id';
import { routeKeyFixture } from '#machines/route-key.fixture.js';
import { act, cleanup, render, waitFor, within } from '@testing-library/react';
import type { Context } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Chat as ChatEntity, MyUIMessage } from '@taucad/chat';
import type { ChatError } from '@taucad/types';
import type { WatchEvent } from '@taucad/filesystem';
import type { ChatId, CommandId, HostCommand, RunId } from '@taucad/agent-host/wire';
import type { ChatMessageQueueStore } from '@taucad/chat-ui/db/chat-message-queue-store';
import { KeyedMutex } from '@taucad/utils/keyed-mutex';
import type { ChatTurnGesture } from '#machines/chat-session.machine.js';
import {
  armChatTurnHold,
  publishChatTurnAdmission,
  releaseChatTurnHold,
} from '#chat-clients/_internal/chat-host-binding.js';
import { lifecycleRow, logRow, publishLogPage, publishLogRows } from '#machines/chat-projection.fixture.js';
import { projectSessionsStandIn } from '#services/project-sessions.fixture.js';
import type { AgentHostClient } from '#services/agent-host-client.js';
import { ChatSessionStore } from '#services/chat-session-store.js';
import type { SessionsActorRef } from '#machines/sessions.machine.js';
import {
  chatStatusLabel,
  readProjectStatus,
  selectChatFacts,
  useChatSidebarStatus,
  useSidebarCommands,
} from '#hooks/use-sidebar-status.js';
import type { ChatSidebarStatus } from '#hooks/use-sidebar-status.js';
import { selectVisibleChatError } from '#routes/w.$workspace.$project/chat-error.js';
import { refusalOfGesture } from '#utils/run-auto-resume-plan.js';
import {
  testChatId,
  testCommandId,
  testMessageId,
  testRunId,
  testStartupRequestId,
  testToolCallId,
  testTurnId,
} from '#services/agent-ids.fixture.js';
import { startCommandIdOf } from '@taucad/agent-host/wire';
import { chatNameSchema } from '@taucad/project-core/stored-chat-id';
import { storedProjectIdSchema } from '@taucad/project-core/stored-project-id';

const keyWcA = routeKeyFixture('wc_a');
const keyWcB = routeKeyFixture('wc_b');

// eslint-disable-next-line @typescript-eslint/naming-convention -- Mirror the environment module's fixed exported names.
vi.mock('#environment.config.js', () => ({ ENV: { TAU_API_URL: 'http://test.local' } }));
vi.mock('#machines/inspector.js', () => ({ inspect: undefined }));
vi.mock('@taucad/revisions-ui/services/revision-client-registry', () => ({ peekRevisionClient: () => undefined }));

/* Each rendered row reads the store of the tab it is rendered in. */
const tabs = vi.hoisted(() => ({ context: undefined as unknown as Context<ChatSessionStore | undefined> }));
vi.mock('#hooks/chat-session-store-provider.js', async () => {
  const react = await import('react');
  tabs.context = react.createContext<ChatSessionStore | undefined>(undefined);
  const useStore = (): ChatSessionStore => react.useContext(tabs.context)!;
  return { useChatSessionStore: useStore, useOptionalChatSessionStore: useStore };
});

const projectId = routeKeyFixture('project_turn_reduction');

/* The registry, with the project live: the sidebar reads its open chats' sessions (PV-S5). */
const registry = vi.hoisted(() => ({ actor: undefined as unknown as SessionsActorRef }));
vi.mock('#hooks/use-sessions.js', () => ({
  useSessions: () => registry.actor,
  useFocus: () => ({ focus: { send: () => undefined }, bindings: {} }),
}));
registry.actor = {
  getSnapshot: () => ({
    context: {
      /* The project, and two working copies of one project (project identity W8), each live. */
      refs: Object.fromEntries(
        [projectId, keyWcA, keyWcB].map((id) => [
          id,
          {
            getSnapshot: () => ({ context: { failures: {} } }),
            subscribe: () => ({ unsubscribe: () => undefined }),
            send: () => undefined,
          },
        ]),
      ),
      status: {},
      closed: {},
      refusals: {},
      idleWindowMilliseconds: 60_000,
    },
  }),
  subscribe: () => ({ unsubscribe: () => undefined }),
  send: () => undefined,
} as unknown as SessionsActorRef;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// ===========================================================================
// Harness
// ===========================================================================

type Store = ChatSessionStore;
type Answer = Awaited<ReturnType<AgentHostClient['hostCommand']>>;

const notFound = (path: string): Error => Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });

const chatJsonPath = (chatId: string): string => `/projects/${projectId}/.tau/chats/${chatId}/chat.json`;

type Watch = Readonly<{ path: string; listener: (event: WatchEvent) => void; close: () => void }>;

/** One device: its disk, its chat records, the watches over them and the delivery lock. Two stores over it are two tabs. */
const createDevice = () => {
  const bytes = new Map<string, Uint8Array<ArrayBuffer>>();
  const records = new Map<string, ChatEntity>();
  const watches = new Set<Watch>();
  /** Every registration a store made, open or closed. */
  const registrations: string[] = [];
  const emit = (path: string, event: WatchEvent): void => {
    for (const watch of new Set(watches)) {
      if (watch.path === path) {
        watch.listener(event);
      }
    }
  };
  const under = (path: string): string[] =>
    [...bytes.keys()].filter((entry) => entry.startsWith(`${path}/`)).map((entry) => entry.slice(path.length + 1));
  const disk = {
    readFile: async (path: string): Promise<Uint8Array<ArrayBuffer>> =>
      bytes.get(path) ?? Promise.reject(notFound(path)),
    writeFile: async (path: string, data: Uint8Array<ArrayBuffer>): Promise<void> => {
      bytes.set(path, data);
      emit(path, { type: 'change', path });
    },
    exists: async (path: string): Promise<boolean> => bytes.has(path) || under(path).length > 0,
    readdir: async (path: string): Promise<string[]> => {
      const names = under(path);
      return names.length === 0 ? Promise.reject(notFound(path)) : names;
    },
    unlink: async (path: string): Promise<void> => {
      bytes.delete(path);
      emit(path, { type: 'delete', path });
    },
    rmdir: async (): Promise<void> => undefined,
  };
  const record = (chatId: string): ChatEntity =>
    records.get(chatId) ?? {
      id: chatNameSchema.parse(chatId),
      resourceId: storedProjectIdSchema.parse(projectId),
      name: '',
      messages: [],
      createdAt: 0,
      updatedAt: 0,
    };
  /** A write of `chat.json`, by a tab of this device or a sync: every watch of it hears one change. */
  const patch = (chatId: string, key: keyof ChatEntity, value: unknown): void => {
    records.set(chatId, { ...record(chatId), [key]: value });
    emit(chatJsonPath(chatId), { type: 'change', path: chatJsonPath(chatId) });
  };
  const watchRecordFile = (path: string, listener: (event: WatchEvent) => void) => {
    const closed = Promise.withResolvers<void>();
    const watch: Watch = {
      path,
      listener,
      close: () => {
        watches.delete(watch);
        closed.resolve();
      },
    };
    watches.add(watch);
    registrations.push(path);
    return {
      ready: Promise.resolve(),
      closed: closed.promise,
      dispose: () => {
        watches.delete(watch);
      },
    };
  };
  return {
    disk,
    records,
    record,
    patch,
    watches,
    registrations,
    emit,
    watchRecordFile,
    lock: new KeyedMutex<string>(),
    /** How many times each chat's record was read through `getChat`. */
    reads: new Map<string, number>(),
    /** While set, every `chat.json` write a tab makes waits for it: a slow disk. `onGated` hears each write held. */
    writeGate: undefined as Promise<void> | undefined,
    onGated: undefined as (() => void) | undefined,
  };
};
type Device = ReturnType<typeof createDevice>;

/** One tab: the real store over the device, with the store's own admission. */
const createStore = (device: Device): Store => {
  const store = new ChatSessionStore({ projectSessions: projectSessionsStandIn() });
  store.setDependencies({
    getChat: vi.fn(async (chatId: string) => {
      device.reads.set(chatId, (device.reads.get(chatId) ?? 0) + 1);
      return structuredClone(device.record(chatId));
    }),
    chatRecordsOf: () => ({
      patchChat: vi.fn(async (chatId: string, key: keyof ChatEntity, value: ChatEntity[keyof ChatEntity]) => {
        if (device.writeGate !== undefined) {
          device.onGated?.();
          await device.writeGate;
        }
        device.patch(chatId, key, value);
        return device.record(chatId);
      }),
      touchChatRecency: vi.fn(async () => undefined),
      consumeChatStartupRequest: vi.fn(async () => undefined),
      commitCancelledDraftRestore: vi.fn(async () => undefined),
    }),
    client: device.disk,
    queueLock: device.lock.run.bind(device.lock),
    watchRecordFile: device.watchRecordFile,
  });
  return store;
};

const applied = (command: HostCommand): Answer => ({
  commandId: command.commandId,
  generation: 1,
  status: 'applied',
  effect: 'durable',
  cursor: 0,
});

/** A `wait` code (RH-R17): the chat's writer cannot take the command now, but will. */
const writerLocked = (command: HostCommand): Answer => ({
  commandId: command.commandId,
  generation: 1,
  status: 'refused',
  effect: 'not-applied',
  code: 'WRITER_LOCKED',
  message: 'This chat is still open for writing in a tab that is paused.',
});

/** `CHAT_RUN_LIVE`, a `wait` code: another run is live on the chat. */
const chatRunLive = (command: HostCommand): Answer => ({
  commandId: command.commandId,
  generation: 1,
  status: 'refused',
  effect: 'not-applied',
  code: 'CHAT_RUN_LIVE',
  message: 'Another run is live on this chat.',
});

type TabOptions = Readonly<{
  answer?: (command: HostCommand, call: number) => Answer | Promise<Answer>;
  /** Publish the chat's admission, as its route does; `false` leaves the chat with none. */
  admits?: boolean;
  /** The admission refuses every gesture, as the turn host does when it cannot take one. */
  refuses?: Error;
  /** Observe the chat before acquiring it, as its listed row does: its projection exists before any read answer. */
  observes?: boolean;
  /** The run a `continue` resumes, as the turn host admits it from the log's current run. */
  resumes?: RunId;
  /** The admission refuses every gesture after saving a stamped refusal itself, as the turn host does. */
  stampsRefusal?: string;
  /** Told of each gesture the admission is asked to admit, before it answers. */
  onGesture?: (gesture: ChatTurnGesture) => void;
  /** Run while the chat's first load is still under way, after the session is acquired. */
  whileLoading?: (store: Store) => Promise<void>;
}>;

type Tab = Readonly<{
  store: Store;
  hostCommand: ReturnType<typeof vi.fn<AgentHostClient['hostCommand']>>;
  readmit: () => void;
  unadmit: () => void;
  /** Take the project's connector away, as when its host goes. */
  disconnect: () => void;
  /** Publish the project's connector again, as when its host comes back. */
  reconnect: () => void;
  close: () => void;
}>;

let commandSequence = 0;

/** Publish a working copy's host connector, whose client answers through `hostCommand`. */
const connectHost = (
  store: Store,
  routeKey: WorkingCopyId,
  hostCommand: ReturnType<typeof vi.fn<AgentHostClient['hostCommand']>>,
): (() => void) =>
  store.publishProjectHostConnector(
    routeKey,
    async () => ({ hostCommand, close: vi.fn(async () => undefined) }) as unknown as AgentHostClient,
  );

/** A regenerate's start command, as the turn host builds it. */
const regenerateCommand = (chatId: ChatId, runId: RunId): HostCommand =>
  ({
    type: 'start',
    commandId: startCommandIdOf(runId),
    payload: { chatId, runId, trigger: 'regenerate' },
  }) as unknown as HostCommand;

/** Open the chat in one tab, as its route would: acquire the session, publish the connector and the admission. */
const openTab = async (device: Device, chatId: ChatId, options: TabOptions = {}): Promise<Tab> => {
  const {
    answer = applied,
    admits = true,
    refuses,
    observes = false,
    resumes,
    onGesture,
    whileLoading,
    stampsRefusal,
  } = options;
  const store = createStore(device);
  const calls = new Map<string, number>();
  const hostCommand = vi.fn<AgentHostClient['hostCommand']>(async (command) => {
    const call = (calls.get(command.commandId) ?? 0) + 1;
    calls.set(command.commandId, call);
    return answer(command, call);
  });
  const connect = (): (() => void) => connectHost(store, projectId, hostCommand);
  const admit = (): (() => void) =>
    publishChatTurnAdmission({ routeKey: projectId, chatId }, async (gesture) => {
      onGesture?.(gesture);
      if (stampsRefusal !== undefined) {
        store.get(chatId)?.persistenceActorRef.send({
          type: 'setPersistedError',
          error: refusalOfGesture(
            { category: 'generic', title: 'Error', message: stampsRefusal },
            {
              kind: gesture.kind === 'send' ? 'send' : gesture.kind,
              projection: store.getProjection(chatId),
              createId: () => `stamped_${String(commandSequence)}`,
            },
          ),
        });
        throw new Error(stampsRefusal);
      }
      if (refuses !== undefined) {
        throw refuses;
      }
      commandSequence += 1;
      if (gesture.kind === 'continue' && resumes !== undefined) {
        const command: HostCommand = {
          type: 'resume',
          commandId: testCommandId(`req_resume_${String(commandSequence)}`),
          payload: { chatId, runId: resumes },
        };
        return { runId: resumes, attempt: 1, leaseTurnId: testTurnId(resumes), request: { kind: 'continue', command } };
      }
      const runId =
        (gesture.kind === 'send' || gesture.kind === 'regenerate') && gesture.requestId !== undefined
          ? gesture.requestId
          : testRunId(`req_${String(commandSequence)}`);
      if (gesture.kind === 'send') {
        const command = gesture.command ?? {
          type: 'start',
          commandId: startCommandIdOf(runId),
          payload: {
            chatId,
            runId,
            trigger: 'submit',
            message: { id: testMessageId(gesture.message.id), role: 'user', content: gesture.message.id },
          },
        };
        return {
          runId,
          attempt: 0,
          leaseTurnId: testTurnId(gesture.message.id),
          request: { kind: 'send', message: gesture.message, command, queueId: gesture.queueId },
        };
      }
      const command = regenerateCommand(chatId, runId);
      return { runId, attempt: 0, leaseTurnId: testTurnId(runId), request: { kind: 'regenerate', command } };
    });
  /* An observed chat is a page that already holds the project's host and the chat's admission when the chat opens. */
  let unpublish = observes ? connect() : () => undefined;
  let unadmit = observes && admits ? admit() : () => undefined;
  const stopObserving = observes ? store.observe(chatId, projectId) : () => undefined;
  const session = store.acquire(chatId, projectId);
  await whileLoading?.(store);
  await vi.waitFor(() => {
    expect(session.persistenceActorRef.getSnapshot().context.isLoadingChat).toBe(false);
  });
  if (!observes) {
    unpublish = connect();
    unadmit = admits ? admit() : () => undefined;
  }
  return {
    store,
    hostCommand,
    readmit: () => {
      unadmit = admit();
    },
    unadmit: () => {
      unadmit();
      unadmit = () => undefined;
    },
    disconnect: () => {
      unpublish();
    },
    reconnect: () => {
      unpublish = connect();
    },
    close: () => {
      unadmit();
      unpublish();
      store.release(chatId);
      stopObserving();
    },
  };
};

const send = (id: string): Extract<ChatTurnGesture, { kind: 'send' }> => ({
  kind: 'send',
  requestId: testRunId(id),
  message: { id, role: 'user', parts: [{ type: 'text', text: id }] },
});

const regenerate: ChatTurnGesture = { kind: 'regenerate' };

const edit: ChatTurnGesture = { kind: 'edit', messageId: testMessageId('msg_edited'), text: 'Edited.' };

/** The log, read in pages, each one read answer from where the last ended. Every tab reads the same log. */
const createLog = (chatId: ChatId, ...stores: Store[]) => {
  const rows: Array<Record<string, unknown>> = [];
  const readers = [...stores];
  return {
    rows,
    read: (page: ReadonlyArray<Record<string, unknown>>) => {
      act(() => {
        for (const store of readers) {
          publishLogRows(store, chatId, page, rows.length);
        }
      });
      rows.push(...page);
    },
    /** A tab that joins later (a reload) reads the whole log so far. */
    join: (store: Store) => {
      readers.push(store);
      act(() => {
        publishLogRows(store, chatId, rows, 0);
      });
    },
    get next(): number {
      return rows.length;
    },
  };
};

/** A run's admission row, with the turn it admits. */
const admitted = (sequence: number, runId: string, turnId = runId) =>
  logRow(sequence, { ...lifecycleRow(sequence, 'admitted', runId), admission: { kind: 'tau', turnId } });

/** A failed run's end, with a code the row words by its own headline ("This model is paused"). */
const failedRow = (sequence: number, runId: string) =>
  logRow(sequence, {
    runId,
    type: 'run.lifecycle',
    state: 'failed',
    attempt: 1,
    detail: { code: 'MODEL_ROUTE_PAUSED', message: "This model route is paused by Tau's operators." },
  });

const approvalRequested = (sequence: number, runId: string) =>
  logRow(sequence, {
    runId,
    type: 'interrupt.recorded',
    interruptId: `interrupt_${runId}`,
    phase: 'requested',
    reason: 'approval',
    payload: {
      kind: 'approval',
      prompt: 'Write main.geospec.ts?',
      agentId: 'claude',
      context: {
        toolCall: { toolCallId: testToolCallId(`toolu_${runId}`), title: 'Write main.geospec.ts' },
        options: [
          { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
          { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
        ],
      },
    },
  });

/** The ids of the commands a tab sent, in order. */
const sent = (tab: Tab): CommandId[] => tab.hostCommand.mock.calls.map(([command]) => command.commandId);

/** The runs a tab's starts named, in order. */
const startedRuns = (tab: Tab): RunId[] =>
  tab.hostCommand.mock.calls.flatMap(([command]) => (command.type === 'start' ? [command.payload.runId] : []));

/** What a row says: its words (`chatStatusLabel`) and the mark it draws. */
const said = (status: ChatSidebarStatus | undefined): string =>
  status === undefined ? 'gone' : `${chatStatusLabel(status) ?? 'plain'} [${selectChatFacts(status).mark}]`;

function Row({
  chatId,
  listedError,
  history,
}: {
  readonly chatId: ChatId;
  readonly listedError?: ChatError;
  readonly history: string[];
}): React.JSX.Element {
  const status = useChatSidebarStatus(projectId, chatId, listedError);
  const { closeChat } = useSidebarCommands();
  history.push(said(status));
  return (
    <button
      type='button'
      data-testid={chatId}
      onClick={() => {
        closeChat(projectId, chatId);
      }}
    >
      {said(status)}
    </button>
  );
}

/** Render a chat's row in one tab, and count its paints. */
const renderRow = (tab: Tab, chatId: ChatId, listedError?: ChatError) => {
  const paints: string[] = [];
  /* Every value the row drew, in order, so a row can say what it never read. */
  const history: string[] = [];
  function Counted(): React.JSX.Element {
    const element = <Row chatId={chatId} listedError={listedError} history={history} />;
    paints.push(chatId);
    return element;
  }
  const view = render(
    <tabs.context.Provider value={tab.store}>
      <Counted />
    </tabs.context.Provider>,
  );
  const button = (): HTMLElement => within(view.container).getByTestId(chatId);
  return {
    text: (): string => button().textContent,
    pressStop: () => {
      act(() => {
        button().click();
      });
    },
    paints,
    history,
    /** What the row drew from the given point on. */
    since: (mark: number): string[] => history.slice(mark),
    unmount: view.unmount,
  };
};

/** The row's status, read the way the rendered row reads it. */
const readSessionRow = (tab: Tab, chatId: ChatId): ChatSidebarStatus => {
  let status: ChatSidebarStatus | undefined;
  function Probe(): undefined {
    status = useChatSidebarStatus(projectId, chatId);
    return undefined;
  }
  const probe = render(
    <tabs.context.Provider value={tab.store}>
      <Probe />
    </tabs.context.Provider>,
  );
  probe.unmount();
  return status!;
};

/** The row as the project row reads it: no saved error (P57). */
const projectRowState = (tab: Tab, chatId: ChatId): string | undefined =>
  readProjectStatus(registry.actor, tab.store, projectId).chats.get(chatId)?.state;

/** What the chat's card shows on this tab. */
const cardError = (tab: Tab, chatId: ChatId): ChatError | undefined => {
  const session = tab.store.get(chatId)!;
  return selectVisibleChatError({
    projection: tab.store.getProjection(chatId),
    attachmentStatus: tab.store.getAttachmentStatus(chatId),
    persistedError: session.persistenceActorRef.getSnapshot().context.persistedError,
  });
};

/** The chat's outbox store on this tab, to hold its next exclusive section. */
const queueStoreOf = (store: Store, chatId: ChatId): ChatMessageQueueStore => {
  const session = store.get(chatId);
  if (session === undefined || !('messageQueueStore' in session)) {
    throw new Error('The session keeps no outbox store.');
  }
  return session.messageQueueStore as ChatMessageQueueStore;
};

/** How long a row waits for what its target promises; a red row fails by this bound. */
const bound = { timeout: 1500 };

const settle = async (): Promise<void> => {
  await act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  });
};

// ===========================================================================
// Run R1 (the red-first row) and difference 5
// ===========================================================================

describe('run R1: one read folds the turn’s run ended and another run admitted (difference 5)', () => {
  it('the open chat’s row reads the log: Done once the other run ends, not the turn’s run working', async () => {
    const chatId = testChatId('chat_r1');
    const tab = await openTab(createDevice(), chatId);
    const row = renderRow(tab, chatId);
    try {
      const log = createLog(chatId, tab.store);
      log.read([]);
      await act(async () => {
        await tab.store.requestTurn(chatId, send('x'));
      });
      await vi.waitFor(() => {
        expect(sent(tab)).toEqual([startCommandIdOf(testRunId('x'))]);
      });
      log.read([admitted(0, testRunId('x'), 'x'), lifecycleRow(1, 'running', testRunId('x'))]);
      await waitFor(() => {
        expect(row.text()).toBe('Working… [running]');
      });
      log.read([lifecycleRow(2, 'completed', testRunId('x')), admitted(3, testRunId('run_z'))]);
      await waitFor(() => {
        expect(row.text()).toBe('Queued [running]');
      }, bound);
      log.read([lifecycleRow(4, 'running', testRunId('run_z')), lifecycleRow(5, 'completed', testRunId('run_z'))]);
      await waitFor(() => {
        expect(row.text()).toBe('Done [none]');
      }, bound);
    } finally {
      tab.close();
    }
  });
});

// ===========================================================================
// Differences 1 and 4, and TQ1 (option A): after a reload the row says what the log and the record say
// ===========================================================================

/** The first tab's turn, ended in the log as `rows` say; then a reload: a new store over the same device and log. */
const reloadAfter = async (
  chatId: ChatId,
  rows: ReadonlyArray<Record<string, unknown>>,
): Promise<{ device: Device; tab: Tab; log: ReturnType<typeof createLog> }> => {
  const device = createDevice();
  const first = await openTab(device, chatId);
  const log = createLog(chatId, first.store);
  log.read(rows);
  first.close();
  const tab = await openTab(device, chatId);
  log.join(tab.store);
  return { device, tab, log };
};

describe('TQ1 option A: after a reload an open chat’s row reads its log (difference 1)', () => {
  it('(a) a failed last run keeps its red mark and reason until the next turn is requested', async () => {
    const chatId = testChatId('chat_tq1_failed');
    const { tab } = await reloadAfter(chatId, [
      admitted(0, testRunId('run_a')),
      lifecycleRow(1, 'running', testRunId('run_a')),
      failedRow(2, testRunId('run_a')),
    ]);
    const row = renderRow(tab, chatId);
    try {
      await waitFor(() => {
        expect(row.text()).toBe('Failed · This model is paused [failed]');
      }, bound);
      await act(async () => {
        await tab.store.requestTurn(chatId, regenerate);
      });
      await waitFor(() => {
        expect(row.text()).toBe('Queued [running]');
      }, bound);
    } finally {
      tab.close();
    }
  });

  it('(b) a cancelled last run says Stopped until the next turn', async () => {
    const chatId = testChatId('chat_tq1_cancelled');
    const { tab } = await reloadAfter(chatId, [
      admitted(0, testRunId('run_a')),
      lifecycleRow(1, 'running', testRunId('run_a')),
      lifecycleRow(2, 'cancelled', testRunId('run_a')),
    ]);
    const row = renderRow(tab, chatId);
    try {
      await waitFor(() => {
        expect(row.text()).toBe('Stopped [none]');
      }, bound);
    } finally {
      tab.close();
    }
  });

  it('(d) a finished turn draws what it drew before: no mark once seen', async () => {
    const chatId = testChatId('chat_tq1_done');
    const { tab } = await reloadAfter(chatId, [
      admitted(0, testRunId('run_a')),
      lifecycleRow(1, 'running', testRunId('run_a')),
      lifecycleRow(2, 'completed', testRunId('run_a')),
    ]);
    const row = renderRow(tab, chatId);
    try {
      await settle();
      expect(selectChatFacts(readSessionRow(tab, chatId))).toEqual(
        tab.store.isUnread(chatId)
          ? { mark: 'unread', sentence: 'Finished while you were away' }
          : { mark: 'none', sentence: undefined },
      );
      expect(row.text()).not.toContain('[failed]');
    } finally {
      tab.close();
    }
  });

  it('(e) a project’s row is red for a failed run in a chat nobody opened, after a reload too, as built', async () => {
    const chatId = testChatId('chat_tq1_unopened');
    const device = createDevice();
    const rows = [
      admitted(0, testRunId('run_a')),
      lifecycleRow(1, 'running', testRunId('run_a')),
      failedRow(2, testRunId('run_a')),
    ];
    for (const _page of ['first', 'reloaded']) {
      const store = createStore(device);
      const stopObserving = store.observe(chatId, projectId);
      createLog(chatId, store).read(rows);
      try {
        expect(projectRowState({ store } as Tab, chatId)).toBe('failed');
      } finally {
        stopObserving();
      }
    }
  });
});

describe('a refusal with no run (difference 4, TQ1 c): the row says it while the card shows it', () => {
  it('an unpublished admission reads Failed before and after a reload, until a later run retires it', async () => {
    const chatId = testChatId('chat_unpublished');
    const device = createDevice();
    const first = await openTab(device, chatId, { admits: false });
    const log = createLog(chatId, first.store);
    log.read([]);
    const row = renderRow(first, chatId);
    await act(async () => {
      await first.store.requestTurn(chatId, regenerate);
    });
    await waitFor(() => {
      expect(row.text()).toBe('Failed · This chat is not ready to run a turn yet. [failed]');
    }, bound);
    expect(cardError(first, chatId)?.message).toBe('This chat is not ready to run a turn yet.');
    row.unmount();
    first.close();

    const tab = await openTab(device, chatId);
    log.join(tab.store);
    const reloaded = renderRow(tab, chatId);
    try {
      await waitFor(() => {
        expect(reloaded.text()).toBe('Failed · This chat is not ready to run a turn yet. [failed]');
      }, bound);
      /* Difference 10: the project row's red mark counts failed runs nobody saw; a refusal marks its chat's row only. */
      expect(projectRowState(tab, chatId)).toBe('idle');
      log.read([
        admitted(0, testRunId('run_b')),
        lifecycleRow(1, 'running', testRunId('run_b')),
        lifecycleRow(2, 'completed', testRunId('run_b')),
      ]);
      await waitFor(() => {
        expect(reloaded.text()).toBe('Done [none]');
      }, bound);
      expect(cardError(tab, chatId)).toBeUndefined();
    } finally {
      tab.close();
    }
  });

  it('a turn with no connector is stamped, and reads Failed after a reload', async () => {
    const chatId = testChatId('chat_no_connector');
    const device = createDevice();
    const first = await openTab(device, chatId);
    const log = createLog(chatId, first.store);
    log.read([]);
    /* The project's connector goes away after the admission: the dispatch has no host to send to. */
    first.disconnect();
    await act(async () => {
      await first.store.requestTurn(chatId, regenerate);
    });
    await vi.waitFor(() => {
      expect(device.record(chatId).error?.message).toBe('This chat has no admitted host command or live connector.');
    }, bound);
    first.close();

    const tab = await openTab(device, chatId);
    log.join(tab.store);
    const row = renderRow(tab, chatId);
    try {
      await waitFor(() => {
        expect(row.text()).toBe('Failed · This chat has no admitted host command or live connector. [failed]');
      }, bound);
    } finally {
      tab.close();
    }
  });

  it('a turn with no connector leaves the cached status ready, as its listeners last read it', async () => {
    const chatId = testChatId('chat_no_connector_status');
    const device = createDevice();
    const tab = await openTab(device, chatId);
    const log = createLog(chatId, tab.store);
    log.read([]);
    /* What a `subscribeChat` reader last read: the status when it subscribed, then the one at each emit. */
    let heard = tab.store.getChatStatus(chatId);
    const unsubscribe = tab.store.subscribeChat(chatId, () => {
      heard = tab.store.getChatStatus(chatId);
    });
    try {
      tab.disconnect();
      await act(async () => {
        await tab.store.requestTurn(chatId, regenerate);
      });
      await vi.waitFor(() => {
        expect(device.record(chatId).error?.message).toBe('This chat has no admitted host command or live connector.');
      }, bound);
      await settle();
      expect(tab.store.getChatStatus(chatId)).toBe('ready');
      /* The dispatch's release is sent while the machine is still taking the turn: the status is read once it lands. */
      expect(heard).toBe('ready');
      expect(tab.store.getLivenessSnapshot().chats[chatId]?.status).toBe('ready');
    } finally {
      unsubscribe();
      tab.close();
    }
  });

  it('a refused Stop does not make the row say Failed', async () => {
    const chatId = testChatId('chat_refused_stop');
    const tab = await openTab(createDevice(), chatId, {
      answer: (command) =>
        command.type === 'cancel'
          ? {
              commandId: command.commandId,
              generation: 1,
              status: 'refused',
              effect: 'not-applied',
              code: 'RUN_ID_TAKEN',
              message: 'The host could not stop it.',
            }
          : applied(command),
    });
    const log = createLog(chatId, tab.store);
    log.read([admitted(0, testRunId('run_a')), lifecycleRow(1, 'running', testRunId('run_a'))]);
    const row = renderRow(tab, chatId);
    try {
      act(() => {
        tab.store.stopRun(chatId, 'stop-button');
      });
      await vi.waitFor(() => {
        expect(tab.store.get(chatId)?.persistenceActorRef.getSnapshot().context.persistedError?.code).toBe(
          'RUN_ID_TAKEN',
        );
      }, bound);
      await waitFor(() => {
        expect(row.text()).toBe('Working… [running]');
      }, bound);
      log.read([lifecycleRow(2, 'completed', testRunId('run_a'))]);
      await waitFor(() => {
        expect(row.text()).toBe('Done [none]');
      }, bound);
    } finally {
      tab.close();
    }
  });

  it('a refusal the turn host saved is written once', async () => {
    const chatId = testChatId('chat_host_refusal');
    const device = createDevice();
    const writes: unknown[] = [];
    const { patch } = device;
    device.patch = (id, key, value) => {
      if (key === 'error' && value !== undefined) {
        writes.push(value);
      }
      patch(id, key, value);
    };
    const tab = await openTab(device, chatId, { refuses: new Error('The model is not available.') });
    /* The turn host saves its own refusal, as `surfaceDispatchFailure` does, before it throws. */
    tab.unadmit();
    publishChatTurnAdmission({ routeKey: projectId, chatId }, async () => {
      tab.store.get(chatId)?.persistenceActorRef.send({
        type: 'setPersistedError',
        error: { category: 'generic', title: 'Error', message: 'The model is not available.', requestId: 'gesture:1' },
      });
      throw new Error('The model is not available.');
    });
    createLog(chatId, tab.store).read([]);
    try {
      await act(async () => {
        await tab.store.requestTurn(chatId, regenerate);
      });
      await vi.waitFor(() => {
        expect(device.record(chatId).error?.message).toBe('The model is not available.');
      }, bound);
      await settle();
      expect(writes).toHaveLength(1);
    } finally {
      tab.close();
    }
  });

  it.each([
    ['a failed run: the run’s own failure', 'failed'],
    ['a finished run: nothing', 'completed'],
  ] as const)('a quiet refusal shows what the card shows beneath it, over %s', async (_case, ended) => {
    const chatId = testChatId(`chat_quiet_${ended}`);
    const device = createDevice();
    const first = await openTab(device, chatId);
    const log = createLog(chatId, first.store);
    log.read([
      admitted(0, testRunId('run_a')),
      lifecycleRow(1, 'running', testRunId('run_a')),
      ended === 'failed' ? failedRow(2, testRunId('run_a')) : lifecycleRow(2, 'completed', testRunId('run_a')),
    ]);
    first.close();
    /* A Resume of run A answered `HOST_CLOSED`, a quiet code, saved as a refusal over A. */
    device.records.set(chatId, {
      ...device.record(chatId),
      error: {
        category: 'generic',
        title: 'Error',
        message: 'The host closed.',
        code: 'HOST_CLOSED',
        requestId: 'req_resume_quiet',
        details: {
          runId: testRunId('run_a'),
          commandType: 'resume',
          refusedAt: `${testRunId('run_a')}:1`,
          refusedGesture: 'continue',
        },
      },
    } as ChatEntity);
    const tab = await openTab(device, chatId);
    log.join(tab.store);
    const row = renderRow(tab, chatId);
    try {
      await vi.waitFor(() => {
        expect(tab.store.get(chatId)?.persistenceActorRef.getSnapshot().context.persistedError?.code).toBe(
          'HOST_CLOSED',
        );
      }, bound);
      await settle();
      if (ended === 'failed') {
        expect(cardError(tab, chatId)?.message).toContain('paused');
        expect(row.text()).toBe('Failed · This model is paused [failed]');
        return;
      }
      expect(cardError(tab, chatId)).toBeUndefined();
      expect(row.text()).not.toContain('Failed');
    } finally {
      tab.close();
    }
  });
});

// ===========================================================================
// Rule 2: the page's own turn
// ===========================================================================

/** A send waiting for its host, then a reload: the new page's replay sets a host wait, with no command held. */
const reloadOverWaitingSend = async (chatId: ChatId, answer: TabOptions['answer']) => {
  const device = createDevice();
  const first = await openTab(device, chatId, { answer: writerLocked });
  const log = createLog(chatId, first.store);
  log.read([
    admitted(0, testRunId('run_z')),
    lifecycleRow(1, 'running', testRunId('run_z')),
    lifecycleRow(2, 'completed', testRunId('run_z')),
  ]);
  await act(async () => {
    await first.store.requestTurn(chatId, send('s'));
  });
  await vi.waitFor(() => {
    expect(sent(first)).toEqual([startCommandIdOf(testRunId('s'))]);
  }, bound);
  first.close();
  const tab = await openTab(device, chatId, { answer });
  log.join(tab.store);
  /* The new page replays the prepared send by its key, and its host answers with a wait. */
  await vi.waitFor(
    () => {
      expect(sent(tab)).toContain(startCommandIdOf(testRunId('s')));
      expect(tab.store.getChatStatus(chatId)).toBe('submitted');
    },
    { timeout: 5000 },
  );
  return { device, tab, log };
};

describe('rule 2: the page’s turn awaits its run (difference 2)', () => {
  it('a turn this page dispatched reads Queued until its log holds the run', async () => {
    const chatId = testChatId('chat_queued');
    const answer = Promise.withResolvers<Answer>();
    const tab = await openTab(createDevice(), chatId, { answer: async () => answer.promise });
    const log = createLog(chatId, tab.store);
    log.read([]);
    const row = renderRow(tab, chatId);
    try {
      await act(async () => {
        await tab.store.requestTurn(chatId, send('x'));
      });
      await waitFor(() => {
        expect(row.text()).toBe('Queued [running]');
      }, bound);
      answer.resolve({
        commandId: startCommandIdOf(testRunId('x')),
        generation: 1,
        status: 'applied',
        effect: 'durable',
        cursor: 0,
      });
      await settle();
      expect(row.text()).toBe('Queued [running]');
      log.read([admitted(0, testRunId('x'), 'x'), lifecycleRow(1, 'running', testRunId('x'))]);
      await waitFor(() => {
        expect(row.text()).toBe('Working… [running]');
      }, bound);
    } finally {
      tab.close();
    }
  });

  it('the run’s rows before its command’s answer: Queued, then the answer alone repaints the row', async () => {
    const chatId = testChatId('chat_answer_wake');
    const answer = Promise.withResolvers<Answer>();
    const tab = await openTab(createDevice(), chatId, { answer: async () => answer.promise });
    const log = createLog(chatId, tab.store);
    log.read([]);
    const row = renderRow(tab, chatId);
    try {
      await act(async () => {
        await tab.store.requestTurn(chatId, send('x'));
      });
      await vi.waitFor(() => {
        expect(sent(tab)).toEqual([startCommandIdOf(testRunId('x'))]);
      });
      log.read([admitted(0, testRunId('x'), 'x'), lifecycleRow(1, 'running', testRunId('x'))]);
      await waitFor(() => {
        expect(row.text()).toBe('Queued [running]');
      }, bound);
      await act(async () => {
        answer.resolve({
          commandId: startCommandIdOf(testRunId('x')),
          generation: 1,
          status: 'applied',
          effect: 'durable',
          cursor: 2,
        });
        await answer.promise;
      });
      await waitFor(() => {
        expect(row.text()).toBe('Working… [running]');
      }, bound);
    } finally {
      tab.close();
    }
  });

  it('on the page that holds a send answered with a wait: Queued while the ledger lacks its run, then the log', async () => {
    const chatId = testChatId('chat_wait_held');
    const tab = await openTab(createDevice(), chatId, { answer: writerLocked });
    const log = createLog(chatId, tab.store);
    log.read([]);
    const row = renderRow(tab, chatId);
    try {
      await act(async () => {
        await tab.store.requestTurn(chatId, send('x'));
      });
      await vi.waitFor(() => {
        expect(sent(tab)).toEqual([startCommandIdOf(testRunId('x'))]);
        expect(tab.store.get(chatId)?.messageQueueRef.getSnapshot().context.items).toHaveLength(1);
      }, bound);
      await waitFor(() => {
        expect(row.text()).toBe('Queued [running]');
      }, bound);
      /* The command was applied after all (its answer lost past its bound): the ledger holds its run. */
      log.read([admitted(0, testRunId('x'), 'x'), lifecycleRow(1, 'running', testRunId('x'))]);
      await waitFor(() => {
        expect(row.text()).toBe('Working… [running]');
      }, bound);
      log.read([lifecycleRow(2, 'completed', testRunId('x'))]);
      await waitFor(() => {
        expect(row.text()).toBe('Done [none]');
      }, bound);
    } finally {
      tab.close();
    }
  });

  it('after a reload a replay answered with a wait on a quiet log leaves the row plain, as built', async () => {
    const chatId = testChatId('chat_wait_reload_quiet');
    const { tab } = await reloadOverWaitingSend(chatId, writerLocked);
    const row = renderRow(tab, chatId);
    try {
      await settle();
      /* What the row draws: no mark and no words, as the build's idle machine drew. */
      expect(selectChatFacts(readSessionRow(tab, chatId))).toEqual({ mark: 'none', sentence: undefined });
      expect(row.text()).not.toContain('Queued');
      expect(tab.store.getChatStatus(chatId)).toBe('submitted');
    } finally {
      tab.close();
    }
  });

  it('after a reload a replay answered CHAT_RUN_LIVE reads another tab’s run, its approval and its end', async () => {
    const chatId = testChatId('chat_wait_reload_live');
    const { tab, log } = await reloadOverWaitingSend(chatId, chatRunLive);
    const row = renderRow(tab, chatId);
    try {
      log.read([admitted(3, testRunId('run_b'))]);
      await waitFor(() => {
        expect(row.text()).toBe('Queued [running]');
      }, bound);
      log.read([lifecycleRow(4, 'running', testRunId('run_b'))]);
      await waitFor(() => {
        expect(row.text()).toBe('Working… [running]');
      }, bound);
      log.read([approvalRequested(5, testRunId('run_b'))]);
      await waitFor(() => {
        expect(row.text()).toBe('Needs your approval · 1 [attention]');
      }, bound);
      log.read([lifecycleRow(6, 'completed', testRunId('run_b'))]);
      await waitFor(() => {
        expect(row.text()).toBe('Done [none]');
      }, bound);
      expect(tab.store.getChatStatus(chatId)).toBe('submitted');
    } finally {
      tab.close();
    }
  });

  it('after a reload a replay that throws PEER_UNRESPONSIVE over its own applied run reads that run, its approval and Done, never Queued', async () => {
    const chatId = testChatId('chat_wait_reload_own');
    /* Each try of the replay outlasts the command's bound, so the first throw is past it: the effect is unknown. */
    const real = performance.now.bind(performance);
    let skew = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => real() + skew);
    const unresponsive = (): never => {
      skew += 31_000;
      throw Object.assign(new Error('The host did not answer in time.'), { code: 'PEER_UNRESPONSIVE' });
    };
    const { tab, log } = await reloadOverWaitingSend(chatId, unresponsive);
    const row = renderRow(tab, chatId);
    try {
      const mark = row.history.length;
      /* The command was applied though its answer was lost: S's own run R is in the log, while re-sends keep failing. */
      log.read([admitted(3, testRunId('s'), 's'), lifecycleRow(4, 'running', testRunId('s'))]);
      await waitFor(() => {
        expect(row.text()).toBe('Working… [running]');
      }, bound);
      log.read([approvalRequested(5, testRunId('s'))]);
      await waitFor(() => {
        expect(row.text()).toBe('Needs your approval · 1 [attention]');
      }, bound);
      log.read([lifecycleRow(6, 'completed', testRunId('s'))]);
      await waitFor(() => {
        expect(row.text()).toBe('Done [none]');
      }, bound);
      expect(row.since(mark)).not.toContain('Queued [running]');
      expect(
        tab.hostCommand.mock.calls.filter(([command]) => command.commandId === startCommandIdOf(testRunId('s'))).length,
      ).toBeGreaterThan(0);
    } finally {
      tab.close();
    }
  }, 20_000);
});

describe('a parked queue: the selector has no rule for it, so the row reads the log', () => {
  it('after a take-back parks the queue on a quiet log, the row is plain', async () => {
    const chatId = testChatId('chat_parked');
    const tab = await openTab(createDevice(), chatId, { answer: writerLocked });
    const log = createLog(chatId, tab.store);
    log.read([]);
    const row = renderRow(tab, chatId);
    try {
      await act(async () => {
        await tab.store.requestTurn(chatId, send('s'));
      });
      await vi.waitFor(() => {
        expect(sent(tab)).toEqual([startCommandIdOf(testRunId('s'))]);
        expect(tab.store.getChatStatus(chatId)).toBe('submitted');
      }, bound);
      /* A second send queues behind the one that waits for its host. */
      await act(async () => {
        await tab.store.requestTurn(chatId, send('t'));
      });
      /* The composer's Stop takes the waiting send back: it and the send behind it are held until Send now. */
      act(() => {
        tab.store.stopRun(chatId, 'stop-button');
      });
      await vi.waitFor(() => {
        const items = tab.store.get(chatId)?.messageQueueRef.getSnapshot().context.items ?? [];
        expect(items.some((item) => item.held === true)).toBe(true);
        expect(tab.store.isStopping(chatId)).toBe(false);
      }, bound);
      await settle();
      expect(row.text()).toBe('plain [none]');
      expect(sent(tab)).toEqual([startCommandIdOf(testRunId('s'))]);
    } finally {
      tab.close();
    }
  });
});

// ===========================================================================
// Rule 1: the sidebar Stop (difference 6, the words)
// ===========================================================================

describe('rule 1: the row reads Stopped while the sidebar Stop has something to stop, then the log', () => {
  it('over an observed run: Stopped, then the run’s cancelled row', async () => {
    const chatId = testChatId('chat_stop_observed');
    const tab = await openTab(createDevice(), chatId);
    const log = createLog(chatId, tab.store);
    log.read([admitted(0, testRunId('run_b')), lifecycleRow(1, 'running', testRunId('run_b'))]);
    const row = renderRow(tab, chatId);
    try {
      await waitFor(() => {
        expect(row.text()).toBe('Working… [running]');
      });
      row.pressStop();
      await waitFor(() => {
        expect(row.text()).toBe('Stopped [none]');
      });
      await vi.waitFor(() => {
        expect(tab.hostCommand.mock.calls.some(([command]) => command.type === 'cancel')).toBe(true);
      });
      log.read([lifecycleRow(2, 'cancelled', testRunId('run_b'))]);
      await waitFor(() => {
        expect(tab.store.isStopping(chatId)).toBe(false);
      });
      expect(row.text()).toBe('Stopped [none]');
    } finally {
      tab.close();
    }
  });

  it('the composer’s Stop pressed over the pending sidebar Stop takes its origin: the row reads the run, then its cancelled row', async () => {
    const chatId = testChatId('chat_stop_composer_over_sidebar');
    const tab = await openTab(createDevice(), chatId, {
      answer: async (command) =>
        command.type === 'cancel' ? Promise.withResolvers<Answer>().promise : applied(command),
    });
    const log = createLog(chatId, tab.store);
    log.read([admitted(0, testRunId('run_b')), lifecycleRow(1, 'running', testRunId('run_b'))]);
    const row = renderRow(tab, chatId);
    try {
      await waitFor(() => {
        expect(row.text()).toBe('Working… [running]');
      });
      row.pressStop();
      await waitFor(() => {
        expect(row.text()).toBe('Stopped [none]');
      });
      expect(tab.store.isStopping(chatId)).toBe(true);
      const mark = row.history.length;
      act(() => {
        tab.store.stopRun(chatId, 'stop-button');
      });
      /* The Stop is now the composer's: the sidebar's words end (TD4 rule 1), and the row reads the log. */
      await waitFor(() => {
        expect(row.text()).toBe('Working… [running]');
      });
      log.read([lifecycleRow(2, 'cancelled', testRunId('run_b'))]);
      await waitFor(() => {
        expect(tab.store.isStopping(chatId)).toBe(false);
      }, bound);
      const drawn = row.since(mark).filter((value, index, all) => index === 0 || value !== all[index - 1]);
      expect(drawn).toEqual(['Working… [running]', 'Stopped [none]']);
    } finally {
      tab.close();
    }
  });

  it('a sidebar Stop that only inherits the pending target keeps the earlier stamp: through another tab’s run, its approval and its end the row never reads Stopped, then Stopped over the send’s own run', async () => {
    const chatId = testChatId('chat_stop_inherits');
    const device = createDevice();
    const tab = await openTab(device, chatId, {
      answer: async (command, call) =>
        command.commandId === startCommandIdOf(testRunId('s'))
          ? call === 1
            ? writerLocked(command)
            : Promise.withResolvers<Answer>().promise
          : applied(command),
    });
    const log = createLog(chatId, tab.store);
    log.read([]);
    await act(async () => {
      await tab.store.requestTurn(chatId, send('s'));
    });
    await vi.waitFor(() => {
      expect(sent(tab)).toEqual([startCommandIdOf(testRunId('s'))]);
      expect(tab.store.getChatStatus(chatId)).toBe('submitted');
    }, bound);
    const row = renderRow(tab, chatId);
    try {
      /* Another page replays S and its host accepts it while this page's take-back waits for the delivery lock. */
      const other = await openTab(device, chatId, { admits: false });
      log.join(other.store);
      const handedOver = vi.waitFor(
        () => {
          expect(sent(other)).toContain(startCommandIdOf(testRunId('s')));
          expect(other.store.get(chatId)?.messageQueueRef.getSnapshot().context.items).toEqual([]);
        },
        { timeout: 5000 },
      );
      const queue = queueStoreOf(tab.store, chatId);
      const exclusive = queue.exclusive.bind(queue);
      vi.spyOn(queue, 'exclusive').mockImplementationOnce(async (work) => {
        await handedOver;
        return exclusive(work);
      });
      row.pressStop();
      await handedOver;
      other.close();
      /* The other page's disposal cleared the chat's admission in this shared realm; this page's route publishes it. */
      tab.readmit();
      await settle();
      /* The Stop stays pending, aimed at S's run, which the log does not show yet; its take-back kept no stamp. */
      expect(tab.store.isStopping(chatId)).toBe(true);
      /* A second press on the quiet log stamps the run current then: none. */
      row.pressStop();
      await settle();
      expect(row.text()).toBe('Stopped [none]');
      log.read([admitted(log.next, testRunId('run_a')), lifecycleRow(log.next + 1, 'running', testRunId('run_a'))]);
      await settle();
      const mark = row.history.length;
      /* A third press computes no target of its own and only inherits S's: it keeps the second press's stamp. */
      row.pressStop();
      await settle();
      log.read([approvalRequested(log.next, testRunId('run_a'))]);
      await settle();
      log.read([lifecycleRow(log.next, 'completed', testRunId('run_a'))]);
      await settle();
      /* Through A the row says the page's own handed-over send awaits its run (rule 2), never Stopped. */
      const duringA = row.since(mark);
      expect(duringA.length).toBeGreaterThan(0);
      expect(duringA.every((value) => value === 'Queued [running]')).toBe(true);
      expect(row.text()).toBe('Queued [running]');
      log.read([admitted(log.next, testRunId('s'), 's'), lifecycleRow(log.next + 1, 'running', testRunId('s'))]);
      await vi.waitFor(() => {
        expect(tab.hostCommand.mock.calls.some(([command]) => command.type === 'cancel')).toBe(true);
      }, bound);
      log.read([lifecycleRow(log.next, 'cancelled', testRunId('s'))]);
      await waitFor(() => {
        expect(tab.store.isStopping(chatId)).toBe(false);
      }, bound);
      /* S's run is the Stop's target: Stopped while it is current, then its cancelled row. */
      expect(row.text()).toBe('Stopped [none]');
    } finally {
      tab.close();
    }
  });

  it.each([
    ['an observed run', 'observed'],
    ['this page’s own regenerate', 'own'],
  ] as const)(
    'over %s, one read that folds its end and another run’s admission: the row reads the new run, not Stopped',
    async (_case, whose) => {
      const chatId = testChatId(`chat_stop_limit_${whose}`);
      const tab = await openTab(createDevice(), chatId);
      const log = createLog(chatId, tab.store);
      log.read([]);
      let runId = testRunId('run_b');
      if (whose === 'own') {
        await act(async () => {
          await tab.store.requestTurn(chatId, regenerate);
        });
        await vi.waitFor(() => {
          expect(sent(tab)).toHaveLength(1);
        });
        runId = startedRuns(tab)[0]!;
      }
      log.read([admitted(0, runId), lifecycleRow(1, 'running', runId)]);
      const row = renderRow(tab, chatId);
      try {
        await waitFor(() => {
          expect(row.text()).toBe('Working… [running]');
        });
        row.pressStop();
        await vi.waitFor(() => {
          expect(tab.hostCommand.mock.calls.some(([command]) => command.type === 'cancel')).toBe(true);
        });
        await waitFor(() => {
          expect(row.text()).toBe('Stopped [none]');
        });
        const painted = row.history.length;
        log.read([lifecycleRow(2, 'cancelled', runId), admitted(3, testRunId('run_c'))]);
        /* The Stop is still pending (`#syncProjection` keeps an untargeted Stop while a run is live). */
        expect(tab.store.isStopping(chatId)).toBe(true);
        await waitFor(() => {
          expect(row.text()).toBe('Queued [running]');
        });
        /* That read alone repainted the row. */
        expect(row.history.length).toBeGreaterThan(painted);
        log.read([lifecycleRow(4, 'running', testRunId('run_c')), approvalRequested(5, testRunId('run_c'))]);
        await waitFor(() => {
          expect(row.text()).toBe('Needs your approval · 1 [attention]');
        });
      } finally {
        tab.close();
      }
    },
  );

  it.each([
    ['this page’s own regenerate', 'own'],
    ['another tab’s run', 'observed'],
  ] as const)(
    'a regenerate made after the sidebar Stop over %s asks that run to stop, and the row reads Stopped, then the run again, then Queued, then the new run',
    async (_case, whose) => {
      const chatId = testChatId(`chat_stop_then_gesture_${whose}`);
      const tab = await openTab(createDevice(), chatId);
      const log = createLog(chatId, tab.store);
      log.read([]);
      const turns = (): RunId[] =>
        tab.hostCommand.mock.calls.flatMap(([command]) => (command.type === 'start' ? [command.payload.runId] : []));
      let runId = testRunId('run_b');
      if (whose === 'own') {
        await act(async () => {
          await tab.store.requestTurn(chatId, regenerate);
        });
        await vi.waitFor(() => {
          expect(turns()).toHaveLength(1);
        });
        runId = turns()[0]!;
      }
      log.read([admitted(0, runId), lifecycleRow(1, 'running', runId)]);
      const row = renderRow(tab, chatId);
      try {
        await waitFor(() => {
          expect(row.text()).toBe('Working… [running]');
        });
        const mark = row.history.length;
        row.pressStop();
        await vi.waitFor(() => {
          expect(tab.hostCommand.mock.calls.some(([command]) => command.type === 'cancel')).toBe(true);
        });
        await waitFor(() => {
          expect(row.text()).toBe('Stopped [none]');
        });
        const stops = vi.fn();
        tab.store.get(chatId)!.stateActorRef.on('stopTurnRequest', stops);
        const before = turns().length;
        await act(async () => {
          await tab.store.requestTurn(chatId, regenerate);
        });
        expect(stops).toHaveBeenCalledTimes(1);
        log.read([lifecycleRow(2, 'cancelled', runId)]);
        await vi.waitFor(() => {
          expect(turns()).toHaveLength(before + 1);
        }, bound);
        const next = turns().at(-1)!;
        log.read([admitted(3, next), lifecycleRow(4, 'running', next)]);
        await waitFor(() => {
          expect(row.text()).toBe('Working… [running]');
        });
        const drawn = row.since(mark).filter((value, index, all) => index === 0 || value !== all[index - 1]);
        /* The request ends the Stop's words (TD4 rule 1): the row reads the run again until it ends. */
        expect(drawn).toEqual(['Stopped [none]', 'Working… [running]', 'Queued [running]', 'Working… [running]']);
      } finally {
        tab.close();
      }
    },
  );

  /**
   * After a reload whose last run Z completed, a send S waits for its host and the sidebar Stop is pressed. From W6b the
   * Stop takes S back to the composer, as the composer's Stop does, and is let go at the take-back's end, so no owed Stop
   * remains and the row reads the log (difference 6). W6a's owed-Stop rows over a waiting send are superseded by these.
   */
  const takenBack = async (
    chatId: ChatId,
    press: (row: ReturnType<typeof renderRow>, tab: Awaited<ReturnType<typeof openTab>>) => void,
  ) => {
    const { device, tab, log } = await reloadOverWaitingSend(chatId, async (command, call) =>
      call === 1 ? writerLocked(command) : Promise.withResolvers<Answer>().promise,
    );
    const row = renderRow(tab, chatId);
    const mark = row.history.length;
    press(row, tab);
    await vi.waitFor(() => {
      expect(tab.store.isStopping(chatId)).toBe(false);
      expect(tab.store.getChatStatus(chatId)).not.toBe('submitted');
      expect(tab.store.get(chatId)?.draftActorRef.getSnapshot().context.draftText).toBe('s');
    }, bound);
    await waitFor(() => {
      expect(row.text()).toBe('Done [none]');
    });
    return { device, tab, log, row, mark };
  };

  const pressSidebarStop = (row: ReturnType<typeof renderRow>): void => {
    row.pressStop();
  };

  it('the sidebar Stop takes a waiting send back after a reload and is let go: the row reads the log', async () => {
    const chatId = testChatId('chat_taken_back');
    const { tab, row, mark } = await takenBack(chatId, pressSidebarStop);
    try {
      expect(row.since(mark)).toContain('Stopped [none]');
      /* Nothing was sent again: the taken-back send never started a run. */
      expect(sent(tab).filter((id) => id === startCommandIdOf(testRunId('s')))).toHaveLength(1);
    } finally {
      tab.close();
    }
  });

  it('after the take-back the row follows another tab’s run, its approval and its end', async () => {
    const chatId = testChatId('chat_taken_back_follows');
    const { tab, log, row } = await takenBack(chatId, pressSidebarStop);
    try {
      log.read([admitted(3, testRunId('run_a'))]);
      await waitFor(() => {
        expect(row.text()).toBe('Queued [running]');
      });
      log.read([lifecycleRow(4, 'running', testRunId('run_a')), approvalRequested(5, testRunId('run_a'))]);
      await waitFor(() => {
        expect(row.text()).toBe('Needs your approval · 1 [attention]');
      });
      log.read([lifecycleRow(6, 'completed', testRunId('run_a'))]);
      await waitFor(() => {
        expect(row.text()).toBe('Done [none]');
      });
    } finally {
      tab.close();
    }
  });

  it('after the take-back a turn request refused at admission reads Queued, then Failed, never Stopped', async () => {
    const chatId = testChatId('chat_taken_back_amend');
    const { tab, row } = await takenBack(chatId, pressSidebarStop);
    try {
      tab.unadmit();
      const mark = row.history.length;
      await act(async () => {
        await tab.store.requestTurn(chatId, regenerate);
      });
      await waitFor(() => {
        expect(row.text()).toBe('Failed · This chat is not ready to run a turn yet. [failed]');
      }, bound);
      expect(row.since(mark)).not.toContain('Stopped [none]');
    } finally {
      tab.close();
    }
  });

  it('the composer’s Stop over the waiting send takes it back the same way: the row reads the log', async () => {
    const chatId = testChatId('chat_taken_back_composer');
    const { tab, row, mark } = await takenBack(chatId, (_row, opened) => {
      act(() => {
        opened.store.stopRun(chatId, 'stop-button');
      });
    });
    try {
      expect(row.since(mark)).not.toContain('Stopped [none]');
    } finally {
      tab.close();
    }
  });

  it.each([
    /* W6b (difference 6): the Stop takes the waiting send back and is let go, where W6a's row read Stopped on. */
    ['only an older ended run: the send is taken back, then the log', 'quiet'],
    ['another tab’s run A running: A’s words, its approval and its end, never Stopped', 'live'],
  ] as const)(
    'a sidebar Stop pressed before the first read, which then shows %s',
    async (_case, log) => {
      const chatId = testChatId(`chat_deferred_${log}`);
      const device = createDevice();
      const first = await openTab(device, chatId, { answer: writerLocked });
      const reads = createLog(chatId, first.store);
      reads.read([
        admitted(0, testRunId('run_z')),
        lifecycleRow(1, 'running', testRunId('run_z')),
        lifecycleRow(2, 'completed', testRunId('run_z')),
      ]);
      await act(async () => {
        await first.store.requestTurn(chatId, send('s'));
      });
      await vi.waitFor(() => {
        expect(sent(first)).toEqual([startCommandIdOf(testRunId('s'))]);
      }, bound);
      first.close();
      /* The reload: the listed row's projection reads as caught up before its first answer, so the replay of S goes out
       * and is answered with a wait before this page reads the log. */
      const tab = await openTab(device, chatId, { answer: writerLocked, observes: true });
      await vi.waitFor(
        () => {
          expect(sent(tab)).toContain(startCommandIdOf(testRunId('s')));
        },
        { timeout: 5000 },
      );
      const row = renderRow(tab, chatId);
      try {
        row.pressStop();
        await waitFor(() => {
          expect(row.text()).toBe('Stopped [none]');
        });
        if (log === 'quiet') {
          reads.join(tab.store);
          await vi.waitFor(() => {
            expect(tab.store.isStopping(chatId)).toBe(false);
            expect(tab.store.get(chatId)?.draftActorRef.getSnapshot().context.draftText).toBe('s');
          }, bound);
          await waitFor(() => {
            expect(row.text()).toBe('Done [unread]');
          });
          return;
        }
        reads.rows.push(admitted(3, testRunId('run_a')), lifecycleRow(4, 'running', testRunId('run_a')));
        const mark = row.history.length;
        reads.join(tab.store);
        await waitFor(() => {
          expect(row.text()).toBe('Working… [running]');
        });
        reads.read([approvalRequested(5, testRunId('run_a'))]);
        await waitFor(() => {
          expect(row.text()).toBe('Needs your approval · 1 [attention]');
        });
        reads.read([lifecycleRow(6, 'completed', testRunId('run_a'))]);
        await waitFor(() => {
          expect(row.text()).toBe('Done [none]');
        });
        expect(row.since(mark)).not.toContain('Stopped [none]');
      } finally {
        tab.close();
      }
    },
    20_000,
  );

  it('a turn request over a Stop aimed at a handed-over send, before the first read: Stopped, then Queued, then Failed, never Stopped after the request', async () => {
    const chatId = testChatId('chat_stop_handed_request');
    const device = createDevice();
    const first = await openTab(device, chatId, { answer: writerLocked });
    const reads = createLog(chatId, first.store);
    reads.read([
      admitted(0, testRunId('run_z')),
      lifecycleRow(1, 'running', testRunId('run_z')),
      lifecycleRow(2, 'completed', testRunId('run_z')),
    ]);
    await act(async () => {
      await first.store.requestTurn(chatId, send('s'));
    });
    await vi.waitFor(() => {
      expect(sent(first)).toEqual([startCommandIdOf(testRunId('s'))]);
    }, bound);
    first.close();
    /* The reload: the replay of S goes out before this page reads the log, and is applied, so S is handed over. */
    const tab = await openTab(device, chatId, { answer: applied, observes: true });
    await vi.waitFor(
      () => {
        expect(sent(tab)).toContain(startCommandIdOf(testRunId('s')));
      },
      { timeout: 5000 },
    );
    await settle();
    const row = renderRow(tab, chatId);
    try {
      /* The Stop is aimed at the handed-over send, whose run the log does not show: it stays pending. */
      row.pressStop();
      await waitFor(() => {
        expect(row.text()).toBe('Stopped [none]');
      });
      await settle();
      expect(tab.store.isStopping(chatId)).toBe(true);
      const mark = row.history.length;
      /* A turn request ends the Stop's words (TD4 rule 1); the edit is held until the first read. */
      await act(async () => {
        await tab.store.requestTurn(chatId, edit);
      });
      expect(tab.store.get(chatId)?.stateActorRef.getSnapshot().value).toMatchObject({
        run: { holding: { log: 'unread' } },
      });
      expect(tab.store.isStopping(chatId)).toBe(true);
      /* The first read is quiet, so L4 admits the edit, and with no admission published it is refused. */
      tab.unadmit();
      reads.join(tab.store);
      await waitFor(() => {
        expect(row.text()).toBe('Failed · This chat is not ready to run a turn yet. [failed]');
      }, bound);
      const drawn = row.since(mark);
      expect(drawn).not.toContain('Stopped [none]');
      expect(drawn).toContain('Queued [running]');
      expect(drawn.indexOf('Queued [running]')).toBeLessThan(
        drawn.indexOf('Failed · This chat is not ready to run a turn yet. [failed]'),
      );
      expect(sent(tab)).toEqual([startCommandIdOf(testRunId('s'))]);
    } finally {
      tab.close();
    }
  });

  it.each([
    ['live', 'live', [admitted(0, testRunId('run_b')), lifecycleRow(1, 'running', testRunId('run_b'))]],
    [
      'paused on an approval',
      'paused',
      [
        admitted(0, testRunId('run_b')),
        lifecycleRow(1, 'running', testRunId('run_b')),
        approvalRequested(2, testRunId('run_b')),
      ],
    ],
  ] as const)(
    'over a handed-over send the log does not show yet, another run %s: Stopped, still Stopped when one read folds that run’s end and the send’s admission, then the send’s cancelled run',
    async (_case, key, other) => {
      const chatId = testChatId(`chat_stop_handed_${key}`);
      const tab = await openTab(createDevice(), chatId);
      const log = createLog(chatId, tab.store);
      log.read([]);
      const row = renderRow(tab, chatId);
      try {
        /* S is sent on the quiet log and its command applied: it is handed over, and its run is not in the log yet. */
        await act(async () => {
          await tab.store.requestTurn(chatId, send('s'));
        });
        await vi.waitFor(() => {
          expect(sent(tab)).toEqual([startCommandIdOf(testRunId('s'))]);
        }, bound);
        await settle();
        await settle();
        log.read(other);
        /* Before the press the page's own send awaits its run over B (rule 2, `#awaitsRun`'s start leg). */
        await waitFor(() => {
          expect(row.text()).toBe('Queued [running]');
        }, bound);
        const mark = row.history.length;
        row.pressStop();
        await waitFor(() => {
          expect(row.text()).toBe('Stopped [none]');
        });
        /* Owed: the send's run is not in the log, so no cancel goes out yet. */
        expect(tab.hostCommand.mock.calls.some(([command]) => command.type === 'cancel')).toBe(false);
        const { next } = log;
        log.read([lifecycleRow(next, 'completed', testRunId('run_b')), admitted(next + 1, testRunId('s'), 's')]);
        await vi.waitFor(() => {
          expect(tab.hostCommand.mock.calls.some(([command]) => command.type === 'cancel')).toBe(true);
        }, bound);
        await settle();
        expect(row.text()).toBe('Stopped [none]');
        expect(tab.store.isStopping(chatId)).toBe(true);
        log.read([lifecycleRow(next + 2, 'cancelled', testRunId('s'))]);
        await waitFor(() => {
          expect(tab.store.isStopping(chatId)).toBe(false);
        }, bound);
        expect(row.text()).toBe('Stopped [none]');
        /* From the press on, the row said nothing but Stopped. */
        const drawn = row.since(mark);
        expect(drawn.slice(drawn.indexOf('Stopped [none]')).every((value) => value === 'Stopped [none]')).toBe(true);
      } finally {
        tab.close();
      }
    },
  );

  /** A run R whose first attempt failed resumably, and a `continue` of it admitted: its command is out until `answer`
   * settles. */
  const continueOut = async (chatId: ChatId, answer: TabOptions['answer']) => {
    const tab = await openTab(createDevice(), chatId, { resumes: testRunId('run_r'), answer });
    const log = createLog(chatId, tab.store);
    log.read([
      admitted(0, testRunId('run_r')),
      lifecycleRow(1, 'running', testRunId('run_r')),
      logRow(2, {
        runId: testRunId('run_r'),
        type: 'run.lifecycle',
        state: 'failed',
        attempt: 1,
        detail: { code: 'RUN_ABANDONED', message: 'The run’s driver is gone.' },
      }),
    ]);
    const row = renderRow(tab, chatId);
    await waitFor(() => {
      expect(row.text()).toContain('Failed');
    });
    await act(async () => {
      await tab.store.requestTurn(chatId, { kind: 'continue' });
    });
    await vi.waitFor(() => {
      expect(tab.hostCommand.mock.calls.some(([command]) => command.type === 'resume')).toBe(true);
    }, bound);
    return { tab, log, row };
  };

  /** The resumed attempt's rows: R running again on attempt 2, and that attempt cancelled. */
  const reopened = (sequence: number) =>
    logRow(sequence, { runId: testRunId('run_r'), type: 'run.lifecycle', state: 'running', attempt: 2 });
  const reopenedCancelled = (sequence: number) =>
    logRow(sequence, { runId: testRunId('run_r'), type: 'run.lifecycle', state: 'cancelled', attempt: 2 });

  it('pressed while a `continue`’s command is out, accepted before the reopening folds: Stopped throughout, never Queued', async () => {
    const chatId = testChatId('chat_stop_continue');
    const resumed = Promise.withResolvers<Answer>();
    const { tab, log, row } = await continueOut(chatId, async (command) =>
      command.type === 'resume' ? resumed.promise : applied(command),
    );
    try {
      const mark = row.history.length;
      row.pressStop();
      await waitFor(() => {
        expect(row.text()).toBe('Stopped [none]');
      });
      /* No cancel while the command is out: it is sent on the command's acceptance. */
      expect(tab.hostCommand.mock.calls.some(([command]) => command.type === 'cancel')).toBe(false);
      const command = tab.hostCommand.mock.calls.find(([call]) => call.type === 'resume')![0];
      await act(async () => {
        resumed.resolve(applied(command));
        await resumed.promise;
      });
      /* The cancel's `sent` write. */
      await vi.waitFor(() => {
        expect(tab.hostCommand.mock.calls.some(([call]) => call.type === 'cancel')).toBe(true);
      }, bound);
      await settle();
      expect(row.text()).toBe('Stopped [none]');
      log.read([reopened(3)]);
      await settle();
      expect(row.text()).toBe('Stopped [none]');
      log.read([reopenedCancelled(4)]);
      await waitFor(() => {
        expect(tab.store.isStopping(chatId)).toBe(false);
      }, bound);
      expect(row.text()).toBe('Stopped [none]');
      expect(row.since(mark)).not.toContain('Queued [running]');
    } finally {
      tab.close();
    }
  });

  it('limit: a snapshot between the `continue`’s answer and its reopening lets the Stop go: Queued, then the run, then its cancelled row', async () => {
    const chatId = testChatId('chat_stop_continue_limit');
    const resumed = Promise.withResolvers<Answer>();
    const { tab, log, row } = await continueOut(chatId, async (command) =>
      command.type === 'resume' ? resumed.promise : applied(command),
    );
    try {
      row.pressStop();
      await waitFor(() => {
        expect(row.text()).toBe('Stopped [none]');
      });
      const command = tab.hostCommand.mock.calls.find(([call]) => call.type === 'resume')![0];
      await act(async () => {
        resumed.resolve(applied(command));
        await resumed.promise;
      });
      await vi.waitFor(() => {
        expect(tab.hostCommand.mock.calls.some(([call]) => call.type === 'cancel')).toBe(true);
      }, bound);
      /* A snapshot in the window: the ledger still shows the earlier attempt ended, so the Stop is let go (as built). */
      log.read([]);
      await waitFor(() => {
        expect(tab.store.isStopping(chatId)).toBe(false);
      }, bound);
      await waitFor(() => {
        expect(row.text()).toBe('Queued [running]');
      }, bound);
      log.read([reopened(3)]);
      await waitFor(() => {
        expect(row.text()).toBe('Working… [running]');
      }, bound);
      log.read([reopenedCancelled(4)]);
      await waitFor(() => {
        expect(row.text()).toBe('Stopped [none]');
      }, bound);
    } finally {
      tab.close();
    }
  });

  it('pressed while a start’s command is out, its run folding and ending before the answer: Stopped until the host says the run is not live, then the log', async () => {
    const chatId = testChatId('chat_stop_start_ended');
    const started = Promise.withResolvers<Answer>();
    const cancelled = Promise.withResolvers<Answer>();
    const tab = await openTab(createDevice(), chatId, {
      answer: async (command) => (command.type === 'cancel' ? cancelled.promise : started.promise),
    });
    const log = createLog(chatId, tab.store);
    log.read([]);
    const row = renderRow(tab, chatId);
    try {
      await act(async () => {
        await tab.store.requestTurn(chatId, regenerate);
      });
      await vi.waitFor(() => {
        expect(sent(tab)).toHaveLength(1);
      }, bound);
      const runId = startedRuns(tab)[0]!;
      row.pressStop();
      await waitFor(() => {
        expect(row.text()).toBe('Stopped [none]');
      });
      log.read([admitted(0, runId), lifecycleRow(1, 'running', runId), lifecycleRow(2, 'completed', runId)]);
      await settle();
      expect(row.text()).toBe('Stopped [none]');
      await act(async () => {
        started.resolve({
          commandId: startCommandIdOf(runId),
          generation: 1,
          status: 'applied',
          effect: 'durable',
          cursor: 3,
        });
        await started.promise;
      });
      /* Accepted, so the cancel goes out though this log shows the run ended. */
      await vi.waitFor(() => {
        expect(tab.hostCommand.mock.calls.some(([command]) => command.type === 'cancel')).toBe(true);
      }, bound);
      await settle();
      expect(row.text()).toBe('Stopped [none]');
      const cancel = tab.hostCommand.mock.calls.find(([command]) => command.type === 'cancel')![0];
      await act(async () => {
        cancelled.resolve({
          commandId: cancel.commandId,
          generation: 1,
          status: 'refused',
          effect: 'not-applied',
          code: 'RUN_NOT_LIVE',
          message: 'The run is not live.',
        });
        await cancelled.promise;
      });
      await waitFor(() => {
        expect(row.text()).toBe('Done [none]');
      }, bound);
      expect(tab.store.isStopping(chatId)).toBe(false);
    } finally {
      tab.close();
    }
  });
});

// ===========================================================================
// TQ2 option C: the saved error is live in every tab
// ===========================================================================

describe('TQ2 option C: a refusal with no run shows live in every tab, open or not', () => {
  it('(g) made in one tab, it shows on the other tab’s row and card at once; the next turn clears both', async () => {
    const chatId = testChatId('chat_tq2_live');
    const device = createDevice();
    /* The admission is published per chat for the device, so neither tab publishes one until the next turn. */
    const one = await openTab(device, chatId, { admits: false });
    const two = await openTab(device, chatId, { admits: false });
    const log = createLog(chatId, one.store, two.store);
    log.read([]);
    const rowOne = renderRow(one, chatId);
    const rowTwo = renderRow(two, chatId);
    try {
      await act(async () => {
        await one.store.requestTurn(chatId, regenerate);
      });
      await waitFor(() => {
        expect(rowTwo.text()).toBe('Failed · This chat is not ready to run a turn yet. [failed]');
      }, bound);
      expect(cardError(two, chatId)?.message).toBe('This chat is not ready to run a turn yet.');
      expect(rowOne.text()).toBe('Failed · This chat is not ready to run a turn yet. [failed]');
      /* The next turn's request, in the other tab, clears it in both. */
      two.readmit();
      await act(async () => {
        await two.store.requestTurn(chatId, regenerate);
      });
      await waitFor(() => {
        expect(cardError(one, chatId)).toBeUndefined();
        expect(rowOne.text()).not.toContain('Failed');
      }, bound);
      expect(cardError(two, chatId)).toBeUndefined();
    } finally {
      one.close();
      two.close();
    }
  });

  it('(f) a tab where the chat is not open reads the refusal from the listed record', async () => {
    const chatId = testChatId('chat_tq2_listed');
    const device = createDevice();
    const one = await openTab(device, chatId, { admits: false });
    const log = createLog(chatId, one.store);
    log.read([]);
    await act(async () => {
      await one.store.requestTurn(chatId, regenerate);
    });
    await vi.waitFor(() => {
      expect(device.record(chatId).error).toBeDefined();
    }, bound);
    const other = createStore(device);
    const stopObserving = other.observe(chatId, projectId);
    log.join(other);
    const row = renderRow({ store: other } as Tab, chatId, device.record(chatId).error);
    try {
      await waitFor(() => {
        expect(row.text()).toBe('Failed · This chat is not ready to run a turn yet. [failed]');
      }, bound);
    } finally {
      stopObserving();
      one.close();
    }
  });

  it('(h) a watch reset re-reads; a closed watch is refreshed once, and not within a second of registering', async () => {
    const chatId = testChatId('chat_tq2_watch');
    const device = createDevice();
    const tab = await openTab(device, chatId);
    createLog(chatId, tab.store).read([]);
    const persisted = () => tab.store.get(chatId)?.persistenceActorRef.getSnapshot().context.persistedError;
    const refusal: ChatError = {
      category: 'generic',
      title: 'Error',
      message: 'Refused elsewhere.',
      requestId: 'gesture:elsewhere',
      details: { refusedAt: 'none', refusedGesture: 'send' },
    };
    try {
      /* Written while this tab's watch lost its events: only the reset tells it. */
      device.records.set(chatId, { ...device.record(chatId), error: refusal });
      device.emit(chatJsonPath(chatId), { type: 'reset' });
      await vi.waitFor(() => {
        expect(persisted()?.message).toBe('Refused elsewhere.');
      }, bound);

      const registrations = () => device.registrations.filter((path) => path === chatJsonPath(chatId)).length;
      const watchOf = () => [...device.watches].find((watch) => watch.path === chatJsonPath(chatId))!;
      /* Closed a second after registering: refreshed once, and the refresh reads again. */
      const real = performance.now();
      const clock = vi.spyOn(performance, 'now').mockReturnValue(real + 5000);
      device.records.set(chatId, { ...device.record(chatId), error: undefined });
      const before = registrations();
      watchOf().close();
      await vi.waitFor(() => {
        expect(registrations()).toBe(before + 1);
        expect(persisted()).toBeUndefined();
      }, bound);
      /* Closed again within a second of that registration: left closed; the tab keeps its last read. */
      device.records.set(chatId, { ...device.record(chatId), error: refusal });
      watchOf().close();
      await settle();
      await settle();
      expect(registrations()).toBe(before + 1);
      expect(persisted()).toBeUndefined();
      clock.mockRestore();
    } finally {
      tab.close();
    }
  });

  it('costs one watch per open session, released at disposal, and one re-read per write, load or own write’s end', async () => {
    const chatId = testChatId('chat_tq2_cost');
    const device = createDevice();
    const watched = () => [...device.watches].filter((watch) => watch.path === chatJsonPath(chatId)).length;
    const tab = await openTab(device, chatId, { admits: false });
    createLog(chatId, tab.store).read([]);
    expect(watched()).toBe(1);
    let writes = 0;
    let events = 0;
    const { patch } = device;
    device.patch = (id, key, value) => {
      writes += 1;
      patch(id, key, value);
    };
    /* The watch events this tab hears for the chat's `chat.json`: the count is per event, not per write. */
    const watch = [...device.watches].find((entry) => entry.path === chatJsonPath(chatId)) as
      | { listener: (event: WatchEvent) => void }
      | undefined;
    const heard = watch!.listener;
    watch!.listener = (event) => {
      events += 1;
      heard(event);
    };
    await settle();
    const readsBefore = device.reads.get(chatId) ?? 0;
    /* One turn: the refusal is written, and the next request clears it. */
    await act(async () => {
      await tab.store.requestTurn(chatId, regenerate);
    });
    await vi.waitFor(() => {
      expect(device.record(chatId).error).toBeDefined();
    }, bound);
    /* The next turn's request clears it; its admission is refused again, so no run holds the session. */
    await act(async () => {
      await tab.store.requestTurn(chatId, regenerate);
    });
    await vi.waitFor(() => {
      expect(writes).toBeGreaterThanOrEqual(3);
    }, bound);
    await settle();
    const reReads = (device.reads.get(chatId) ?? 0) - readsBefore;
    /* The report beside the count: this watcher hears one event per write, so the first term is not doubled. */
    expect(events / writes).toBe(1);
    /* No load in this turn; each of this tab's writes re-reads at its end. */
    const ownWriteEnds = writes;
    expect(reReads).toBeLessThanOrEqual(events + ownWriteEnds);
    tab.close();
    await settle();
    expect(watched()).toBe(0);
  });

  it('(i) a chat loaded with a pending seed clears the record’s older refusal, in every tab', async () => {
    const chatId = testChatId('chat_tq2_seed');
    const device = createDevice();
    const seed: MyUIMessage = {
      id: testMessageId('msg_seed'),
      role: 'user',
      parts: [{ type: 'text', text: 'Make a cube' }],
      metadata: { status: 'pending' },
    };
    device.records.set(chatId, {
      ...device.record(chatId),
      messages: [seed],
      startupRequest: {
        id: testStartupRequestId('seed'),
        kind: 'regenerate-tail',
        messageId: testMessageId(seed.id),
        message: seed,
        source: 'homepage-initial-message',
        createdAt: 1,
      },
      error: {
        category: 'generic',
        title: 'Error',
        message: 'An older refusal.',
        requestId: 'gesture:older',
        details: { refusedAt: 'unread', refusedGesture: 'send' },
      },
    } as ChatEntity);
    /* No turn host yet: the seed waits, and only the load's clear is under test. */
    const tab = await openTab(device, chatId, { admits: false });
    const row = renderRow(tab, chatId);
    try {
      await vi.waitFor(() => {
        expect(device.record(chatId).error).toBeUndefined();
      }, bound);
      expect(cardError(tab, chatId)).toBeUndefined();
      createLog(chatId, tab.store).read([]);
      await settle();
      expect(row.text()).not.toContain('Failed');
      const other = await openTab(device, chatId, { admits: false });
      try {
        expect(cardError(other, chatId)).toBeUndefined();
      } finally {
        other.close();
      }
    } finally {
      tab.close();
    }
  });
});

// ===========================================================================
// The log as last read
// ===========================================================================

describe('the log as last read (TD1): a catch-up in pages changes nothing on the row', () => {
  it('keeps its last caught-up answer while the log is read in pages', async () => {
    const chatId = testChatId('chat_pages');
    const tab = await openTab(createDevice(), chatId);
    const log = createLog(chatId, tab.store);
    log.read([admitted(0, testRunId('run_a')), lifecycleRow(1, 'running', testRunId('run_a'))]);
    const row = renderRow(tab, chatId);
    try {
      await waitFor(() => {
        expect(row.text()).toBe('Working… [running]');
      });
      /* One page of a longer answer: the log ends past it, so the projection is not caught up. */
      act(() => {
        tab.store.receiveHostReadAnswer(chatId, {
          status: 'batch',
          cursor: 2,
          nextCursor: 3,
          endCursor: 5,
          events: [lifecycleRow(2, 'completed', testRunId('run_a'))],
        });
      });
      await settle();
      expect(row.text()).toBe('Working… [running]');
    } finally {
      tab.close();
    }
  });
});

// ===========================================================================
// TD4's wake table: each reader repaints on its fact alone
// ===========================================================================

describe('TD4’s wake table: the row repaints on each fact alone', () => {
  it('rule 1, `#releaseStop` alone: a cancel answered RUN_NOT_LIVE lets the Stop go and the row reads the log', async () => {
    const chatId = testChatId('chat_wake_release');
    const cancelled = Promise.withResolvers<Answer>();
    const tab = await openTab(createDevice(), chatId, {
      answer: async (command) => (command.type === 'cancel' ? cancelled.promise : applied(command)),
    });
    const log = createLog(chatId, tab.store);
    log.read([admitted(0, testRunId('run_b')), lifecycleRow(1, 'running', testRunId('run_b'))]);
    const row = renderRow(tab, chatId);
    try {
      row.pressStop();
      await vi.waitFor(() => {
        expect(tab.hostCommand.mock.calls.some(([command]) => command.type === 'cancel')).toBe(true);
      }, bound);
      await waitFor(() => {
        expect(row.text()).toBe('Stopped [none]');
      });
      const cancel = tab.hostCommand.mock.calls.find(([command]) => command.type === 'cancel')![0];
      /* No read and no machine event: only the Stop's release. */
      await act(async () => {
        cancelled.resolve({
          commandId: cancel.commandId,
          generation: 1,
          status: 'refused',
          effect: 'not-applied',
          code: 'RUN_NOT_LIVE',
          message: 'The run is not live.',
        });
        await cancelled.promise;
      });
      await waitFor(() => {
        expect(row.text()).toBe('Working… [running]');
      }, bound);
      expect(tab.store.isStopping(chatId)).toBe(false);
    } finally {
      tab.close();
    }
  });

  it('rule 1, the cancel’s `sent` write: an owed cancel sent when the host comes back emits the chat topic', async () => {
    const chatId = testChatId('chat_wake_sent');
    const tab = await openTab(createDevice(), chatId);
    const log = createLog(chatId, tab.store);
    log.read([admitted(0, testRunId('run_b')), lifecycleRow(1, 'running', testRunId('run_b'))]);
    const row = renderRow(tab, chatId);
    let emits = 0;
    const unsubscribe = tab.store.subscribeChat(chatId, () => {
      emits += 1;
    });
    try {
      /* What a host's leaving and coming back emits by itself, with no Stop pending. */
      tab.disconnect();
      emits = 0;
      tab.reconnect();
      const alone = emits;
      tab.disconnect();
      row.pressStop();
      await waitFor(() => {
        expect(row.text()).toBe('Stopped [none]');
      });
      /* Owed: no host. */
      expect(tab.hostCommand.mock.calls.some(([command]) => command.type === 'cancel')).toBe(false);
      emits = 0;
      tab.reconnect();
      /* The one more is the `sent` write's, made before the cancel goes out. */
      expect(emits).toBe(alone + 1);
      await vi.waitFor(() => {
        expect(tab.hostCommand.mock.calls.some(([command]) => command.type === 'cancel')).toBe(true);
      }, bound);
      await settle();
      expect(row.text()).toBe('Stopped [none]');
    } finally {
      unsubscribe();
      tab.close();
    }
  });

  it('rule 3, the listed record prop alone: an unopened chat’s row says the refusal its listed record gains, and drops it', async () => {
    const chatId = testChatId('chat_wake_listed');
    const device = createDevice();
    const other = createStore(device);
    const stopObserving = other.observe(chatId, projectId);
    createLog(chatId, other).read([
      admitted(0, testRunId('run_a')),
      lifecycleRow(1, 'running', testRunId('run_a')),
      lifecycleRow(2, 'completed', testRunId('run_a')),
    ]);
    const refusal: ChatError = {
      category: 'generic',
      title: 'Error',
      message: 'This chat is not ready to run a turn yet.',
      requestId: 'gesture:listed',
      details: { refusedAt: `${testRunId('run_a')}:1`, refusedGesture: 'send' },
    };
    const history: string[] = [];
    const view = render(
      <tabs.context.Provider value={other}>
        <Row chatId={chatId} history={history} />
      </tabs.context.Provider>,
    );
    const text = (): string => within(view.container).getByTestId(chatId).textContent;
    try {
      await waitFor(() => {
        expect(text()).not.toContain('Failed');
      }, bound);
      view.rerender(
        <tabs.context.Provider value={other}>
          <Row chatId={chatId} listedError={refusal} history={history} />
        </tabs.context.Provider>,
      );
      expect(text()).toBe('Failed · This chat is not ready to run a turn yet. [failed]');
      view.rerender(
        <tabs.context.Provider value={other}>
          <Row chatId={chatId} history={history} />
        </tabs.context.Provider>,
      );
      expect(text()).not.toContain('Failed');
    } finally {
      stopObserving();
    }
  });
});

// ===========================================================================
// Review round 1: three edge cases
// ===========================================================================

describe('review round 1: the edge cases', () => {
  it('rule 2: this page’s accepted start still reads Queued while its gate replays another tab’s entry answered CHAT_RUN_LIVE', async () => {
    const chatId = testChatId('chat_review_own_start');
    const device = createDevice();
    const tab = await openTab(device, chatId, {
      answer: (command) =>
        command.commandId === startCommandIdOf(testRunId('s')) ? chatRunLive(command) : applied(command),
    });
    const log = createLog(chatId, tab.store);
    log.read([
      admitted(0, testRunId('run_z')),
      lifecycleRow(1, 'running', testRunId('run_z')),
      lifecycleRow(2, 'completed', testRunId('run_z')),
    ]);
    const row = renderRow(tab, chatId);
    try {
      /* This page's own turn: its start is accepted and its run is not folded yet. */
      await act(async () => {
        await tab.store.requestTurn(chatId, regenerate);
      });
      await vi.waitFor(() => {
        expect(sent(tab)).toHaveLength(1);
      }, bound);
      await settle();
      await waitFor(() => {
        expect(row.text()).toBe('Queued [running]');
      }, bound);
      /* Another tab prepares a send S, which its host makes wait, and goes. */
      const other = await openTab(device, chatId, { answer: writerLocked });
      log.join(other.store);
      await act(async () => {
        await other.store.requestTurn(chatId, send('s'));
      });
      await vi.waitFor(() => {
        expect(sent(other)).toEqual([startCommandIdOf(testRunId('s'))]);
      }, bound);
      other.close();
      tab.readmit();
      /* This page's queue advances: its gate replays S, answered CHAT_RUN_LIVE, a host wait on S's command. */
      act(() => {
        tab.store.get(chatId)?.messageQueueRef.send({ type: 'refresh' });
      });
      await vi.waitFor(
        () => {
          expect(sent(tab)).toContain(startCommandIdOf(testRunId('s')));
        },
        { timeout: 5000 },
      );
      await settle();
      expect(row.text()).toBe('Queued [running]');
    } finally {
      tab.close();
    }
  }, 20_000);

  it('rule 3: an unopened chat whose log is not caught up reads plain over a refusal that log would retire', async () => {
    const chatId = testChatId('chat_review_unopened_paged');
    const store = createStore(createDevice());
    const stopObserving = store.observe(chatId, projectId);
    /* The listed refusal was made over run A; the log runs on to a later run R, past this first page. */
    const refusal: ChatError = {
      category: 'generic',
      title: 'Error',
      message: 'This chat is not ready to run a turn yet.',
      requestId: 'gesture:paged',
      details: { refusedAt: `${testRunId('run_a')}:1`, refusedGesture: 'send' },
    };
    act(() => {
      publishLogPage(
        store,
        chatId,
        [
          admitted(0, testRunId('run_a')),
          lifecycleRow(1, 'running', testRunId('run_a')),
          lifecycleRow(2, 'completed', testRunId('run_a')),
        ],
        { cursor: 0, endCursor: 6 },
      );
    });
    const status = (() => {
      let read: ChatSidebarStatus | undefined;
      function Probe(): undefined {
        read = useChatSidebarStatus(projectId, chatId, refusal);
        return undefined;
      }
      const probe = render(
        <tabs.context.Provider value={store}>
          <Probe />
        </tabs.context.Provider>,
      );
      probe.unmount();
      return read;
    })();
    try {
      expect(status?.state).toBe('idle');
    } finally {
      stopObserving();
    }
  });

  it('the seed: a refusal of a pending seed that settles during the load’s clear of an older one still shows', async () => {
    const chatId = testChatId('chat_review_seed_refused');
    const device = createDevice();
    const seed: MyUIMessage = {
      id: testMessageId('msg_seed'),
      role: 'user',
      parts: [{ type: 'text', text: 'Make a cube' }],
      metadata: { status: 'pending' },
    };
    device.records.set(chatId, {
      ...device.record(chatId),
      messages: [seed],
      startupRequest: {
        id: testStartupRequestId('seed'),
        kind: 'regenerate-tail',
        messageId: testMessageId(seed.id),
        message: seed,
        source: 'homepage-initial-message',
        createdAt: 1,
      },
      error: {
        category: 'generic',
        title: 'Error',
        message: 'An older refusal.',
        requestId: 'gesture:older',
        details: { refusedAt: 'unread', refusedGesture: 'send' },
      },
    } as ChatEntity);
    /* A slow disk: the load's clear of the older refusal waits while the seed's admission is refused. */
    const disk = Promise.withResolvers<void>();
    device.writeGate = disk.promise;
    const asked = Promise.withResolvers<void>();
    const held = Promise.withResolvers<void>();
    device.onGated = () => {
      held.resolve();
    };
    const log = createLog(chatId);
    const tab = await openTab(device, chatId, {
      observes: true,
      stampsRefusal: 'This model is not available right now.',
      onGesture: () => {
        asked.resolve();
      },
      /* The log is read while the load's clear waits on the disk, so the seed is admitted, and refused, inside the
       * load. */
      whileLoading: async (store) => {
        /* A load that writes nothing (as `main` built it) holds nothing: the log is read once it ends. */
        await Promise.race([
          held.promise,
          vi.waitFor(
            () => {
              expect(store.get(chatId)?.persistenceActorRef.getSnapshot().context.isLoadingChat).toBe(false);
            },
            { timeout: 3000 },
          ),
        ]);
        /* The load's remote read finishes first; then the log's answer makes it read and the seed is admitted. */
        await settle();
        await settle();
        log.join(store);
        await asked.promise;
        await settle();
        device.writeGate = undefined;
        disk.resolve();
      },
    });
    const row = renderRow(tab, chatId);
    try {
      await waitFor(() => {
        expect(row.text()).toBe('Failed · This model is not available right now. [failed]');
      }, bound);
    } finally {
      tab.close();
    }
  });
});

// ===========================================================================
// Review round 2: one chat id in two working copies
// ===========================================================================

describe('review round 2: two working copies hold one chat id', () => {
  it('each copy’s row reads its own copy’s chat, not the copy opened last', async () => {
    const chatId = testChatId('chat_two_copies');
    const store = createStore(createDevice());
    const first = store.acquire(chatId, keyWcA);
    const second = store.acquire(chatId, keyWcB);
    await vi.waitFor(() => {
      expect(first.persistenceActorRef.getSnapshot().context.isLoadingChat).toBe(false);
      expect(second.persistenceActorRef.getSnapshot().context.isLoadingChat).toBe(false);
    });
    act(() => {
      publishLogRows(store, { routeKey: keyWcA, chatId }, [
        admitted(0, testRunId('run_a')),
        lifecycleRow(1, 'running', testRunId('run_a')),
      ]);
      publishLogRows(store, { routeKey: keyWcB, chatId }, []);
    });
    const read = (copy: WorkingCopyId): string => {
      let status: ChatSidebarStatus | undefined;
      function Probe(): undefined {
        status = useChatSidebarStatus(copy, chatId);
        return undefined;
      }
      const probe = render(
        <tabs.context.Provider value={store}>
          <Probe />
        </tabs.context.Provider>,
      );
      probe.unmount();
      return said(status);
    };
    try {
      await waitFor(() => {
        expect(read(keyWcA)).toBe('Working… [running]');
      }, bound);
      expect(read(keyWcB)).toBe('plain [none]');
    } finally {
      store.release({ routeKey: keyWcA, chatId });
      store.release({ routeKey: keyWcB, chatId });
    }
  });

  it('the sidebar Stop on one copy’s row withdraws that copy’s edit parked in admission, not the copy opened last', async () => {
    const chatId = testChatId('chat_two_copies_stop');
    const store = createStore(createDevice());
    const first = store.acquire(chatId, keyWcA);
    const second = store.acquire(chatId, keyWcB);
    await vi.waitFor(() => {
      expect(first.persistenceActorRef.getSnapshot().context.isLoadingChat).toBe(false);
      expect(second.persistenceActorRef.getSnapshot().context.isLoadingChat).toBe(false);
    });
    const hostCommand = vi.fn<AgentHostClient['hostCommand']>(async (command) => applied(command));
    const copies = [keyWcA, keyWcB].map((copy) => [
      connectHost(store, copy, hostCommand),
      publishChatTurnAdmission({ routeKey: copy, chatId }, async () => ({
        runId: testRunId(`req_edit_${copy}`),
        attempt: 0,
        leaseTurnId: undefined,
        request: { kind: 'regenerate', command: regenerateCommand(chatId, testRunId(`req_edit_${copy}`)) },
      })),
    ]);
    act(() => {
      publishLogRows(store, { routeKey: keyWcA, chatId }, []);
      publishLogRows(store, { routeKey: keyWcB, chatId }, []);
    });
    let commands: ReturnType<typeof useSidebarCommands> | undefined;
    function Commands(): undefined {
      commands = useSidebarCommands();
      return undefined;
    }
    const view = render(
      <tabs.context.Provider value={store}>
        <Commands />
      </tabs.context.Provider>,
    );
    armChatTurnHold('admission');
    try {
      void store.requestTurn({ routeKey: keyWcA, chatId }, edit);
      await vi.waitFor(() => {
        expect(first.stateActorRef.getSnapshot().matches({ run: 'admitting' })).toBe(true);
      });
      act(() => {
        commands!.closeChat(keyWcA, chatId);
      });
      /* The Stop itself went to the row's copy too: the copy opened last has none. */
      expect(store.isStopping({ routeKey: keyWcB, chatId })).toBe(false);
      releaseChatTurnHold('admission');
      await settle();
      await settle();
      expect(first.stateActorRef.getSnapshot().matches({ run: 'idle' })).toBe(true);
      expect(hostCommand.mock.calls.map(([command]) => command.commandId)).not.toContain(
        startCommandIdOf(testRunId('edit_wc_a')),
      );
    } finally {
      releaseChatTurnHold('admission');
      view.unmount();
      for (const unpublish of copies.flat()) {
        unpublish();
      }
      store.release({ routeKey: keyWcA, chatId });
      store.release({ routeKey: keyWcB, chatId });
    }
  });
});
