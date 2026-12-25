// @vitest-environment node
/**
 * HA0 regression harness (Brain research/host-attachment-reliability-blueprint.md, "Regression harness (HA0)"). Each
 * row is one numbered harness row, written against T4, where this device's own `events.jsonl` reaches the transcript
 * only through a live host's read answers. A row was kept only while it was red on T4; HA1 (own segment from the file,
 * HA-I1, and the `attach` settler, HA-I5) turned rows 1, 2 and 8a green; HA2 (no attachment state on a local
 * placement) adds rows 3, 4 and 16 and the successors of what it deleted. Rows green on T4, and rows this tier cannot
 * build, are inventoried in Brain `artifacts/host-attachment-reliability/ha0-results.md`.
 */
import { readFileSync } from 'node:fs';
import { desktopAgentHostId } from '@taucad/project-core/agent-host-id';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Chat as ChatEntity } from '@taucad/chat';
import type { HostCommand, ReadAnswer } from '@taucad/agent-host/wire';
import { chatSessionMachine } from '#machines/chat-session.machine.js';
import { chatTurnAdmission } from '#chat-clients/_internal/chat-host-binding.js';
import {
  lifecycleRow as fixtureLifecycleRow,
  logRow as fixtureLogRow,
  writerOwnedCatchUp,
} from '#machines/chat-projection.fixture.js';
import { testChatId, testMessageId, testRunId, testTurnId } from '#services/agent-ids.fixture.js';
import { projectSessionsStandIn } from '#services/project-sessions.fixture.js';
import type { AgentHostClient } from '#services/agent-host-client.js';
import type { RemoteCloseInfo } from '#chat-clients/_internal/host-attachment.js';
import {
  ChatSessionStore,
  chatReadLossBoundMilliseconds,
  reconnectingCueMilliseconds,
} from '#services/chat-session-store.js';
import { selectCaughtUp } from '#machines/chat-projection.logic.js';
import type { SourceLiveEvent } from '@taucad/agent-host';
import { chatReadReporter } from '#lib/chat-read-reporting.js';
import { storedProjectIdSchema } from '@taucad/project-core/stored-project-id';
import { routeKeyFixture } from '#machines/route-key.fixture.js';

const { selectVisibleChatError } = await import('#routes/w.$workspace.$project/chat-error.js');

// eslint-disable-next-line @typescript-eslint/naming-convention -- Mirror the environment module's fixed exported names.
vi.mock('#environment.config.js', () => ({ ENV: { TAU_API_URL: 'http://test.local' } }));
vi.mock('#machines/inspector.js', () => ({ inspect: undefined }));

type Store = ChatSessionStore;

afterEach(() => {
  vi.restoreAllMocks();
});

// ===========================================================================
// Harness
// ===========================================================================

const projectId = routeKeyFixture('project_reattach');
const chatId = testChatId('chat_reattach');
/** The chat's one run: a well-formed run id, so the page can command it (OQ-B5). */
const runId = testRunId('run_1');
const lifecycleRow = (sequence: number, state: string): Record<string, unknown> =>
  fixtureLifecycleRow(sequence, state, runId);
const logRow = (sequence: number, fields: Readonly<Record<string, unknown>>): Record<string, unknown> =>
  fixtureLogRow(sequence, { runId, ...fields });
const chatDirectory = `/projects/${projectId}/.tau/chats/${chatId}`;
const ownLog = `${chatDirectory}/events.jsonl`;

/** A recorded completed turn, and the assistant text it ends on. */
const recordedTurn = readFileSync(
  new URL('../../../../packages/agent-host/specs/ChatLog/recorded/in-project-ping-pong-turn.jsonl', import.meta.url),
  'utf8',
);
const recordedText = 'Browser host completed the workspace change.';

const notFound = (path: string): Error => Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });

/** One device's disk, in memory; `failing` paths reject with an I/O error. */
const createDisk = (files: Readonly<Record<string, string>>, failing: ReadonlySet<string> = new Set()) => {
  const bytes = new Map(Object.entries(files).map(([path, text]) => [path, new TextEncoder().encode(text)]));
  const under = (path: string): string[] =>
    [...bytes.keys()].filter((entry) => entry.startsWith(`${path}/`)).map((entry) => entry.slice(path.length + 1));
  const io = (path: string): void => {
    if (failing.has(path)) {
      throw Object.assign(new Error(`EIO: ${path}`), { code: 'EIO' });
    }
  };
  return {
    readFile: async (path: string): Promise<Uint8Array<ArrayBuffer>> => {
      io(path);
      return bytes.get(path) ?? Promise.reject(notFound(path));
    },
    writeFile: async (path: string, data: Uint8Array<ArrayBuffer>): Promise<void> => {
      bytes.set(path, data);
    },
    exists: async (path: string): Promise<boolean> => bytes.has(path) || under(path).length > 0,
    readdir: async (path: string): Promise<string[]> => {
      io(path);
      const names = under(path);
      return names.length === 0 ? Promise.reject(notFound(path)) : names;
    },
    unlink: async (path: string): Promise<void> => {
      bytes.delete(path);
    },
    rmdir: async (): Promise<void> => undefined,
  };
};

const chatRecord: ChatEntity = {
  id: chatId,
  resourceId: storedProjectIdSchema.parse(projectId),
  name: '',
  messages: [],
  createdAt: 0,
  updatedAt: 0,
};

const createStore = (disk: ReturnType<typeof createDisk>, record: ChatEntity | undefined = chatRecord): Store => {
  const store = new ChatSessionStore({
    projectSessions: projectSessionsStandIn(),
    chatSession: chatSessionMachine.provide({ actors: { admitTurn: chatTurnAdmission } }),
  });
  /* One record that the store's own writes reach: a write's end re-reads the saved error (TQ2 C). */
  let current: ChatEntity | undefined = record;
  store.setDependencies({
    getChat: vi.fn(async () => current),
    chatRecordsOf: () => ({
      patchChat: vi.fn(async (_chatId: string, key: keyof ChatEntity, value: ChatEntity[keyof ChatEntity]) => {
        current = current === undefined ? current : { ...current, [key]: value };
        return current;
      }),
      touchChatRecency: vi.fn(async () => undefined),
      consumeChatStartupRequest: vi.fn(async () => undefined),
      commitCancelledDraftRestore: vi.fn(async () => undefined),
    }),
    client: disk,
  });
  return store;
};

/** A host that cannot answer: its worker is gone (`PEER_GONE`), or its code did not load (`WORKER_LOAD_FAILED`). */
const deadHost = (code: 'PEER_GONE' | 'WORKER_LOAD_FAILED') => async (): Promise<AgentHostClient> => {
  throw Object.assign(new Error(`Host unavailable (${code})`), { code });
};

/** A host that is up and takes commands, but whose read never answers. */
const silentHost =
  (hostCommand: (command: HostCommand) => unknown, subscribed: () => void = () => undefined) =>
  async (): Promise<AgentHostClient> =>
    ({
      hostCommand: vi.fn(async (command: HostCommand) => hostCommand(command)),
      catchUp: writerOwnedCatchUp,
      read: async () =>
        new Promise<never>(() => {
          /* The read never settles. */
        }),
      subscribe: () => {
        subscribed();
        return vi.fn();
      },
      close: vi.fn(async () => undefined),
    }) as unknown as AgentHostClient;

/** A host that answers the read with `rows`: what T4 needs to show a chat. */
const liveHost = (rows: readonly unknown[]) => async (): Promise<AgentHostClient> =>
  ({
    hostCommand: vi.fn(),
    catchUp: writerOwnedCatchUp,
    read: vi.fn(),
    subscribe: (...parameters: Parameters<AgentHostClient['subscribe']>) => {
      queueMicrotask(() =>
        parameters[3]?.({
          status: 'batch',
          sourceHealth: { historyIntact: true, newerHistory: false, quarantined: false },
          chatId,
          cursor: 0,
          nextCursor: rows.length,
          endCursor: rows.length,
          events: [...rows],
        }),
      );
      return vi.fn();
    },
    close: vi.fn(async () => undefined),
  }) as unknown as AgentHostClient;

const recordedRows = recordedTurn
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line) as unknown);

/** An own log whose run is still open: admitted and running, never settled. */
const unsettledLog = `${[
  logRow(0, { ...lifecycleRow(0, 'admitted'), admission: { kind: 'tau', turnId: testTurnId('user_1') } }),
  lifecycleRow(1, 'running'),
]
  .map((row) => JSON.stringify(row))
  .join('\n')}\n`;

type Opened = Readonly<{ store: Store; text: () => string; close: () => void }>;

/** Open the chat as a route would: publish the project's connector, observe the chat and acquire its session. */
const open = (store: Store, connect: () => Promise<AgentHostClient>): Opened => {
  const unpublish = store.publishProjectHostConnector(projectId, connect);
  const unobserve = store.observe(chatId, projectId);
  const session = store.acquire(chatId, projectId);
  return {
    store,
    text: () => JSON.stringify(session.messages),
    close: () => {
      store.release(chatId);
      unobserve();
      unpublish();
    },
  };
};

/** How long a cold open may take to show a transcript that is already on this device's disk. */
const coldBound = { timeout: 2000 };

// ===========================================================================
// Rows red on T4
// ===========================================================================

describe('host attachment regression harness (HA0 rows, green since HA1)', () => {
  /* Row 1 (U2), unit tier: the worker died mid-run and the page reloaded. The turn is on this device's disk, yet T4
   * shows it only once a host answers a read. HA1 (HA-I1) reads the own segment from the file. */
  it('row 1: shows the own log cold while the host is gone', async () => {
    const chat = open(createStore(createDisk({ [ownLog]: recordedTurn })), deadHost('PEER_GONE'));
    try {
      await vi.waitFor(() => {
        expect(chat.text()).toContain(recordedText);
      }, coldBound);
    } finally {
      chat.close();
    }
  });

  /* Row 2 (U3): a chunk 404 leaves the host's code unloaded. The transcript is still readable from disk. HA1. */
  it('row 2: shows the own log cold when the host code does not load', async () => {
    const chat = open(createStore(createDisk({ [ownLog]: recordedTurn })), deadHost('WORKER_LOAD_FAILED'));
    try {
      await vi.waitFor(() => {
        expect(chat.text()).toContain(recordedText);
      }, coldBound);
    } finally {
      chat.close();
    }
  });

  /* Row 2, the card (R9-HIDDEN): the own file reads, so the chat is caught up and attached, yet the worker's code did
   * not load. R9 ("Part of Tau did not finish loading", Reload) shows over the turn already read, never a cue. */
  it('row 2: shows R9 over the own log while the host code does not load', async () => {
    const store = createStore(createDisk({ [ownLog]: recordedTurn }));
    const chat = open(store, deadHost('WORKER_LOAD_FAILED'));
    const session = store.acquire(chatId, projectId);
    try {
      await vi.waitFor(() => {
        expect(chat.text()).toContain(recordedText);
        expect(store.getAttachmentStatus(chatId)).toBe('attached');
        expect(
          selectVisibleChatError({
            persistedError: session.persistenceActorRef.getSnapshot().context.persistedError,
            projection: store.getProjection(chatId),
            attachmentStatus: store.getAttachmentStatus(chatId),
          })?.code,
        ).toBe('WORKER_LOAD_FAILED');
      }, coldBound);
      expect(store.isReconnecting(chatId)).toBe(false);
    } finally {
      store.release(chatId);
      chat.close();
    }
  });

  /* Row 8a: a run killed mid-turn is reopened. Its own segment shows it unsettled, so the page must send `attach`
   * (HA-I5); T4 never sends `attach` for a chat and settles only through a host read. HA1. */
  it('row 8a: sends attach for an unsettled own run when no host read answers', async () => {
    const commands: HostCommand[] = [];
    const disk = createDisk({ [ownLog]: unsettledLog });
    const chat = open(
      createStore(disk),
      silentHost((command) => {
        commands.push(command);
        return { status: 'applied', effect: 'durable', commandId: command.commandId, cursor: 0 };
      }),
    );
    try {
      await vi.waitFor(() => {
        expect(commands.map((command) => command.type)).toContain('attach');
      }, coldBound);
    } finally {
      chat.close();
    }
  });
});

// ===========================================================================
// HA2: no attachment state on a local placement
// ===========================================================================

/** A host that connects and streams live deltas the test pushes, and whose live subscription the test can end. */
const overlayHost = (hostId?: typeof desktopAgentHostId) => {
  let listener: ((chatId: string, event: SourceLiveEvent) => void) | undefined;
  let ended: ((error?: unknown) => void) | undefined;
  const release = vi.fn();
  const connect = vi.fn(
    async () =>
      ({
        hostCommand: vi.fn(async (command: HostCommand) => ({
          status: 'applied',
          effect: 'durable',
          commandId: command.commandId,
          cursor: 0,
        })),
        catchUp: writerOwnedCatchUp,
        read: vi.fn(),
        subscribe: vi.fn(() => vi.fn()),
        subscribeLive: (
          _chatId: string,
          next: (chatId: string, event: SourceLiveEvent) => void,
          onEnded?: (error?: unknown) => void,
        ) => {
          listener = next;
          ended = onEnded;
          return release;
        },
        close: vi.fn(async () => undefined),
        placement: { hostId },
      }) as unknown as AgentHostClient,
  );
  return {
    connect,
    push: (event: SourceLiveEvent) => listener?.(chatId, event),
    end: (error: unknown) => ended?.(error),
    /** Whether the overlay's live subscription is in place, so `end` reaches it. */
    subscribed: () => ended !== undefined,
    /** Whether the store let the overlay's live subscription go. */
    released: () => release.mock.calls.length > 0,
  };
};

const delta = (text: string, sourceGeneration: string): SourceLiveEvent => ({
  type: 'text-delta',
  chatId,
  runId,
  messageId: testMessageId('assistant_1'),
  contentIndex: 0,
  delta: text,
  sourceGeneration,
});

/** An own log whose run stopped on an approval: paused, still unsettled. */
const pausedLog = `${unsettledLog}${JSON.stringify(lifecycleRow(2, 'paused'))}\n`;

describe('host attachment regression harness (HA2 rows)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /* Row 3 (U7): a writer reopen mints a new generation. On T4 the read went `lost` and every command gate closed until
   * a re-read; a local placement's read is the file's, so a new writer is only the overlay's next deltas. */
  it('row 3: keeps the chat read and caught up across a writer reopen', async () => {
    const host = overlayHost(desktopAgentHostId);
    const chat = open(createStore(createDisk({ [ownLog]: unsettledLog })), host.connect);
    const seen: Array<readonly [string, boolean, string | undefined]> = [];
    const unsubscribe = chat.store.subscribeProjection(chatId, () => {
      const projection = chat.store.getProjection(chatId);
      seen.push([
        chat.store.getAttachmentStatus(chatId),
        projection !== undefined && selectCaughtUp(projection),
        chat.store.getAttachedHostId(chatId),
      ]);
    });
    try {
      await vi.waitFor(() => {
        expect(chat.store.getAttachedHostId(chatId)).toBe('desktop');
      }, coldBound);
      seen.length = 0;
      host.push({
        type: 'text-start',
        chatId,
        runId,
        messageId: testMessageId('assistant_1'),
        contentIndex: 0,
        sourceGeneration: 'writer-a',
      });
      host.push(delta('before ', 'writer-a'));
      host.push(delta('after', 'writer-b'));
      await vi.waitFor(() => {
        expect(chat.text()).toContain('after');
        // WP-06 publishes a live-only change from the next frame, after the text is readable.
        expect(seen.length).toBeGreaterThan(0);
      }, coldBound);
      expect(seen.every((entry) => entry[0] === 'attached' && entry[1] && entry[2] === 'desktop')).toBe(true);
    } finally {
      unsubscribe();
      chat.close();
    }
  });

  /* Row 4 (U4, U5): leadership taken mid-read. A local chat reads no host, so a fenced host neither hides it cold nor
   * freezes it warm, and the chat's read keeps its authority. */
  it('row 4: shows the chat cold and keeps it warm while leadership is taken', async () => {
    const host = overlayHost();
    const chat = open(createStore(createDisk({ [ownLog]: recordedTurn })), host.connect);
    try {
      await vi.waitFor(() => {
        expect(chat.text()).toContain(recordedText);
        expect(host.connect).toHaveBeenCalled();
      }, coldBound);
      host.end(Object.assign(new Error('Leadership moved.'), { code: 'LEADERSHIP_LOST' }));
      await Promise.resolve();
      expect(chat.text()).toContain(recordedText);
      expect(chat.store.getAttachmentStatus(chatId)).toBe('attached');
    } finally {
      chat.close();
    }
  });

  /* Row 16 (AR3-4, AR4-7): "Reconnecting…" only on a transient cause fact, never on a healthy run or an idle chat. */
  it('row 16: says nothing on a 30 s tool call, an approval wait or an idle chat whose overlay is down', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const cases = [
      { log: unsettledLog, connect: overlayHost().connect, wait: 30_000 }, // A live run quiet for 30 s
      { log: pausedLog, connect: deadHost('PEER_GONE'), wait: 5000 }, // An approval wait, overlay down
      { log: recordedTurn, connect: deadHost('PEER_GONE'), wait: 5000 }, // An idle chat, overlay down
      { log: unsettledLog, connect: deadHost('PEER_GONE'), wait: 5000 }, // A cold open whose first connect fails
      { log: unsettledLog, connect: deadHost('WORKER_LOAD_FAILED'), wait: 5000 }, // A terminal cause (R9)
    ];
    for (const { log, connect, wait } of cases) {
      const chat = open(createStore(createDisk({ [ownLog]: log })), connect);
      try {
        // oxlint-disable-next-line no-await-in-loop -- each case runs alone on the shared fake clock.
        await vi.waitFor(() => {
          expect(chat.store.getAttachmentStatus(chatId)).toBe('attached');
        }, coldBound);
        // oxlint-disable-next-line no-await-in-loop -- as above.
        await vi.advanceTimersByTimeAsync(wait);
        expect(chat.store.isReconnecting(chatId)).toBe(false);
      } finally {
        chat.close();
      }
    }
  });

  /** A host whose overlay subscribes once, then is lost with `code` and fails every dial after. */
  const lostAfterSubscribing = (code: string) => {
    const host = overlayHost();
    const connect = vi.fn(async (): Promise<AgentHostClient> => {
      throw Object.assign(new Error(`Host unavailable (${code})`), { code });
    });
    connect.mockImplementationOnce(host.connect);
    return {
      connect,
      subscribed: host.subscribed,
      released: host.released,
      lose: () => host.end(Object.assign(new Error('lost'), { code })),
    };
  };

  /* A coded terminal cause (a `never` code; the agent host's code not loading, R9's `hostLoadFailure`) has its own
   * residual: no cue. A transient one in the same steps does show it, so the loss is proven to land. */
  it.each([
    ['WIRE_VERSION_UNSUPPORTED', false],
    ['WORKER_LOAD_FAILED', false],
    ['PEER_GONE', true],
  ] as const)('row 16: a subscribed overlay lost with %s shows the cue: %s', async (code, cue) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const host = lostAfterSubscribing(code);
    const chat = open(createStore(createDisk({ [ownLog]: unsettledLog })), host.connect);
    try {
      await vi.waitFor(() => {
        expect(host.subscribed()).toBe(true);
        expect(chat.store.getAttachmentStatus(chatId)).toBe('attached');
      }, coldBound);
      expect(host.released()).toBe(false);
      host.lose();
      await vi.advanceTimersByTimeAsync(5000);
      /* The loss landed: the store let the overlay go. */
      expect(host.released()).toBe(true);
      expect(chat.store.isReconnecting(chatId)).toBe(cue);
    } finally {
      chat.close();
    }
  });

  /* D6, D7: a change of holder on a relaying worker re-sends the new holder's tail on the stream that is already open,
   * and the attachment's own resubscription follows no loss. Neither ends the stream, so neither starts the cue. */
  const block = {
    chatId,
    runId,
    messageId: testMessageId('assistant_1'),
    contentIndex: 0,
    sourceGeneration: 'writer-a',
  };

  it('should show a holder change on the open stream once, with no loss and no "Reconnecting…"', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const host = overlayHost();
    const chat = open(createStore(createDisk({ [ownLog]: unsettledLog })), host.connect);
    try {
      await vi.waitFor(() => {
        expect(host.subscribed()).toBe(true);
        expect(chat.store.getAttachmentStatus(chatId)).toBe('attached');
      }, coldBound);
      const dials = host.connect.mock.calls.length;
      host.push({ type: 'text-start', ...block });
      host.push({ type: 'text-delta', ...block, delta: 'Relayed ' });
      // The holder changes: the relay asks the new holder and delivers its tail before relaying again.
      host.push({ type: 'text-start', ...block, sourceGeneration: 'writer-b' });
      host.push({ type: 'text-delta', ...block, sourceGeneration: 'writer-b', delta: 'Relayed text', offset: 0 });
      host.push({ type: 'text-delta', ...block, sourceGeneration: 'writer-b', delta: ' continues' });
      await vi.waitFor(() => {
        expect(chat.text()).toContain('Relayed text continues');
      }, coldBound);
      expect(chat.text()).not.toContain('Relayed Relayed');
      await vi.advanceTimersByTimeAsync(reconnectingCueMilliseconds + 100);
      expect(chat.store.isReconnecting(chatId)).toBe(false);
      expect(chat.store.getAttachmentStatus(chatId)).toBe('attached');
      expect(host.connect).toHaveBeenCalledTimes(dials);
      expect(host.released()).toBe(false);
    } finally {
      chat.close();
    }
  });

  it('should resubscribe for an unanchored block with no loss and no "Reconnecting…"', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const host = overlayHost();
    const chat = open(createStore(createDisk({ [ownLog]: unsettledLog })), host.connect);
    try {
      await vi.waitFor(() => {
        expect(host.subscribed()).toBe(true);
        expect(chat.store.getAttachmentStatus(chatId)).toBe('attached');
      }, coldBound);
      const dials = host.connect.mock.calls.length;
      host.push({ type: 'text-delta', ...block, delta: 'middle of a block' });
      expect(host.released()).toBe(true);
      expect(chat.text()).not.toContain('middle of a block');
      await vi.advanceTimersByTimeAsync(reconnectingCueMilliseconds + 100);
      expect(chat.store.isReconnecting(chatId)).toBe(false);
      expect(chat.store.getAttachmentStatus(chatId)).toBe('attached');
      expect(host.connect).toHaveBeenCalledTimes(dials);
      // The new subscription's tail shows the block once.
      host.push({ type: 'text-start', ...block });
      host.push({ type: 'text-delta', ...block, delta: 'the middle of a block', offset: 0 });
      await vi.waitFor(() => {
        expect(chat.text()).toContain('the middle of a block');
      }, coldBound);
    } finally {
      chat.close();
    }
  });

  it('should say "Reconnecting…" once a subscribed overlay has waited its debounce, and not before', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const host = lostAfterSubscribing('PEER_GONE');
    const chat = open(createStore(createDisk({ [ownLog]: unsettledLog })), host.connect);
    try {
      await vi.waitFor(() => {
        expect(host.subscribed()).toBe(true);
        expect(chat.store.getAttachmentStatus(chatId)).toBe('attached');
      }, coldBound);
      host.lose();
      expect(chat.store.isReconnecting(chatId)).toBe(false);
      await vi.advanceTimersByTimeAsync(reconnectingCueMilliseconds + 100);
      expect(chat.store.isReconnecting(chatId)).toBe(true);
    } finally {
      chat.close();
    }
  });
});

/* Successors (testing §14): each behaviour HA2 deleted state for now comes from the own source. */
describe('HA2 successors: a local placement keeps no attachment state', () => {
  /* The store loads the own source lazily; a cold import resolves in real time, after a test's fake advance. */
  beforeAll(async () => {
    await import('#services/chat-own-segment-source.js');
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /* Replaces "should leave the live connection lost": the status of a local chat is its file read, not its host's. */
  it.each(['PEER_GONE', 'WORKER_LOAD_FAILED'] as const)(
    'should read a local chat as read from its own file while its host fails %s',
    async (code) => {
      const connect = vi.fn(deadHost(code));
      const chat = open(createStore(createDisk({ [ownLog]: recordedTurn })), connect);
      try {
        await vi.waitFor(() => {
          expect(chat.text()).toContain(recordedText);
          expect(connect).toHaveBeenCalled();
        }, coldBound);
        await Promise.resolve();
        expect(chat.store.getAttachmentStatus(chatId)).toBe('attached');
        expect(chat.store.historicalUsageReady(chatId, projectId)).toBe(true);
      } finally {
        chat.close();
      }
    },
  );

  /* D17's local branch is deleted: a lost overlay is started again by the next own read, not by a backoff timer. */
  it('should not dial a lost overlay again on a timer while nothing wakes the own source', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const connect = vi.fn(deadHost('PEER_GONE'));
    const chat = open(createStore(createDisk({ [ownLog]: recordedTurn })), connect);
    try {
      await vi.waitFor(() => {
        expect(chat.text()).toContain(recordedText);
        expect(connect).toHaveBeenCalled();
      }, coldBound);
      /* Past D17's whole backoff (250 ms doubling to 30 s): nothing dials the overlay again on its own. */
      await vi.advanceTimersByTimeAsync(1000);
      const dialed = connect.mock.calls.length;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(connect).toHaveBeenCalledTimes(dialed);
    } finally {
      chat.close();
    }
  });

  /* The own reads of an unsettled run poll at 1 Hz; the redial backoff (250 ms doubling to 30 s) paces the dials. */
  it('should start a lost overlay again on the own reads of an unsettled run, backing off', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const connect = vi.fn(deadHost('PEER_GONE'));
    const chat = open(createStore(createDisk({ [ownLog]: unsettledLog })), connect);
    try {
      await vi.waitFor(() => {
        expect(connect).toHaveBeenCalled();
      }, coldBound);
      const before = connect.mock.calls.length;
      await vi.advanceTimersByTimeAsync(3500);
      expect(connect.mock.calls.length).toBeGreaterThan(before);
      /* A minute of 1 Hz reads dials about eight times (0.25, 0.5, 1, 2, 4, 8, 16, 30 s apart), not sixty. */
      await vi.advanceTimersByTimeAsync(60_000);
      expect(connect.mock.calls.length).toBeLessThanOrEqual(12);
      const settled = connect.mock.calls.length;
      await vi.advanceTimersByTimeAsync(20_000);
      expect(connect.mock.calls.length - settled).toBeLessThanOrEqual(1);
    } finally {
      chat.close();
    }
  });

  /* A revocation that closes the first connection while the store still decides the placement: the placement is local,
   * so the close is a loss of the overlay, and the own reads of the unsettled run start it again. */
  it('should start the overlay again when its connection closes while a local placement is decided', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const host = overlayHost();
    const connect = vi.fn(host.connect);
    connect.mockImplementationOnce(async () => {
      /* The store hands the attachment the connection it dialled, close events included. */
      return Object.assign(await host.connect(), {
        onClose: (handler: (info: RemoteCloseInfo) => void) => {
          queueMicrotask(() => {
            handler({ code: 4003, reason: 'device revoked' });
          });
          return () => undefined;
        },
      });
    });
    const chat = open(createStore(createDisk({ [ownLog]: unsettledLog })), connect);
    try {
      await vi.waitFor(() => {
        expect(connect).toHaveBeenCalled();
      }, coldBound);
      await vi.advanceTimersByTimeAsync(3500);
      expect(connect.mock.calls.length).toBeGreaterThan(1);
      await vi.waitFor(() => {
        expect(host.subscribed()).toBe(true);
      }, coldBound);
    } finally {
      chat.close();
    }
  });

  /* A host that subscribes and drops at once never holds overlayHeldMilliseconds, so it still backs off. */
  it('should back off a host whose overlay subscribes and drops at once', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const connect = vi.fn(
      async () =>
        ({
          hostCommand: vi.fn(
            async () =>
              new Promise<never>(() => {
                /* The settler's `attach` is never answered. */
              }),
          ),
          catchUp: writerOwnedCatchUp,
          read: vi.fn(),
          subscribe: vi.fn(() => vi.fn()),
          subscribeLive: (_chatId: string, _next: unknown, onEnded?: (error?: unknown) => void) => {
            queueMicrotask(() => onEnded?.(Object.assign(new Error('dropped'), { code: 'PEER_GONE' })));
            return vi.fn();
          },
          close: vi.fn(async () => undefined),
        }) as unknown as AgentHostClient,
    );
    const chat = open(createStore(createDisk({ [ownLog]: unsettledLog })), connect);
    try {
      await vi.waitFor(() => {
        expect(connect).toHaveBeenCalled();
      }, coldBound);
      await vi.advanceTimersByTimeAsync(60_000);
      /* The settler's `attach` also dials; the overlay alone backs off to a handful, not sixty. */
      expect(connect.mock.calls.length).toBeLessThanOrEqual(16);
    } finally {
      chat.close();
    }
  });

  /* WP-12's borrowed command client: a local chat keeps no attachment status, so its overlay's subscription decides
   * whether a command borrows the overlay's connection or dials its own. */
  it.each([
    ['send a command on the subscribed overlay client', false],
    ['not send a command on the client of an overlay that was lost', true],
  ] as const)('should %s', async (_name, lose) => {
    const host = overlayHost(desktopAgentHostId);
    const store = createStore(createDisk({ [ownLog]: unsettledLog }));
    const unpublish = store.publishProjectHostConnector(projectId, host.connect, {
      placement: async () => ({ hostId: desktopAgentHostId }),
    });
    const unobserve = store.observe(chatId, projectId);
    store.acquire(chatId, projectId);
    try {
      await vi.waitFor(() => {
        expect(host.subscribed()).toBe(true);
      }, coldBound);
      const overlay = (await host.connect.mock.results[0]?.value) as AgentHostClient;
      if (lose) {
        host.end(Object.assign(new Error('gone'), { code: 'PEER_GONE' }));
        await vi.waitFor(() => {
          expect(host.released()).toBe(true);
        });
        await Promise.resolve();
      }
      const sentBefore = vi.mocked(overlay.hostCommand).mock.calls.length;
      await store.cancelProjectedRun(chatId);
      expect(vi.mocked(overlay.hostCommand).mock.calls.length - sentBefore).toBe(lose ? 0 : 1);
    } finally {
      store.release(chatId);
      unobserve();
      unpublish();
    }
  });

  /* `getAttachedHostId` no longer reads the attachment state: a local chat's connected placement outlives an overlay
   * loss, so approvals and the sign-in card keep the run's host (U7). */
  it('should keep the connected placement of a local chat across an overlay loss', async () => {
    const host = overlayHost(desktopAgentHostId);
    const chat = open(createStore(createDisk({ [ownLog]: unsettledLog })), host.connect);
    try {
      await vi.waitFor(() => {
        expect(chat.store.getAttachedHostId(chatId)).toBe('desktop');
      }, coldBound);
      host.end(Object.assign(new Error('gone'), { code: 'PEER_GONE' }));
      await Promise.resolve();
      expect(chat.store.getAttachedHostId(chatId)).toBe('desktop');
      expect(chat.store.getAttachmentStatus(chatId)).toBe('attached');
    } finally {
      chat.close();
    }
  });
});

// ===========================================================================
// Stand-in controls (green): each red row fails for its documented reason
// ===========================================================================

describe('host attachment harness stand-ins (HA0 controls)', () => {
  it('should show the recorded turn once a live host answers the read', async () => {
    const chat = open(createStore(createDisk({ [ownLog]: recordedTurn })), liveHost(recordedRows));
    try {
      await vi.waitFor(() => {
        expect(chat.text()).toContain(recordedText);
      }, coldBound);
    } finally {
      chat.close();
    }
  });

  /* Row 5 (U1) is green on T4 at this tier: a failed segment scan does not hide the own turn a host answered. */
  it('should show the own turn a live host answered while the segment scan fails', async () => {
    const disk = createDisk({ [ownLog]: recordedTurn }, new Set([`${chatDirectory}/events`]));
    const chat = open(createStore(disk), liveHost(recordedRows));
    try {
      await vi.waitFor(() => {
        expect(chat.text()).toContain(recordedText);
      }, coldBound);
    } finally {
      chat.close();
    }
  });

  it('should connect a silent host whose read never answers, and send no command for a settled log', async () => {
    const commands: HostCommand[] = [];
    const connect = vi.fn(
      silentHost((command) => {
        commands.push(command);
      }),
    );
    const chat = open(createStore(createDisk({ [ownLog]: recordedTurn })), connect);
    try {
      await vi.waitFor(() => {
        expect(chat.text()).toContain(recordedText);
      }, coldBound);
      expect(connect).toHaveBeenCalled();
      expect(commands).toEqual([]);
    } finally {
      chat.close();
    }
  });
});

// ===========================================================================
// Sink calls (HA0 telemetry, green)
// ===========================================================================

describe('host attachment reporting (HA0)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('should report own.rewrite with its reason when a host answer resets the own projection', async () => {
    const report = vi.spyOn(chatReadReporter, 'report');
    const chat = open(
      createStore(createDisk({})),
      silentHost(() => undefined),
    );
    try {
      chat.store.receiveHostReadAnswer(chatId, { status: 'refused', reason: 'cursor-ahead' });

      expect(report.mock.calls.filter(([code]) => code === 'own.rewrite')).toEqual([
        ['own.rewrite', expect.objectContaining({ chatId, tags: { reason: 'cursor-ahead' } })],
      ]);
    } finally {
      chat.close();
    }
  });

  it('should report a cold, hidden chat once, only after the loss outlasts its bound', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const report = vi.spyOn(chatReadReporter, 'report');
    /* One per occurrence (the session), as the reporter sends them: a loss that outlasts a second bound under the
     * runner's real time calls again for the same session, which the reporter drops. */
    const coldHidden = (): unknown[] => [
      ...new Map(
        report.mock.calls
          .filter(([code]) => code === 'chat.read.cold-hidden')
          .map(([, observation]) => [observation.occurrence, observation] as const),
      ).values(),
    ];
    /* Nothing of the chat on this device's disk, so it keeps the host read, which the dead host loses. */
    const chat = open(createStore(createDisk({})), deadHost('PEER_GONE'));
    try {
      await vi.waitFor(() => {
        expect(chat.store.getAttachmentStatus(chatId)).toBe('lost');
      }, coldBound);
      expect(coldHidden()).toEqual([]);

      /* Past the bound, through several retried losses: one report. */
      await vi.advanceTimersByTimeAsync(chatReadLossBoundMilliseconds * 2);

      expect(coldHidden()).toEqual([expect.objectContaining({ chatId, tags: { reason: 'PEER_GONE' } })]);
    } finally {
      chat.close();
    }
  });
});

// ===========================================================================
// HA3: the remote read loop
// ===========================================================================

describe('remote read loop (HA3)', () => {
  /** A remote host the test can close with a code; the read attaches on an empty batch. */
  const closableHost = () => {
    let close: ((info: { code: number; reason?: string }) => void) | undefined;
    let ended: ((error?: unknown) => void) | undefined;
    const emptyBatch: ReadAnswer = {
      status: 'batch',
      sourceHealth: { historyIntact: true, newerHistory: false, quarantined: false },
      sourceGeneration: 'writer-1',
      chatId,
      cursor: 0,
      nextCursor: 0,
      endCursor: 0,
      events: [],
    };
    const connect = vi.fn(
      async (): Promise<AgentHostClient> =>
        ({
          hostCommand: vi.fn(),
          catchUp: writerOwnedCatchUp,
          read: vi.fn(async () => emptyBatch),
          subscribe: (...parameters: Parameters<AgentHostClient['subscribe']>) => {
            ended = parameters[2];
            queueMicrotask(() => parameters[3]?.(emptyBatch));
            return vi.fn();
          },
          onClose: (handler: (info: { code: number; reason?: string }) => void) => {
            close = handler;
            return () => undefined;
          },
          close: vi.fn(async () => undefined),
        }) as unknown as AgentHostClient,
    );
    return {
      connect,
      closeWith: (info: { code: number; reason?: string }) => {
        close?.(info);
        ended?.(new Error('Channel closed'));
      },
    };
  };

  it('should hold R6 from a revocation until a read attaches, while the attachment keeps retrying', async () => {
    const host = closableHost();
    /* Nothing of the chat on this device's disk, so it keeps the host read. */
    const chat = open(createStore(createDisk({})), host.connect);
    try {
      await vi.waitFor(() => {
        expect(chat.store.getAttachmentStatus(chatId)).toBe('attached');
      }, coldBound);
      expect(chat.store.getRemoteResidual(chatId)).toBeUndefined();
      const dials = host.connect.mock.calls.length;

      host.closeWith({ code: 4003, reason: 'device revoked' });

      expect(chat.store.getRemoteResidual(chatId)).toBe('R6');
      /* R6 outranks R1: the line asks for pairing, not for the computer to come back online. */
      expect(chat.store.getUnreachableComputer(chatId)).toBeUndefined();
      /* The same attachment dials again on its backoff; the store starts no attachment of its own. */
      await vi.waitFor(() => {
        expect(host.connect.mock.calls.length).toBe(dials + 1);
      }, coldBound);
      await vi.waitFor(() => {
        expect(chat.store.getRemoteResidual(chatId)).toBeUndefined();
      }, coldBound);
    } finally {
      chat.close();
    }
  });

  /* HA5 (R9-HIDDEN): R9 holds only while the host's code fails to load; the read that attaches retires its card. */
  it('should drop R9 once a remote read attaches after the host code failed to load', async () => {
    const host = closableHost();
    const chat = open(createStore(createDisk({})), host.connect);
    const session = chat.store.acquire(chatId, projectId);
    const persistedCode = () => session.persistenceActorRef.getSnapshot().context.persistedError?.code;
    /* Every code the chat saved: the reattach can retire R9's card before a poll would see it. */
    const saved: Array<string | undefined> = [];
    const watch = session.persistenceActorRef.subscribe(() => saved.push(persistedCode()));
    try {
      await vi.waitFor(() => {
        expect(chat.store.getAttachmentStatus(chatId)).toBe('attached');
      }, coldBound);
      host.connect.mockRejectedValueOnce(
        Object.assign(new Error('The agent host worker did not load.'), { code: 'WORKER_LOAD_FAILED' }),
      );

      host.closeWith({ code: 1008, reason: 'route peer did not connect' });

      await vi.waitFor(() => {
        expect(saved).toContain('WORKER_LOAD_FAILED');
      }, coldBound);
      await vi.waitFor(() => {
        expect(chat.store.getAttachmentStatus(chatId)).toBe('attached');
        expect(persistedCode()).toBeUndefined();
      }, coldBound);
    } finally {
      watch.unsubscribe();
      chat.store.release(chatId);
      chat.close();
    }
  });

  it('should keep an unrelated saved error when a remote read attaches', async () => {
    const host = closableHost();
    const chat = open(createStore(createDisk({})), host.connect);
    const session = chat.store.acquire(chatId, projectId);
    const refusedSend = {
      category: 'generic',
      title: 'Your message wasn’t sent.',
      message: 'Your message wasn’t sent.',
      code: 'WIRE_VERSION_UNSUPPORTED',
      requestId: 'cmd_send',
    } as const;
    try {
      await vi.waitFor(() => {
        expect(chat.store.getAttachmentStatus(chatId)).toBe('attached');
      }, coldBound);
      session.persistenceActorRef.send({ type: 'setPersistedError', error: refusedSend });
      const dials = host.connect.mock.calls.length;

      host.closeWith({ code: 1008, reason: 'route peer did not connect' });

      await vi.waitFor(() => {
        expect(host.connect.mock.calls.length).toBe(dials + 1);
        expect(chat.store.getAttachmentStatus(chatId)).toBe('attached');
      }, coldBound);
      expect(session.persistenceActorRef.getSnapshot().context.persistedError).toMatchObject({
        code: refusedSend.code,
      });
    } finally {
      chat.store.release(chatId);
      chat.close();
    }
  });

  it('should keep the peerless reap transient: no R6', async () => {
    const host = closableHost();
    const chat = open(createStore(createDisk({})), host.connect);
    try {
      await vi.waitFor(() => {
        expect(chat.store.getAttachmentStatus(chatId)).toBe('attached');
      }, coldBound);

      host.closeWith({ code: 1008, reason: 'route peer did not connect' });

      expect(chat.store.getAttachmentStatus(chatId)).toBe('lost');
      expect(chat.store.getRemoteResidual(chatId)).toBeUndefined();
    } finally {
      chat.close();
    }
  });

  /* HA5 (I6): R1 waits out the HA3 retry's own window, so a brief loss never flashes the line. */
  it('should show R1 only once a remote read has stayed lost for the cue’s bound', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const host = closableHost();
    const chat = open(createStore(createDisk({})), host.connect);
    try {
      await vi.waitFor(() => {
        expect(chat.store.getAttachmentStatus(chatId)).toBe('attached');
      }, coldBound);
      host.connect.mockRejectedValue(new Error('That computer is off.'));

      host.closeWith({ code: 1008, reason: 'route peer did not connect' });

      expect(chat.store.getAttachmentStatus(chatId)).toBe('lost');
      expect(chat.store.getUnreachableComputer(chatId)).toBeUndefined();
      await vi.advanceTimersByTimeAsync(reconnectingCueMilliseconds - 100);
      expect(chat.store.getUnreachableComputer(chatId)).toBeUndefined();
      await vi.advanceTimersByTimeAsync(200);
      /* The latest turns are on a computer this device cannot read now; no host id, so no name to give. */
      expect(chat.store.getUnreachableComputer(chatId)).toEqual({ hostId: undefined });
    } finally {
      chat.close();
      vi.useRealTimers();
    }
  });

  it('should never show R1 for a loss the retry heals within the bound', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const host = closableHost();
    const chat = open(createStore(createDisk({})), host.connect);
    const seen: unknown[] = [];
    const unsubscribe = chat.store.subscribeProjection(chatId, () => {
      seen.push(chat.store.getUnreachableComputer(chatId));
    });
    try {
      await vi.waitFor(() => {
        expect(chat.store.getAttachmentStatus(chatId)).toBe('attached');
      }, coldBound);

      host.closeWith({ code: 1008, reason: 'route peer did not connect' });
      expect(chat.store.getAttachmentStatus(chatId)).toBe('lost');
      await vi.waitFor(() => {
        expect(chat.store.getAttachmentStatus(chatId)).toBe('attached');
      }, reconnectingCueMilliseconds - 100);
      await vi.advanceTimersByTimeAsync(reconnectingCueMilliseconds + 100);

      expect(seen.filter((value) => value !== undefined)).toEqual([]);
      expect(chat.store.getUnreachableComputer(chatId)).toBeUndefined();
    } finally {
      unsubscribe();
      chat.close();
      vi.useRealTimers();
    }
  });
});

// ===========================================================================
// Working copies (project identity W5, audit row 22)
// ===========================================================================

describe('host command answers per working copy (project identity W5, audit row 22)', () => {
  /* The store loads the own source lazily; a cold import resolves in real time, past this row's fake steps. */
  beforeAll(async () => {
    await import('#services/chat-own-segment-source.js');
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('should wake the own source of the copy a command was sent for, not the copy opened last', async () => {
    /* Fake timers hold the 1 Hz own reads of the open run still: only a command answer reads the file again. */
    vi.useFakeTimers();
    const copies = [routeKeyFixture('copy_alpha'), routeKeyFixture('copy_bravo')] as const;
    const logOf = (copy: string): string => `/projects/${copy}/.tau/chats/${chatId}/events.jsonl`;
    const disk = createDisk({ [logOf(copies[0])]: unsettledLog, [logOf(copies[1])]: unsettledLog });
    const readFile = vi.spyOn(disk, 'readFile');
    const readsOf = (copy: string): number => readFile.mock.calls.filter(([path]) => path === logOf(copy)).length;
    const store = createStore(disk);
    const closes = copies.map((copy) => {
      const unpublish = store.publishProjectHostConnector(
        copy,
        silentHost((command) => ({
          status: 'applied',
          effect: 'durable',
          commandId: command.commandId,
          cursor: Number.MAX_SAFE_INTEGER,
        })),
      );
      const unobserve = store.observe(chatId, copy);
      const session = store.acquire(chatId, copy);
      return () => {
        store.release(session.key);
        unobserve();
        unpublish();
      };
    });
    const inA = { routeKey: copies[0], chatId };
    try {
      const runOf = (copy: string) => store.getProjection({ routeKey: copy, chatId })?.ledger.currentRunId;
      for (let step = 0; step < 50 && (runOf(copies[0]) === undefined || runOf(copies[1]) === undefined); step++) {
        // oxlint-disable-next-line no-await-in-loop -- each step lets the own reads settle.
        await vi.advanceTimersByTimeAsync(10);
      }
      expect(runOf(copies[0])).toBe(runId);
      expect(selectCaughtUp(store.getProjection(inA)!)).toBe(true);
      await vi.advanceTimersByTimeAsync(10);
      const before = { a: readsOf(copies[0]), b: readsOf(copies[1]) };
      /* Copy B was opened last; a steer sent for copy A must reach copy A's own source with its answer. */
      expect(await store.steerProjectedRun(inA, 'steer copy A')).toBe(true);
      await vi.advanceTimersByTimeAsync(10);
      expect(readsOf(copies[0])).toBeGreaterThan(before.a);
      expect(readsOf(copies[1])).toBe(before.b);
    } finally {
      for (const close of closes) {
        close();
      }
    }
  });
});
