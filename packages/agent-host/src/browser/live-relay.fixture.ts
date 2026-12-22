/**
 * Test fixture for the relay's tail sync (chat reconnect charter D7, W3): browser launchers in one Node process over
 * Node's Web Locks and `BroadcastChannel` and one in-memory provider filesystem, as `leadership.fixture.ts` has two
 * tabs, each with an external agent whose turns the row drives event by event; and a played holder, another tab's
 * leader that the row speaks for frame by frame and that records the asks (`ls`) it hears.
 */

import { createBrowserChatStore } from '#browser.js';
import type { BrowserChatStoreOptions } from '#browser.js';
import { delays, model, projectId } from '#browser/leadership.fixture.js';
import type { MemoryFileSystem } from '#browser/leadership.fixture.js';
import type { ExternalAgentPort, ExternalAgentTurn } from '#host/external-agent.js';
import { fakePlacement } from '#host/tau-agent-host.fixture.js';
import { createAgentLauncher } from '#launchers/agent-launcher.js';
import type { AgentLauncher } from '#launchers/agent-launcher.js';
import { chatLeadershipNames } from '#launchers/leadership/names.js';
import type { AgentLiveEventPayload, ModelTransport, SourceLiveEvent, ToolRegistry } from '#waist/ports.js';
import type { CommandAnswer } from '#wire/commands.schema.js';
import { agentWireVersion } from '#wire/frames.schema.js';
import { testCommandId, testMessageId, testRunId } from '#test/wire-ids.fixture.js';
import { exampleId } from '@taucad/ids/testing';
import { projectIdSchema } from '@taucad/project-core/project-id';

const emptyTools: ToolRegistry = { list: () => [], invoke: async () => ({ content: 'no tools', isError: true }) };

/** No row here runs a Tau model turn. */
const noModel: ModelTransport = {
  funding: { type: 'unfunded' },
  // oxlint-disable-next-line require-yield -- a transport that fails the turn it is asked for.
  async *stream() {
    throw new Error('These rows run external turns only.');
  },
};

const launchers: AgentLauncher[] = [];
const stops: AbortController[] = [];
const channels: BroadcastChannel[] = [];
const finishes: Array<() => void> = [];

/** Close everything the fixture made; call it in `afterEach`. */
export const closeRelayFixture = async (): Promise<void> => {
  for (const finish of finishes.splice(0)) {
    finish();
  }
  for (const stop of stops.splice(0)) {
    stop.abort();
  }
  for (const channel of channels.splice(0)) {
    channel.close();
  }
  await Promise.all(launchers.splice(0).map(async (launcher) => launcher.close()));
};

/** One tab: its launcher, and the turns its external agent was handed, in order. */
export type RelayTab = Readonly<{
  launcher: AgentLauncher;
  /** The next turn the tab's external agent is handed; it stays open until `finish` or the fixture's close. */
  turn: () => Promise<ExternalAgentTurn>;
  /** Let every turn handed so far end. */
  finish: () => void;
}>;

/**
 * A tab of this origin over `fileSystem`, whose runs are external turns the row drives.
 *
 * @param fileSystem - The origin's provider filesystem.
 * @param tabId - The tab's worker id.
 * @param options - The tab's build (`build-1` by default) and the clock its leadership runs on.
 * @returns The tab.
 */
export const relayTab = (
  fileSystem: MemoryFileSystem,
  tabId: BrowserChatStoreOptions['tabId'],
  options: Readonly<{ build?: string; clock?: BrowserChatStoreOptions['clock'] }> = {},
): RelayTab => {
  const handed: ExternalAgentTurn[] = [];
  const waiting: Array<(turn: ExternalAgentTurn) => void> = [];
  const ends: Array<() => void> = [];
  const finish = (): void => {
    for (const end of ends.splice(0)) {
      end();
    }
  };
  finishes.push(finish);
  const externalAgents: ExternalAgentPort = {
    list: () => ['stub-agent'],
    run: async (turn) => {
      const { promise, resolve } = Promise.withResolvers<void>();
      ends.push(resolve);
      const next = waiting.shift();
      if (next === undefined) {
        handed.push(turn);
      } else {
        next(turn);
      }
      await promise;
      return undefined;
    },
  };
  const launcher = createAgentLauncher({
    chats: createBrowserChatStore({
      projectId: exampleId(projectIdSchema, projectId),
      tabId,
      build: options.build ?? 'build-1',
      log: { kind: 'provider', fileSystem },
      delays,
      ...(options.clock === undefined ? {} : { clock: options.clock }),
    }),
    modelTransport: noModel,
    credential: () => ({ mode: 'session' }),
    model,
    systemPrompt: 'You are Tau.',
    toolRegistry: emptyTools,
    externalAgents,
    turnPlacement: fakePlacement({ registry: emptyTools }).port,
  });
  launchers.push(launcher);
  return {
    launcher,
    turn: async () => {
      const next = handed.shift();
      if (next !== undefined) {
        return next;
      }
      const { promise, resolve } = Promise.withResolvers<ExternalAgentTurn>();
      waiting.push(resolve);
      return promise;
    },
    finish,
  };
};

/**
 * Start an external run on `tab`: its leadership claims the chat and its agent is handed the turn.
 *
 * @param tab - The tab that runs it.
 * @param chatId - The chat.
 * @param runId - The run.
 * @returns The command's answer and the turn.
 */
export const startTurn = async (
  tab: RelayTab,
  chatId: SourceLiveEvent['chatId'],
  runId: SourceLiveEvent['runId'],
): Promise<Readonly<{ answer: CommandAnswer; turn: ExternalAgentTurn }>> => {
  const answer = await tab.launcher.execute({
    type: 'start',
    commandId: testCommandId(`cmd-${runId}`),
    payload: {
      chatId,
      runId: testRunId(runId),
      trigger: 'submit',
      message: { id: testMessageId(`user-${runId}`), role: 'user', content: 'Go.' },
      config: { systemPrompt: 'You are Tau.', toolChoice: 'none', agent: { kind: 'acp', id: 'stub-agent' } },
    },
  });
  if (answer.status !== 'applied') {
    throw new Error(`The run was not admitted: ${JSON.stringify(answer)}`);
  }
  return { answer, turn: await tab.turn() };
};

/** One live subscription, read in order. */
export type Subscription = {
  next: Promise<IteratorResult<SourceLiveEvent>>;
  readonly rest: AsyncIterator<SourceLiveEvent>;
  /** Every event read so far. */
  readonly read: SourceLiveEvent[];
  /** Whether the stream ended or failed. */
  ended: boolean;
};

/**
 * Subscribe to `chatId`'s live events on `launcher`; the fan-out registers the subscriber when its stream is first read,
 * which this does at once.
 *
 * @param launcher - The tab's launcher.
 * @param chatId - The chat.
 * @returns The subscription.
 */
export const subscribe = (launcher: AgentLauncher, chatId: SourceLiveEvent['chatId']): Subscription => {
  const stop = new AbortController();
  stops.push(stop);
  const rest = launcher.liveEvents({ chatId, signal: stop.signal })[Symbol.asyncIterator]();
  return { next: rest.next(), rest, read: [], ended: false };
};

/**
 * Read events until one satisfies `last`, which is included.
 *
 * @param subscription - The subscription.
 * @param last - The event that ends the read.
 * @returns The events read by this call.
 */
export const readUntil = async (
  subscription: Subscription,
  last: (event: SourceLiveEvent) => boolean,
): Promise<SourceLiveEvent[]> => {
  const events: SourceLiveEvent[] = [];
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- a stream is read in order.
    const result = await subscription.next;
    if (result.done === true) {
      subscription.ended = true;
      return events;
    }
    subscription.next = subscription.rest.next();
    events.push(result.value);
    subscription.read.push(result.value);
    if (last(result.value)) {
      return events;
    }
  }
};

/**
 * Whether the subscription has an event or an end waiting, once the macrotask queue has turned: a tail is enqueued in
 * the step that registers the subscriber and a relayed frame is delivered in its own message task.
 *
 * @param subscription - The subscription.
 * @returns `true` when an event or an end is waiting.
 */
export const hasWaiting = async (subscription: Subscription): Promise<boolean> => {
  await new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
  const pending = Symbol('pending');
  const settled = await Promise.race([subscription.next, Promise.resolve(pending)]);
  return settled !== pending;
};

/** What the page reads of a live event: its kind, block, text, offset and tool facts. */
export const shapeOf = (event: SourceLiveEvent): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(event).filter(([key]) =>
      ['type', 'messageId', 'toolCallId', 'delta', 'offset', 'content', 'input'].includes(key),
    ),
  );

/** One played frame of the holder's run: an event of `runId`, as its source generation `generation` published it. */
type Played = AgentLiveEventPayload;

/** An `ls` a played holder heard. */
export type HeardAsk = Readonly<{ corr: string; sender: string; epoch: number }>;

/** Another tab's leader, played frame by frame on the chat's channel. */
export type PlayedHolder = Readonly<{
  /** The asks (`ls`) addressed to it, in order. */
  asks: readonly HeardAsk[];
  heartbeat: () => void;
  /** Let the chat go (`released`), as a holder whose run ended does. */
  release: () => void;
  /** Post one live event of its run. */
  live: (event: Played) => void;
  /** Answer `ask` with a tail. */
  answer: (ask: HeardAsk, events: readonly Played[], withheldInputs?: readonly string[]) => void;
}>;

/**
 * Another tab (`sender`) that holds `chatId` at `epoch`, played by the row. It holds no lock: the relay reads only the
 * chat's channel.
 *
 * @param chatId - The chat.
 * @param options - Its tab id, epoch, build, and the run and source generation its events carry.
 * @returns The played holder.
 */
export const playHolder = (
  chatId: SourceLiveEvent['chatId'],
  options: Readonly<{
    sender: string;
    epoch: number;
    build?: string;
    runId?: SourceLiveEvent['runId'];
    generation?: string;
  }>,
): PlayedHolder => {
  const channel = new BroadcastChannel(chatLeadershipNames(exampleId(projectIdSchema, projectId), chatId).channel);
  channels.push(channel);
  const asks: HeardAsk[] = [];
  channel.addEventListener(
    'message',
    (message: MessageEvent<{ kind: string; sender: string; epoch: number; body: { corr: string } }>) => {
      if (message.data.kind === 'ls') {
        asks.push({ corr: message.data.body.corr, sender: message.data.sender, epoch: message.data.epoch });
      }
    },
  );
  const post = (kind: string, body: unknown): void => {
    channel.postMessage({
      wire: agentWireVersion,
      build: options.build ?? 'build-1',
      kind,
      chatId,
      sender: options.sender,
      epoch: options.epoch,
      body,
    });
  };
  const full = (event: Played): SourceLiveEvent =>
    // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- a spread of the payload union cannot narrow to one event shape.
    ({
      ...event,
      chatId,
      runId: options.runId ?? 'run-played',
      sourceGeneration: options.generation ?? `generation-${options.sender}`,
    }) as SourceLiveEvent;
  return {
    asks,
    heartbeat: () => {
      post('hb', { state: 'leading' });
    },
    release: () => {
      post('hb', { state: 'released' });
    },
    live: (event) => {
      post('live', { event: full(event) });
    },
    answer: (ask, events, withheldInputs = []) => {
      post('lt', { to: ask.sender, corr: ask.corr, events: events.map((event) => full(event)), withheldInputs });
    },
  };
};
