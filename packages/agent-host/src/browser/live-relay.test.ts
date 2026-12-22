/*
 * The relaying worker's tail sync (chat reconnect charter D7, W3; `apps/ui/specs/live-overlay/LiveResume.tla`). Two
 * tabs of one origin are two browser launchers in one Node process, over Node's Web Locks and `BroadcastChannel`:
 * the holder's runs are external turns the row drives event by event, and where a row needs a frame at an exact place
 * on the channel (an answer that holds nothing, an old holder's late answer, another build) another tab's leader is
 * played frame by frame. The relay's two conformance rows, the holder's buffered delta and the `relay-fence` trace,
 * are in `launchers/live-resume.assumptions.test.ts`.
 */

import { afterEach, describe, expect, it } from 'vitest';

import { StepClock } from '@taucad/xstate-testing/clock';

import { delays, heldLocks, memoryFileSystem, projectId, seedRunningChat, until } from '#browser/leadership.fixture.js';
import {
  closeRelayFixture,
  hasWaiting,
  playHolder,
  readUntil,
  relayTab,
  shapeOf,
  startTurn,
  subscribe,
} from '#browser/live-relay.fixture.js';
import type { Subscription } from '#browser/live-relay.fixture.js';
import { createLiveRelay } from '#browser/live-relay.js';
import { parseLeadershipFrame } from '#launchers/leadership/frames.js';
import { chatLeadershipNames } from '#launchers/leadership/names.js';
import type { AgentLiveEventPayload, SourceLiveEvent } from '#waist/ports.js';
import { agentWireVersion } from '#wire/frames.schema.js';
import { testChatId, testMessageId, testToolCallId } from '#test/wire-ids.fixture.js';
import { storedRunIdSchema } from '#wire/stored-ids.js';
import { agentWorkerIdSchema } from '#wire/ids.js';
import { exampleId } from '@taucad/ids/testing';
import { projectIdSchema } from '@taucad/project-core/project-id';

afterEach(closeRelayFixture);

const start = (messageId: string): AgentLiveEventPayload => ({
  type: 'text-start',
  messageId: testMessageId(messageId),
  contentIndex: 0,
});

/** A native delta: it states no offset. */
const delta = (messageId: string, text: string): AgentLiveEventPayload => ({
  type: 'text-delta',
  messageId: testMessageId(messageId),
  contentIndex: 0,
  delta: text,
});

/** A replayed delta: it states offset 0. */
const atZero = (messageId: string, text: string): AgentLiveEventPayload => ({
  type: 'text-delta',
  messageId: testMessageId(messageId),
  contentIndex: 0,
  delta: text,
  offset: 0,
});

const end = (messageId: string, content: string): AgentLiveEventPayload => ({
  type: 'text-end',
  messageId: testMessageId(messageId),
  contentIndex: 0,
  content,
});

const call = {
  messageId: testMessageId('msg-1'),
  contentIndex: 0,
  toolCallId: testToolCallId('call-1'),
  toolName: 'edit',
} as const;

const inputStart = (): AgentLiveEventPayload => ({ type: 'tool-input-start', ...call });

const inputDelta = (text: string): AgentLiveEventPayload => ({ type: 'tool-input-delta', ...call, delta: text });

const inputEnd = (input: Readonly<Record<string, number>>): AgentLiveEventPayload => ({
  type: 'tool-input-end',
  ...call,
  input,
});

const isEndOf =
  (messageId: string) =>
  (event: SourceLiveEvent): boolean =>
    event.type === 'text-end' && event.messageId === messageId;

const isTailOf =
  (messageId: string) =>
  (event: SourceLiveEvent): boolean =>
    event.type === 'text-delta' && event.messageId === messageId && event.offset === 0;

/** Open `chatId` on `tab` as a read does, and wait until it hears the holder of this build. */
const hearHolder = async (
  launcher: ReturnType<typeof relayTab>['launcher'],
  chatId: SourceLiveEvent['chatId'],
): Promise<void> => {
  const stop = new AbortController();
  // async-iife: bootstrap -- the read only opens the chat's channel; its answer is not the row's.
  const reading = (async () => {
    try {
      await launcher.read({ chatId, cursor: 0, limit: 1, maxBytes: 1_048_576, signal: stop.signal });
    } catch {
      /* Aborted below once the holder is heard. */
    }
  })();
  await until(() => launcher.stoppability(chatId) === 'stoppable');
  stop.abort();
  await reading;
};

describe('the relay asks the holder for its tail (D7)', () => {
  it('should send a subscriber that joins the second worker mid-step the whole open block, then later deltas, once', async () => {
    const fileSystem = memoryFileSystem();
    const holder = relayTab(fileSystem, agentWorkerIdSchema.parse('tab-a'));
    const relaying = relayTab(fileSystem, agentWorkerIdSchema.parse('tab-b'));
    const { turn } = await startTurn(holder, testChatId('relay-mid-step'), storedRunIdSchema.parse('run-1'));
    await turn.publishLive!(start('msg-1'));
    await turn.publishLive!(delta('msg-1', 'Hello '));
    await turn.publishLive!(delta('msg-1', 'world'));
    await hearHolder(relaying.launcher, testChatId('relay-mid-step'));

    const subscription = subscribe(relaying.launcher, testChatId('relay-mid-step'));
    const tail = await readUntil(subscription, isTailOf('msg-1'));
    await turn.publishLive!(delta('msg-1', '!'));
    await turn.publishLive!(end('msg-1', 'Hello world!'));
    const later = await readUntil(subscription, isEndOf('msg-1'));

    expect(tail.map((event) => shapeOf(event))).toEqual([
      { type: 'text-start', messageId: testMessageId('msg-1') },
      { type: 'text-delta', messageId: testMessageId('msg-1'), delta: 'Hello world', offset: 0 },
    ]);
    expect(later.map((event) => shapeOf(event))).toEqual([
      { type: 'text-delta', messageId: testMessageId('msg-1'), delta: '!' },
      { type: 'text-end', messageId: testMessageId('msg-1'), content: 'Hello world!' },
    ]);
  });

  it('should register a subscriber that joins before the worker opened the chat, then serve the tail on the first heartbeat', async () => {
    const fileSystem = memoryFileSystem();
    const clock = new StepClock();
    const holder = relayTab(fileSystem, agentWorkerIdSchema.parse('tab-a'), { clock });
    const relaying = relayTab(fileSystem, agentWorkerIdSchema.parse('tab-b'));
    const { turn } = await startTurn(holder, testChatId('relay-first-heartbeat'), storedRunIdSchema.parse('run-1'));
    await turn.publishLive!(start('msg-1'));
    await turn.publishLive!(delta('msg-1', 'Hello'));

    /* The relaying worker opens the chat now and has heard no holder: the claim's heartbeat went before it listened. */
    const subscription = subscribe(relaying.launcher, testChatId('relay-first-heartbeat'));
    await turn.publishLive!(delta('msg-1', ' there'));
    const registered = await readUntil(subscription, () => true);
    clock.advance(delays.heartbeatInterval);
    const tail = await readUntil(subscription, isTailOf('msg-1'));

    expect(registered.map((event) => shapeOf(event))).toEqual([
      { type: 'text-delta', messageId: testMessageId('msg-1'), delta: ' there' },
    ]);
    expect(tail.map((event) => shapeOf(event))).toEqual([
      { type: 'text-start', messageId: testMessageId('msg-1') },
      { type: 'text-delta', messageId: testMessageId('msg-1'), delta: 'Hello there', offset: 0 },
    ]);
  });

  it("should send a subscriber that joins while a call's input streams its start and end, none of its input deltas", async () => {
    const fileSystem = memoryFileSystem();
    const holder = relayTab(fileSystem, agentWorkerIdSchema.parse('tab-a'));
    const relaying = relayTab(fileSystem, agentWorkerIdSchema.parse('tab-b'));
    const { turn } = await startTurn(holder, testChatId('relay-tool-input'), storedRunIdSchema.parse('run-1'));
    const call = {
      messageId: testMessageId('msg-call'),
      contentIndex: 0,
      toolCallId: testToolCallId('call-1'),
      toolName: 'read_file',
    } as const;
    await turn.publishLive!({ type: 'tool-input-start', ...call });
    await turn.publishLive!({ type: 'tool-input-delta', ...call, delta: '{"targetFile":' });
    await hearHolder(relaying.launcher, testChatId('relay-tool-input'));

    const subscription = subscribe(relaying.launcher, testChatId('relay-tool-input'));
    const tail = await readUntil(subscription, (event) => event.type === 'tool-input-start');
    await turn.publishLive!({ type: 'tool-input-delta', ...call, delta: '"a.ts"}' });
    await turn.publishLive!({ type: 'tool-input-end', ...call, input: { targetFile: 'a.ts' } });
    const later = await readUntil(subscription, (event) => event.type === 'tool-input-end');

    expect(tail.map((event) => shapeOf(event))).toEqual([
      { type: 'tool-input-start', messageId: testMessageId('msg-call'), toolCallId: testToolCallId('call-1') },
    ]);
    expect(later.map((event) => shapeOf(event))).toEqual([
      {
        type: 'tool-input-end',
        messageId: testMessageId('msg-call'),
        toolCallId: testToolCallId('call-1'),
        input: { targetFile: 'a.ts' },
      },
    ]);
  });

  it('should register a subscriber at once when no holder is heard, and show a later run from its start', async () => {
    const fileSystem = memoryFileSystem();
    const relaying = relayTab(fileSystem, agentWorkerIdSchema.parse('tab-b'));
    const subscription = subscribe(relaying.launcher, testChatId('relay-no-holder'));
    const later = playHolder(testChatId('relay-no-holder'), { sender: 'tab-a', epoch: 1 });

    later.live(start('msg-1'));
    later.live(delta('msg-1', 'From the start'));
    const shown = await readUntil(subscription, (event) => event.type === 'text-delta');

    expect(shown.map((event) => shapeOf(event))).toEqual([
      { type: 'text-start', messageId: testMessageId('msg-1') },
      { type: 'text-delta', messageId: testMessageId('msg-1'), delta: 'From the start' },
    ]);
    expect(later.asks).toEqual([]);
  });
});

describe('the relay across holders (D7)', () => {
  it("should keep the stream open when the holder changes and send the new holder's tail", async () => {
    const fileSystem = memoryFileSystem();
    const relaying = relayTab(fileSystem, agentWorkerIdSchema.parse('tab-b'));
    const first = playHolder(testChatId('relay-change'), { sender: 'tab-a', epoch: 1 });
    const subscription = subscribe(relaying.launcher, testChatId('relay-change'));
    first.heartbeat();
    await until(() => first.asks.length === 1);
    first.answer(first.asks[0]!, [start('msg-1'), atZero('msg-1', 'Parked')]);
    const before = await readUntil(subscription, isTailOf('msg-1'));

    /* The provider is parked: the old holder stops, another tab takes the chat at a later epoch. */
    const next = playHolder(testChatId('relay-change'), { sender: 'tab-c', epoch: 2 });
    next.heartbeat();
    await until(() => next.asks.length === 1);
    next.answer(next.asks[0]!, [start('msg-2'), atZero('msg-2', 'Resumed')]);
    const after = await readUntil(subscription, isTailOf('msg-2'));
    /* The stream is still open: the new holder's next frame reaches it. */
    next.live(delta('msg-2', ' on'));
    const later = await readUntil(subscription, (event) => event.type === 'text-delta' && event.offset === undefined);

    expect(before.map((event) => shapeOf(event))).toEqual([
      { type: 'text-start', messageId: testMessageId('msg-1') },
      { type: 'text-delta', messageId: testMessageId('msg-1'), delta: 'Parked', offset: 0 },
    ]);
    expect(after.map((event) => shapeOf(event))).toEqual([
      { type: 'text-start', messageId: testMessageId('msg-2') },
      { type: 'text-delta', messageId: testMessageId('msg-2'), delta: 'Resumed', offset: 0 },
    ]);
    expect(later.map((event) => shapeOf(event))).toEqual([
      { type: 'text-delta', messageId: testMessageId('msg-2'), delta: ' on' },
    ]);
    expect(first.asks.map(({ epoch }) => epoch)).toEqual([1, 2]);
    expect(subscription.ended).toBe(false);
  });

  it('should discard an answer to the current ask from a worker other than the holder asked', async () => {
    const fileSystem = memoryFileSystem();
    const relaying = relayTab(fileSystem, agentWorkerIdSchema.parse('tab-b'));
    const old = playHolder(testChatId('relay-other-answer'), { sender: 'tab-a', epoch: 1 });
    const subscription = subscribe(relaying.launcher, testChatId('relay-other-answer'));
    old.heartbeat();
    await until(() => old.asks.length === 1);
    const next = playHolder(testChatId('relay-other-answer'), { sender: 'tab-c', epoch: 2 });
    next.heartbeat();
    await until(() => next.asks.length === 1 && old.asks.length === 2);

    /* A stale leader inside the steal window hears the ask meant for the new holder and answers it first. */
    old.answer(old.asks[1]!, [start('msg-old'), atZero('msg-old', 'Stale')]);
    next.answer(next.asks[0]!, [start('msg-new'), atZero('msg-new', 'Current')]);
    const shown = await readUntil(subscription, isTailOf('msg-new'));

    expect(old.asks[1]!.corr).toBe(next.asks[0]!.corr);
    expect(shown.map((event) => shapeOf(event))).toEqual([
      { type: 'text-start', messageId: testMessageId('msg-new') },
      { type: 'text-delta', messageId: testMessageId('msg-new'), delta: 'Current', offset: 0 },
    ]);
  });

  it("should discard the old holder's answer that arrives after the new holder was asked", async () => {
    const fileSystem = memoryFileSystem();
    const relaying = relayTab(fileSystem, agentWorkerIdSchema.parse('tab-b'));
    const old = playHolder(testChatId('relay-stale'), { sender: 'tab-a', epoch: 1 });
    const subscription = subscribe(relaying.launcher, testChatId('relay-stale'));
    old.heartbeat();
    await until(() => old.asks.length === 1);
    const next = playHolder(testChatId('relay-stale'), { sender: 'tab-c', epoch: 2 });
    next.heartbeat();
    await until(() => next.asks.length === 1);

    old.answer(old.asks[0]!, [start('msg-old'), atZero('msg-old', 'Stale')]);
    next.answer(next.asks[0]!, [start('msg-new'), atZero('msg-new', 'Current')]);
    const shown = await readUntil(subscription, isTailOf('msg-new'));

    expect(old.asks[0]!.corr).not.toBe(next.asks[0]!.corr);
    expect(shown.map((event) => shapeOf(event))).toEqual([
      { type: 'text-start', messageId: testMessageId('msg-new') },
      { type: 'text-delta', messageId: testMessageId('msg-new'), delta: 'Current', offset: 0 },
    ]);
  });

  it('should give each of two subscribers waiting on one holder only the answer under its own id', () => {
    const asks: string[] = [];
    const relay = createLiveRelay({
      ask: (_holder, corr) => {
        asks.push(corr);
      },
      correlation: () => `corr-${String(asks.length + 1)}`,
    });
    const replayed: Array<{ who: string; messages: string[] }> = [];
    const sinkOf = (who: string) => ({
      replay: (events: readonly SourceLiveEvent[]) => {
        replayed.push({ who, messages: events.map((event) => ('messageId' in event ? event.messageId : '')) });
      },
    });
    relay.heard({ kind: 'other', sender: agentWorkerIdSchema.parse('tab-a'), epoch: 1, foreign: false });
    relay.attach(sinkOf('first'));
    relay.attach(sinkOf('second'));
    const tail = (messageId: string): SourceLiveEvent =>
      // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- a spread of the payload union cannot narrow to one event shape.
      ({
        ...start(messageId),
        chatId: testChatId('relay-two'),
        runId: 'run-1',
        sourceGeneration: 'generation-a',
      }) as SourceLiveEvent;

    /* The second subscriber's answer comes first, from the very holder both asked. */
    relay.answered({
      corr: asks[1]!,
      sender: agentWorkerIdSchema.parse('tab-a'),
      epoch: 1,
      events: [tail('msg-second')],
      withheldInputs: new Set(),
    });
    relay.answered({
      corr: asks[0]!,
      sender: agentWorkerIdSchema.parse('tab-a'),
      epoch: 1,
      events: [tail('msg-first')],
      withheldInputs: new Set(),
    });

    expect(asks).toHaveLength(2);
    expect(replayed).toEqual([
      { who: 'second', messages: ['msg-second'] },
      { who: 'first', messages: ['msg-first'] },
    ]);
  });

  it('should register a waiting subscriber at once when this worker claims the writer, and show its run from its start', async () => {
    const fileSystem = memoryFileSystem();
    const relaying = relayTab(fileSystem, agentWorkerIdSchema.parse('tab-b'));
    const silent = playHolder(testChatId('relay-claim'), { sender: 'tab-a', epoch: 1 });
    const subscription = subscribe(relaying.launcher, testChatId('relay-claim'));
    silent.heartbeat();
    await until(() => silent.asks.length === 1);

    /* The person sends a message here; the holder never answers, so this worker takes the chat. */
    const { turn } = await startTurn(relaying, testChatId('relay-claim'), storedRunIdSchema.parse('run-b'));
    await turn.publishLive!(start('msg-b'));
    await turn.publishLive!(delta('msg-b', 'Mine'));
    await turn.publishLive!(end('msg-b', 'Mine'));
    const shown = await readUntil(subscription, isEndOf('msg-b'));

    expect(shown.map((event) => shapeOf(event))).toEqual([
      { type: 'text-start', messageId: testMessageId('msg-b') },
      { type: 'text-delta', messageId: testMessageId('msg-b'), delta: 'Mine' },
      { type: 'text-end', messageId: testMessageId('msg-b'), content: 'Mine' },
    ]);
  });

  it('should register a waiting subscriber at once when the holder releases and no other is heard', async () => {
    const fileSystem = memoryFileSystem();
    const relaying = relayTab(fileSystem, agentWorkerIdSchema.parse('tab-b'));
    const released = playHolder(testChatId('relay-release'), { sender: 'tab-a', epoch: 1 });
    const subscription = subscribe(relaying.launcher, testChatId('relay-release'));
    released.heartbeat();
    await until(() => released.asks.length === 1);

    released.release();
    await until(() => relaying.launcher.stoppability(testChatId('relay-release')) === 'background-window');
    /* A later run's first frames, before its holder's heartbeat is heard. */
    const later = playHolder(testChatId('relay-release'), { sender: 'tab-c', epoch: 2 });
    later.live(start('msg-later'));
    later.live(delta('msg-later', 'Later'));
    const shown = await readUntil(subscription, (event) => event.type === 'text-delta');

    expect(shown.map((event) => shapeOf(event))).toEqual([
      { type: 'text-start', messageId: testMessageId('msg-later') },
      { type: 'text-delta', messageId: testMessageId('msg-later'), delta: 'Later' },
    ]);
  });
});

describe('the relay un-anchors on lt what the tail does not hold (D7, C15)', () => {
  /** The `relay-fence` trace, with an answer whose tail lost the block: `rest` is what the holder answers. */
  const unanchored = async (
    chatId: SourceLiveEvent['chatId'],
    rest: readonly AgentLiveEventPayload[],
  ): Promise<Subscription> => {
    const fileSystem = memoryFileSystem();
    const relaying = relayTab(fileSystem, agentWorkerIdSchema.parse('tab-b'));
    const holder = playHolder(chatId, { sender: 'tab-a', epoch: 1 });
    const subscription = subscribe(relaying.launcher, chatId);
    holder.live(start('msg-1'));
    holder.live(delta('msg-1', 'A'));
    await readUntil(subscription, (event) => event.type === 'text-delta');
    holder.heartbeat();
    holder.live(delta('msg-1', 'B'));
    await until(() => holder.asks.length === 1);
    holder.answer(holder.asks[0]!, rest);
    holder.live(delta('msg-1', 'C'));
    holder.live(end('msg-1', 'ABC'));
    await readUntil(subscription, isEndOf('msg-1'));
    return subscription;
  };

  it("should withhold a block's offset-less deltas after a cap dropped it from the tail, until its end", async () => {
    /* Past the cap the holder dropped the block's message; another message's block is still in its tail. */
    const subscription = await unanchored(testChatId('relay-dropped'), [start('msg-2'), atZero('msg-2', 'Kept')]);

    expect(subscription.read.map((event) => shapeOf(event))).toEqual([
      { type: 'text-start', messageId: testMessageId('msg-1') },
      { type: 'text-delta', messageId: testMessageId('msg-1'), delta: 'A' },
      { type: 'text-start', messageId: testMessageId('msg-2') },
      { type: 'text-delta', messageId: testMessageId('msg-2'), delta: 'Kept', offset: 0 },
      { type: 'text-end', messageId: testMessageId('msg-1'), content: 'ABC' },
    ]);
  });
});

describe('the relay withholds what an lt leaves a gap in (D7, C15)', () => {
  it("should keep a relayed call's input deltas an in-order prefix after an lt that does not list the call", async () => {
    const relaying = relayTab(memoryFileSystem(), agentWorkerIdSchema.parse('tab-b'));
    const holder = playHolder(testChatId('relay-input-gap'), { sender: 'tab-a', epoch: 1 });
    const subscription = subscribe(relaying.launcher, testChatId('relay-input-gap'));
    holder.live(inputStart());
    holder.live(inputDelta('{"a":'));
    await readUntil(subscription, (event) => event.type === 'tool-input-delta');
    holder.heartbeat();
    /* Discarded while the subscriber waits for the answer. */
    holder.live(inputDelta('1,'));
    await until(() => holder.asks.length === 1);
    /* Past the subscriber budget the tail is empty and lists no call. */
    holder.answer(holder.asks[0]!, []);
    holder.live(inputDelta('"b":2}'));
    holder.live(inputEnd({ a: 1, b: 2 }));
    await readUntil(subscription, (event) => event.type === 'tool-input-end');

    expect(subscription.read.map((event) => shapeOf(event))).toEqual([
      { type: 'tool-input-start', messageId: testMessageId('msg-1'), toolCallId: testToolCallId('call-1') },
      {
        type: 'tool-input-delta',
        messageId: testMessageId('msg-1'),
        toolCallId: testToolCallId('call-1'),
        delta: '{"a":',
      },
      {
        type: 'tool-input-end',
        messageId: testMessageId('msg-1'),
        toolCallId: testToolCallId('call-1'),
        input: { a: 1, b: 2 },
      },
    ]);
  });

  it("should withhold a block this worker's own tail sent, once an lt from a new holder does not hold it", () => {
    const asks: string[] = [];
    const relay = createLiveRelay({
      ask: (_holder, corr) => {
        asks.push(corr);
      },
      correlation: () => `corr-${String(asks.length + 1)}`,
    });
    relay.heard({ kind: 'self' });
    const own = (event: AgentLiveEventPayload): SourceLiveEvent =>
      // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- a spread of the payload union cannot narrow to one event shape.
      ({
        ...event,
        chatId: testChatId('relay-self-tail'),
        runId: 'run-1',
        sourceGeneration: 'generation-b',
      }) as SourceLiveEvent;
    /* The subscriber joined while this worker wrote: its own tail sent the block's start and its delta at 0. */
    const gate = relay.attach({ replay: () => undefined }, [own(start('msg-1')), own(atZero('msg-1', 'Mine'))]);
    relay.heard({ kind: 'other', sender: agentWorkerIdSchema.parse('tab-a'), epoch: 2, foreign: false });
    relay.answered({
      corr: asks[0]!,
      sender: agentWorkerIdSchema.parse('tab-a'),
      epoch: 2,
      events: [],
      withheldInputs: new Set(),
    });

    expect(gate.admit(own(delta('msg-1', ' past a gap')))).toBe(false);
    expect(gate.admit(own(end('msg-1', 'Mine, all of it')))).toBe(true);
  });
});

describe('what the relay keeps and claims', () => {
  it("should keep nothing of a subscriber's block or call once it ended, muted or not", () => {
    const asks: string[] = [];
    const relay = createLiveRelay({
      ask: (_holder, corr) => {
        asks.push(corr);
      },
      correlation: () => `corr-${String(asks.length + 1)}`,
    });
    const own = (event: AgentLiveEventPayload): SourceLiveEvent =>
      // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- a spread of the payload union cannot narrow to one event shape.
      ({
        ...event,
        chatId: testChatId('relay-keeps-ended'),
        runId: 'run-1',
        sourceGeneration: 'generation-a',
      }) as SourceLiveEvent;
    relay.heard({ kind: 'self' });
    const gate = relay.attach({ replay: () => undefined }, [own(start('msg-1'))]);
    gate.admit(own(inputStart()));
    relay.heard({ kind: 'other', sender: agentWorkerIdSchema.parse('tab-a'), epoch: 2, foreign: false });
    /* The tail holds neither: the block is muted and the call's input withheld. */
    relay.answered({
      corr: asks[0]!,
      sender: agentWorkerIdSchema.parse('tab-a'),
      epoch: 2,
      events: [],
      withheldInputs: new Set(),
    });
    const kept = relay.retained;

    expect(gate.admit(own(end('msg-1', 'All of it')))).toBe(true);
    expect(gate.admit(own(inputEnd({ a: 1 })))).toBe(true);
    expect(gate.admit(own(start('msg-2')))).toBe(true);
    expect(gate.admit(own(end('msg-2', 'Next')))).toBe(true);
    expect(kept).toBeGreaterThan(0);
    expect(relay.retained).toBe(0);
  });

  it('should forget a block or call that ends while its subscriber waits for an lt, and withhold no ended call', () => {
    const asks: string[] = [];
    const withheld: string[][] = [];
    const relay = createLiveRelay({
      ask: (_holder, corr) => {
        asks.push(corr);
      },
      correlation: () => `corr-${String(asks.length + 1)}`,
    });
    const own = (event: AgentLiveEventPayload): SourceLiveEvent =>
      // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- a spread of the payload union cannot narrow to one event shape.
      ({
        ...event,
        chatId: testChatId('relay-gated-ends'),
        runId: 'run-1',
        sourceGeneration: 'generation-a',
      }) as SourceLiveEvent;
    relay.heard({ kind: 'self' });
    const sink = {
      replay: (_events: readonly SourceLiveEvent[], calls: ReadonlySet<string>) => {
        withheld.push([...calls]);
      },
    };
    const gate = relay.attach(sink, [own(start('msg-1')), own(inputStart())]);
    relay.heard({ kind: 'other', sender: agentWorkerIdSchema.parse('tab-a'), epoch: 2, foreign: false });
    /* Discarded while the subscriber waits: both end. */
    const discarded = [gate.admit(own(end('msg-1', 'All of it'))), gate.admit(own(inputEnd({ a: 1 })))];
    relay.answered({
      corr: asks[0]!,
      sender: agentWorkerIdSchema.parse('tab-a'),
      epoch: 2,
      events: [],
      withheldInputs: new Set(),
    });
    relay.heard({ kind: 'other', sender: agentWorkerIdSchema.parse('tab-c'), epoch: 3, foreign: false });
    relay.answered({
      corr: asks[1]!,
      sender: agentWorkerIdSchema.parse('tab-c'),
      epoch: 3,
      events: [],
      withheldInputs: new Set(),
    });

    expect(discarded).toEqual([false, false]);
    expect(withheld).toEqual([[], []]);
    expect(relay.retained).toBe(0);
  });

  it("should drop a subscriber that the holder's tail puts past the queue limit", async () => {
    const relaying = relayTab(memoryFileSystem(), agentWorkerIdSchema.parse('tab-b'));
    const holder = playHolder(testChatId('relay-tail-overflow'), { sender: 'tab-a', epoch: 1 });
    const subscription = subscribe(relaying.launcher, testChatId('relay-tail-overflow'));
    holder.heartbeat();
    await until(() => holder.asks.length === 1);
    /* Boundaries never merge: past 1,024 unread, the subscriber has stopped reading. */
    const tail = Array.from({ length: 1100 }, (_, index) => start(`msg-${String(index)}`));
    holder.answer(holder.asks[0]!, tail);
    const last = (event: SourceLiveEvent): boolean =>
      event.type === 'text-start' && event.messageId === testMessageId('msg-1099');

    await expect(readUntil(subscription, last)).rejects.toThrow(/fell too far behind/u);
  });

  it('should yield no live event and ask nothing of a holder of another build; its rows are read when durable', async () => {
    const fileSystem = memoryFileSystem();
    const relaying = relayTab(fileSystem, agentWorkerIdSchema.parse('tab-b'));
    const foreign = playHolder(testChatId('relay-foreign'), { sender: 'tab-a', epoch: 1, build: 'build-2' });
    const subscription = subscribe(relaying.launcher, testChatId('relay-foreign'));

    foreign.live(start('msg-1'));
    foreign.live(delta('msg-1', 'Unread'));
    foreign.heartbeat();
    await until(() => relaying.launcher.stoppability(testChatId('relay-foreign')) === 'other-build');
    seedRunningChat(fileSystem, testChatId('relay-foreign'));
    const rows = await relaying.launcher.readEvents({ chatId: testChatId('relay-foreign'), cursor: 0, limit: 10 });

    expect(await hasWaiting(subscription)).toBe(false);
    expect(foreign.asks).toEqual([]);
    expect(rows.events.map((row) => row.type)).toEqual([
      'run.lifecycle',
      'turn.history-projection-committed',
      'run.lifecycle',
    ]);
  });

  it('should read no further than the address of an lt sent to another worker', () => {
    const self = {
      chatId: testChatId('relay-addressed'),
      sender: agentWorkerIdSchema.parse('tab-b'),
      wire: agentWireVersion,
      build: 'build-1',
    };
    const read: PropertyKey[] = [];
    const events = new Proxy([], {
      get: (target, key, receiver) => {
        read.push(key);
        return Reflect.get(target, key, receiver) as unknown;
      },
    });
    const frame = (to: string): unknown => ({
      wire: agentWireVersion,
      build: 'build-1',
      kind: 'lt',
      chatId: testChatId('relay-addressed'),
      sender: 'tab-a',
      epoch: 1,
      body: { to, corr: 'corr-1', events, withheldInputs: [] },
    });

    expect(parseLeadershipFrame(frame('tab-c'), self)).toBeUndefined();
    expect(read).toEqual([]);
    expect(parseLeadershipFrame(frame('tab-b'), self)).toMatchObject({ kind: 'lt', corr: 'corr-1', events: [] });
    expect(read).not.toEqual([]);
  });

  it('should keep no tail on the relaying worker and claim nothing by listening', async () => {
    const fileSystem = memoryFileSystem();
    const holder = relayTab(fileSystem, agentWorkerIdSchema.parse('tab-a'));
    const relaying = relayTab(fileSystem, agentWorkerIdSchema.parse('tab-b'));
    const { turn } = await startTurn(holder, testChatId('relay-keeps-nothing'), storedRunIdSchema.parse('run-1'));
    await turn.publishLive!(start('msg-1'));
    await turn.publishLive!(delta('msg-1', 'Relayed'));
    await hearHolder(relaying.launcher, testChatId('relay-keeps-nothing'));
    const first = subscribe(relaying.launcher, testChatId('relay-keeps-nothing'));
    await readUntil(first, isTailOf('msg-1'));

    const locks = await heldLocks();
    holder.finish();
    await holder.launcher.close();
    await until(() => relaying.launcher.stoppability(testChatId('relay-keeps-nothing')) === 'background-window');
    const after = subscribe(relaying.launcher, testChatId('relay-keeps-nothing'));

    expect(
      locks.filter(
        (name) =>
          name === chatLeadershipNames(exampleId(projectIdSchema, projectId), testChatId('relay-keeps-nothing')).lock,
      ),
    ).toHaveLength(1);
    expect(relaying.launcher.stoppability(testChatId('relay-keeps-nothing'))).toBe('background-window');
    expect(await hasWaiting(after)).toBe(false);
  });
});
