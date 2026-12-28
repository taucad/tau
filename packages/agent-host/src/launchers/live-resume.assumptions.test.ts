/*
 * The host's half of `apps/ui/specs/live-overlay/LiveResume.tla` (chat reconnect charter D5, I6, I7): the model
 * assumes that a subscription made mid-block is sent the block so far before anything newer (while its tail fits the
 * subscriber budget, as every tail in these rows does), as a start and one delta
 * that states offset 0, and then the block's later deltas and its end. The page cannot import the fan-out, so the
 * assumption is checked here, on the launcher this package's own tests build (`node-launcher.fixture.ts`).
 *
 * W2 (the host's live tail, `live-tail.ts`) made both rows hold and removed their `it.fails`. Each row's sibling
 * holds its preconditions (the run started, the step parked inside the block, the checkpoint row was written before
 * the late subscriber joined), so a row that fails for another reason shows as a failing sibling. W2's other rows are
 * in `agent-launcher.live-tail.test.ts`.
 *
 * The relaying worker's half (D7, W3: `Answer`, `RelayFrame` with `FlushFirst` and `UnanchorOnLt`) runs on two browser
 * launchers in this process, over Node's Web Locks and `BroadcastChannel` (`browser/live-relay.fixture.ts`): a delta
 * still in the holder's broadcast window when the `ls` arrives is posted before the `lt`, and the `relay-fence` trace,
 * whose `lt` holds nothing of a block the subscriber anchored from relayed frames. W3's other rows are in
 * `browser/live-relay.test.ts`.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { memoryFileSystem, until } from '#browser/leadership.fixture.js';
import {
  closeRelayFixture,
  playHolder,
  readUntil as readRelayed,
  relayTab,
  startTurn,
  subscribe as subscribeRelayed,
} from '#browser/live-relay.fixture.js';
import { sharedRead } from '#harness/harness.fixture.js';
import type { AgentLauncher } from '#launchers/agent-launcher.js';
import type { AgentLogEvent, ProviderMessage } from '#log/event-types.js';
import { createNodeLauncher } from '#launchers/node-launcher.fixture.js';
import { createTauCloudGatewayModelTransport } from '#transport/tau-cloud-gateway-model-transport.js';
import type { AgentLiveEventPayload, ModelTransport, SourceLiveEvent, ToolRegistry } from '#waist/ports.js';
import { testChatId, testCommandId, testMessageId, testRunId, testToolCallId } from '#test/wire-ids.fixture.js';
import type { ChatId } from '@taucad/project-core/chat-id';
import { agentWorkerIdSchema } from '#wire/ids.js';
import { storedRunIdSchema } from '#wire/stored-ids.js';

const model = { id: 'fixture-model', providerKind: 'vertexai', contextWindow: 200_000, maxTokens: 4096 } as const;

const emptyTools: ToolRegistry = {
  list: () => [],
  invoke: async () => ({ content: 'no tools', isError: true }),
};

/** A read tool that may start while its response is still arriving, so its call writes a checkpoint row. */
const readTools = (invoke: ToolRegistry['invoke']): ToolRegistry => ({
  list: () => [
    {
      name: 'read_file',
      description: 'Read a file.',
      inputSchema: {
        type: 'object',
        properties: { targetFile: { type: 'string' } },
        required: ['targetFile'],
        additionalProperties: false,
      },
      ...sharedRead,
    },
  ],
  invoke,
});

const firstHalf = 'The first half of the sentence, ';
const secondHalf = 'and its second half.';

const chunk = (text: string): string =>
  `data: {"id":"chatcmpl-live-resume","choices":[{"index":0,"delta":{"content":${JSON.stringify(text)}},"finish_reason":null}]}\n\n`;

/** Releases still pending when a row ends, so a failed row cannot leave a step held while the launcher closes. */
const releases: Array<() => void> = [];

/** A promise that resolves on `release`, which `afterEach` also calls. */
const hold = (): { held: Promise<void>; release: () => void } => {
  let release = (): void => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  releases.push(release);
  return { held, release };
};

/** A gateway that streams the first half of one sentence, then holds the step open until `release`. */
const heldGateway = (): { fetch: typeof globalThis.fetch; release: () => void } => {
  const encoder = new TextEncoder();
  const { held, release } = hold();
  const fetch = vi.fn(
    async () =>
      new Response(
        new ReadableStream<Uint8Array<ArrayBuffer>>({
          async start(controller) {
            controller.enqueue(encoder.encode(chunk(firstHalf)));
            await held;
            controller.enqueue(encoder.encode(chunk(secondHalf)));
            controller.enqueue(
              encoder.encode(
                'data: {"id":"chatcmpl-live-resume","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":7,"completion_tokens":3}}\n\n',
              ),
            );
            controller.enqueue(encoder.encode('data: [DONE]\n\n'));
            controller.close();
          },
        }),
        {
          status: 200,
          headers: { 'content-type': 'text/event-stream', 'x-tau-operation-id': 'operation-live-resume' },
        },
      ),
  ) as unknown as typeof globalThis.fetch;
  return { fetch, release };
};

/**
 * A model that streams the first half of one sentence and a read call in the same message, then holds the step open
 * until `release`. The session writes the message's checkpoint row and the call's input row in one batch before it
 * admits the call (`prestartTool`), so once `invoke` is called the open text block has a checkpoint row behind it and
 * the call's input is durable. The call reports its progress and waits for the release too. Released, the block gets
 * its second half and its end.
 */
const checkpointedModel = (): {
  modelTransport: ModelTransport;
  invoke: ReturnType<typeof vi.fn<ToolRegistry['invoke']>>;
  release: () => void;
} => {
  const { held, release } = hold();
  /* The tool reports its progress at once and finishes when the step is released, so its result row comes later. */
  const invoke = vi.fn<ToolRegistry['invoke']>(async (invocation) => {
    invocation.onUpdate?.({ content: 'reading', isError: false });
    await held;
    return { content: 'source', isError: false };
  });
  let calls = 0;
  const modelTransport: ModelTransport = {
    funding: { type: 'unfunded' },
    async *stream() {
      calls += 1;
      if (calls > 1) {
        yield { type: 'completed', stopReason: 'stop' } as const;
        return;
      }
      yield { type: 'text-delta', contentIndex: 0, text: firstHalf } as const;
      yield {
        type: 'tool-input',
        contentIndex: 1,
        toolCallId: testToolCallId('call-live-resume'),
        toolName: 'read_file',
        input: { targetFile: 'main.ts' },
      } as const;
      await held;
      yield { type: 'text-delta', contentIndex: 0, text: secondHalf } as const;
      yield { type: 'text-end', contentIndex: 0, content: `${firstHalf}${secondHalf}` } as const;
      yield { type: 'completed', stopReason: 'toolUse' } as const;
    },
  };
  return { modelTransport, invoke, release };
};

const roots: string[] = [];
const stops: AbortController[] = [];
let launcher: AgentLauncher | undefined;

const makeLauncher = async (
  transport: { fetch: typeof globalThis.fetch } | { modelTransport: ModelTransport; toolRegistry: ToolRegistry },
): Promise<AgentLauncher> => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), 'tau-live-resume-'));
  roots.push(workspaceRoot);
  launcher = createNodeLauncher({
    workspaceRoot,
    gatewayBaseUrl: 'https://gateway.example',
    model,
    systemPrompt: 'You are Tau.',
    auth: () => 'daemon-bearer',
    ...('fetch' in transport
      ? {
          toolRegistry: emptyTools,
          fetch: transport.fetch,
          modelTransport: createTauCloudGatewayModelTransport({
            baseUrl: 'https://gateway.example',
            model,
            auth: () => 'daemon-bearer',
            fetch: transport.fetch,
          }),
        }
      : transport),
  });
  return launcher;
};

/**
 * A live subscription whose registration happens now: the fan-out registers a subscriber when its stream is first
 * read, so the first `next` is requested here and handed back with the iterator.
 */
const subscribe = (
  host: AgentLauncher,
  chatId: ChatId,
): { first: Promise<IteratorResult<SourceLiveEvent>>; rest: AsyncIterator<SourceLiveEvent> } => {
  const stop = new AbortController();
  stops.push(stop);
  const rest = host.liveEvents({ chatId, signal: stop.signal })[Symbol.asyncIterator]();
  return { first: rest.next(), rest };
};

/** Reads events until one satisfies `last`, which is included. */
const readUntil = async (
  subscription: ReturnType<typeof subscribe>,
  last: (event: SourceLiveEvent) => boolean,
): Promise<SourceLiveEvent[]> => {
  const events: SourceLiveEvent[] = [];
  let next = subscription.first;
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- a stream is read in order.
    const result = await next;
    if (result.done === true) {
      return events;
    }
    events.push(result.value);
    if (last(result.value)) {
      return events;
    }
    next = subscription.rest.next();
  }
};

/** What the page reads of a text event: its type, its text and the offset it states. */
const shape = (event: SourceLiveEvent): Record<string, unknown> => ({
  type: event.type,
  ...('delta' in event ? { delta: event.delta } : {}),
  ...('offset' in event && event.offset !== undefined ? { offset: event.offset } : {}),
  ...('content' in event ? { content: event.content } : {}),
});

/** What the page reads of the block: the text events of what a subscriber received. */
const textShapes = (events: readonly SourceLiveEvent[]): Array<Record<string, unknown>> =>
  events.filter((event) => event.type.startsWith('text-')).map((event) => shape(event));

const chatId = testChatId('chat-live-resume');

/** The assistant rows of `events` that are checkpoints of a message still streaming (`streamState: 'checkpoint'`). */
const checkpointRows = (events: readonly AgentLogEvent[]): ProviderMessage[] =>
  events
    .flatMap((event) =>
      event.type === 'message.appended' && event.message.role === 'assistant'
        ? [event.message]
        : event.type === 'message.envelope-replaced' && event.replacement.role === 'assistant'
          ? [event.replacement]
          : [],
    )
    .filter((row) => {
      const marker = row.metadata?.tauInternal;
      return (
        marker !== undefined &&
        typeof marker === 'object' &&
        !Array.isArray(marker) &&
        marker['streamState'] === 'checkpoint'
      );
    });

const start = async (host: AgentLauncher): ReturnType<AgentLauncher['execute']> =>
  host.execute({
    type: 'start',
    commandId: testCommandId('cmd-live-resume'),
    payload: {
      chatId,
      runId: testRunId('run-live-resume'),
      trigger: 'submit',
      message: { id: testMessageId('user-1'), role: 'user', content: 'hello' },
    },
  });

/**
 * The step parked inside its first text block, which the early subscriber has seen begin; then a late subscriber
 * joins, the step is released, and the late subscriber reads to the block's end.
 */
const joinMidBlock = async (): Promise<{
  answer: Awaited<ReturnType<AgentLauncher['execute']>>;
  beforeJoin: SourceLiveEvent[];
  received: SourceLiveEvent[];
}> => {
  const gateway = heldGateway();
  const host = await makeLauncher(gateway);
  const early = subscribe(host, chatId);
  const answer = await start(host);
  const beforeJoin = await readUntil(early, (event) => event.type === 'text-delta');
  const late = subscribe(host, chatId);
  gateway.release();
  const received = await readUntil(late, (event) => event.type === 'text-end');
  return { answer, beforeJoin, received };
};

/** The same, with the open block's checkpoint row written before the late subscriber joins. */
const joinAfterCheckpoint = async (): Promise<{
  answer: Awaited<ReturnType<AgentLauncher['execute']>>;
  beforeJoin: SourceLiveEvent[];
  checkpoints: ProviderMessage[];
  received: SourceLiveEvent[];
}> => {
  const stub = checkpointedModel();
  const host = await makeLauncher({ modelTransport: stub.modelTransport, toolRegistry: readTools(stub.invoke) });
  const early = subscribe(host, chatId);
  const answer = await start(host);
  const beforeJoin = await readUntil(early, (event) => event.type === 'tool-input-end');
  await vi.waitFor(() => {
    expect(stub.invoke).toHaveBeenCalled();
  });
  const written = await host.readEvents({ chatId, cursor: 0, limit: 256 });
  const checkpoints = checkpointRows(written.events);
  const late = subscribe(host, chatId);
  stub.release();
  const received = await readUntil(late, (event) => event.type === 'text-end');
  return { answer, beforeJoin, checkpoints, received };
};

/** What the model assumes a late subscriber gets: the open block from offset 0, its later delta and its end. */
const fromTheBeginning = [
  { type: 'text-start' },
  { type: 'text-delta', delta: firstHalf, offset: 0 },
  { type: 'text-delta', delta: secondHalf },
  { type: 'text-end', content: `${firstHalf}${secondHalf}` },
];

/**
 * A model whose first step writes one whole text block and a read call, and whose second step streams the first half
 * of a sentence and holds until `release`. The first step's final row is appended before the second step starts.
 */
const twoStepModel = (): { modelTransport: ModelTransport; secondStarted: Promise<void>; release: () => void } => {
  const { held, release } = hold();
  const started = Promise.withResolvers<void>();
  let calls = 0;
  const modelTransport: ModelTransport = {
    funding: { type: 'unfunded' },
    async *stream() {
      calls += 1;
      if (calls === 1) {
        yield { type: 'text-delta', contentIndex: 0, text: 'The first step.' } as const;
        yield { type: 'text-end', contentIndex: 0, content: 'The first step.' } as const;
        yield {
          type: 'tool-input',
          contentIndex: 1,
          toolCallId: testToolCallId('call-first-step'),
          toolName: 'read_file',
          input: { targetFile: 'main.ts' },
        } as const;
        yield { type: 'completed', stopReason: 'toolUse' } as const;
        return;
      }
      if (calls > 2) {
        yield { type: 'completed', stopReason: 'stop' } as const;
        return;
      }
      yield { type: 'text-delta', contentIndex: 0, text: firstHalf } as const;
      started.resolve();
      await held;
      yield { type: 'text-delta', contentIndex: 0, text: secondHalf } as const;
      yield { type: 'text-end', contentIndex: 0, content: `${firstHalf}${secondHalf}` } as const;
      yield { type: 'completed', stopReason: 'stop' } as const;
    },
  };
  return { modelTransport, secondStarted: started.promise, release };
};

afterEach(async () => {
  for (const release of releases.splice(0)) {
    release();
  }
  for (const stop of stops.splice(0)) {
    stop.abort();
  }
  await launcher?.close();
  launcher = undefined;
  await Promise.all(roots.splice(0).map(async (root) => rm(root, { recursive: true, force: true })));
});

describe('LiveResume host assumption: a late subscriber', () => {
  it('should join while the step is parked inside the block (the preconditions of the row below)', async () => {
    const { answer, beforeJoin } = await joinMidBlock();

    expect(answer.status).toBe('applied');
    expect(textShapes(beforeJoin)).toContainEqual({ type: 'text-delta', delta: firstHalf });
  }, 30_000);

  it('should be sent the open block from offset 0, then its later delta and its end', async () => {
    const { received } = await joinMidBlock();

    expect(textShapes(received)).toEqual(fromTheBeginning);
  }, 30_000);

  it('should join after the open block was checkpointed and the call started (the preconditions of the row below)', async () => {
    const { answer, beforeJoin, checkpoints } = await joinAfterCheckpoint();

    expect(answer.status).toBe('applied');
    // The open block's checkpoint row was written before the late subscriber joined.
    expect(checkpoints).toHaveLength(1);
    expect(JSON.stringify(checkpoints[0]?.content)).toContain(firstHalf);
    expect(textShapes(beforeJoin)).toEqual([{ type: 'text-start' }, { type: 'text-delta', delta: firstHalf }]);
  }, 30_000);

  it("should be sent nothing of an earlier step's block or call, whose final and result rows were appended", async () => {
    const stub = twoStepModel();
    const invoke = vi.fn<ToolRegistry['invoke']>(async () => ({ content: 'source', isError: false }));
    const host = await makeLauncher({ modelTransport: stub.modelTransport, toolRegistry: readTools(invoke) });
    const answer = await start(host);
    await stub.secondStarted;
    await vi.waitFor(async () => {
      const written = await host.readEvents({ chatId, cursor: 0, limit: 256 });
      expect(
        written.events.some((event) => event.type === 'message.appended' && event.message.role === 'tool-output'),
      ).toBe(true);
    });

    const received = await readUntil(subscribe(host, chatId), (event) => event.type === 'text-delta');

    expect(answer.status).toBe('applied');
    expect(received.map((event) => shape(event))).toEqual([
      { type: 'text-start' },
      { type: 'text-delta', delta: firstHalf, offset: 0 },
    ]);
  }, 30_000);

  it("should be sent the open block from offset 0 after its checkpoint row, which retires nothing, and the call's progress only", async () => {
    const { received } = await joinAfterCheckpoint();

    expect(textShapes(received)).toEqual(fromTheBeginning);
    // The call's input row carries its call id and retired its start and end, which the page reads from the fold.
    expect(received.filter((event) => event.type.startsWith('tool-')).map((event) => shape(event))).toEqual([
      { type: 'tool-output-update' },
    ]);
    expect(received.find((event) => event.type === 'tool-output-update')).toMatchObject({ output: 'reading' });
  }, 30_000);
});

describe('LiveResume host assumption: a relaying worker (W3)', () => {
  afterEach(closeRelayFixture);

  const textStart = (messageId: string): AgentLiveEventPayload => ({
    type: 'text-start',
    messageId: testMessageId(messageId),
    contentIndex: 0,
  });
  const textDelta = (messageId: string, delta: string): AgentLiveEventPayload => ({
    type: 'text-delta',
    messageId: testMessageId(messageId),
    contentIndex: 0,
    delta,
  });
  const textEnd = (messageId: string, content: string): AgentLiveEventPayload => ({
    type: 'text-end',
    messageId: testMessageId(messageId),
    contentIndex: 0,
    content,
  });
  const atZero = (event: SourceLiveEvent): boolean => event.type === 'text-delta' && event.offset === 0;
  const ended = (event: SourceLiveEvent): boolean => event.type === 'text-end';
  const relayedShape = (event: SourceLiveEvent): Record<string, unknown> =>
    Object.fromEntries(Object.entries(event).filter(([key]) => ['type', 'delta', 'offset', 'content'].includes(key)));
  /** The text a page that applies each delta at its stated offset, or appends one that states none, shows. */
  const textOf = (events: readonly SourceLiveEvent[]): string => {
    let text = '';
    for (const event of events) {
      if (event.type === 'text-delta') {
        text = event.offset === undefined ? text + event.delta : text.slice(0, event.offset) + event.delta;
      } else if (event.type === 'text-end') {
        text = event.content;
      }
    }
    return text;
  };

  it("should post a delta still in the holder's broadcast window before the tail it answers an ls with (FlushFirst)", async () => {
    const chat = testChatId('relay-window');
    const fileSystem = memoryFileSystem();
    const holder = relayTab(fileSystem, agentWorkerIdSchema.parse('tab-a'));
    const relaying = relayTab(fileSystem, agentWorkerIdSchema.parse('tab-b'));
    const { turn } = await startTurn(holder, chat, storedRunIdSchema.parse('run-1'));
    await turn.publishLive!(textStart('msg-1'));
    await turn.publishLive!(textDelta('msg-1', 'Held'));
    const first = subscribeRelayed(relaying.launcher, chat);
    await readRelayed(first, atZero);

    /* The holder's broadcast window does not end on its own while the timers are held: the deltas wait in it. */
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    let late: ReturnType<typeof subscribeRelayed>;
    try {
      await turn.publishLive!(textDelta('msg-1', ' on'));
      await turn.publishLive!(textDelta('msg-1', ' hold'));
      late = subscribeRelayed(relaying.launcher, chat);
      await readRelayed(late, atZero);
      /* What the relaying worker's own buffers hold goes out before the timers run free again. */
      vi.runOnlyPendingTimers();
    } finally {
      vi.useRealTimers();
    }
    await turn.publishLive!(textDelta('msg-1', '!'));
    await turn.publishLive!(textEnd('msg-1', 'Held on hold!'));
    await readRelayed(late, ended);
    await readRelayed(first, ended);

    expect(late.read.map(relayedShape)).toEqual([
      { type: 'text-start' },
      { type: 'text-delta', delta: 'Held on hold', offset: 0 },
      { type: 'text-delta', delta: '!' },
      { type: 'text-end', content: 'Held on hold!' },
    ]);
    // The subscriber already relayed is sent the held deltas once, before the later ones.
    expect(textOf(first.read.filter((event) => event.type !== 'text-end'))).toBe('Held on hold!');
  }, 30_000);

  it('should withhold the next delta of a block an lt holding nothing of it un-anchors, until its end (relay-fence)', async () => {
    const chat = testChatId('relay-fence');
    const relaying = relayTab(memoryFileSystem(), agentWorkerIdSchema.parse('tab-b'));
    const holder = playHolder(chat, { sender: 'tab-a', epoch: 1 });
    /* Registered before any holder is heard; it anchors the block from relayed frames. */
    const subscription = subscribeRelayed(relaying.launcher, chat);
    holder.live(textStart('msg-1'));
    holder.live(textDelta('msg-1', 'A'));
    await readRelayed(subscription, (event) => event.type === 'text-delta');
    /* The first heartbeat: the worker asks and discards this subscriber's frames until the lt. */
    holder.heartbeat();
    holder.live(textDelta('msg-1', 'B'));
    await until(() => holder.asks.length === 1);
    /* The holder's generation was fenced: its tail holds nothing of the block. */
    holder.answer(holder.asks[0]!, []);
    holder.live(textDelta('msg-1', 'C'));
    holder.live(textEnd('msg-1', 'ABC'));
    await readRelayed(subscription, ended);

    expect(subscription.read.map(relayedShape)).toEqual([
      { type: 'text-start' },
      { type: 'text-delta', delta: 'A' },
      { type: 'text-end', content: 'ABC' },
    ]);
    // What the page shows stays a prefix of what the host produced until the block's end.
    expect(['A', 'ABC']).toContain(textOf(subscription.read.slice(0, 2)));
  }, 30_000);
});
