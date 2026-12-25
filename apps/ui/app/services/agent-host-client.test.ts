// @vitest-environment node
/**
 * The page side of the resident agent-host worker (W6 RH-S8–RH-S10): one worker per document, driven over a control
 * channel, with one agent-wire stream per client. The fake worker speaks the real control protocol and serves each
 * stream with `serveAgentChannel` over a scripted launcher.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { writerOwnedCatchUp } from '#machines/chat-projection.fixture.js';
import type { FileSystemBridgeConnection } from '@taucad/fs-bridge';
import type { SourceLiveEvent, AgentLogEvent, ChannelServerHandle, HostRunSnapshot } from '@taucad/agent-host';
import { serveAgentWorkerChannel } from '@taucad/agent-host/channel-client';
import { serveAgentChannel } from '@taucad/agent-host/launcher';
import type { AgentLauncher } from '@taucad/agent-host/launcher';
import {
  agentWireVersion,
  chatIdSchema,
  startCommandIdOf,
  interruptIdSchema,
  storedRunIdSchema,
} from '@taucad/agent-host/wire';
import type {
  CatchUpFrame,
  ChatId,
  CommandAnswer,
  HostCommand,
  ReadAnswer,
  ReadInput,
  RunId,
} from '@taucad/agent-host/wire';
import {
  createBrowserAgentHostClient,
  getBrowserAgentHostCapability,
  probeBrowserAgentHostCapability,
  retainBrowserAgentHostProject,
  residentAgentWorker,
} from '#services/agent-host-client.js';
import type { AgentHostWorkerProtocol } from '#workers/agent-host.contract.js';
import { agentHostWorkerProtocolSchemas, parseAgentHostWorkerConnect } from '#workers/agent-host.contract.js';
import { testChatId, testCommandId, testMessageId, testRunId, testTurnId } from '#services/agent-ids.fixture.js';
import { routeKeyFixture, routeKeyOrigins } from '#machines/route-key.fixture.js';
import { checkoutIdSchema } from '@taucad/project-core/checkout-id';
import type { WorkingCopyId } from '@taucad/project-core/project-id';
import { storedProjectIdSchema } from '@taucad/project-core/stored-project-id';

/* The route keys of two copies, set for each way a row's key came to be: a migrated copy's key is its project id. */
let projectOne: WorkingCopyId;
let projectTwo: WorkingCopyId;

/* The page the session read watches: the client watches one document for as long as its module lives, so the suite shares
 * one. */
const page = Object.assign(new EventTarget(), { visibilityState: 'visible' as DocumentVisibilityState });

/* R21: the session the default principal reads, as the auth client answers it; `$sessionSignal` is the atom it toggles
 * on a sign-in, a sign-out or a session change. */
const auth = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  return {
    getSession: vi.fn<() => Promise<unknown>>(),
    signal: {
      listen: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    changeSession: () => {
      for (const listener of listeners) {
        listener();
      }
    },
  };
});
vi.mock('#lib/auth-client.js', () => ({
  authClient: { getSession: auth.getSession, $store: { atoms: { $sessionSignal: auth.signal } } },
}));

type FakeRequest = { readonly name: string; readonly args: Record<string, unknown> };
type ErrorListener = (event: ErrorEvent) => void;

/** An answer that never comes. */
const hang = async (): Promise<never> =>
  new Promise(() => {
    /* Never settles. */
  });

const lifecycleRow = (sequence: number, runId: string, state: HostRunSnapshot['state']): AgentLogEvent => ({
  version: 1,
  type: 'run.lifecycle',
  leaderEpoch: 'epoch-1',
  sequence,
  recordedAt: '2026-09-01T00:00:00.000Z',
  runId: storedRunIdSchema.parse(runId),
  state,
});

/** Every `MessagePort` inside a frame, so a relay can transfer them on. */
const portsIn = (value: unknown, found: MessagePort[] = []): MessagePort[] => {
  if (value instanceof MessagePort) {
    found.push(value);
  } else if (typeof value === 'object' && value !== null) {
    for (const nested of Object.values(value)) {
      portsIn(nested, found);
    }
  }
  return found;
};

/**
 * A resident worker speaking the control protocol. Its control port passes through a gate a test can close, which
 * stands for a frozen worker: frames wait, and keepalives stop reaching the page.
 */
class FakeResidentWorker {
  public deferRunCompletion = false;
  /** Holds every `release` answer until it resolves, as a host draining its runs does (T3). */
  public holdRelease: Promise<void> | undefined;
  /** Holds the answer to the next `connect` until it resolves, judged against the hosts registered then. */
  public holdNextConnect: Promise<void> | undefined;
  public dropRunningAttach = false;
  public readonly refusals = new Map<
    string,
    { readonly code: string; readonly message: string; readonly details?: Record<string, unknown> }
  >();

  public readonly requests: FakeRequest[] = [];
  public readonly terminate = vi.fn(() => {
    this.control?.dispose('terminated');
    for (const stream of this.streams) {
      stream.dispose('terminated');
    }
  });

  public readonly postMessage = vi.fn((value: unknown, _transfer?: Transferable[]) => {
    const connection = parseAgentHostWorkerConnect(value);
    const inner = new MessageChannel();
    this.relay(connection.port, inner.port1);
    this.relay(inner.port1, connection.port);
    this.control = serveAgentWorkerChannel<AgentHostWorkerProtocol>(inner.port2, {
      sessionKey: connection.sessionId,
      protocolSchemas: agentHostWorkerProtocolSchemas,
      hello: { wire: agentWireVersion, build: 'fake' },
      keepaliveInterval: 200,
      impl: {
        // oxlint-disable-next-line eslint/max-params -- @taucad/rpc ChannelServer callback contract.
        call: async (_context, name, args) => {
          const result = this.onControl(name, args as unknown as Record<string, unknown>);
          return result as AgentHostWorkerProtocol['calls'][typeof name]['result'];
        },
        listen: () => {
          throw new Error('The control channel has no streams.');
        },
      },
    });
  });

  public holdNextProvide: Promise<void> | undefined;
  /** The next provide refuses with this code and registers no host, as a host that failed to open does. */
  public failNextProvide: string | undefined;

  private frozen = false;
  private readonly held: Array<() => void> = [];
  private control: ChannelServerHandle<AgentHostWorkerProtocol> | undefined;
  private readonly streams = new Set<ReturnType<typeof serveAgentChannel>>();
  private readonly hosts = new Map<string, string>();
  /** Hosts whose release is held: still draining, so still rebridgeable. */
  private readonly draining = new Set<string>();
  private errorListener: ErrorListener | undefined;
  private readonly rows = new Map<string, AgentLogEvent[]>();
  private readonly waiters = new Set<() => void>();
  private readonly liveControllers = new Set<{
    readonly chatId: string;
    readonly controller: ReadableStreamDefaultController<SourceLiveEvent>;
  }>();

  private readonly pendingLive: SourceLiveEvent[] = [];
  private readonly snapshots = new Map<string, HostRunSnapshot>();

  public addEventListener(_type: 'error', listener: ErrorListener): void {
    this.errorListener = listener;
  }

  public removeEventListener(_type: 'error', listener: ErrorListener): void {
    if (this.errorListener === listener) {
      this.errorListener = undefined;
    }
  }

  /** A bare Worker `error` event, with neither message nor error: the worker's script did not load (FP10). */
  public raiseBareError(): void {
    this.errorListener?.(new Event('error') as ErrorEvent);
  }

  /** A Worker `error` event: an uncaught exception in a worker that is still running (D-088). */
  public raiseError(message = 'uncaught'): void {
    this.errorListener?.({ message } as ErrorEvent);
  }

  /** Register a host the page did not provide, as a newer incarnation from elsewhere would be. */
  public registerHost(projectId: string, hostId: string): void {
    this.hosts.set(projectId, hostId);
  }

  public freeze(): void {
    this.frozen = true;
  }

  public thaw(): void {
    this.frozen = false;
    for (const deliver of this.held.splice(0)) {
      deliver();
    }
  }

  public emitLive(event: SourceLiveEvent): void {
    const listening = [...this.liveControllers].filter((entry) => entry.chatId === event.chatId);
    if (listening.length === 0) {
      this.pendingLive.push(event);
      return;
    }
    for (const { controller } of listening) {
      controller.enqueue(event);
    }
  }

  public complete(chatId: string, append = true): void {
    const current = this.snapshots.get(chatId);
    if (!current) {
      throw new Error(`No fake run exists for ${chatId}.`);
    }
    this.snapshots.set(chatId, { ...current, state: 'completed' });
    if (append) {
      this.append(chatId, current.runId, 'completed');
    }
  }

  private relay(from: MessagePort, to: MessagePort): void {
    from.addEventListener('message', (event: MessageEvent<unknown>) => {
      const deliver = (): void => {
        to.postMessage(event.data, portsIn(event.data));
      };
      if (this.frozen) {
        this.held.push(deliver);
      } else {
        deliver();
      }
    });
    from.start();
  }

  private onControl(name: string, args: Record<string, unknown>): unknown {
    this.requests.push({ name, args });
    switch (name) {
      case 'capabilities': {
        return {
          supported: true,
          checks: { worker: true, webLocks: true, broadcastChannel: true, opfs: true, syncAccessHandle: true },
        };
      }
      case 'provide': {
        const failure = this.failNextProvide;
        if (failure !== undefined) {
          this.failNextProvide = undefined;
          return Promise.reject(Object.assign(new Error('The host did not open.'), { code: failure }));
        }
        const previous = this.hosts.get(args['projectId'] as string);
        this.hosts.set(args['projectId'] as string, args['hostId'] as string);
        const answer = previous === undefined ? {} : { replaced: previous };
        const held = this.holdNextProvide;
        this.holdNextProvide = undefined;
        return held === undefined
          ? answer
          : (async () => {
              await held;
              return answer;
            })();
      }
      case 'release': {
        if (this.hosts.get(args['projectId'] as string) === args['hostId']) {
          this.hosts.delete(args['projectId'] as string);
        }
        const hostId = args['hostId'] as string;
        const held = this.holdRelease;
        if (held === undefined) {
          return null;
        }
        this.draining.add(hostId);
        return (async () => {
          await held;
          this.draining.delete(hostId);
          return null;
        })();
      }
      case 'rebridge': {
        const hostId = args['hostId'] as string;
        const known = this.hosts.get(args['projectId'] as string) === hostId || this.draining.has(hostId);
        return { status: known ? 'rebridged' : 'needs' };
      }
      case 'connect': {
        const held = this.holdNextConnect;
        if (held !== undefined) {
          this.holdNextConnect = undefined;
          return (async () => {
            await held;
            return this.onConnect(args);
          })();
        }
        return this.onConnect(args);
      }
      default: {
        return null;
      }
    }
  }

  private onConnect(args: Record<string, unknown>): unknown {
    if (this.hosts.get(args['projectId'] as string) !== args['hostId']) {
      return { status: 'needs' };
    }
    /* The stream passes through the same gate, so a frozen worker answers nothing on it either. */
    const inner = new MessageChannel();
    this.relay(args['port'] as MessagePort, inner.port1);
    this.relay(inner.port1, args['port'] as MessagePort);
    const stream = serveAgentChannel(inner.port2, this.launcher(), { build: 'fake', keepaliveInterval: 200 });
    this.streams.add(stream);
    return { status: 'connected' };
  }

  /** The scripted host each stream is served from. */
  private launcher(): AgentLauncher {
    const scripted: Pick<AgentLauncher, 'execute' | 'read' | 'catchUp' | 'liveEvents'> = {
      execute: async (command: HostCommand) => this.command(command),
      read: async (input: ReadInput) => this.read(input),
      catchUp: writerOwnedCatchUp,
      liveEvents: ({ chatId, signal }) => this.listenLive(chatId, signal),
    };
    return mock<AgentLauncher>(scripted);
  }

  private append(chatId: string, runId: string, state: HostRunSnapshot['state']): number {
    const rows = this.rows.get(chatId) ?? [];
    this.rows.set(chatId, rows);
    const cursor = rows.length;
    rows.push(lifecycleRow(cursor, runId, state));
    for (const wake of this.waiters) {
      wake();
    }
    return cursor;
  }

  private async command(command: HostCommand): Promise<CommandAnswer> {
    const { type: name, commandId } = command;
    const payload = command.payload as { readonly chatId: string; readonly runId?: string };
    this.requests.push({ name, args: { commandId, payload } });
    const refusal = this.refusals.get(name);
    if (refusal) {
      return { commandId, generation: 1, status: 'refused', effect: 'not-applied', ...refusal };
    }
    const snapshot = this.snapshots.get(payload.chatId);
    if (name === 'attach') {
      if (this.dropRunningAttach && snapshot?.state === 'running') {
        return hang();
      }
      return {
        commandId,
        generation: 1,
        status: 'applied',
        effect: 'not-applied',
        details: {
          ...(snapshot ? { snapshot } : {}),
          takeover: false,
          endCursor: this.rows.get(payload.chatId)?.length ?? 0,
        },
      };
    }
    const runId = payload.runId ?? testRunId('resumed-run');
    const state = name === 'cancel' ? 'cancelled' : this.deferRunCompletion ? 'running' : 'completed';
    this.snapshots.set(payload.chatId, {
      chatId: chatIdSchema.parse(payload.chatId),
      runId: storedRunIdSchema.parse(runId),
      turnId: testTurnId(`turn-${runId}`),
      state,
      messages: [],
    });
    const cursor = this.append(payload.chatId, runId, state);
    return { commandId, generation: 1, status: 'applied', effect: 'durable', cursor };
  }

  /** A long poll: parked until a row exists past the cursor, or the reader lets go. */
  private async read(input: ReadInput): Promise<ReadAnswer> {
    const { signal, ...request } = input;
    this.requests.push({ name: 'read', args: request });
    const failure = this.refusals.get('read');
    if (failure) {
      throw new Error(failure.message);
    }
    const rowsOf = (): AgentLogEvent[] => this.rows.get(request.chatId) ?? [];
    const aborted = (): boolean => signal?.aborted === true;
    while (rowsOf().length <= request.cursor && !aborted()) {
      // oxlint-disable-next-line no-await-in-loop -- one park per append.
      await new Promise<void>((resolve) => {
        const wake = (): void => {
          this.waiters.delete(wake);
          resolve();
        };
        this.waiters.add(wake);
        signal?.addEventListener('abort', wake, { once: true });
      });
    }
    const rows = rowsOf();
    const events = rows.slice(request.cursor, request.cursor + request.limit);
    return {
      status: 'batch',
      chatId: request.chatId,
      sourceGeneration: 'fixture-source',
      sourceHealth: { historyIntact: true, newerHistory: false, quarantined: false },
      cursor: request.cursor,
      nextCursor: request.cursor + events.length,
      endCursor: rows.length,
      events,
    };
  }

  private listenLive(chatId: string, signal: AbortSignal): AsyncIterable<SourceLiveEvent> {
    return new ReadableStream<SourceLiveEvent>({
      start: (controller) => {
        const entry = { chatId, controller };
        this.liveControllers.add(entry);
        for (const event of this.pendingLive.filter((pending) => pending.chatId === chatId)) {
          this.pendingLive.splice(this.pendingLive.indexOf(event), 1);
          controller.enqueue(event);
        }
        signal.addEventListener(
          'abort',
          () => {
            this.liveControllers.delete(entry);
            controller.close();
          },
          { once: true },
        );
      },
      cancel: () => undefined,
    }) as unknown as AsyncIterable<SourceLiveEvent>;
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const stubPlatform = (): void => {
  vi.stubGlobal('Worker', vi.fn());
  vi.stubGlobal('BroadcastChannel', vi.fn());
  vi.stubGlobal('navigator', { locks: {}, storage: { getDirectory: vi.fn() } });
};

const baseOptions = () =>
  ({
    projectStorage: {
      projectId: storedProjectIdSchema.parse(projectOne),
      backend: 'opfs',
      providerBasePath: projectOne,
    },
    durability: 'exclusive-append',
    authority: { projectId: projectOne, workspaceId: checkoutIdSchema.parse('workspace-one') },
    gatewayBaseUrl: 'https://api.tau.test',
    systemPrompt: 'Build CAD.',
    model: { id: 'fixture-model', providerKind: 'openai', contextWindow: 200_000 },
    runtimeConfig: { tauApiUrl: 'https://api.tau.test', tauWebSocketUrl: 'wss://api.tau.test' },
  }) as const;

const promptBlocks = (): Parameters<typeof createBrowserAgentHostClient>[0]['systemPromptBlocks'] => [
  { type: 'text', text: 'static' },
  { type: 'text', text: 'workspace' },
  { type: 'text', text: 'dynamic' },
];

const testOptions = (
  createWorker: () => Worker,
  overrides: Partial<Parameters<typeof createBrowserAgentHostClient>[0]> = {},
) => {
  stubPlatform();
  // A bridge is opened per host incarnation, so a replacement gets fresh ports.
  const openBridge = (): FileSystemBridgeConnection =>
    ({ port: new MessageChannel().port1, dispose: vi.fn() }) as unknown as FileSystemBridgeConnection;
  return {
    ...baseOptions(),
    systemPromptBlocks: promptBlocks(),
    openFileSystemBridge: openBridge,
    openProjectRootBridge: openBridge,
    openPlacementPort: () => new MessageChannel().port1,
    createWorker,
    principal: async () => undefined,
    ...overrides,
  };
};

const createTestClient = (
  createWorker: () => Worker,
  overrides: Partial<Parameters<typeof createBrowserAgentHostClient>[0]> = {},
) => createBrowserAgentHostClient(testOptions(createWorker, overrides));

/** A bridge opener that records each bridge's `dispose`, in opening order. */
const trackedBridges = () => {
  const disposals: Array<ReturnType<typeof vi.fn>> = [];
  const open = (): FileSystemBridgeConnection => {
    const dispose = vi.fn();
    disposals.push(dispose);
    return { port: new MessageChannel().port1, dispose } as unknown as FileSystemBridgeConnection;
  };
  return { disposals, open, counts: () => disposals.map((dispose) => dispose.mock.calls.length) };
};

const requestsNamed = (worker: FakeResidentWorker, name: string): FakeRequest[] =>
  worker.requests.filter((request) => request.name === name);

type TestClient = ReturnType<typeof createTestClient>;
// oxlint-disable-next-line eslint/max-params -- Test helper names the exact keyed Start fields.
const startRun = async (client: TestClient, chatId: ChatId, runId: RunId, message: string) =>
  client.hostCommand({
    type: 'start',
    commandId: startCommandIdOf(runId),
    payload: {
      chatId,
      runId,
      trigger: 'submit',
      message: { id: testMessageId(`user-${runId}`), role: 'user', content: message },
    },
  });
const cancelRun = async (client: TestClient, chatId: ChatId, runId: RunId) =>
  client.hostCommand({ type: 'cancel', commandId: testCommandId(`cancel-${runId}`), payload: { chatId, runId } });
const attachChat = async (client: TestClient, chatId: ChatId) =>
  client.hostCommand({ type: 'attach', commandId: testCommandId(`attach-${chatId}`), payload: { chatId } });

const workerOf =
  (worker: FakeResidentWorker): (() => Worker) =>
  () =>
    worker as unknown as Worker;

describe.each(routeKeyOrigins)('the page client over the route key of a %s copy', (origin) => {
  beforeAll(() => {
    projectOne = routeKeyFixture('project-one', origin);
    projectTwo = routeKeyFixture('project-two', origin);
  });

  describe('createBrowserAgentHostClient', () => {
    it('forwards the required catch-up stream through the real resident channel and transport', async () => {
      const worker = new FakeResidentWorker();
      const client = createTestClient(workerOf(worker));
      try {
        const frames: CatchUpFrame[] = [];
        for await (const frame of client.catchUp({ chatId: testChatId('chat-catch-up'), limit: 2, maxBytes: 1024 })) {
          frames.push(frame);
        }
        expect(frames).toEqual([
          {
            type: 'refused',
            answer: {
              status: 'refused',
              chatId: testChatId('chat-catch-up'),
              reason: 'writer-owned',
            },
          },
        ]);
      } finally {
        await client.close();
      }
    });

    it('should connect the worker under a minted agent-host session id and refuse any other session id', async () => {
      const worker = new FakeResidentWorker();
      const client = createTestClient(workerOf(worker));
      try {
        for await (const _frame of client.catchUp({ chatId: testChatId('chat-session'), limit: 1, maxBytes: 1024 })) {
          /* Drain: the read only opens the worker. */
        }
        const [connect] = worker.postMessage.mock.calls[0] ?? [];
        expect(parseAgentHostWorkerConnect(connect).sessionId).toMatch(/^ahs_[\dA-Za-z]{21}$/u);
        const { port1, port2 } = new MessageChannel();
        expect(() =>
          parseAgentHostWorkerConnect({
            type: 'agent-host/connect',
            sessionId: '0b7f6f8e-3c1d-4c55-9a43-2f3e8c1b9d10',
            port: port1,
          }),
        ).toThrow('agent-host session id');
        port1.close();
        port2.close();
      } finally {
        await client.close();
      }
    });

    it('exposes only keyed commands and durable reads, with no page run map', async () => {
      const client = createTestClient(workerOf(new FakeResidentWorker()));
      expect(Object.keys(client).sort()).toEqual([
        'catchUp',
        'close',
        'hostCommand',
        'read',
        'subscribe',
        'subscribeLive',
      ]);
      await client.close();
    });

    it('forwards read-only live deltas without sending another host command', async () => {
      const worker = new FakeResidentWorker();
      const client = createTestClient(workerOf(worker));
      const seen: SourceLiveEvent[] = [];
      const stop = client.subscribeLive(testChatId('chat-preview'), (_chatId, event) => seen.push(event));
      const delta: SourceLiveEvent = {
        type: 'text-delta',
        chatId: testChatId('chat-preview'),
        runId: testRunId('run-preview'),
        messageId: testMessageId('assistant-1'),
        contentIndex: 0,
        delta: 'Partial',
        sourceGeneration: 'writer-preview',
      };
      worker.emitLive(delta);
      await vi.waitFor(() => {
        expect(seen).toEqual([delta]);
      });
      expect(requestsNamed(worker, 'start')).toHaveLength(0);
      stop();
      worker.emitLive({ ...delta, delta: ' later' });
      expect(seen).toEqual([delta]);
      await client.close();
    });

    it('forwards a sender-minted command id and returns the host refusal unchanged', async () => {
      const worker = new FakeResidentWorker();
      worker.refusals.set('cancel', {
        code: 'CHAT_RUN_LIVE',
        message: 'The earlier run is settling.',
        details: { state: 'settling' },
      });
      const client = createTestClient(workerOf(worker));
      const command = {
        type: 'cancel',
        commandId: testCommandId('gesture-stop-1'),
        payload: { chatId: testChatId('chat-1'), runId: testRunId('run-1') },
      } as const;

      await expect(client.hostCommand(command)).resolves.toMatchObject({
        commandId: testCommandId('gesture-stop-1'),
        status: 'refused',
        code: 'CHAT_RUN_LIVE',
      });
      await expect(client.hostCommand(command)).resolves.toMatchObject({
        commandId: testCommandId('gesture-stop-1'),
        status: 'refused',
      });
      expect(
        worker.requests.filter((request) => request.name === 'cancel').map((request) => request.args['commandId']),
      ).toEqual([testCommandId('gesture-stop-1'), testCommandId('gesture-stop-1')]);
      await client.close();
    });

    it('keeps the approval and follow-up resume ids minted by the click', async () => {
      const worker = new FakeResidentWorker();
      const client = createTestClient(workerOf(worker));
      await startRun(client, testChatId('chat-approval-id'), testRunId('run-approval-id'), 'Print.');
      await client.hostCommand({
        type: 'resolve-interrupt',
        commandId: testCommandId('answer-1'),
        payload: {
          chatId: testChatId('chat-approval-id'),
          runId: testRunId('run-approval-id'),
          interruptId: interruptIdSchema.parse('interrupt-1'),
          outcome: 'approved',
        },
      });
      await client.hostCommand({
        type: 'resume',
        commandId: testCommandId('resume-1'),
        payload: { chatId: testChatId('chat-approval-id'), runId: testRunId('run-approval-id') },
      });

      expect(
        worker.requests
          .filter((request) => request.name === 'resolve-interrupt')
          .map((request) => request.args['commandId']),
      ).toEqual([testCommandId('answer-1')]);
      expect(
        worker.requests.filter((request) => request.name === 'resume').map((request) => request.args['commandId']),
      ).toEqual([testCommandId('resume-1')]);
      await client.close();
    });

    it('keys a start gesture’s re-send by the one command its run names', async () => {
      const worker = new FakeResidentWorker();
      const client = createTestClient(workerOf(worker));
      await startRun(client, testChatId('chat-replay-key'), testRunId('run-replay-key'), 'Build.');
      await startRun(client, testChatId('chat-replay-key'), testRunId('run-replay-key'), 'Build.');

      expect(
        worker.requests.filter((request) => request.name === 'start').map((request) => request.args['commandId']),
      ).toEqual([startCommandIdOf(testRunId('run-replay-key')), startCommandIdOf(testRunId('run-replay-key'))]);
      await client.close();
    });

    it('keeps the capability seam closed when OPFS is unavailable', () => {
      vi.stubGlobal('Worker', vi.fn());
      vi.stubGlobal('BroadcastChannel', vi.fn());
      vi.stubGlobal('navigator', { locks: {}, storage: {} });

      expect(getBrowserAgentHostCapability()).toEqual({
        supported: false,
        reason: 'STORAGE_NOT_WRITABLE',
        checks: { worker: true, webLocks: true, broadcastChannel: true, opfs: false, syncAccessHandle: false },
      });
    });

    /* RH-S10: the resident worker answers `capabilities` on its control channel; no probe worker is made and no
     * project host is opened. */
    it('should probe capabilities without constructing a worker', async () => {
      stubPlatform();
      const worker = new FakeResidentWorker();
      const createWorker = vi.fn(workerOf(worker));

      await expect(probeBrowserAgentHostCapability({ createWorker })).resolves.toMatchObject({ supported: true });
      await expect(probeBrowserAgentHostCapability({ createWorker })).resolves.toMatchObject({ supported: true });

      expect(createWorker).toHaveBeenCalledOnce();
      expect(worker.terminate).not.toHaveBeenCalled();
      expect(worker.requests.map((request) => request.name)).toEqual(['init', 'capabilities', 'capabilities']);
    });

    it('does not require OPFS checks for a provider-backed durability class', () => {
      vi.stubGlobal('Worker', vi.fn());
      vi.stubGlobal('BroadcastChannel', vi.fn());
      vi.stubGlobal('navigator', { locks: {}, storage: {} });

      expect(getBrowserAgentHostCapability('transactional-rewrite')).toMatchObject({ supported: true });
    });

    it.each(['ollama', 'tau'] as const)(
      'refuses the unsupported %s provider wire before creating worker resources',
      (providerKind) => {
        stubPlatform();
        const openFileSystemBridge = vi.fn();
        const openProjectRootBridge = vi.fn();
        const createWorker = vi.fn();

        expect(() =>
          createBrowserAgentHostClient({
            ...baseOptions(),
            systemPromptBlocks: promptBlocks(),
            openFileSystemBridge,
            openProjectRootBridge,
            openPlacementPort: () => undefined,
            model: { id: `${providerKind}-model`, providerKind, contextWindow: 200_000 },
            createWorker,
          }),
        ).toThrow(expect.objectContaining({ code: 'MODEL_PROVIDER_UNSUPPORTED' }));
        expect(openFileSystemBridge).not.toHaveBeenCalled();
        expect(openProjectRootBridge).not.toHaveBeenCalled();
        expect(createWorker).not.toHaveBeenCalled();
      },
    );

    it('provides the project host once and drives keyed commands and durable rows over one stream', async () => {
      const worker = new FakeResidentWorker();
      const openComputeStorePort = vi.fn();
      const client = createTestClient(workerOf(worker), {
        computeMode: 'off',
        openComputeStorePort,
      });
      const events: unknown[] = [];
      const positions: Array<number | undefined> = [];
      const answers: ReadAnswer[] = [];
      const unsubscribe = client.subscribe(
        { chatId: testChatId('chat-1'), cursor: 0 },
        (_chatId, event, position) => {
          events.push(event);
          positions.push(position);
        },
        undefined,
        (answer) => {
          answers.push(answer);
        },
      );
      await expect(startRun(client, testChatId('chat-1'), testRunId('run-1'), 'Build it.')).resolves.toMatchObject({
        status: 'applied',
      });
      await expect(
        client.hostCommand({
          type: 'steer',
          commandId: testCommandId('steer-1'),
          payload: { chatId: testChatId('chat-1'), runId: testRunId('run-1'), message: 'Use 20 mm.' },
        }),
      ).resolves.toMatchObject({ status: 'applied' });
      await expect(cancelRun(client, testChatId('chat-1'), testRunId('run-1'))).resolves.toMatchObject({
        status: 'applied',
      });
      await expect(
        client.hostCommand({
          type: 'resume',
          commandId: testCommandId('resume-1'),
          payload: { chatId: testChatId('chat-1'), runId: testRunId('resumed-run') },
        }),
      ).resolves.toMatchObject({ status: 'applied' });

      const control = worker.requests.filter((request) => ['init', 'provide', 'connect'].includes(request.name));
      expect(control.map((request) => request.name)).toEqual(['init', 'provide', 'connect']);
      expect(control[1]).toMatchObject({
        name: 'provide',
        args: {
          projectId: projectOne,
          computeMode: 'off',
          authority: { projectId: projectOne, workspaceId: checkoutIdSchema.parse('workspace-one') },
          model: { providerKind: 'openai' },
        },
      });
      expect(control[1]?.args['fileSystemPort']).toBeInstanceOf(MessagePort);
      expect(control[1]?.args['placementPort']).toBeInstanceOf(MessagePort);
      expect(control[1]?.args['projectRootPort']).toBeInstanceOf(MessagePort);
      expect(openComputeStorePort).not.toHaveBeenCalled();
      const commands = worker.requests.filter(
        (request) => !['init', 'provide', 'connect', 'read', 'visibility'].includes(request.name),
      );
      expect(commands.map((request) => request.name)).toEqual(['start', 'steer', 'cancel', 'resume']);
      expect(new Set(commands.map((request) => request.args['commandId'])).size).toBe(commands.length);
      await expect.poll(() => events).toHaveLength(4);
      /* Each row carries its position in the log, which the page's projection folds at (PV-S7). */
      expect(positions).toEqual([0, 1, 2, 3]);
      expect(answers.filter((answer) => answer.status === 'batch' && answer.events.length > 0)).toHaveLength(4);
      unsubscribe();
      await client.close();
      /* A client's close only detaches (D17): the resident worker and its project host keep running. */
      expect(worker.terminate).not.toHaveBeenCalled();
    });

    /* RH-S8: two clients of one project share the worker and the host; each is one stream. */
    it('should serve two chats of one project over two streams of one worker', async () => {
      const worker = new FakeResidentWorker();
      const createWorker = vi.fn(workerOf(worker));
      const first = createTestClient(createWorker);
      const second = createTestClient(createWorker);

      await startRun(first, testChatId('chat-a'), testRunId('run-a'), 'A.');
      await startRun(second, testChatId('chat-b'), testRunId('run-b'), 'B.');

      expect(createWorker).toHaveBeenCalledOnce();
      expect(worker.requests.filter((request) => request.name === 'provide')).toHaveLength(1);
      expect(worker.requests.filter((request) => request.name === 'connect')).toHaveLength(2);
      await first.close();
      await second.close();
    });

    it('reads with the wire bounds and never asks a worker for more than one page', async () => {
      const worker = new FakeResidentWorker();
      const client = createTestClient(workerOf(worker));
      await startRun(client, testChatId('chat-bounds'), testRunId('run-bounds'), 'Build.');

      await expect(client.read({ chatId: testChatId('chat-bounds'), cursor: 0 })).resolves.toMatchObject({
        status: 'batch',
        events: [{ runId: testRunId('run-bounds'), state: 'completed' }],
      });
      const reads = worker.requests.filter((request) => request.name === 'read').map((request) => request.args);
      expect(reads.at(-1)).toEqual({ chatId: testChatId('chat-bounds'), cursor: 0, limit: 16, maxBytes: 1_048_576 });
      await client.close();
    });

    it('carries the folded row identity into the next long-poll read', async () => {
      const worker = new FakeResidentWorker();
      const client = createTestClient(workerOf(worker));
      const last = { leaderEpoch: 'epoch-1', sequence: 0 };
      const unsubscribe = client.subscribe(
        { chatId: testChatId('chat-identity'), cursor: 0 },
        () => undefined,
        undefined,
        (answer) => (answer.status === 'batch' && answer.events.length > 0 ? last : undefined),
      );
      await startRun(client, testChatId('chat-identity'), testRunId('run-identity'), 'Build.');

      await vi.waitFor(() => {
        expect(requestsNamed(worker, 'read').at(-1)?.args).toMatchObject({
          chatId: testChatId('chat-identity'),
          cursor: 1,
          last,
          sourceGeneration: 'fixture-source',
          sourceHealth: { historyIntact: true, newerHistory: false, quarantined: false },
        });
      });
      unsubscribe();
      await client.close();
    });

    /* Offline the catalog names no model; opening a host still permits read-only attachment. */
    it('should provide the project host without a default model row while the catalog is unavailable', async () => {
      const worker = new FakeResidentWorker();
      const client = createTestClient(workerOf(worker), { model: undefined });

      await attachChat(client, testChatId('chat-offline'));

      const provide = requestsNamed(worker, 'provide')[0];
      expect(provide?.args).toMatchObject({
        authority: { projectId: projectOne, workspaceId: checkoutIdSchema.parse('workspace-one') },
      });
      expect(provide?.args).not.toHaveProperty('model', expect.anything());
      await client.close();
    });

    /* W5: a worker reads neither the define nor `window.ENV`, so the page's release travels in the provide message. */
    it('should provide the page release so host evidence reports the build, not the unknown label', async () => {
      // eslint-disable-next-line @typescript-eslint/naming-convention -- the host contract names window.ENV and its keys.
      vi.stubGlobal('window', { ENV: { TAU_RELEASE: 'abc1234' } });
      const worker = new FakeResidentWorker();
      const client = createTestClient(workerOf(worker));

      await attachChat(client, testChatId('chat-release'));

      expect(requestsNamed(worker, 'provide')[0]?.args['release']).toBe('abc1234');
      await client.close();
      vi.unstubAllGlobals();
    });

    /* W8 TS-S6: the transport's wait for a settlement row ends on this fact, never on a clock. */
    it('should tell a follower its follow ended when a read fails, and not when it unsubscribes', async () => {
      const worker = new FakeResidentWorker();
      worker.refusals.set('read', { code: 'LEADERSHIP_LOST', message: 'Another tab leads this chat.' });
      const client = createTestClient(workerOf(worker));
      const ended = vi.fn();
      client.subscribe({ chatId: testChatId('chat-ended'), cursor: 0 }, () => undefined, ended);

      await vi.waitFor(() => {
        expect(ended).toHaveBeenCalledOnce();
      });

      worker.refusals.delete('read');
      const quiet = vi.fn();
      const unsubscribe = client.subscribe({ chatId: testChatId('chat-quiet'), cursor: 0 }, () => undefined, quiet);
      unsubscribe();
      await client.close();
      expect(quiet).not.toHaveBeenCalled();
    });

    it('returns a keyed host refusal once without a page-side settlement retry', async () => {
      const worker = new FakeResidentWorker();
      worker.refusals.set('cancel', {
        code: 'CHAT_RUN_LIVE',
        message: 'The run is settling.',
        details: { state: 'settling', runId: testRunId('run-1') },
      });
      const client = createTestClient(workerOf(worker));
      await expect(cancelRun(client, testChatId('chat-1'), testRunId('run-1'))).resolves.toMatchObject({
        status: 'refused',
        code: 'CHAT_RUN_LIVE',
        details: { state: 'settling' },
      });
      expect(requestsNamed(worker, 'cancel')).toHaveLength(1);
      await client.close();
    });
  });

  /* RH-A16 (RH-R14): the page treats the worker as dead only on the control channel's liveness bound or its coded
   * close; a Worker `error` event is logged only (D-088). */
  describe('resident worker death', () => {
    it('should not report death on a worker error event', async () => {
      const worker = new FakeResidentWorker();
      const createWorker = vi.fn(workerOf(worker));
      const client = createTestClient(createWorker);
      await startRun(client, testChatId('chat-error'), testRunId('run-1'), 'Build.');
      vi.spyOn(console, 'error').mockImplementation(() => undefined);

      worker.raiseError();

      await expect(cancelRun(client, testChatId('chat-error'), testRunId('run-1'))).resolves.toMatchObject({
        status: 'applied',
      });
      expect(worker.terminate).not.toHaveBeenCalled();
      expect(createWorker).toHaveBeenCalledOnce();
      await client.close();
    });

    it('should report PEER_UNRESPONSIVE when keepalives stop', async () => {
      const frozen = new FakeResidentWorker();
      const replacement = new FakeResidentWorker();
      const workers = [frozen, replacement];
      const client = createTestClient(() => workers.shift() as unknown as Worker);
      await startRun(client, testChatId('chat-dead'), testRunId('run-1'), 'Build.');
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

      frozen.freeze();

      /* Past the liveness bound the old worker is terminated, and the unanswered command reaches the replacement. */
      const cancelled = cancelRun(client, testChatId('chat-dead'), testRunId('run-1'));
      await vi.waitFor(
        () => {
          expect(frozen.terminate).toHaveBeenCalled();
        },
        { timeout: 8000 },
      );
      expect(warn).toHaveBeenCalledWith(expect.any(String), 'PEER_UNRESPONSIVE');
      await expect(cancelled).resolves.toMatchObject({ status: 'applied' });
      expect(replacement.requests.map((request) => request.name)).toEqual(
        expect.arrayContaining(['init', 'provide', 'connect', 'cancel']),
      );
      await client.close();
    }, 15_000);

    /* D-UI-23: a replacement re-reads every open log, and a worker blocked past the bound by that replay was
     * replaced again, re-reading them again. Each unresponsive retirement doubles the next worker's bound. */
    it('should give the replacement of an unresponsive worker a longer liveness bound', async () => {
      const frozen = new FakeResidentWorker();
      const slow = new FakeResidentWorker();
      const spare = new FakeResidentWorker();
      const workers = [frozen, slow, spare];
      const createWorker = vi.fn(() => workers.shift() as unknown as Worker);
      const client = createTestClient(createWorker);
      await startRun(client, testChatId('chat-slow'), testRunId('run-1'), 'Build.');
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);

      frozen.freeze();
      const cancelled = cancelRun(client, testChatId('chat-slow'), testRunId('run-1'));
      await vi.waitFor(
        () => {
          expect(frozen.terminate).toHaveBeenCalled();
        },
        { timeout: 8000 },
      );
      await expect(cancelled).resolves.toMatchObject({ status: 'applied' });

      /* Longer than the first bound, shorter than the doubled one. */
      slow.freeze();
      await new Promise<void>((resolve) => {
        globalThis.setTimeout(resolve, 5000);
      });
      slow.thaw();

      expect(slow.terminate).not.toHaveBeenCalled();
      expect(createWorker).toHaveBeenCalledTimes(2);
      await client.close();
    }, 25_000);

    it('should not replace the worker when its tab thaws after a freeze', async () => {
      const worker = new FakeResidentWorker();
      const createWorker = vi.fn(workerOf(worker));
      const client = createTestClient(createWorker);
      await startRun(client, testChatId('chat-thaw'), testRunId('run-1'), 'Build.');

      worker.freeze();
      await new Promise<void>((resolve) => {
        globalThis.setTimeout(resolve, 1000);
      });
      worker.thaw();

      await expect(cancelRun(client, testChatId('chat-thaw'), testRunId('run-1'))).resolves.toMatchObject({
        status: 'applied',
      });
      expect(worker.terminate).not.toHaveBeenCalled();
      expect(createWorker).toHaveBeenCalledOnce();
      await client.close();
    });
  });

  /* PL7 staging defects FP10: a worker whose own code failed to load can never load it again, so the page replaces it with
   * a new worker (a new realm) instead of asking the same worker again; past the bound the failure is the card's. */
  describe('a resident worker whose code failed to load', () => {
    it('should provide again in a new worker, never in the one whose import failed', async () => {
      const failed = new FakeResidentWorker();
      failed.failNextProvide = 'WORKER_LOAD_FAILED';
      const replacement = new FakeResidentWorker();
      const workers = [failed, replacement];
      const createWorker = vi.fn(() => workers.shift() as unknown as Worker);
      const client = createTestClient(createWorker);
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);

      await expect(startRun(client, testChatId('chat-load'), testRunId('run-1'), 'Build.')).resolves.toMatchObject({
        status: 'applied',
      });

      expect(createWorker).toHaveBeenCalledTimes(2);
      expect(failed.terminate).toHaveBeenCalled();
      expect(requestsNamed(failed, 'provide')).toHaveLength(1);
      expect(requestsNamed(replacement, 'provide')).toHaveLength(1);
      await client.close();
    });

    it('should retire a worker whose script did not load at once, on its bare error event', async () => {
      const failed = new FakeResidentWorker();
      const replacement = new FakeResidentWorker();
      const workers = [failed, replacement];
      const createWorker = vi.fn(() => workers.shift() as unknown as Worker);
      const client = createTestClient(createWorker);
      await startRun(client, testChatId('chat-script'), testRunId('run-1'), 'Build.');
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);

      failed.raiseBareError();

      expect(failed.terminate).toHaveBeenCalled();
      await expect(cancelRun(client, testChatId('chat-script'), testRunId('run-1'))).resolves.toMatchObject({
        status: 'applied',
      });
      expect(createWorker).toHaveBeenCalledTimes(2);
      await client.close();
    });

    it('should stop replacing at the bound and report the code, which the chat shows with Reload', async () => {
      const workers = Array.from({ length: 4 }, () => {
        const worker = new FakeResidentWorker();
        worker.failNextProvide = 'WORKER_LOAD_FAILED';
        return worker;
      });
      const createWorker = vi.fn(() => workers.shift() as unknown as Worker);
      const client = createTestClient(createWorker);
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);

      await expect(startRun(client, testChatId('chat-bound'), testRunId('run-1'), 'Build.')).rejects.toMatchObject({
        code: 'WORKER_LOAD_FAILED',
      });

      expect(createWorker).toHaveBeenCalledTimes(3);
      await client.close();
    });

    it('should start no worker for a later use once the page took the failures over', async () => {
      const recovery = await import('#lib/worker-realm-recovery.js');
      const moduleWorker = await import('@taucad/ui-core/lib/worker-factory');
      const workers = Array.from({ length: 4 }, () => {
        const worker = new FakeResidentWorker();
        worker.failNextProvide = 'WORKER_LOAD_FAILED';
        return worker;
      });
      const createWorker = vi.fn(() => workers.shift() as unknown as Worker);
      const client = createTestClient(createWorker);
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      for (let index = 0; index < recovery.workerReplacementBound; index += 1) {
        recovery.noteWorkerCodeLoadFailure(
          new moduleWorker.WorkerCodeLoadError('agent-host', new TypeError('Importing a module script failed.')),
        );
      }

      await expect(startRun(client, testChatId('chat-later'), testRunId('run-1'), 'Build.')).rejects.toMatchObject({
        code: 'WORKER_LOAD_FAILED',
      });
      await expect(startRun(client, testChatId('chat-later'), testRunId('run-2'), 'Build.')).rejects.toMatchObject({
        code: 'WORKER_LOAD_FAILED',
      });

      expect(createWorker).toHaveBeenCalledOnce();
      recovery.resetWorkerRealmRecovery();
      await client.close();
    });
  });

  /* RV1-F1, RH-R4, I31: a file-manager reconnect gives each open host fresh bridges; the host and its runs stay. */
  describe('re-brokering project hosts', () => {
    it('should give every open project host fresh bridges under the same host and dispose only the old ones', async () => {
      const worker = new FakeResidentWorker();
      const createWorker = workerOf(worker);
      const bridges = trackedBridges();
      const client = createTestClient(createWorker, {
        openFileSystemBridge: bridges.open,
        openProjectRootBridge: bridges.open,
      });
      await startRun(client, testChatId('chat-reprovide'), testRunId('run-1'), 'Build.');

      await residentAgentWorker(createWorker).reprovide();

      const provides = requestsNamed(worker, 'provide');
      const rebridges = requestsNamed(worker, 'rebridge');
      expect(provides).toHaveLength(1);
      expect(rebridges).toHaveLength(1);
      expect(rebridges[0]?.args).toMatchObject({ projectId: projectOne, hostId: provides[0]?.args['hostId'] });
      expect(rebridges[0]?.args['fileSystemPort']).toBeInstanceOf(MessagePort);
      expect(rebridges[0]?.args['projectRootPort']).toBeInstanceOf(MessagePort);
      expect(rebridges[0]?.args['placementPort']).toBeInstanceOf(MessagePort);
      expect(bridges.counts()).toEqual([1, 1, 0, 0]);
      /* The same stream still reaches the same host. */
      await expect(cancelRun(client, testChatId('chat-reprovide'), testRunId('run-1'))).resolves.toMatchObject({
        status: 'applied',
      });
      expect(requestsNamed(worker, 'connect')).toHaveLength(1);
      await client.close();
    });

    /* W6.r1 round 3: a file-manager restart during a drain gives the draining host fresh bridges; they go at its close. */
    it('should rebridge a released host that is still draining, and dispose its bridges once it closed', async () => {
      const worker = new FakeResidentWorker();
      const createWorker = workerOf(worker);
      const bridges = trackedBridges();
      const client = createTestClient(createWorker, {
        openFileSystemBridge: bridges.open,
        openProjectRootBridge: bridges.open,
      });
      await startRun(client, testChatId('chat-drain'), testRunId('run-1'), 'Build.');
      const drained = Promise.withResolvers<void>();
      worker.holdRelease = drained.promise;
      await client.close();
      await vi.waitFor(() => {
        expect(requestsNamed(worker, 'release')).toHaveLength(1);
      });
      const hostId = requestsNamed(worker, 'provide')[0]?.args['hostId'];

      await residentAgentWorker(createWorker).reprovide();

      expect(requestsNamed(worker, 'rebridge').map(({ args }) => args['hostId'])).toEqual([hostId]);
      expect(requestsNamed(worker, 'rebridge')[0]?.args['placementPort']).toBeInstanceOf(MessagePort);
      expect(bridges.counts()).toEqual([1, 1, 0, 0]);
      drained.resolve();
      await vi.waitFor(() => {
        expect(bridges.counts()).toEqual([1, 1, 1, 1]);
      });
    });

    it('should renew only the successor placement when an older host is draining', async () => {
      const worker = new FakeResidentWorker();
      const createWorker = workerOf(worker);
      const first = createTestClient(createWorker);
      await startRun(first, testChatId('chat-old'), testRunId('run-old'), 'Build.');
      const drained = Promise.withResolvers<void>();
      worker.holdRelease = drained.promise;
      await first.close();
      await vi.waitFor(() => {
        expect(requestsNamed(worker, 'release')).toHaveLength(1);
      });
      const second = createTestClient(createWorker);
      await startRun(second, testChatId('chat-new'), testRunId('run-new'), 'Build.');
      await residentAgentWorker(createWorker).reprovide();
      const currentHost = requestsNamed(worker, 'provide')[1]?.args['hostId'];
      const refreshed = requestsNamed(worker, 'rebridge');
      expect(refreshed).toHaveLength(2);
      expect(
        refreshed.filter(({ args }) => args['placementPort'] !== undefined).map(({ args }) => args['hostId']),
      ).toEqual([currentHost]);
      drained.resolve();
      await second.close();
    });

    /* STO-25 SP6: the worker orders a project's calls, so the page connects once its provide is sent, not answered. */
    it('should send the connect while its provide is still unanswered, and attach once both answer', async () => {
      const worker = new FakeResidentWorker();
      const answered = Promise.withResolvers<void>();
      worker.holdNextProvide = answered.promise;
      const client = createTestClient(workerOf(worker));
      const starting = startRun(client, testChatId('chat-1'), testRunId('run-1'), 'Build it.');

      await vi.waitFor(() => {
        expect(requestsNamed(worker, 'connect')).toHaveLength(1);
      });
      expect(requestsNamed(worker, 'connect')[0]?.args['hostId']).toBe(
        requestsNamed(worker, 'provide')[0]?.args['hostId'],
      );
      answered.resolve();

      await expect(starting).resolves.toMatchObject({ status: 'applied' });
      expect(requestsNamed(worker, 'provide')).toHaveLength(1);
      await client.close();
    });

    /* STO-25 SP6: a connect sent behind a provide that fails is answered `needs`; the provide's error is the connect's. */
    it("should fail the connect with its provide's error, sending one provide and one connect", async () => {
      const worker = new FakeResidentWorker();
      worker.failNextProvide = 'STORAGE_NOT_WRITABLE';
      const client = createTestClient(workerOf(worker));

      await expect(startRun(client, testChatId('chat-1'), testRunId('run-1'), 'Build it.')).rejects.toMatchObject({
        code: 'STORAGE_NOT_WRITABLE',
      });
      expect(requestsNamed(worker, 'provide')).toHaveLength(1);
      expect(requestsNamed(worker, 'connect')).toHaveLength(1);
      await client.close();
    });

    it('should not let a pending released provide fence a successor during reprovide', async () => {
      const worker = new FakeResidentWorker();
      const createWorker = workerOf(worker);
      const pending = Promise.withResolvers<void>();
      worker.holdNextProvide = pending.promise;
      const first = createTestClient(createWorker);
      const starting = startRun(first, testChatId('chat-pending'), testRunId('run-pending'), 'Build.');
      const settled = Promise.allSettled([starting]);
      await vi.waitFor(() => {
        expect(requestsNamed(worker, 'provide')).toHaveLength(1);
      });
      const originalHost = requestsNamed(worker, 'provide')[0]?.args['hostId'];
      const rebrokering = residentAgentWorker(createWorker).reprovide();
      await first.close();
      const second = createTestClient(createWorker);
      await startRun(second, testChatId('chat-successor'), testRunId('run-successor'), 'Build.');
      pending.resolve();
      await rebrokering;
      await settled;
      expect(
        requestsNamed(worker, 'rebridge').filter(
          ({ args }) => args['hostId'] === originalHost && args['placementPort'] !== undefined,
        ),
      ).toEqual([]);
      await expect(cancelRun(second, testChatId('chat-successor'), testRunId('run-successor'))).resolves.toMatchObject({
        status: 'applied',
      });
      await second.close();
    });

    it('should dispose the fresh bridges when the host they name is gone', async () => {
      const worker = new FakeResidentWorker();
      const createWorker = workerOf(worker);
      const bridges = trackedBridges();
      const client = createTestClient(createWorker, {
        openFileSystemBridge: bridges.open,
        openProjectRootBridge: bridges.open,
      });
      await startRun(client, testChatId('chat-gone'), testRunId('run-1'), 'Build.');
      /* The worker lost the host (a newer provide from elsewhere replaced it). */
      worker.registerHost(projectOne, 'someone-else');

      await residentAgentWorker(createWorker).reprovide();

      expect(bridges.counts()).toEqual([0, 0, 1, 1]);
      await client.close();
    });
  });

  /* RH-R4, T3: a project host lives while a client of the project does; the last close releases the incarnation. */
  describe('releasing project hosts', () => {
    it('should keep an accepted run on one host across a zero-client window until its project closes', async () => {
      const worker = new FakeResidentWorker();
      const createWorker = workerOf(worker);
      const bridges = trackedBridges();
      let principal = 'account-one';
      const options = testOptions(createWorker, {
        openFileSystemBridge: bridges.open,
        openProjectRootBridge: bridges.open,
        principal: async () => principal,
      });
      const releaseProject = retainBrowserAgentHostProject(options);
      const command = createBrowserAgentHostClient(options);
      await startRun(command, testChatId('chat-a'), testRunId('run-a'), 'A.');
      await command.close();

      expect(requestsNamed(worker, 'release')).toEqual([]);
      const observer = createBrowserAgentHostClient(options);
      await expect(attachChat(observer, testChatId('chat-a'))).resolves.toMatchObject({ status: 'applied' });
      expect(requestsNamed(worker, 'provide')).toHaveLength(1);
      await observer.close();
      expect(requestsNamed(worker, 'release')).toEqual([]);

      releaseProject();
      releaseProject();
      await vi.waitFor(() => {
        expect(requestsNamed(worker, 'release')).toHaveLength(1);
        expect(bridges.counts()).toEqual([1, 1]);
      });
      principal = 'account-two';
      const nextProject = createBrowserAgentHostClient(options);
      await expect(attachChat(nextProject, testChatId('chat-b'))).resolves.toMatchObject({ status: 'applied' });
      expect(requestsNamed(worker, 'provide')).toHaveLength(2);
      expect(requestsNamed(worker, 'provide')[1]?.args).toMatchObject({ principal: 'account-two' });
      await nextProject.close();
      await vi.waitFor(() => {
        expect(bridges.counts()).toEqual([1, 1, 1, 1]);
      });
    });

    it('should release the project host by its incarnation when the last client closes', async () => {
      const worker = new FakeResidentWorker();
      const createWorker = workerOf(worker);
      const bridges = trackedBridges();
      const options = { openFileSystemBridge: bridges.open, openProjectRootBridge: bridges.open };
      const first = createTestClient(createWorker, options);
      const second = createTestClient(createWorker, options);
      await startRun(first, testChatId('chat-a'), testRunId('run-a'), 'A.');
      await startRun(second, testChatId('chat-b'), testRunId('run-b'), 'B.');
      const hostId = requestsNamed(worker, 'provide')[0]?.args['hostId'];

      await first.close();
      expect(requestsNamed(worker, 'release')).toEqual([]);
      await second.close();

      await vi.waitFor(() => {
        expect(requestsNamed(worker, 'release')).toEqual([
          { name: 'release', args: { projectId: projectOne, hostId } },
        ]);
      });
      await vi.waitFor(() => {
        expect(bridges.counts()).toEqual([1, 1]);
      });
    });

    /* W6.r1 round 3: a closed client's late `needs` never forgets, or replaces, the host another client now runs on. */
    it("should not replace another client's host when a closed client's connect answers needs", async () => {
      const worker = new FakeResidentWorker();
      const createWorker = workerOf(worker);
      const connectHeld = Promise.withResolvers<void>();
      worker.holdNextConnect = connectHeld.promise;
      const first = createTestClient(createWorker);
      /* It rejects once the client closes: the close ends the run's wait, which is not what this case checks. */
      const startQuietly = async (): Promise<void> => {
        try {
          await startRun(first, testChatId('chat-a'), testRunId('run-a'), 'A.');
        } catch {
          /* See above. */
        }
      };
      const started = startQuietly();
      await vi.waitFor(() => {
        expect(requestsNamed(worker, 'connect')).toHaveLength(1);
      });
      await first.close();
      await vi.waitFor(() => {
        expect(requestsNamed(worker, 'release')).toHaveLength(1);
      });
      worker.deferRunCompletion = true;
      const second = createTestClient(createWorker);
      await expect(attachChat(second, testChatId('chat-b'))).resolves.toMatchObject({ status: 'applied' });
      const provides = (): unknown[] => requestsNamed(worker, 'provide').map(({ args }) => args['hostId']);
      expect(provides()).toHaveLength(2);

      connectHeld.resolve();
      await started;
      await new Promise((resolve) => {
        setTimeout(resolve, 100);
      });

      expect(provides()).toHaveLength(2);
      await second.close();
    });

    it('should open a new host for a client that comes after the release and never rebridge the released one', async () => {
      const worker = new FakeResidentWorker();
      const createWorker = workerOf(worker);
      const first = createTestClient(createWorker);
      await startRun(first, testChatId('chat-a'), testRunId('run-a'), 'A.');
      await first.close();
      await vi.waitFor(() => {
        expect(requestsNamed(worker, 'release')).toHaveLength(1);
      });

      await residentAgentWorker(createWorker).reprovide();
      expect(requestsNamed(worker, 'rebridge')).toEqual([]);

      const next = createTestClient(createWorker);
      await startRun(next, testChatId('chat-b'), testRunId('run-b'), 'B.');
      const provides = requestsNamed(worker, 'provide');
      expect(provides).toHaveLength(2);
      expect(provides[1]?.args['hostId']).not.toBe(provides[0]?.args['hostId']);
      await next.close();
    });
  });

  /* D13 (W8.r1 M1): a project host is provided only with its placement session, so no browser turn runs unplaced. */
  describe('the placement session', () => {
    it('should refuse a start REVISIONS_UNAVAILABLE and provide nothing while the revision root has no placement port', async () => {
      const worker = new FakeResidentWorker();
      const client = createTestClient(workerOf(worker), { openPlacementPort: () => undefined });

      await expect(startRun(client, testChatId('chat-unplaced'), testRunId('run-1'), 'Build.')).rejects.toMatchObject({
        code: 'REVISIONS_UNAVAILABLE',
      });
      expect(requestsNamed(worker, 'provide')).toEqual([]);
      await client.close();
    });
  });

  /* W11 GI-Q6 (W6.r1 finding 16): the browser host funds a turn for the signed-in account and knows which one. */
  describe('the funding principal', () => {
    it('should provide the signed-in account as the project host principal', async () => {
      const worker = new FakeResidentWorker();
      const client = createTestClient(workerOf(worker), { principal: async () => 'user-signed-in' });

      await startRun(client, testChatId('chat-principal'), testRunId('run-1'), 'Build.');

      expect(requestsNamed(worker, 'provide')[0]?.args).toMatchObject({ principal: 'user-signed-in' });
      await client.close();
    });

    it('should provide no principal when no account is signed in', async () => {
      const worker = new FakeResidentWorker();
      const client = createTestClient(workerOf(worker));

      await startRun(client, testChatId('chat-anonymous'), testRunId('run-1'), 'Build.');

      expect(requestsNamed(worker, 'provide')[0]?.args).not.toHaveProperty('principal');
      await client.close();
    });
  });

  /* R21: the default principal reads the session once per worker, not once per provide, and again once it changed. */
  describe('the session read', () => {
    const signedIn = (id: string) => ({ data: { user: { id } }, error: null });
    const otherProject = (createWorker: () => Worker) =>
      createTestClient(createWorker, {
        authority: { projectId: projectTwo, workspaceId: checkoutIdSchema.parse('live') },
        principal: undefined,
      });

    it('should read the session once for every provide in one worker', async () => {
      auth.getSession.mockReset().mockResolvedValue(signedIn('user-one'));
      const worker = new FakeResidentWorker();
      const createWorker = workerOf(worker);
      /* The revision root opens after the first provide was refused, as it does while a project is still opening. */
      let placements = 0;
      const openPlacementPort = (): MessagePort | undefined => {
        placements += 1;
        return placements === 1 ? undefined : new MessageChannel().port1;
      };
      const first = createTestClient(createWorker, { principal: undefined, openPlacementPort });
      const second = otherProject(createWorker);

      await expect(startRun(first, testChatId('chat-a'), testRunId('run-a'), 'A.')).rejects.toMatchObject({
        code: 'REVISIONS_UNAVAILABLE',
      });
      await startRun(first, testChatId('chat-a'), testRunId('run-a'), 'A.');
      await startRun(second, testChatId('chat-b'), testRunId('run-b'), 'B.');

      expect(auth.getSession).toHaveBeenCalledTimes(1);
      expect(requestsNamed(worker, 'provide').map((provide) => provide.args['principal'])).toEqual([
        'user-one',
        'user-one',
      ]);
      await first.close();
      await second.close();
    });

    /* D11, D21 round 1: a host told nobody is signed in holds a rating; one whose session was unread leaves it pending. */
    it.each([
      ['signed out', { data: null, error: null }, false],
      ['unread', { data: null, error: { status: 503 } }, true],
    ])('should tell the host whether the session was read when it is %s', async (_case, answer, unread) => {
      auth.getSession.mockReset().mockResolvedValue(answer);
      const worker = new FakeResidentWorker();
      const client = createTestClient(workerOf(worker), { principal: undefined });

      await startRun(client, testChatId('chat-a'), testRunId('run-a'), 'A.');

      const [provide] = requestsNamed(worker, 'provide');
      expect(provide?.args).not.toHaveProperty('principal');
      expect(provide?.args['sessionUnread']).toBe(unread ? true : undefined);
      await client.close();
    });

    it('should read the session again once the auth client heard it change', async () => {
      auth.getSession.mockReset().mockResolvedValue(signedIn('user-one'));
      const worker = new FakeResidentWorker();
      const createWorker = workerOf(worker);
      const first = createTestClient(createWorker, { principal: undefined });
      await startRun(first, testChatId('chat-a'), testRunId('run-a'), 'A.');

      auth.getSession.mockResolvedValue(signedIn('user-two'));
      auth.changeSession();
      const second = otherProject(createWorker);
      await startRun(second, testChatId('chat-b'), testRunId('run-b'), 'B.');

      expect(auth.getSession).toHaveBeenCalledTimes(2);
      expect(requestsNamed(worker, 'provide')[1]?.args).toMatchObject({ principal: 'user-two' });
      await first.close();
      await second.close();
    });

    it('should read the session again once the page is shown again, as another tab may have changed it', async () => {
      auth.getSession.mockReset().mockResolvedValue(signedIn('user-one'));
      vi.stubGlobal('document', page);
      const worker = new FakeResidentWorker();
      const createWorker = workerOf(worker);
      const first = createTestClient(createWorker, { principal: undefined });
      await startRun(first, testChatId('chat-a'), testRunId('run-a'), 'A.');

      auth.getSession.mockResolvedValue(signedIn('user-two'));
      page.visibilityState = 'hidden';
      page.dispatchEvent(new Event('visibilitychange'));
      page.visibilityState = 'visible';
      page.dispatchEvent(new Event('visibilitychange'));
      const second = otherProject(createWorker);
      await startRun(second, testChatId('chat-b'), testRunId('run-b'), 'B.');

      expect(auth.getSession).toHaveBeenCalledTimes(2);
      expect(requestsNamed(worker, 'provide')[1]?.args).toMatchObject({ principal: 'user-two' });
      await first.close();
      await second.close();
    });

    it('should not keep a session read the auth server refused', async () => {
      auth.getSession
        .mockReset()
        .mockResolvedValueOnce({ data: null, error: { status: 429 } })
        .mockResolvedValue(signedIn('user-one'));
      const worker = new FakeResidentWorker();
      const createWorker = workerOf(worker);
      const first = createTestClient(createWorker, { principal: undefined });
      await startRun(first, testChatId('chat-a'), testRunId('run-a'), 'A.');

      const second = otherProject(createWorker);
      await startRun(second, testChatId('chat-b'), testRunId('run-b'), 'B.');

      expect(auth.getSession).toHaveBeenCalledTimes(2);
      expect(requestsNamed(worker, 'provide')[0]?.args).not.toHaveProperty('principal');
      expect(requestsNamed(worker, 'provide')[1]?.args).toMatchObject({ principal: 'user-one' });
      await first.close();
      await second.close();
    });
  });

  /* WP-12 step 3: a new project's first turn boots the worker while the project is created, with no project host. */
  describe('prewarming the resident worker', () => {
    it('starts the worker and answers its init once, providing no host, and the first client reuses it', async () => {
      const worker = new FakeResidentWorker();
      const createWorker = vi.fn(workerOf(worker));

      await residentAgentWorker(createWorker).prewarm();
      await residentAgentWorker(createWorker).prewarm();

      expect(createWorker).toHaveBeenCalledOnce();
      expect(requestsNamed(worker, 'init')).toHaveLength(1);
      expect(requestsNamed(worker, 'provide')).toHaveLength(0);
      const client = createTestClient(createWorker);
      await startRun(client, testChatId('chat-prewarmed'), testRunId('run-1'), 'Build.');
      expect(createWorker).toHaveBeenCalledOnce();
      expect(requestsNamed(worker, 'provide')).toHaveLength(1);
      await client.close();
    });
  });
});
