/*
 * The host's live tail on the launcher (chat reconnect charter D5, W2; invariant I7). A subscriber that joins while a
 * run is written is sent, in the step that registers it, every block the page's fold has not closed: a start, one
 * delta from offset 0 with the block's latest metadata, the end where the block ended, a tool call's start and end,
 * and a tool's latest progress, while that tail fits `liveTailSubscriberBytes` (49,152 bytes); past it, no tail (the
 * process-cap row) and no withheld input (`live-tail.test.ts`). These rows drive the real launcher, its log wrapper
 * and its fan-out with an external runner that publishes and appends exactly what each row needs; the native
 * harness's late subscriber is in `live-resume.assumptions.test.ts`.
 *
 * Each row that states what a subscriber is not sent also shows, where the launcher can, a block that the same tail
 * does send, so the row cannot pass against a launcher that keeps no tail at all.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { fakePlacement } from '#host/tau-agent-host.fixture.js';
import type { ExternalAgentLogEvent, ExternalAgentPort, ExternalAgentTurn } from '#host/external-agent.js';
import { createAgentLauncher } from '#launchers/agent-launcher.js';
import type { AgentLauncher } from '#launchers/agent-launcher.js';
import { chatStoreBinding } from '#launchers/chat-store.js';
import type { ChatWriterOpen, LeadershipHost, LeadershipPort } from '#launchers/chat-store.js';
import type { EventLogAppender, EventLogBatchOutcome } from '#log/event-log-appender.js';
import type { AgentLogEvent, ProviderMessage } from '#log/event-types.js';
import { createNodeChatStore } from '#node.js';
import type { ModelTransport, SourceLiveEvent, ToolRegistry } from '#waist/ports.js';
import { testChatId, testCommandId, testMessageId, testRunId, testToolCallId } from '#test/wire-ids.fixture.js';
import type { ChatId } from '@taucad/project-core/chat-id';
import type { RunId } from '@taucad/project-core/chat-history-id';

const emptyTools: ToolRegistry = {
  list: () => [],
  invoke: async () => ({ content: 'no tools', isError: true }),
};

/** No row here runs a Tau model turn. */
const noModel: ModelTransport = {
  funding: { type: 'unfunded' },
  // oxlint-disable-next-line require-yield -- a transport that fails the turn it is asked for.
  async *stream() {
    throw new Error('These rows run external turns only.');
  },
};

/** The test's hooks into the store's writer and leadership, set per row. */
type Hooks = {
  /** Answer the next batch append (and the next single append) `LOG_FENCED`, writing nothing. */
  fenceNext: boolean;
  /** Answer the next `durable()` `LOG_FENCED` once this settles: a write's durability still pending on its writer. */
  fenceDurableLater?: Promise<void>;
  /** The launcher's leadership host, captured as the binding is built. */
  leadership?: LeadershipHost;
};

const roots: string[] = [];
const stops: AbortController[] = [];
const releases: Array<() => void> = [];
const launchers: AgentLauncher[] = [];

/** A gate the runner waits on; `afterEach` opens every gate a failed row left shut. */
const gate = (): { opened: Promise<void>; open: () => void } => {
  const { promise, resolve } = Promise.withResolvers<void>();
  releases.push(resolve);
  return { opened: promise, open: resolve };
};

const fencedFailure = (): Error => Object.assign(new Error('The log was fenced.'), { code: 'LOG_FENCED' });

/**
 * A launcher over a real Node workspace whose external agent is `run`. The store's writer is wrapped so a row can
 * answer an append `LOG_FENCED`, and its leadership binding hands the row the launcher's leadership host.
 */
const makeLauncher = async (
  run: (turn: ExternalAgentTurn) => Promise<void>,
): Promise<{
  host: AgentLauncher;
  hooks: Hooks;
}> => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), 'tau-live-tail-'));
  roots.push(workspaceRoot);
  const hooks: Hooks = { fenceNext: false };
  const store = createNodeChatStore({ workspaceRoot });
  const binding = chatStoreBinding(store);
  const { openWriter: open, leadership: lead } = binding;
  const openWriter = async (chatId: ChatId, writerOpen?: ChatWriterOpen): Promise<EventLogAppender> => {
    const log = await open(chatId, writerOpen);
    const { append, appendMany, appendOrdered, durable } = log;
    const fencedBatch = (): EventLogBatchOutcome => {
      hooks.fenceNext = false;
      return { outcomes: [], failure: fencedFailure(), known: true };
    };
    return Object.assign(log, {
      durable: async () => {
        const later = hooks.fenceDurableLater;
        if (later !== undefined) {
          hooks.fenceDurableLater = undefined;
          await later;
          throw fencedFailure();
        }
        await durable?.call(log);
      },
      append: async (event: AgentLogEvent) => {
        if (hooks.fenceNext) {
          hooks.fenceNext = false;
          throw fencedFailure();
        }
        return append.call(log, event);
      },
      ...(appendMany === undefined
        ? {}
        : {
            appendMany: async (events: readonly AgentLogEvent[]): Promise<EventLogBatchOutcome> =>
              hooks.fenceNext ? fencedBatch() : appendMany.call(log, events),
          }),
      ...(appendOrdered === undefined
        ? {}
        : {
            appendOrdered: async (events: readonly AgentLogEvent[]): Promise<EventLogBatchOutcome> =>
              hooks.fenceNext ? fencedBatch() : appendOrdered.call(log, events),
          }),
    });
  };
  const leadership = (leadershipHost: LeadershipHost): LeadershipPort => {
    hooks.leadership = leadershipHost;
    return lead(leadershipHost);
  };
  Object.assign(binding, { openWriter, leadership });
  const externalAgents: ExternalAgentPort = {
    list: () => ['stub-agent'],
    run: async (turn) => {
      await run(turn);
      return undefined;
    },
  };
  const host = createAgentLauncher({
    chats: store,
    modelTransport: noModel,
    credential: () => ({ mode: 'session' }),
    systemPrompt: 'You are Tau.',
    toolRegistry: emptyTools,
    externalAgents,
    turnPlacement: fakePlacement({ registry: emptyTools }).port,
  });
  launchers.push(host);
  return { host, hooks };
};

const startRun = async (host: AgentLauncher, chatId: ChatId, runId: RunId): ReturnType<AgentLauncher['execute']> =>
  host.execute({
    type: 'start',
    commandId: testCommandId(`cmd-${runId}`),
    payload: {
      chatId,
      runId,
      trigger: 'submit',
      message: { id: testMessageId(`user-${runId}`), role: 'user', content: 'Go.' },
      config: { systemPrompt: 'You are Tau.', toolChoice: 'none', agent: { kind: 'acp', id: 'stub-agent' } },
    },
  });

type Subscription = { first: Promise<IteratorResult<SourceLiveEvent>>; rest: AsyncIterator<SourceLiveEvent> };

/** A live subscription registered now: the fan-out registers a subscriber when its stream is first read. */
const subscribe = (host: AgentLauncher, chatId: ChatId): Subscription => {
  const stop = new AbortController();
  stops.push(stop);
  const rest = host.liveEvents({ chatId, signal: stop.signal })[Symbol.asyncIterator]();
  return { first: rest.next(), rest };
};

/** Reads events until one satisfies `last`, which is included; a subscription's later reads continue after it. */
const readUntil = async (
  subscription: Subscription,
  last: (event: SourceLiveEvent) => boolean,
): Promise<SourceLiveEvent[]> => {
  const events: SourceLiveEvent[] = [];
  for (;;) {
    const next = subscription.first;
    // oxlint-disable-next-line no-await-in-loop -- a stream is read in order.
    const result = await next;
    subscription.first = subscription.rest.next();
    if (result.done === true) {
      return events;
    }
    events.push(result.value);
    if (last(result.value)) {
      return events;
    }
  }
};

/** What the page reads of an event: its type, block, text, offset, metadata and tool facts. */
const shownKeys: ReadonlySet<string> = new Set([
  'type',
  'messageId',
  'toolCallId',
  'delta',
  'offset',
  'content',
  'phase',
  'reasoningSummary',
  'input',
  'output',
]);

const shape = (event: SourceLiveEvent): Record<string, unknown> =>
  Object.fromEntries(Object.entries(event).filter(([key]) => shownKeys.has(key)));

const isDeltaOf =
  (messageId: string) =>
  (event: SourceLiveEvent): boolean =>
    event.messageId === messageId && (event.type === 'text-delta' || event.type === 'thinking-delta');

const text = (messageId: string, body: string, checkpoint = false): ProviderMessage => ({
  id: testMessageId(messageId),
  role: 'assistant',
  content: [{ type: 'text', text: body }],
  ...(checkpoint ? { metadata: { tauInternal: { kind: 'stream-checkpoint', streamState: 'checkpoint' } } } : {}),
});

const appended = (message: ProviderMessage): ExternalAgentLogEvent => ({ type: 'message.appended', message });

const replaced = (message: ProviderMessage): ExternalAgentLogEvent => ({
  type: 'message.envelope-replaced',
  messageId: message.id,
  replacement: message,
});

/** Publishes a text block's start and its first delta, which states offset 0 as an ACP delta does. */
const openText = async (turn: ExternalAgentTurn, messageId: string, body: string): Promise<void> => {
  await turn.publishLive!({ type: 'text-start', messageId: testMessageId(messageId), contentIndex: 0 });
  await turn.publishLive!({
    type: 'text-delta',
    messageId: testMessageId(messageId),
    contentIndex: 0,
    delta: body,
    offset: 0,
  });
};

/** Publishes a later delta of an open text block, which states where it starts. */
const moreText = async (
  turn: ExternalAgentTurn,
  messageId: string,
  at: Readonly<{ delta: string; offset: number }>,
) => {
  await turn.publishLive!({ type: 'text-delta', messageId: testMessageId(messageId), contentIndex: 0, ...at });
};

const endText = async (turn: ExternalAgentTurn, messageId: string, content: string): Promise<void> => {
  await turn.publishLive!({ type: 'text-end', messageId: testMessageId(messageId), contentIndex: 0, content });
};

/** The tail of one open text block, as a subscriber that joins receives it. */
const openBlock = (messageId: string, body: string): Array<Record<string, unknown>> => [
  { type: 'text-start', messageId },
  { type: 'text-delta', messageId, delta: body, offset: 0 },
];

afterEach(async () => {
  for (const release of releases.splice(0)) {
    release();
  }
  for (const stop of stops.splice(0)) {
    stop.abort();
  }
  await Promise.all(launchers.splice(0).map(async (launcher) => launcher.close()));
  await Promise.all(roots.splice(0).map(async (root) => rm(root, { recursive: true, force: true })));
});

describe('the host live tail: what a subscriber that joins mid-run is sent first', () => {
  it('should send nothing for a block whose final row was appended, and the open block after it from offset 0', async () => {
    const reached = gate();
    const done = gate();
    const { host } = await makeLauncher(async (turn) => {
      await openText(turn, 'msg-final', 'Alpha.');
      await endText(turn, 'msg-final', 'Alpha.');
      await turn.append([appended(text('msg-final', 'Alpha.'))]);
      await openText(turn, 'msg-open', 'Beta');
      reached.open();
      await done.opened;
    });
    await startRun(host, testChatId('chat-final'), testRunId('run-final'));
    await reached.opened;

    const received = await readUntil(subscribe(host, testChatId('chat-final')), isDeltaOf('msg-open'));

    expect(received.map((event) => shape(event))).toEqual(openBlock('msg-open', 'Beta'));
  });

  it('should send nothing for a block whose final row replaced its checkpoint row', async () => {
    const reached = gate();
    const done = gate();
    const { host } = await makeLauncher(async (turn) => {
      await openText(turn, 'msg-final', 'Alpha');
      await turn.append([appended(text('msg-final', 'Alpha', true))]);
      await moreText(turn, 'msg-final', { delta: ' done.', offset: 'Alpha'.length });
      await endText(turn, 'msg-final', 'Alpha done.');
      await turn.append([replaced(text('msg-final', 'Alpha done.'))]);
      await openText(turn, 'msg-open', 'Beta');
      reached.open();
      await done.opened;
    });
    await startRun(host, testChatId('chat-replaced'), testRunId('run-replaced'));
    await reached.opened;

    const received = await readUntil(subscribe(host, testChatId('chat-replaced')), isDeltaOf('msg-open'));

    expect(received.map((event) => shape(event))).toEqual(openBlock('msg-open', 'Beta'));
  });

  it('should send a named block whose checkpoint row was appended from offset 0, then its later delta', async () => {
    const reached = gate();
    const resume = gate();
    const { host } = await makeLauncher(async (turn) => {
      await openText(turn, 'msg-named', 'Named');
      await turn.append([appended(text('msg-named', 'Named', true))]);
      reached.open();
      await resume.opened;
      await moreText(turn, 'msg-named', { delta: ' block', offset: 'Named'.length });
      await endText(turn, 'msg-named', 'Named block');
    });
    await startRun(host, testChatId('chat-named'), testRunId('run-named'));
    await reached.opened;

    const late = subscribe(host, testChatId('chat-named'));
    const sent = await readUntil(late, isDeltaOf('msg-named'));
    resume.open();
    const later = await readUntil(late, (event) => event.type === 'text-end');

    expect(sent.map((event) => shape(event))).toEqual(openBlock('msg-named', 'Named'));
    expect(later.map((event) => shape(event))).toEqual([
      { type: 'text-delta', messageId: testMessageId('msg-named'), delta: ' block', offset: 5 },
      { type: 'text-end', messageId: testMessageId('msg-named'), content: 'Named block' },
    ]);
  });

  it('should send the open block across a pause, which retires nothing', async () => {
    const asked = gate();
    const { host } = await makeLauncher(async (turn) => {
      await openText(turn, 'msg-paused', 'Before the question');
      await turn.append([appended(text('msg-paused', 'Before the question', true))]);
      asked.open();
      await turn.approve({ prompt: 'Write main.ts?' });
    });
    await startRun(host, testChatId('chat-paused'), testRunId('run-paused'));
    await asked.opened;
    await vi.waitFor(async () => {
      expect(await host.pendingInterrupts(testRunId('run-paused'))).toHaveLength(1);
    });

    const received = await readUntil(subscribe(host, testChatId('chat-paused')), isDeltaOf('msg-paused'));

    expect(received.map((event) => shape(event))).toEqual(openBlock('msg-paused', 'Before the question'));
  });

  it("should send a replayed delta with the phase and summary of its block's latest delta", async () => {
    const reached = gate();
    const done = gate();
    const { host } = await makeLauncher(async (turn) => {
      const publish = turn.publishLive!;
      await publish({
        type: 'thinking-start',
        messageId: testMessageId('msg-thinking'),
        contentIndex: 0,
        reasoningSummary: 'First',
      });
      await publish({
        type: 'thinking-delta',
        messageId: testMessageId('msg-thinking'),
        contentIndex: 0,
        delta: 'Think',
        offset: 0,
        reasoningSummary: 'First',
      });
      await publish({
        type: 'thinking-delta',
        messageId: testMessageId('msg-thinking'),
        contentIndex: 0,
        delta: 'ing',
        offset: 5,
        reasoningSummary: 'Second',
      });
      await publish({
        type: 'text-start',
        messageId: testMessageId('msg-phased'),
        contentIndex: 0,
        phase: 'commentary',
      });
      await publish({
        type: 'text-delta',
        messageId: testMessageId('msg-phased'),
        contentIndex: 0,
        delta: 'One ',
        offset: 0,
        phase: 'commentary',
      });
      await publish({
        type: 'text-delta',
        messageId: testMessageId('msg-phased'),
        contentIndex: 0,
        delta: 'two',
        offset: 4,
        phase: 'final_answer',
      });
      reached.open();
      await done.opened;
    });
    await startRun(host, testChatId('chat-phased'), testRunId('run-phased'));
    await reached.opened;

    const received = await readUntil(subscribe(host, testChatId('chat-phased')), isDeltaOf('msg-phased'));

    expect(received.map((event) => shape(event))).toEqual([
      { type: 'thinking-start', messageId: testMessageId('msg-thinking'), reasoningSummary: 'First' },
      {
        type: 'thinking-delta',
        messageId: testMessageId('msg-thinking'),
        delta: 'Thinking',
        offset: 0,
        reasoningSummary: 'Second',
      },
      { type: 'text-start', messageId: testMessageId('msg-phased'), phase: 'commentary' },
      {
        type: 'text-delta',
        messageId: testMessageId('msg-phased'),
        delta: 'One two',
        offset: 0,
        phase: 'final_answer',
      },
    ]);
  });

  it('should send a tool call whose input is streaming as its start, none of its input deltas, and its end', async () => {
    const reached = gate();
    const resume = gate();
    const call = {
      messageId: testMessageId('msg-tool'),
      contentIndex: 0,
      toolCallId: testToolCallId('call-1'),
      toolName: 'read_file',
    } as const;
    const { host } = await makeLauncher(async (turn) => {
      const publish = turn.publishLive!;
      await publish({ type: 'tool-input-start', ...call });
      await publish({ type: 'tool-input-delta', ...call, delta: '{"targetFile":' });
      reached.open();
      await resume.opened;
      await publish({ type: 'tool-input-delta', ...call, delta: '"main.ts"}' });
      await publish({ type: 'tool-input-end', ...call, input: { targetFile: 'main.ts' } });
    });
    await startRun(host, testChatId('chat-input'), testRunId('run-input'));
    await reached.opened;

    const late = subscribe(host, testChatId('chat-input'));
    const sent = await readUntil(late, (event) => event.type === 'tool-input-start');
    resume.open();
    const later = await readUntil(late, (event) => event.type === 'tool-input-end');

    expect([...sent, ...later].map((event) => shape(event))).toEqual([
      { type: 'tool-input-start', messageId: testMessageId('msg-tool'), toolCallId: testToolCallId('call-1') },
      {
        type: 'tool-input-end',
        messageId: testMessageId('msg-tool'),
        toolCallId: testToolCallId('call-1'),
        input: { targetFile: 'main.ts' },
      },
    ]);
  });

  it("should retire a tool call on the row that carries its call id, and the tool's progress on its result row", async () => {
    const inputWritten = gate();
    const resultWritten = gate();
    const writeResult = gate();
    const done = gate();
    const call = {
      messageId: testMessageId('msg-tool'),
      contentIndex: 1,
      toolCallId: testToolCallId('call-2'),
      toolName: 'read_file',
    } as const;
    const { host } = await makeLauncher(async (turn) => {
      const publish = turn.publishLive!;
      await publish({ type: 'tool-input-start', ...call });
      await publish({ type: 'tool-input-end', ...call, input: { targetFile: 'main.ts' } });
      await turn.append([
        appended({
          id: testMessageId('input-2'),
          role: 'tool-input',
          toolCallId: testToolCallId('call-2'),
          toolName: 'read_file',
          content: { targetFile: 'main.ts' },
        }),
      ]);
      await publish({ type: 'tool-output-update', ...call, output: 'reading', isError: false });
      await openText(turn, 'msg-open', 'Meanwhile');
      inputWritten.open();
      await writeResult.opened;
      await turn.append([
        appended({
          id: testMessageId('output-2'),
          role: 'tool-output',
          toolCallId: testToolCallId('call-2'),
          toolName: 'read_file',
          isError: false,
          content: 'source',
        }),
      ]);
      resultWritten.open();
      await done.opened;
    });
    await startRun(host, testChatId('chat-retire-call'), testRunId('run-retire-call'));
    await inputWritten.opened;

    const afterInput = await readUntil(subscribe(host, testChatId('chat-retire-call')), isDeltaOf('msg-open'));
    writeResult.open();
    await resultWritten.opened;
    const afterResult = await readUntil(subscribe(host, testChatId('chat-retire-call')), isDeltaOf('msg-open'));

    expect(afterInput.map((event) => shape(event))).toEqual([
      {
        type: 'tool-output-update',
        messageId: testMessageId('msg-tool'),
        toolCallId: testToolCallId('call-2'),
        output: 'reading',
      },
      ...openBlock('msg-open', 'Meanwhile'),
    ]);
    expect(afterResult.map((event) => shape(event))).toEqual(openBlock('msg-open', 'Meanwhile'));
  });

  it('should retire per appended outcome of a batch: the final row retires its block, the checkpoint row nothing', async () => {
    const reached = gate();
    const done = gate();
    const { host } = await makeLauncher(async (turn) => {
      await openText(turn, 'msg-final', 'Alpha.');
      await openText(turn, 'msg-open', 'Beta');
      await turn.append([appended(text('msg-final', 'Alpha.')), appended(text('msg-open', 'Beta', true))]);
      reached.open();
      await done.opened;
    });
    await startRun(host, testChatId('chat-batch'), testRunId('run-batch'));
    await reached.opened;

    const received = await readUntil(subscribe(host, testChatId('chat-batch')), isDeltaOf('msg-open'));

    expect(received.map((event) => shape(event))).toEqual(openBlock('msg-open', 'Beta'));
  });

  it("should retire the run's tail when the run ends", async () => {
    const reached = gate();
    const finish = gate();
    const { host } = await makeLauncher(async (turn) => {
      await openText(turn, 'msg-unfinished', 'Never ended');
      reached.open();
      await finish.opened;
    });
    await startRun(host, testChatId('chat-run-end'), testRunId('run-end'));
    await reached.opened;
    const beforeEnd = await readUntil(subscribe(host, testChatId('chat-run-end')), isDeltaOf('msg-unfinished'));
    finish.open();
    await vi.waitFor(async () => {
      const read = await host.readEvents({ chatId: testChatId('chat-run-end'), cursor: 0, limit: 64 });
      expect(read.events).toContainEqual(expect.objectContaining({ type: 'run.lifecycle', state: 'completed' }));
    });

    const afterEnd = subscribe(host, testChatId('chat-run-end'));
    /* The terminal row is durable before the run's slot is released: until the attempt settles, a start is answered
     * `CHAT_RUN_LIVE` (retry class `wait`), which the page sends again, so this row does the same. */
    await vi.waitFor(async () => {
      const next = await startRun(host, testChatId('chat-run-end'), testRunId('run-after'));
      expect(next).toMatchObject({ status: 'applied' });
    });

    expect(beforeEnd.map((event) => shape(event))).toEqual(openBlock('msg-unfinished', 'Never ended'));
    // The second run's own events are the first the subscriber receives: nothing of the ended run was kept.
    const [first] = await readUntil(afterEnd, () => true);
    expect(first?.runId).toBe(testRunId('run-after'));
  });

  it('should keep nothing of a block once an append was answered LOG_FENCED, though its later deltas are published', async () => {
    const reached = gate();
    const fenced = gate();
    const resumed = gate();
    const sentinel = gate();
    const done = gate();
    let fencedError: unknown;
    const { host, hooks } = await makeLauncher(async (turn) => {
      await openText(turn, 'msg-fenced', 'Before');
      reached.open();
      await fenced.opened;
      try {
        await turn.append([appended(text('msg-fenced', 'Before', true))]);
      } catch (error) {
        fencedError = error;
      }
      await moreText(turn, 'msg-fenced', { delta: ' after', offset: 'Before'.length });
      resumed.open();
      await sentinel.opened;
      await turn.publishLive!({ type: 'text-start', messageId: testMessageId('msg-sentinel'), contentIndex: 0 });
      await done.opened;
    });
    await startRun(host, testChatId('chat-fenced'), testRunId('run-fenced'));
    await reached.opened;
    const early = subscribe(host, testChatId('chat-fenced'));
    const beforeFence = await readUntil(early, isDeltaOf('msg-fenced'));
    hooks.fenceNext = true;
    fenced.open();
    await resumed.opened;
    const afterFence = await readUntil(early, isDeltaOf('msg-fenced'));

    const late = subscribe(host, testChatId('chat-fenced'));
    sentinel.open();
    const received = await readUntil(late, (event) => event.messageId === testMessageId('msg-sentinel'));

    expect((fencedError as { code?: unknown } | undefined)?.code).toBe('LOG_FENCED');
    expect(beforeFence.map((event) => shape(event))).toEqual(openBlock('msg-fenced', 'Before'));
    expect(afterFence.map((event) => shape(event))).toEqual([
      { type: 'text-delta', messageId: testMessageId('msg-fenced'), delta: ' after', offset: 6 },
    ]);
    expect(received.map((event) => shape(event))).toEqual([
      { type: 'text-start', messageId: testMessageId('msg-sentinel') },
    ]);
  });

  it('should keep nothing once the writer closes, and keep blocks again under the generation the next open begins', async () => {
    const reached = gate();
    const nextReached = gate();
    const done = gate();
    const { host, hooks } = await makeLauncher(async (turn) => {
      if (turn.runId === testRunId('run-closed')) {
        await openText(turn, 'msg-closed', 'Closed with the writer');
        reached.open();
        await new Promise<void>((resolve) => {
          turn.signal.addEventListener(
            'abort',
            () => {
              resolve();
            },
            { once: true },
          );
        });
        return;
      }
      await openText(turn, 'msg-next', 'Next generation');
      nextReached.open();
      await done.opened;
    });
    await startRun(host, testChatId('chat-closed'), testRunId('run-closed'));
    await reached.opened;
    const beforeClose = await readUntil(subscribe(host, testChatId('chat-closed')), isDeltaOf('msg-closed'));
    await hooks.leadership!.relinquish(testChatId('chat-closed'));

    const afterClose = subscribe(host, testChatId('chat-closed'));
    /* The next term opens the chat's writer again, as a binding's leadership does: view, epoch, claim. */
    const view = await hooks.leadership!.openView(testChatId('chat-closed'));
    if (view.kind !== 'read') {
      throw new Error(`The view was refused ${view.code}.`);
    }
    hooks.leadership!.assume(testChatId('chat-closed'), view.epoch);
    expect(await hooks.leadership!.claim(testChatId('chat-closed'))).toBeUndefined();
    const next = await startRun(host, testChatId('chat-closed'), testRunId('run-next'));
    expect(next.status).toBe('applied');
    await nextReached.opened;
    const firstAfterClose = await readUntil(afterClose, isDeltaOf('msg-next'));
    const underNext = await readUntil(subscribe(host, testChatId('chat-closed')), isDeltaOf('msg-next'));

    expect(beforeClose.map((event) => shape(event))).toEqual(openBlock('msg-closed', 'Closed with the writer'));
    expect(firstAfterClose.map((event) => shape(event))).toEqual(openBlock('msg-next', 'Next generation'));
    expect(underNext.map((event) => shape(event))).toEqual(openBlock('msg-next', 'Next generation'));
  });

  it("should keep the next writer's tail when the closed writer's pending durability is answered LOG_FENCED", async () => {
    const reached = gate();
    const answer = gate();
    const nextReached = gate();
    const sentinel = gate();
    const done = gate();
    const { host, hooks } = await makeLauncher(async (turn) => {
      if (turn.runId === testRunId('run-stale')) {
        await openText(turn, 'msg-stale', 'Closed with the writer');
        /* The rows' order is fixed and the append answers; their durability is still pending on this writer. */
        hooks.fenceDurableLater = answer.opened;
        await turn.append([appended(text('msg-stale', 'Closed with the writer', true))]);
        reached.open();
        return;
      }
      await openText(turn, 'msg-next', 'Next generation');
      nextReached.open();
      await sentinel.opened;
      await turn.publishLive!({ type: 'text-start', messageId: testMessageId('msg-sentinel'), contentIndex: 0 });
      await done.opened;
    });
    await startRun(host, testChatId('chat-stale'), testRunId('run-stale'));
    await reached.opened;
    await hooks.leadership!.relinquish(testChatId('chat-stale'));
    const view = await hooks.leadership!.openView(testChatId('chat-stale'));
    if (view.kind !== 'read') {
      throw new Error(`The view was refused ${view.code}.`);
    }
    hooks.leadership!.assume(testChatId('chat-stale'), view.epoch);
    expect(await hooks.leadership!.claim(testChatId('chat-stale'))).toBeUndefined();
    /* Only now, with the next writer open, is the closed writer's pending durability answered LOG_FENCED. */
    answer.open();
    await vi.waitFor(async () => {
      const next = await startRun(host, testChatId('chat-stale'), testRunId('run-next'));
      expect(next).toMatchObject({ status: 'applied' });
    });
    await nextReached.opened;

    const late = subscribe(host, testChatId('chat-stale'));
    sentinel.open();
    const received = await readUntil(late, (event) => event.messageId === testMessageId('msg-sentinel'));

    expect(hooks.fenceDurableLater).toBeUndefined();
    expect(received.map((event) => shape(event))).toEqual([
      ...openBlock('msg-next', 'Next generation'),
      { type: 'text-start', messageId: testMessageId('msg-sentinel') },
    ]);
  });

  it("should hold no tail for frames it only republishes from another worker's writer", async () => {
    const reached = gate();
    const done = gate();
    const { host, hooks } = await makeLauncher(async (turn) => {
      await openText(turn, 'msg-own', 'Written here');
      reached.open();
      await done.opened;
    });
    await startRun(host, testChatId('chat-own'), testRunId('run-own'));
    await reached.opened;
    const foreign = {
      chatId: testChatId('chat-relayed'),
      runId: testRunId('run-foreign'),
      sourceGeneration: 'foreign-writer',
    } as const;
    const early = subscribe(host, testChatId('chat-relayed'));
    const republish = hooks.leadership!.publishLive;
    republish({ ...foreign, type: 'text-start', messageId: testMessageId('msg-foreign'), contentIndex: 0 });
    republish({
      ...foreign,
      type: 'text-delta',
      messageId: testMessageId('msg-foreign'),
      contentIndex: 0,
      delta: 'Elsewhere',
    });
    const republished = await readUntil(early, isDeltaOf('msg-foreign'));

    const own = await readUntil(subscribe(host, testChatId('chat-own')), isDeltaOf('msg-own'));
    const late = subscribe(host, testChatId('chat-relayed'));
    republish({ ...foreign, type: 'text-start', messageId: testMessageId('msg-sentinel'), contentIndex: 0 });
    const received = await readUntil(late, (event) => event.messageId === testMessageId('msg-sentinel'));

    expect(republished.map((event) => shape(event))).toEqual([
      { type: 'text-start', messageId: testMessageId('msg-foreign') },
      { type: 'text-delta', messageId: testMessageId('msg-foreign'), delta: 'Elsewhere' },
    ]);
    expect(own.map((event) => shape(event))).toEqual(openBlock('msg-own', 'Written here'));
    expect(received.map((event) => shape(event))).toEqual([
      { type: 'text-start', messageId: testMessageId('msg-sentinel') },
    ]);
  });

  it("should drop the largest message's tail past the chat cap, for good, and leave existing subscribers its deltas", async () => {
    /* 2.2 million UTF-16 units is 4.4 MB, past the 4 MiB chat cap on its own. */
    const large = 'x'.repeat(2_200_000);
    const reached = gate();
    const more = gate();
    const moreSent = gate();
    const done = gate();
    const { host } = await makeLauncher(async (turn) => {
      await turn.publishLive!({ type: 'text-start', messageId: testMessageId('msg-large'), contentIndex: 0 });
      await openText(turn, 'msg-small', 'Small');
      reached.open();
      await more.opened;
      await turn.publishLive!({
        type: 'text-delta',
        messageId: testMessageId('msg-large'),
        contentIndex: 0,
        delta: large,
        offset: 0,
      });
      await turn.publishLive!({
        type: 'text-delta',
        messageId: testMessageId('msg-large'),
        contentIndex: 0,
        delta: 'tail',
        offset: large.length,
      });
      moreSent.open();
      await done.opened;
    });
    await startRun(host, testChatId('chat-cap'), testRunId('run-cap'));
    await reached.opened;
    const existing = subscribe(host, testChatId('chat-cap'));
    const tail = await readUntil(existing, isDeltaOf('msg-small'));
    more.open();
    await moreSent.opened;
    const deltas = await readUntil(existing, (event) => event.type === 'text-delta' && event.delta === 'tail');

    const received = await readUntil(subscribe(host, testChatId('chat-cap')), isDeltaOf('msg-small'));

    expect(tail.map((event) => shape(event))).toEqual([
      { type: 'text-start', messageId: testMessageId('msg-large') },
      ...openBlock('msg-small', 'Small'),
    ]);
    expect(deltas.map((event) => (event.type === 'text-delta' ? event.delta.length : -1))).toEqual([large.length, 4]);
    expect(received.map((event) => shape(event))).toEqual(openBlock('msg-small', 'Small'));
  });

  it("should drop the largest message's tail across the process past the process cap", async () => {
    /* Nine chats of 3.8 MB each pass the 32 MiB process cap, while each stays under the chat cap. */
    const chats = Array.from({ length: 9 }, (_, index) => testChatId(`chat-process-${String(index)}`));
    const sized = (chatId: ChatId): string => 'p'.repeat(chatId === chats[0] ? 1_950_000 : 1_900_000);
    const opened = new Map(chats.map((chatId) => [chatId, gate()]));
    const sentinel = new Map(chats.map((chatId) => [chatId, gate()]));
    const done = gate();
    const { host } = await makeLauncher(async (turn) => {
      await openText(turn, 'msg-big', sized(turn.chatId));
      await openText(turn, 'msg-small', 'Small');
      opened.get(turn.chatId)!.open();
      await sentinel.get(turn.chatId)!.opened;
      await turn.publishLive!({ type: 'text-start', messageId: testMessageId('msg-sentinel'), contentIndex: 0 });
      await done.opened;
    });
    for (const [index, chatId] of chats.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- each chat's tail is in place before the next one grows the total.
      await startRun(host, chatId, testRunId(`run-process-${String(index)}`));
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await opened.get(chatId)!.opened;
    }

    const largest = await readUntil(subscribe(host, chats[0]!), isDeltaOf('msg-small'));
    const keptSubscriber = subscribe(host, chats[8]!);
    sentinel.get(chats[8]!)!.open();
    const kept = await readUntil(keptSubscriber, (event) => event.messageId === testMessageId('msg-sentinel'));

    /* Had its large message not been dropped, this chat's tail would be past the subscriber budget and not sent. */
    expect(largest.map((event) => shape(event))).toEqual(openBlock('msg-small', 'Small'));
    /* A kept chat's tail is past the page's staging budget (`liveTailSubscriberBytes`), so none of it is sent. */
    expect(kept.map((event) => shape(event))).toEqual([
      { type: 'text-start', messageId: testMessageId('msg-sentinel') },
    ]);
  });

  it("should drop the largest message's tail past the process cap across the process's launchers", async () => {
    /* The same nine chats split over two launchers in one process, as a browser worker makes one per project. */
    const chats = Array.from({ length: 9 }, (_, index) => testChatId(`chat-pooled-${String(index)}`));
    const sized = (chatId: ChatId): string => 'p'.repeat(chatId === chats[0] ? 1_950_000 : 1_900_000);
    const opened = new Map(chats.map((chatId) => [chatId, gate()]));
    const sentinel = new Map(chats.map((chatId) => [chatId, gate()]));
    const done = gate();
    const run = async (turn: ExternalAgentTurn): Promise<void> => {
      await openText(turn, 'msg-big', sized(turn.chatId));
      await openText(turn, 'msg-small', 'Small');
      opened.get(turn.chatId)!.open();
      await sentinel.get(turn.chatId)!.opened;
      await turn.publishLive!({ type: 'text-start', messageId: testMessageId('msg-sentinel'), contentIndex: 0 });
      await done.opened;
    };
    const { host: first } = await makeLauncher(run);
    const { host: second } = await makeLauncher(run);
    const hostOf = (index: number): AgentLauncher => (index < 5 ? first : second);
    for (const [index, chatId] of chats.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- each chat's tail is in place before the next one grows the total.
      await startRun(hostOf(index), chatId, testRunId(`run-pooled-${String(index)}`));
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await opened.get(chatId)!.opened;
    }

    const largestSubscriber = subscribe(first, chats[0]!);
    sentinel.get(chats[0]!)!.open();
    const largest = await readUntil(largestSubscriber, (event) => event.messageId === testMessageId('msg-sentinel'));

    /* The first launcher alone holds 19 MB, under the cap; the process holds 34 MB, past it. */
    expect(largest.map((event) => shape(event))).toEqual([
      ...openBlock('msg-small', 'Small'),
      { type: 'text-start', messageId: testMessageId('msg-sentinel') },
    ]);
  });

  it('should send the tail to a subscriber it dropped for falling behind, on its next subscription', async () => {
    const reached = gate();
    const flood = gate();
    const flooded = gate();
    const second = gate();
    const secondSent = gate();
    const done = gate();
    /* Large next to an update, inside the page's staging budget (`liveTailSubscriberBytes`). */
    const large = 'l'.repeat(40_000);
    const progress = {
      messageId: testMessageId('msg-tool'),
      contentIndex: 1,
      toolCallId: testToolCallId('call-flood'),
      toolName: 'read_file',
    };
    const { host } = await makeLauncher(async (turn) => {
      await openText(turn, 'msg-open', large);
      reached.open();
      await flood.opened;
      for (let index = 0; index < 1100; index += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one update after another, as a tool reports them.
        await turn.publishLive!({ type: 'tool-output-update', ...progress, output: index, isError: false });
      }
      flooded.open();
      await second.opened;
      for (let index = 1100; index < 2100; index += 1) {
        // oxlint-disable-next-line no-await-in-loop -- as above.
        await turn.publishLive!({ type: 'tool-output-update', ...progress, output: index, isError: false });
      }
      secondSent.open();
      await done.opened;
    });
    await startRun(host, testChatId('chat-behind'), testRunId('run-behind'));
    await reached.opened;
    const behind = subscribe(host, testChatId('chat-behind'));
    flood.open();
    await flooded.opened;
    await behind.first;
    await expect(behind.rest.next()).rejects.toThrow(/fell too far behind/u);

    /* The next subscription is sent the tail, a few large events, and lets 1,000 more updates queue unread. */
    const again = subscribe(host, testChatId('chat-behind'));
    second.open();
    await secondSent.opened;
    const received = await readUntil(again, (event) => event.type === 'tool-output-update' && event.output === 2099);

    expect(
      received.slice(0, 3).map((event) => ({ ...shape(event), delta: (event as { delta?: string }).delta?.length })),
    ).toEqual([
      { type: 'text-start', messageId: testMessageId('msg-open'), delta: undefined },
      { type: 'text-delta', messageId: testMessageId('msg-open'), delta: large.length, offset: 0 },
      {
        type: 'tool-output-update',
        messageId: testMessageId('msg-tool'),
        toolCallId: testToolCallId('call-flood'),
        output: 1099,
        delta: undefined,
      },
    ]);
    expect(received.at(-1)).toMatchObject({ type: 'tool-output-update', output: 2099 });
  });
});
