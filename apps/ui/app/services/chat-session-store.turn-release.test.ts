// @vitest-environment node
/**
 * The turn's release (chat reconnect charter W1c; Brain `research/chat-session-turn-reduction-blueprint.md`, W1c and
 * H1). Each row drives the real store, its real session machine and the machine's real admission (`chatTurnAdmission`
 * over the admission the route publishes), on the HA0 harness's shape: one device's disk in memory and the log as a
 * live host's read answers. No turn is injected.
 *
 * Run R1 and each case of hypothesis H1 is two rows. *Delivery*: the queue's next send is delivered once the log is
 * quiet. *Status*: the chat's status is not `submitted` and the composer offers Send. A row red on `main` is
 * `it.fails` naming W6b, the package whose release makes it pass (formal verification policy rule 1; the model's
 * `QuietLogFreesQueue` in `specs/message-queue/MessageQueue.tla`). A row green on `main` is a plain guard.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Chat as ChatEntity } from '@taucad/chat';
import type { HostCommand } from '@taucad/agent-host/wire';
import { KeyedMutex } from '@taucad/utils/keyed-mutex';
import { chatSessionMachine } from '#machines/chat-session.machine.js';
import type { ChatTurnGesture } from '#machines/chat-session.machine.js';
import { chatTurnAdmission, publishChatTurnAdmission } from '#chat-clients/_internal/chat-host-binding.js';
import { lifecycleRow, logRow, publishLogRows } from '#machines/chat-projection.fixture.js';
import { projectSessionsStandIn } from '#services/project-sessions.fixture.js';
import type { AgentHostClient } from '#services/agent-host-client.js';
import { ChatSessionStore } from '#services/chat-session-store.js';

// eslint-disable-next-line @typescript-eslint/naming-convention -- Mirror the environment module's fixed exported names.
vi.mock('#environment.config.js', () => ({ ENV: { TAU_API_URL: 'http://test.local' } }));
vi.mock('#machines/inspector.js', () => ({ inspect: undefined }));

afterEach(() => {
  vi.restoreAllMocks();
});

// ===========================================================================
// Harness
// ===========================================================================

type Store = ChatSessionStore;
type Answer = Awaited<ReturnType<AgentHostClient['hostCommand']>>;
type Session = ReturnType<Store['acquire']>;

const projectId = 'project_turn_release';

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

/** What two tabs of one browser share: the disk and the delivery lock (the Web Lock's stand-in). */
type Device = Readonly<{ disk: Disk; lock: KeyedMutex<string> }>;

const createDevice = (): Device => ({ disk: createDisk(), lock: new KeyedMutex<string>() });

const chatRecord = (chatId: string): ChatEntity => ({
  id: chatId,
  resourceId: projectId,
  name: '',
  messages: [],
  createdAt: 0,
  updatedAt: 0,
});

/** One tab: the real store over the device, with the machine's real admission. */
const createStore = (device: Device, chatId: string): Store => {
  const store = new ChatSessionStore({
    projectSessions: projectSessionsStandIn(),
    chatSession: chatSessionMachine.provide({ actors: { admitTurn: chatTurnAdmission } }),
  });
  store.setDependencies({
    getChat: vi.fn(async () => chatRecord(chatId)),
    chatRecordsOf: () => ({
      patchChat: vi.fn(async () => undefined),
      touchChatRecency: vi.fn(async () => undefined),
      consumeChatStartupRequest: vi.fn(async () => undefined),
      commitCancelledDraftRestore: vi.fn(async () => undefined),
    }),
    client: device.disk,
    queueLock: device.lock.run.bind(device.lock),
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

/** A `never` code: refused for good. */
const refusedForGood = (command: HostCommand): Answer => ({
  commandId: command.commandId,
  generation: 1,
  status: 'refused',
  effect: 'not-applied',
  code: 'RUN_ID_TAKEN',
  message: 'This run id is taken.',
});

/** Applied with nothing to do, naming no run live. */
const nothingApplied = (command: HostCommand): Answer => ({
  commandId: command.commandId,
  generation: 1,
  status: 'applied',
  effect: 'not-applied',
  details: {},
});

type Tab = Readonly<{
  store: Store;
  session: Session;
  /** The host's answers, by the command's request id; an unlisted command is applied and durable. */
  hostCommand: ReturnType<typeof vi.fn<AgentHostClient['hostCommand']>>;
  /** Publish the chat's admission again, as its route does. */
  readmit: () => void;
  close: () => void;
}>;

/**
 * Open the chat in one tab, as its route would: acquire the session, publish the project's connector and the chat's
 * admission. The admission composes a queued send's start command under its request id, as the turn host does.
 */
const openTab = async (
  device: Device,
  chatId: string,
  {
    answer = applied,
    admits = true,
  }: Readonly<{ answer?: (command: HostCommand, call: number) => Answer | Promise<Answer>; admits?: boolean }> = {},
): Promise<Tab> => {
  const store = createStore(device, chatId);
  const session = store.acquire(chatId, projectId);
  await vi.waitFor(() => {
    expect(session.persistenceActorRef.getSnapshot().context.isLoadingChat).toBe(false);
  });
  const calls = new Map<string, number>();
  const hostCommand = vi.fn<AgentHostClient['hostCommand']>(async (command) => {
    const call = (calls.get(command.commandId) ?? 0) + 1;
    calls.set(command.commandId, call);
    return answer(command, call);
  });
  const unpublish = store.publishProjectHostConnector(
    projectId,
    async () => ({ hostCommand, close: vi.fn(async () => undefined) }) as unknown as AgentHostClient,
  );
  const admit = (): (() => void) =>
    publishChatTurnAdmission({ routeKey: projectId, chatId }, async (gesture) => {
      if (gesture.kind !== 'send' || gesture.requestId === undefined) {
        throw new Error('Expected a queued send');
      }
      const command = gesture.command ?? {
        type: 'start',
        commandId: gesture.requestId,
        payload: {
          chatId,
          runId: gesture.requestId,
          trigger: 'submit',
          message: { id: gesture.message.id, role: 'user', content: gesture.message.id },
        },
      };
      return {
        runId: gesture.requestId,
        leaseTurnId: gesture.message.id,
        request: { kind: 'send', message: gesture.message, command, queueId: gesture.queueId },
      };
    });
  /* A tab that only edits the outbox publishes no admission. */
  let unadmit = admits ? admit() : () => undefined;
  return {
    store,
    session,
    hostCommand,
    readmit: () => {
      unadmit = admit();
    },
    close: () => {
      unadmit();
      unpublish();
      store.release(chatId);
    },
  };
};

const send = (id: string): Extract<ChatTurnGesture, { kind: 'send' }> => ({
  kind: 'send',
  requestId: `req_${id}`,
  message: { id, role: 'user', parts: [{ type: 'text', text: id }] },
});

/** The log, read in pages, each one read answer from where the last ended. */
const createLog = (store: Store, chatId: string) => {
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
const admitted = (sequence: number, runId: string, turnId: string) =>
  logRow(sequence, { ...lifecycleRow(sequence, 'admitted', runId), admission: { kind: 'tau', turnId } });

/** The ids of the commands a tab sent, in order. */
const sent = (tab: Tab): string[] => tab.hostCommand.mock.calls.map(([command]) => command.commandId);

/**
 * Whether the composer offers Send: the chat is neither submitted nor streaming and the agent is not working
 * (`chat-textarea-types.ts` `canStop`, over `useSessionAgentActivity` in `active-chat-provider.tsx`).
 */
const offersSend = (tab: Tab, chatId: string): boolean => {
  const machine = tab.session.stateActorRef.getSnapshot();
  const working =
    machine.matches({ run: 'queued' }) ||
    (machine.matches({ run: 'running' }) && !machine.matches({ run: { running: 'waiting' } }));
  const status = tab.store.getChatStatus(chatId);
  return (
    status !== 'submitted' &&
    status !== 'streaming' &&
    !working &&
    !tab.store.isStopping(chatId) &&
    tab.store.departingSendOf(chatId) === undefined
  );
};

const expectQuietStatus = (tab: Tab, chatId: string): void => {
  expect(tab.store.getChatStatus(chatId)).not.toBe('submitted');
  expect(offersSend(tab, chatId)).toBe(true);
};

/** How long a row waits for what its target promises; a red row fails by this bound. */
const bound = { timeout: 1500 };

/**
 * A queued send whose first dispatch the host answers with a `wait`: the machine holds its turn
 * (`queued.dispatched`), the outbox holds its prepared command and its host wait stands.
 */
const keptOnWait = async (tab: Tab, chatId: string, id: string): Promise<void> => {
  await tab.store.requestTurn(chatId, send(id));
  await vi.waitFor(() => {
    expect(sent(tab)).toContain(`req_${id}`);
  });
  await vi.waitFor(() => {
    expect(tab.session.stateActorRef.getSnapshot().context.turn?.runId).toBe(`req_${id}`);
  });
};

// ===========================================================================
// Run R1
// ===========================================================================

describe('run R1: one read folds the turn’s run ended and another run admitted', () => {
  /**
   * This tab's send X is admitted, accepted and running; one read folds X completed and another tab's run Z
   * admitted; then Z runs and completes. The log is quiet, and the tab's machine still holds its turn for X.
   */
  const r1 = async (tab: Tab, chatId: string): Promise<ReturnType<typeof createLog>> => {
    const log = createLog(tab.store, chatId);
    log.read([]);
    await tab.store.requestTurn(chatId, send('x'));
    await vi.waitFor(() => {
      expect(sent(tab)).toEqual(['req_x']);
      expect(tab.session.messageQueueRef.getSnapshot().context.items).toEqual([]);
    });
    log.read([admitted(0, 'req_x', 'x'), lifecycleRow(1, 'running', 'req_x')]);
    await vi.waitFor(() => {
      expect(tab.session.stateActorRef.getSnapshot().context.turn?.runId).toBe('req_x');
    });
    return log;
  };

  // Expected-failure: @rifont until 2027-01-06
  it.fails('delivery: a send queued over X is delivered once Z ends (fixed by W6b)', async () => {
    const chatId = 'r1_delivery';
    const tab = await openTab(createDevice(), chatId);
    try {
      const log = await r1(tab, chatId);
      await tab.store.requestTurn(chatId, send('y'));
      log.read([lifecycleRow(2, 'completed', 'req_x'), admitted(3, 'run_z', 'z_elsewhere')]);
      log.read([lifecycleRow(4, 'running', 'run_z'), lifecycleRow(5, 'completed', 'run_z')]);
      await vi.waitFor(() => {
        expect(sent(tab)).toEqual(['req_x', 'req_y']);
      }, bound);
    } finally {
      tab.close();
    }
  });

  // Expected-failure: @rifont until 2027-01-06
  it.fails('status: once Z ends the chat is not submitted and the composer offers Send (fixed by W6b)', async () => {
    const chatId = 'r1_status';
    const tab = await openTab(createDevice(), chatId);
    try {
      const log = await r1(tab, chatId);
      log.read([lifecycleRow(2, 'completed', 'req_x'), admitted(3, 'run_z', 'z_elsewhere')]);
      log.read([lifecycleRow(4, 'running', 'run_z'), lifecycleRow(5, 'completed', 'run_z')]);
      await vi.waitFor(() => {
        expectQuietStatus(tab, chatId);
      }, bound);
    } finally {
      tab.close();
    }
  });
});

// ===========================================================================
// Hypothesis H1
// ===========================================================================

describe('hypothesis H1: a queued send kept on a wait, whose command then ends with no run', () => {
  /** The host answers each command's first try with a `wait`, and its re-sends with `then`. */
  const waitThen =
    (then: (command: HostCommand) => Answer | Promise<Answer>) =>
    (command: HostCommand, call: number): Answer | Promise<Answer> =>
      command.commandId === 'req_x' ? (call === 1 ? writerLocked(command) : then(command)) : applied(command);

  /** A re-send that never answers, so the send stays kept on its wait while a row acts on it. */
  const unanswered = async (): Promise<Answer> =>
    new Promise<never>(() => {
      /* The host never answers. */
    });

  const throwing = async (): Promise<Answer> => {
    throw new Error('The host closed the channel.');
  };

  /** The re-send of X has been answered: the replay ran after the backoff. */
  const replayed = async (tab: Tab): Promise<void> => {
    await vi.waitFor(() => {
      expect(sent(tab).filter((id) => id === 'req_x')).toHaveLength(2);
    });
  };

  describe('(a) the replay is refused for good', () => {
    // Expected-failure: @rifont until 2027-01-06
    it.fails('delivery: once the person removes X, the next send is delivered (fixed by W6b)', async () => {
      const chatId = 'h1_a_delivery';
      const tab = await openTab(createDevice(), chatId, { answer: waitThen(refusedForGood) });
      try {
        createLog(tab.store, chatId).read([]);
        await keptOnWait(tab, chatId, 'x');
        await replayed(tab);
        await tab.store.discardQueuedMessage(chatId, 'x');
        await tab.store.requestTurn(chatId, send('y'));
        await vi.waitFor(() => {
          expect(sent(tab)).toContain('req_y');
        }, bound);
      } finally {
        tab.close();
      }
    });

    // Expected-failure: @rifont until 2027-01-06
    it.fails('status: the chat is not submitted and the composer offers Send (fixed by W6b)', async () => {
      const chatId = 'h1_a_status';
      const tab = await openTab(createDevice(), chatId, { answer: waitThen(refusedForGood) });
      try {
        createLog(tab.store, chatId).read([]);
        await keptOnWait(tab, chatId, 'x');
        await replayed(tab);
        await vi.waitFor(() => {
          expectQuietStatus(tab, chatId);
        }, bound);
      } finally {
        tab.close();
      }
    });
  });

  describe('(b) the replay is answered with nothing applied', () => {
    // Expected-failure: @rifont until 2027-01-06
    it.fails('delivery: the next send is delivered (fixed by W6b)', async () => {
      const chatId = 'h1_b_delivery';
      const tab = await openTab(createDevice(), chatId, { answer: waitThen(nothingApplied) });
      try {
        createLog(tab.store, chatId).read([]);
        await keptOnWait(tab, chatId, 'x');
        await replayed(tab);
        await vi.waitFor(() => {
          expect(tab.session.messageQueueRef.getSnapshot().context.items).toEqual([]);
        });
        await tab.store.requestTurn(chatId, send('y'));
        await vi.waitFor(() => {
          expect(sent(tab)).toContain('req_y');
        }, bound);
      } finally {
        tab.close();
      }
    });

    // Expected-failure: @rifont until 2027-01-06
    it.fails('status: the chat is not submitted and the composer offers Send (fixed by W6b)', async () => {
      const chatId = 'h1_b_status';
      const tab = await openTab(createDevice(), chatId, { answer: waitThen(nothingApplied) });
      try {
        createLog(tab.store, chatId).read([]);
        await keptOnWait(tab, chatId, 'x');
        await replayed(tab);
        await vi.waitFor(() => {
          expectQuietStatus(tab, chatId);
        }, bound);
      } finally {
        tab.close();
      }
    });
  });

  describe('(c) the replay throws for another reason', () => {
    // Expected-failure: @rifont until 2027-01-06
    it.fails('delivery: once the person removes X, the next send is delivered (fixed by W6b)', async () => {
      const chatId = 'h1_c_delivery';
      const tab = await openTab(createDevice(), chatId, { answer: waitThen(throwing) });
      try {
        createLog(tab.store, chatId).read([]);
        await keptOnWait(tab, chatId, 'x');
        await replayed(tab);
        await tab.store.discardQueuedMessage(chatId, 'x');
        await tab.store.requestTurn(chatId, send('y'));
        await vi.waitFor(() => {
          expect(sent(tab)).toContain('req_y');
        }, bound);
      } finally {
        tab.close();
      }
    });

    // Expected-failure: @rifont until 2027-01-06
    it.fails('status: the chat is not submitted and the composer offers Send (fixed by W6b)', async () => {
      const chatId = 'h1_c_status';
      const tab = await openTab(createDevice(), chatId, { answer: waitThen(throwing) });
      try {
        createLog(tab.store, chatId).read([]);
        await keptOnWait(tab, chatId, 'x');
        await replayed(tab);
        await vi.waitFor(() => {
          expectQuietStatus(tab, chatId);
        }, bound);
      } finally {
        tab.close();
      }
    });
  });

  describe('(d) the entry is removed', () => {
    // Expected-failure: @rifont until 2027-01-06
    it.fails('delivery: the next send is delivered (fixed by W6b)', async () => {
      const chatId = 'h1_d_delivery';
      const tab = await openTab(createDevice(), chatId, { answer: waitThen(unanswered) });
      try {
        createLog(tab.store, chatId).read([]);
        await keptOnWait(tab, chatId, 'x');
        await tab.store.discardQueuedMessage(chatId, 'x');
        await tab.store.requestTurn(chatId, send('y'));
        await vi.waitFor(() => {
          expect(sent(tab)).toContain('req_y');
        }, bound);
      } finally {
        tab.close();
      }
    });

    // Expected-failure: @rifont until 2027-01-06
    it.fails('status: the chat is not submitted and the composer offers Send (fixed by W6b)', async () => {
      const chatId = 'h1_d_status';
      const tab = await openTab(createDevice(), chatId, { answer: waitThen(unanswered) });
      try {
        createLog(tab.store, chatId).read([]);
        await keptOnWait(tab, chatId, 'x');
        await tab.store.discardQueuedMessage(chatId, 'x');
        await vi.waitFor(() => {
          expectQuietStatus(tab, chatId);
        }, bound);
      } finally {
        tab.close();
      }
    });
  });

  describe('(e) the entry is sent here under a new id', () => {
    // Expected-failure: @rifont until 2027-01-06
    it.fails('delivery: the entry is delivered under its new command (fixed by W6b)', async () => {
      const chatId = 'h1_e_delivery';
      const tab = await openTab(createDevice(), chatId, { answer: waitThen(unanswered) });
      try {
        createLog(tab.store, chatId).read([]);
        await keptOnWait(tab, chatId, 'x');
        await tab.store.sendQueuedMessageHere(chatId, 'x', { kind: 'tau', model: 'openai-gpt-6-astra' });
        await vi.waitFor(() => {
          expect(sent(tab).filter((id) => id !== 'req_x')).toHaveLength(1);
        }, bound);
      } finally {
        tab.close();
      }
    });

    // Expected-failure: @rifont until 2027-01-06
    it.fails('status: until it is delivered, the chat is not submitted and the composer offers Send (fixed by W6b)', async () => {
      const chatId = 'h1_e_status';
      const tab = await openTab(createDevice(), chatId, { answer: waitThen(unanswered) });
      try {
        const log = createLog(tab.store, chatId);
        log.read([]);
        await keptOnWait(tab, chatId, 'x');
        /* Another tab's run is open, so the re-keyed entry waits behind it (paused: `run-not-ended`) and is not sent. */
        log.read([admitted(0, 'run_z', 'z_elsewhere'), lifecycleRow(1, 'running', 'run_z')]);
        await tab.store.sendQueuedMessageHere(chatId, 'x', { kind: 'tau', model: 'openai-gpt-6-astra' });
        log.read([lifecycleRow(2, 'paused', 'run_z')]);
        await vi.waitFor(() => {
          expectQuietStatus(tab, chatId);
        }, bound);
      } finally {
        tab.close();
      }
    });
  });

  describe('(f) a second store over the same outbox ends it', () => {
    // Expected-failure: @rifont until 2027-01-06
    it.fails('delivery: the next send is delivered (fixed by W6b)', async () => {
      const chatId = 'h1_f_delivery';
      const device = createDevice();
      const tab = await openTab(device, chatId, { answer: waitThen(unanswered) });
      try {
        createLog(tab.store, chatId).read([]);
        await keptOnWait(tab, chatId, 'x');
        const other = await openTab(device, chatId, { answer: waitThen(unanswered), admits: false });
        createLog(other.store, chatId).read([]);
        await other.store.discardQueuedMessage(chatId, 'x');
        other.close();
        /* Both stores share this module's admission registry, which a browser's two tabs do not: the other tab's
         * disposal cleared this chat's admission, so this tab publishes it again. */
        tab.readmit();
        /* The outbox record's watch wakes this tab's queue (store `watchRecordFile`), which this harness omits. */
        tab.store.refreshMessageQueue(chatId);
        await tab.store.requestTurn(chatId, send('y'));
        await vi.waitFor(() => {
          expect(sent(tab)).toContain('req_y');
        }, bound);
      } finally {
        tab.close();
      }
    });

    // Expected-failure: @rifont until 2027-01-06
    it.fails('status: the chat is not submitted and the composer offers Send (fixed by W6b)', async () => {
      const chatId = 'h1_f_status';
      const device = createDevice();
      const tab = await openTab(device, chatId, { answer: waitThen(unanswered) });
      try {
        createLog(tab.store, chatId).read([]);
        await keptOnWait(tab, chatId, 'x');
        const other = await openTab(device, chatId, { answer: waitThen(unanswered), admits: false });
        createLog(other.store, chatId).read([]);
        await other.store.discardQueuedMessage(chatId, 'x');
        other.close();
        /* Both stores share this module's admission registry, which a browser's two tabs do not: the other tab's
         * disposal cleared this chat's admission, so this tab publishes it again. */
        tab.readmit();
        /* The outbox record's watch wakes this tab's queue (store `watchRecordFile`), which this harness omits. */
        tab.store.refreshMessageQueue(chatId);
        await vi.waitFor(() => {
          expectQuietStatus(tab, chatId);
        }, bound);
      } finally {
        tab.close();
      }
    });
  });

  describe('(g) a first dispatch answered with nothing applied', () => {
    const nothingThenNothing = (command: HostCommand): Answer =>
      command.commandId === 'req_x' ? nothingApplied(command) : applied(command);

    // Expected-failure: @rifont until 2027-01-06
    it.fails('delivery: the next send is delivered (fixed by W6b)', async () => {
      const chatId = 'h1_g_delivery';
      const tab = await openTab(createDevice(), chatId, { answer: nothingThenNothing });
      try {
        createLog(tab.store, chatId).read([]);
        await tab.store.requestTurn(chatId, send('x'));
        await vi.waitFor(() => {
          expect(sent(tab)).toContain('req_x');
        });
        /* The entry stays prepared, as built; the next advance replays it, and that answer ends it. */
        await tab.store.requestTurn(chatId, send('y'));
        await vi.waitFor(() => {
          expect(sent(tab)).toContain('req_y');
        }, bound);
      } finally {
        tab.close();
      }
    });

    // Expected-failure: @rifont until 2027-01-06
    it.fails('status: the chat is not submitted and the composer offers Send (fixed by W6b)', async () => {
      const chatId = 'h1_g_status';
      const tab = await openTab(createDevice(), chatId, { answer: nothingThenNothing });
      try {
        createLog(tab.store, chatId).read([]);
        await tab.store.requestTurn(chatId, send('x'));
        await vi.waitFor(() => {
          expect(sent(tab)).toContain('req_x');
        });
        await vi.waitFor(() => {
          expectQuietStatus(tab, chatId);
        }, bound);
      } finally {
        tab.close();
      }
    });
  });
});
