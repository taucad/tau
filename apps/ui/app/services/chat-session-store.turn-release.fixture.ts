/**
 * The turn's release rows' harness (chat reconnect charter W1c and turn reduction W6b; Brain
 * `research/chat-session-turn-reduction-blueprint.md`). Each tab drives the real store, its real session machine and
 * the machine's real admission (`chatTurnAdmission` over the admission the route publishes), on the HA0 harness's
 * shape: one device's disk in memory and the log as a live host's read answers. No turn is injected.
 */
import { expect, vi } from 'vitest';
import type { MockInstance } from 'vitest';
import type { ChatMessageQueueStore } from '@taucad/chat-ui/db/chat-message-queue-store';
import type { Chat as ChatEntity } from '@taucad/chat';
import type { HostCommand } from '@taucad/agent-host/wire';
import { KeyedMutex } from '@taucad/utils/keyed-mutex';
import { chatSessionMachine, selectChatTurn } from '#machines/chat-session.machine.js';
import type { ChatTurn, ChatTurnGesture } from '#machines/chat-session.machine.js';
import { chatTurnAdmission, publishChatTurnAdmission } from '#chat-clients/_internal/chat-host-binding.js';
import {
  lifecycleRow,
  logRow,
  publishLogRows,
  startCommand,
  writerOwnedCatchUp,
} from '#machines/chat-projection.fixture.js';
import { composerOffersStop, sessionAgentActivityOf, sessionRunActivityOf } from '#utils/session-agent-activity.js';
import { projectSessionsStandIn } from '#services/project-sessions.fixture.js';
import type { AgentHostClient } from '#services/agent-host-client.js';
import { ChatSessionStore } from '#services/chat-session-store.js';
import { startCommandIdOf } from '@taucad/agent-host/wire';
import { testChatId, testCommandId, testMessageId, testRunId, testTurnId } from '#services/agent-ids.fixture.js';
import { chatNameSchema } from '@taucad/project-core/stored-chat-id';
import { storedProjectIdSchema } from '@taucad/project-core/stored-project-id';
import { routeKeyFixture } from '#machines/route-key.fixture.js';

/** The run a `continue` resumes. */
const continuedRunId = testRunId('continued');

export type Store = ChatSessionStore;
export type Answer = Awaited<ReturnType<AgentHostClient['hostCommand']>>;
export type Session = ReturnType<Store['acquire']>;

export const projectId = routeKeyFixture('project_turn_release');

const notFound = (path: string): Error => Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });

/** One device's disk, in memory: two stores over it are two tabs of one browser. */
const createDisk = () => {
  const bytes = new Map<string, Uint8Array<ArrayBuffer>>();
  const under = (path: string): string[] =>
    [...bytes.keys()].filter((entry) => entry.startsWith(`${path}/`)).map((entry) => entry.slice(path.length + 1));
  return {
    readFile: async (path: string): Promise<Uint8Array<ArrayBuffer>> =>
      bytes.get(path) ?? Promise.reject(notFound(path)),
    writeFile: async (path: string, data: Uint8Array<ArrayBuffer>): Promise<void> => {
      bytes.set(path, data);
    },
    exists: async (path: string): Promise<boolean> => bytes.has(path) || under(path).length > 0,
    readdir: async (path: string): Promise<string[]> => {
      const names = under(path);
      return names.length === 0 ? Promise.reject(notFound(path)) : names;
    },
    unlink: async (path: string): Promise<void> => {
      bytes.delete(path);
    },
    rmdir: async (): Promise<void> => undefined,
  };
};
type Disk = ReturnType<typeof createDisk>;

/** What two tabs of one browser share: the disk, the delivery lock (the Web Lock's stand-in) and the chat's record. */
export type Device = Readonly<{ disk: Disk; lock: KeyedMutex<string>; records: Map<string, ChatEntity> }>;

export const createDevice = (): Device => ({
  disk: createDisk(),
  lock: new KeyedMutex<string>(),
  records: new Map(),
});

const chatRecord = (device: Device, chatId: string): ChatEntity =>
  device.records.get(chatId) ?? {
    id: chatNameSchema.parse(chatId),
    resourceId: storedProjectIdSchema.parse(projectId),
    name: '',
    messages: [],
    createdAt: 0,
    updatedAt: 0,
  };

/**
 * One tab: the real store over the device, with the machine's real admission.
 *
 * Tabs made here share one module realm, so they also share module-level registries, such as the chat's turn
 * admission. Browser tabs never share them. A store that disposes a chat's session clears that chat's admission for
 * every tab in the realm. A two-tab row that keeps the other tab's store alive must not depend on its own admission
 * after the other store disposes the session. `reloadOverWaitingSend` loads its first page in a fresh realm for this
 * reason.
 */
export const createStore = (device: Device, chatId: Session['chatId']): Store => {
  const store = new ChatSessionStore({
    projectSessions: projectSessionsStandIn(),
    chatSession: chatSessionMachine.provide({ actors: { admitTurn: chatTurnAdmission } }),
  });
  store.setDependencies({
    getChat: vi.fn(async () => chatRecord(device, chatId)),
    chatRecordsOf: () => ({
      patchChat: vi.fn(async (id: string, key: keyof ChatEntity, value: ChatEntity[keyof ChatEntity]) => {
        const record = { ...chatRecord(device, id), [key]: value };
        device.records.set(id, record);
        return record;
      }),
      touchChatRecency: vi.fn(async () => undefined),
      /* As the records store does: only the request it names is cleared, so a newer one survives a late consume. */
      consumeChatStartupRequest: vi.fn(async (id: string, requestId: string) => {
        const record = chatRecord(device, id);
        if (record.startupRequest?.id !== requestId) {
          return record;
        }
        const { startupRequest: _consumed, ...rest } = record;
        device.records.set(id, rest);
        return rest;
      }),
      commitCancelledDraftRestore: vi.fn(async () => undefined),
    }),
    client: device.disk,
    queueLock: device.lock.run.bind(device.lock),
  });
  return store;
};

export const applied = (command: HostCommand): Answer => ({
  commandId: command.commandId,
  generation: 1,
  status: 'applied',
  effect: 'durable',
  cursor: 0,
});

/** A `wait` code (RH-R17): the chat's writer cannot take the command now, but will. */
export const writerLocked = (command: HostCommand): Answer => ({
  commandId: command.commandId,
  generation: 1,
  status: 'refused',
  effect: 'not-applied',
  code: 'WRITER_LOCKED',
  message: 'This chat is still open for writing in a tab that is paused.',
});

/** A `never` code: refused for good. */
export const refusedForGood = (command: HostCommand): Answer => ({
  commandId: command.commandId,
  generation: 1,
  status: 'refused',
  effect: 'not-applied',
  code: 'RUN_ID_TAKEN',
  message: 'This run id is taken.',
});

/** Applied with nothing to do, naming no run live. */
export const nothingApplied = (command: HostCommand): Answer => ({
  commandId: command.commandId,
  generation: 1,
  status: 'applied',
  effect: 'not-applied',
  details: {},
});

/** Applied with nothing to do, naming the command's run as already admitted (HA4 review N1). */
export const nothingNamingLive = (command: HostCommand): Answer => ({
  commandId: command.commandId,
  generation: 1,
  status: 'applied',
  effect: 'not-applied',
  details: { state: 'admitted' },
});

/** A command that never answers, so a row can act while it is out. */
export const unanswered = async (): Promise<Answer> =>
  new Promise<never>(() => {
    /* The host never answers. */
  });

export const throwing = async (): Promise<Answer> => {
  throw new Error('The host closed the channel.');
};

/** What a tab's admission composes for a gesture; a throw refuses it. */
export type Admit = (gesture: ChatTurnGesture, chatId: Session['chatId']) => ChatTurn | Promise<ChatTurn>;

/** A send's, regenerate's or edit's start under its run id, attempt 0; a continue's resume of the continued run, attempt 1. */
export const defaultAdmit: Admit = (gesture, chatId) => {
  if (gesture.kind === 'send') {
    const requestId = gesture.requestId ?? testRunId(gesture.message.id);
    const command =
      gesture.command ??
      startCommand({
        commandId: startCommandIdOf(requestId),
        runId: requestId,
        chatId: testChatId(chatId),
        messageId: testMessageId(gesture.message.id),
      });
    return {
      runId: requestId,
      attempt: 0,
      leaseTurnId: testTurnId(gesture.message.id),
      request: { kind: 'send', message: gesture.message, command, queueId: gesture.queueId },
    };
  }
  if (gesture.kind === 'continue') {
    return {
      runId: continuedRunId,
      attempt: 1,
      leaseTurnId: undefined,
      request: {
        kind: 'continue',
        command: {
          type: 'resume',
          commandId: testCommandId('continue'),
          payload: { chatId: testChatId(chatId), runId: continuedRunId },
        },
      },
    };
  }
  const requestId = gesture.kind === 'regenerate' ? (gesture.requestId ?? testRunId('regenerate')) : testRunId('edit');
  return {
    runId: requestId,
    attempt: 0,
    leaseTurnId: undefined,
    request: {
      kind: 'regenerate',
      command: {
        type: 'start',
        commandId: startCommandIdOf(requestId),
        payload: {
          chatId: testChatId(chatId),
          runId: requestId,
          trigger: 'submit',
          message: { id: testMessageId(`user_${requestId}`), role: 'user', content: requestId },
        },
      },
    },
  };
};

export type Tab = Readonly<{
  store: Store;
  session: Session;
  chatId: Session['chatId'];
  /** The host's answers; an unlisted command is applied and durable. */
  hostCommand: ReturnType<typeof vi.fn<AgentHostClient['hostCommand']>>;
  /** Publish the chat's admission again, as its route does. */
  readmit: () => void;
  /** Withdraw the chat's admission, as its route does when it unmounts. */
  unadmit: () => void;
  close: () => void;
}>;

export type TabOptions = Readonly<{
  answer?: (command: HostCommand, call: number) => Answer | Promise<Answer>;
  admits?: boolean;
  admit?: Admit;
  /** Open the chat without waiting for its load. */
  loaded?: boolean;
  /** Observe the chat as its route does, so its read's status is kept (a host whose read never answers). */
  observed?: boolean;
}>;

/**
 * Open the chat in one tab, as its route would: acquire the session, publish the project's connector and the chat's
 * admission. The admission composes a queued send's start command under its request id, as the turn host does.
 */
export const openTab = async (
  device: Device,
  chatId: Session['chatId'],
  { answer = applied, admits = true, admit = defaultAdmit, loaded = true, observed = false }: TabOptions = {},
): Promise<Tab> => {
  const store = createStore(device, chatId);
  const session = store.acquire(chatId, projectId);
  if (loaded) {
    await vi.waitFor(() => {
      expect(session.persistenceActorRef.getSnapshot().context.isLoadingChat).toBe(false);
    });
  }
  const calls = new Map<string, number>();
  const hostCommand = vi.fn<AgentHostClient['hostCommand']>(async (command) => {
    const call = (calls.get(command.commandId) ?? 0) + 1;
    calls.set(command.commandId, call);
    return answer(command, call);
  });
  const unpublish = store.publishProjectHostConnector(
    projectId,
    async () =>
      ({
        hostCommand,
        catchUp: writerOwnedCatchUp,
        read: async () =>
          new Promise<never>(() => {
            /* The read never settles: the row answers it. */
          }),
        subscribe: () => vi.fn(),
        close: vi.fn(async () => undefined),
      }) as unknown as AgentHostClient,
  );
  const unobserve = observed ? store.observe(chatId, projectId) : () => undefined;
  const publish = (): (() => void) =>
    publishChatTurnAdmission({ routeKey: projectId, chatId }, async (gesture) => admit(gesture, chatId));
  /* A tab that only edits the outbox publishes no admission. */
  let unadmit = admits ? publish() : () => undefined;
  return {
    store,
    session,
    chatId,
    hostCommand,
    readmit: () => {
      unadmit = publish();
    },
    unadmit: () => {
      unadmit();
      unadmit = () => undefined;
    },
    close: () => {
      unadmit();
      store.release(chatId);
      unobserve();
      unpublish();
    },
  };
};

export const send = (id: ChatEntity['messages'][number]['id']): Extract<ChatTurnGesture, { kind: 'send' }> => ({
  kind: 'send',
  requestId: testRunId(id),
  message: { id, role: 'user', parts: [{ type: 'text', text: id }] },
});

export const regenerate = (
  id: ChatEntity['messages'][number]['id'],
): Extract<ChatTurnGesture, { kind: 'regenerate' }> => ({
  kind: 'regenerate',
  requestId: testRunId(id),
});

/** The log, read in pages, each one read answer from where the last ended. */
export type Log = Readonly<{ read: (page: readonly unknown[]) => void; next: number }>;
export const createLog = (store: Store, chatId: Session['chatId']): Log => {
  const rows: unknown[] = [];
  return {
    read: (page: readonly unknown[]) => {
      publishLogRows(store, chatId, page, rows.length);
      rows.push(...page);
    },
    get next(): number {
      return rows.length;
    },
  };
};

/** A run's admission row, with the turn it admits. */
export const admitted = (
  sequence: number,
  runId: ChatTurn['runId'],
  turnId: ChatEntity['messages'][number]['id'],
): Record<string, unknown> =>
  logRow(sequence, { ...lifecycleRow(sequence, 'admitted', runId), admission: { kind: 'tau', turnId } });

/** One `run.lifecycle` row of a run at an attempt. */
export const attemptRow = (
  sequence: number,
  state: string,
  { runId, attempt }: Readonly<{ runId: ChatTurn['runId']; attempt: number }>,
): Record<string, unknown> => logRow(sequence, { runId, type: 'run.lifecycle', state, attempt });

/** The ids of the commands a tab sent, in order. */
export const sent = (tab: Tab): string[] => tab.hostCommand.mock.calls.map(([command]) => command.commandId);

/** The runs a tab's cancels named, in order. */
export const cancels = (tab: Tab): string[] =>
  tab.hostCommand.mock.calls.flatMap(([command]) => (command.type === 'cancel' ? [command.payload.runId] : []));

/** The commands a tab sent that are not cancels, by command id. */
export const turnsSent = (tab: Tab): string[] =>
  tab.hostCommand.mock.calls.flatMap(([command]) => (command.type === 'cancel' ? [] : [command.commandId]));

/** The machine's run region, as a dotted path. */
export const runState = (tab: Tab): string => {
  const { run } = tab.session.stateActorRef.getSnapshot().value as { run: unknown };
  const path: string[] = [];
  let node: unknown = run;
  while (typeof node === 'object' && node !== null) {
    const [key, child] = Object.entries(node)[0] ?? [];
    if (key === undefined) {
      break;
    }
    path.push(key);
    node = child;
  }
  if (typeof node === 'string') {
    path.push(node);
  }
  return path.join('.');
};

/**
 * The sidebar's Stop, as its verb sends it (`use-sidebar-status.ts` `closeChat`): the store's Stop with the
 * `close-chat` origin, which takes back a send not yet handed over, withdraws a gesture still being admitted, or ends
 * the run (turn reduction W6b, difference 6).
 */
export const sidebarStop = (tab: Tab): void => {
  tab.store.stopRun(tab.chatId, 'close-chat');
};

export const turnOf = (tab: Tab): ChatTurn | undefined => selectChatTurn(tab.session.stateActorRef.getSnapshot());

/**
 * Whether the composer offers Send: the chat is neither submitted nor streaming and the agent is not working
 * (`chat-textarea-types.ts` `canStop`, over `useSessionAgentActivity` in `active-chat-provider.tsx`, which reads the
 * page's facts and the log since turn reduction W6a: working while the page's turn awaits its run or the log's run is
 * admitted or running).
 */
export const offersSend = (tab: Tab): boolean =>
  !composerOffersStop(
    tab.store.getChatStatus(tab.chatId),
    sessionAgentActivityOf({
      run: sessionRunActivityOf(tab.store.getChatPageFacts(tab.session.key)),
      stopping: tab.store.isStopping(tab.chatId),
      sending: tab.store.departingSendOf(tab.chatId) !== undefined,
    }),
  );

export const expectQuietStatus = (tab: Tab): void => {
  expect(tab.store.getChatStatus(tab.chatId)).not.toBe('submitted');
  expect(offersSend(tab)).toBe(true);
};

/** How long a row waits for what its target promises; a red row fails by this bound. */
export const bound = { timeout: 1500 };

/**
 * A queued send whose first dispatch the host answers with a `wait`: the machine holds its turn
 * (`dispatched`), the outbox holds its prepared command and its host wait stands.
 */
export const keptOnWait = async (tab: Tab, id: ChatEntity['messages'][number]['id']): Promise<void> => {
  await tab.store.requestTurn(tab.chatId, send(id));
  await vi.waitFor(() => {
    expect(sent(tab)).toContain(startCommandIdOf(testRunId(id)));
  });
  await vi.waitFor(() => {
    expect(turnOf(tab)?.runId).toBe(testRunId(id));
  });
};

/** Let promise chains and zero-delay timers run out. */
export const settle = async (): Promise<void> => {
  for (let round = 0; round < 5; round += 1) {
    // oxlint-disable-next-line no-await-in-loop -- each round drains what the previous one scheduled
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  }
};

/* The session's outbox store, which the store keeps off its public session type: rows gate its writes. */
export const queueStoreOf = (tab: Tab): ChatMessageQueueStore => {
  const { session } = tab;
  if (!('messageQueueStore' in session)) {
    throw new Error('The session keeps no outbox store.');
  }
  return session.messageQueueStore as ChatMessageQueueStore;
};

export type Respond = (command: HostCommand, call: number) => Answer | Promise<Answer>;

/** The host answers `id`'s first try with `first` and its re-sends with `later`; every other command is applied. */
export const answering =
  (id: HostCommand['commandId'], first: Respond, later: Respond = applied): Respond =>
  (command, call): Answer | Promise<Answer> =>
    command.commandId === id ? (call === 1 ? first(command, call) : later(command, call)) : applied(command);

/** The re-send of `id` has been answered: the replay ran after the backoff. */
export const replayed = async (tab: Tab, id: HostCommand['commandId']): Promise<void> => {
  await vi.waitFor(() => {
    expect(sent(tab).filter((commandId) => commandId === id)).toHaveLength(2);
  });
};

export const persistedError = (tab: Tab): unknown =>
  tab.session.persistenceActorRef.getSnapshot().context.persistedError;

/** Longer than the host wait's first two backoffs (250 ms, then 500 ms). */
export const pastBackoff = async (): Promise<void> => {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 900);
  });
};

/** Run one row on a fresh tab whose log is read and empty, then close it. */
export const onQuietLog = async (
  chatId: Session['chatId'],
  options: Parameters<typeof openTab>[2],
  body: (tab: Tab, log: Log) => Promise<void>,
): Promise<void> => {
  const tab = await openTab(createDevice(), chatId, options);
  try {
    const log = createLog(tab.store, chatId);
    log.read([]);
    await body(tab, log);
  } finally {
    tab.close();
  }
};

/** Answers a row releases by hand: each `id` waits until `resolve(id, answer)`. */
export type Answers = Readonly<{ respond: Respond; resolve: (id: HostCommand['commandId'], answer: Answer) => void }>;
export const createAnswers = (ids: ReadonlyArray<HostCommand['commandId']>, otherwise: Respond = applied): Answers => {
  const pending = new Map(ids.map((id) => [id, Promise.withResolvers<Answer>()]));
  return {
    respond: ((command, call): Answer | Promise<Answer> => {
      const held = pending.get(command.commandId);
      if (held !== undefined && call === 1) {
        return held.promise;
      }
      return otherwise(command, call);
    }) satisfies Respond,
    resolve: (id: HostCommand['commandId'], answer: Answer): void => {
      pending.get(id)?.resolve(answer);
    },
  };
};

/** The host refuses a cancel of `runId` because another run is live (`CHAT_RUN_LIVE`). */
export const chatRunLive = (command: HostCommand): Answer => ({
  commandId: command.commandId,
  generation: 1,
  status: 'refused',
  effect: 'not-applied',
  code: 'CHAT_RUN_LIVE',
  message: 'Another run is live in this chat.',
});

/**
 * A send waiting for its host, then a reload: a new store over the same device replays the prepared send, its host
 * answers with `answer`, and the new page holds no turn for it. With `firstRead: false` the new page observes the chat
 * but its first read stays pending: a replay is not a `deliver`, so difference 8 does not hold it.
 */
export const reloadOverWaitingSend = async (
  chatId: Session['chatId'],
  answer: Respond,
  { firstRead = true }: Readonly<{ firstRead?: boolean }> = {},
): Promise<Readonly<{ tab: Tab; log: Log }>> => {
  const device = createDevice();
  /* The first load is another page, so it gets its own module realm. A browser ends that page at the reload; here its
   * store lives on, and when the new page takes the send back it disposes its session, which would otherwise clear
   * the new page's admission from the shared registry. */
  vi.resetModules();
  const previousPage = await import('#services/chat-session-store.turn-release.fixture.js');
  const first = await previousPage.openTab(device, chatId, { answer: writerLocked });
  previousPage.createLog(first.store, chatId).read([]);
  await first.store.requestTurn(chatId, send('s'));
  await vi.waitFor(() => {
    expect(sent(first)).toEqual([startCommandIdOf(testRunId('s'))]);
  });
  first.close();
  const tab = await openTab(device, chatId, { answer, observed: !firstRead });
  const log = createLog(tab.store, chatId);
  if (firstRead) {
    log.read([]);
  } else {
    /* With no read to wake the outbox, the turn host's refresh after it publishes does (chat-turn-host.tsx). */
    tab.store.refreshMessageQueue(chatId);
  }
  await vi.waitFor(
    () => {
      expect(sent(tab)).toContain(startCommandIdOf(testRunId('s')));
    },
    { timeout: 5000 },
  );
  return { tab, log };
};

export const items = (tab: Tab): string[] =>
  tab.session.messageQueueRef.getSnapshot().context.items.map((item) => item.id);

/** The reasons the advance logged for holding the queue. */
export const holds = (info: MockInstance<typeof console.info>): string[] =>
  info.mock.calls
    .filter(([label]) => label === '[ChatSessionStore] queue held')
    .map(([, facts]) => (JSON.parse(String(facts)) as { reason: string }).reason);
