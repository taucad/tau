/**
 * The turn's release rows' harness (chat reconnect charter W1c and turn reduction W6b; Brain
 * `research/chat-session-turn-reduction-blueprint.md`). Each tab drives the real store, its real session machine and
 * the machine's real admission (`chatTurnAdmission` over the admission the route publishes), on the HA0 harness's
 * shape: one device's disk in memory and the log as a live host's read answers. No turn is injected.
 */
import { expect, vi } from 'vitest';
import type { Chat as ChatEntity } from '@taucad/chat';
import type { HostCommand } from '@taucad/agent-host/wire';
import { KeyedMutex } from '@taucad/utils/keyed-mutex';
import { chatSessionMachine, selectChatTurn } from '#machines/chat-session.machine.js';
import type { ChatTurn, ChatTurnGesture } from '#machines/chat-session.machine.js';
import { chatTurnAdmission, publishChatTurnAdmission } from '#chat-clients/_internal/chat-host-binding.js';
import { lifecycleRow, logRow, publishLogRows, writerOwnedCatchUp } from '#machines/chat-projection.fixture.js';
import { selectCurrentRun } from '#machines/chat-projection.logic.js';
import { projectSessionsStandIn } from '#services/project-sessions.fixture.js';
import type { AgentHostClient } from '#services/agent-host-client.js';
import { ChatSessionStore } from '#services/chat-session-store.js';

export type Store = ChatSessionStore;
export type Answer = Awaited<ReturnType<AgentHostClient['hostCommand']>>;
export type Session = ReturnType<Store['acquire']>;

export const projectId = 'project_turn_release';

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
    id: chatId,
    resourceId: projectId,
    name: '',
    messages: [],
    createdAt: 0,
    updatedAt: 0,
  };

/** One tab: the real store over the device, with the machine's real admission. */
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
      consumeChatStartupRequest: vi.fn(async () => undefined),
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

/** A regenerate's or edit's start under its request id, attempt 0; a continue's resume of `run_continued`, attempt 1. */
export const defaultAdmit: Admit = (gesture, chatId) => {
  if (gesture.kind === 'send') {
    const requestId = gesture.requestId ?? `req_${gesture.message.id}`;
    const command = gesture.command ?? {
      type: 'start',
      commandId: requestId,
      payload: {
        chatId,
        runId: requestId,
        trigger: 'submit',
        message: { id: gesture.message.id, role: 'user', content: gesture.message.id },
      },
    };
    return {
      runId: requestId,
      attempt: 0,
      leaseTurnId: gesture.message.id,
      request: { kind: 'send', message: gesture.message, command, queueId: gesture.queueId },
    };
  }
  if (gesture.kind === 'continue') {
    return {
      runId: 'run_continued',
      attempt: 1,
      leaseTurnId: undefined,
      request: {
        kind: 'continue',
        command: { type: 'resume', commandId: 'req_continue', payload: { chatId, runId: 'run_continued' } },
      },
    };
  }
  const requestId = gesture.kind === 'regenerate' ? (gesture.requestId ?? 'req_regenerate') : 'req_edit';
  return {
    runId: requestId,
    attempt: 0,
    leaseTurnId: undefined,
    request: {
      kind: 'regenerate',
      command: {
        type: 'start',
        commandId: requestId,
        payload: {
          chatId,
          runId: requestId,
          trigger: 'submit',
          message: { id: `user_${requestId}`, role: 'user', content: requestId },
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
  requestId: `req_${id}`,
  message: { id, role: 'user', parts: [{ type: 'text', text: id }] },
});

export const regenerate = (
  id: ChatEntity['messages'][number]['id'],
): Extract<ChatTurnGesture, { kind: 'regenerate' }> => ({
  kind: 'regenerate',
  requestId: `req_${id}`,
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
export const offersSend = (tab: Tab): boolean => {
  const facts = tab.store.getChatPageFacts(tab.session.key);
  const run = facts?.projection === undefined ? undefined : selectCurrentRun(facts.projection);
  const working = facts?.awaiting === true || run?.lifecycle === 'admitted' || run?.lifecycle === 'running';
  const status = tab.store.getChatStatus(tab.chatId);
  return (
    status !== 'submitted' &&
    status !== 'streaming' &&
    !working &&
    !tab.store.isStopping(tab.chatId) &&
    tab.store.departingSendOf(tab.chatId) === undefined
  );
};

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
    expect(sent(tab)).toContain(`req_${id}`);
  });
  await vi.waitFor(() => {
    expect(turnOf(tab)?.runId).toBe(`req_${id}`);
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
