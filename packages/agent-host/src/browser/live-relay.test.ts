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
import { chatLeadershipNames } from '#launchers/leadership/names.js';
import type { AgentLiveEventPayload, SourceLiveEvent } from '#waist/ports.js';

afterEach(closeRelayFixture);

const start = (messageId: string): AgentLiveEventPayload => ({ type: 'text-start', messageId, contentIndex: 0 });

/** A native delta: it states no offset. */
const delta = (messageId: string, text: string): AgentLiveEventPayload => ({
  type: 'text-delta',
  messageId,
  contentIndex: 0,
  delta: text,
});

/** A replayed delta: it states offset 0. */
const atZero = (messageId: string, text: string): AgentLiveEventPayload => ({
  type: 'text-delta',
  messageId,
  contentIndex: 0,
  delta: text,
  offset: 0,
});

const end = (messageId: string, content: string): AgentLiveEventPayload => ({
  type: 'text-end',
  messageId,
  contentIndex: 0,
  content,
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
const hearHolder = async (launcher: ReturnType<typeof relayTab>['launcher'], chatId: string): Promise<void> => {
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
    const holder = relayTab(fileSystem, 'tab-a');
    const relaying = relayTab(fileSystem, 'tab-b');
    const { turn } = await startTurn(holder, 'relay-mid-step', 'run-1');
    await turn.publishLive!(start('msg-1'));
    await turn.publishLive!(delta('msg-1', 'Hello '));
    await turn.publishLive!(delta('msg-1', 'world'));
    await hearHolder(relaying.launcher, 'relay-mid-step');

    const subscription = subscribe(relaying.launcher, 'relay-mid-step');
    const tail = await readUntil(subscription, isTailOf('msg-1'));
    await turn.publishLive!(delta('msg-1', '!'));
    await turn.publishLive!(end('msg-1', 'Hello world!'));
    const later = await readUntil(subscription, isEndOf('msg-1'));

    expect(tail.map((event) => shapeOf(event))).toEqual([
      { type: 'text-start', messageId: 'msg-1' },
      { type: 'text-delta', messageId: 'msg-1', delta: 'Hello world', offset: 0 },
    ]);
    expect(later.map((event) => shapeOf(event))).toEqual([
      { type: 'text-delta', messageId: 'msg-1', delta: '!' },
      { type: 'text-end', messageId: 'msg-1', content: 'Hello world!' },
    ]);
  });

  it('should register a subscriber that joins before the worker opened the chat, then serve the tail on the first heartbeat', async () => {
    const fileSystem = memoryFileSystem();
    const clock = new StepClock();
    const holder = relayTab(fileSystem, 'tab-a', { clock });
    const relaying = relayTab(fileSystem, 'tab-b');
    const { turn } = await startTurn(holder, 'relay-first-heartbeat', 'run-1');
    await turn.publishLive!(start('msg-1'));
    await turn.publishLive!(delta('msg-1', 'Hello'));

    /* The relaying worker opens the chat now and has heard no holder: the claim's heartbeat went before it listened. */
    const subscription = subscribe(relaying.launcher, 'relay-first-heartbeat');
    await turn.publishLive!(delta('msg-1', ' there'));
    const registered = await readUntil(subscription, () => true);
    clock.advance(delays.heartbeatInterval);
    const tail = await readUntil(subscription, isTailOf('msg-1'));

    expect(registered.map((event) => shapeOf(event))).toEqual([
      { type: 'text-delta', messageId: 'msg-1', delta: ' there' },
    ]);
    expect(tail.map((event) => shapeOf(event))).toEqual([
      { type: 'text-start', messageId: 'msg-1' },
      { type: 'text-delta', messageId: 'msg-1', delta: 'Hello there', offset: 0 },
    ]);
  });

  it("should send a subscriber that joins while a call's input streams its start and end, none of its input deltas", async () => {
    const fileSystem = memoryFileSystem();
    const holder = relayTab(fileSystem, 'tab-a');
    const relaying = relayTab(fileSystem, 'tab-b');
    const { turn } = await startTurn(holder, 'relay-tool-input', 'run-1');
    const call = { messageId: 'msg-call', contentIndex: 0, toolCallId: 'call-1', toolName: 'read_file' } as const;
    await turn.publishLive!({ type: 'tool-input-start', ...call });
    await turn.publishLive!({ type: 'tool-input-delta', ...call, delta: '{"targetFile":' });
    await hearHolder(relaying.launcher, 'relay-tool-input');

    const subscription = subscribe(relaying.launcher, 'relay-tool-input');
    const tail = await readUntil(subscription, (event) => event.type === 'tool-input-start');
    await turn.publishLive!({ type: 'tool-input-delta', ...call, delta: '"a.ts"}' });
    await turn.publishLive!({ type: 'tool-input-end', ...call, input: { targetFile: 'a.ts' } });
    const later = await readUntil(subscription, (event) => event.type === 'tool-input-end');

    expect(tail.map((event) => shapeOf(event))).toEqual([
      { type: 'tool-input-start', messageId: 'msg-call', toolCallId: 'call-1' },
    ]);
    expect(later.map((event) => shapeOf(event))).toEqual([
      { type: 'tool-input-end', messageId: 'msg-call', toolCallId: 'call-1', input: { targetFile: 'a.ts' } },
    ]);
  });

  it('should register a subscriber at once when no holder is heard, and show a later run from its start', async () => {
    const fileSystem = memoryFileSystem();
    const relaying = relayTab(fileSystem, 'tab-b');
    const subscription = subscribe(relaying.launcher, 'relay-no-holder');
    const later = playHolder('relay-no-holder', { sender: 'tab-a', epoch: 1 });

    later.live(start('msg-1'));
    later.live(delta('msg-1', 'From the start'));
    const shown = await readUntil(subscription, (event) => event.type === 'text-delta');

    expect(shown.map((event) => shapeOf(event))).toEqual([
      { type: 'text-start', messageId: 'msg-1' },
      { type: 'text-delta', messageId: 'msg-1', delta: 'From the start' },
    ]);
    expect(later.asks).toEqual([]);
  });
});

describe('the relay across holders (D7)', () => {
  it("should keep the stream open when the holder changes and send the new holder's tail", async () => {
    const fileSystem = memoryFileSystem();
    const relaying = relayTab(fileSystem, 'tab-b');
    const first = playHolder('relay-change', { sender: 'tab-a', epoch: 1 });
    const subscription = subscribe(relaying.launcher, 'relay-change');
    first.heartbeat();
    await until(() => first.asks.length === 1);
    first.answer(first.asks[0]!, [start('msg-1'), atZero('msg-1', 'Parked')]);
    const before = await readUntil(subscription, isTailOf('msg-1'));

    /* The provider is parked: the old holder stops, another tab takes the chat at a later epoch. */
    const next = playHolder('relay-change', { sender: 'tab-c', epoch: 2 });
    next.heartbeat();
    await until(() => next.asks.length === 1);
    next.answer(next.asks[0]!, [start('msg-2'), atZero('msg-2', 'Resumed')]);
    const after = await readUntil(subscription, isTailOf('msg-2'));

    expect(before.map((event) => shapeOf(event))).toEqual([
      { type: 'text-start', messageId: 'msg-1' },
      { type: 'text-delta', messageId: 'msg-1', delta: 'Parked', offset: 0 },
    ]);
    expect(after.map((event) => shapeOf(event))).toEqual([
      { type: 'text-start', messageId: 'msg-2' },
      { type: 'text-delta', messageId: 'msg-2', delta: 'Resumed', offset: 0 },
    ]);
    expect(first.asks.map(({ epoch }) => epoch)).toEqual([1, 2]);
    expect(subscription.ended).toBe(false);
  });

  it("should discard the old holder's answer that arrives after the new holder was asked", async () => {
    const fileSystem = memoryFileSystem();
    const relaying = relayTab(fileSystem, 'tab-b');
    const old = playHolder('relay-stale', { sender: 'tab-a', epoch: 1 });
    const subscription = subscribe(relaying.launcher, 'relay-stale');
    old.heartbeat();
    await until(() => old.asks.length === 1);
    const next = playHolder('relay-stale', { sender: 'tab-c', epoch: 2 });
    next.heartbeat();
    await until(() => next.asks.length === 1);

    old.answer(old.asks[0]!, [start('msg-old'), atZero('msg-old', 'Stale')]);
    next.answer(next.asks[0]!, [start('msg-new'), atZero('msg-new', 'Current')]);
    const shown = await readUntil(subscription, isTailOf('msg-new'));

    expect(old.asks[0]!.corr).not.toBe(next.asks[0]!.corr);
    expect(shown.map((event) => shapeOf(event))).toEqual([
      { type: 'text-start', messageId: 'msg-new' },
      { type: 'text-delta', messageId: 'msg-new', delta: 'Current', offset: 0 },
    ]);
  });

  it('should register a waiting subscriber at once when this worker claims the writer, and show its run from its start', async () => {
    const fileSystem = memoryFileSystem();
    const relaying = relayTab(fileSystem, 'tab-b');
    const silent = playHolder('relay-claim', { sender: 'tab-a', epoch: 1 });
    const subscription = subscribe(relaying.launcher, 'relay-claim');
    silent.heartbeat();
    await until(() => silent.asks.length === 1);

    /* The person sends a message here; the holder never answers, so this worker takes the chat. */
    const { turn } = await startTurn(relaying, 'relay-claim', 'run-b');
    await turn.publishLive!(start('msg-b'));
    await turn.publishLive!(delta('msg-b', 'Mine'));
    await turn.publishLive!(end('msg-b', 'Mine'));
    const shown = await readUntil(subscription, isEndOf('msg-b'));

    expect(shown.map((event) => shapeOf(event))).toEqual([
      { type: 'text-start', messageId: 'msg-b' },
      { type: 'text-delta', messageId: 'msg-b', delta: 'Mine' },
      { type: 'text-end', messageId: 'msg-b', content: 'Mine' },
    ]);
  });

  it('should register a waiting subscriber at once when the holder releases and no other is heard', async () => {
    const fileSystem = memoryFileSystem();
    const relaying = relayTab(fileSystem, 'tab-b');
    const released = playHolder('relay-release', { sender: 'tab-a', epoch: 1 });
    const subscription = subscribe(relaying.launcher, 'relay-release');
    released.heartbeat();
    await until(() => released.asks.length === 1);

    released.release();
    await until(() => relaying.launcher.stoppability('relay-release') === 'background-window');
    /* A later run's first frames, before its holder's heartbeat is heard. */
    const later = playHolder('relay-release', { sender: 'tab-c', epoch: 2 });
    later.live(start('msg-later'));
    later.live(delta('msg-later', 'Later'));
    const shown = await readUntil(subscription, (event) => event.type === 'text-delta');

    expect(shown.map((event) => shapeOf(event))).toEqual([
      { type: 'text-start', messageId: 'msg-later' },
      { type: 'text-delta', messageId: 'msg-later', delta: 'Later' },
    ]);
  });
});

describe('the relay un-anchors on lt what the tail does not hold (D7, C15)', () => {
  /** The `relay-fence` trace, with an answer whose tail lost the block: `rest` is what the holder answers. */
  const unanchored = async (chatId: string, rest: readonly AgentLiveEventPayload[]): Promise<Subscription> => {
    const fileSystem = memoryFileSystem();
    const relaying = relayTab(fileSystem, 'tab-b');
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
    const subscription = await unanchored('relay-dropped', [start('msg-2'), atZero('msg-2', 'Kept')]);

    expect(subscription.read.map((event) => shapeOf(event))).toEqual([
      { type: 'text-start', messageId: 'msg-1' },
      { type: 'text-delta', messageId: 'msg-1', delta: 'A' },
      { type: 'text-start', messageId: 'msg-2' },
      { type: 'text-delta', messageId: 'msg-2', delta: 'Kept', offset: 0 },
      { type: 'text-end', messageId: 'msg-1', content: 'ABC' },
    ]);
  });
});

describe('what the relay keeps and claims', () => {
  it('should yield no live event and ask nothing of a holder of another build; its rows are read when durable', async () => {
    const fileSystem = memoryFileSystem();
    const relaying = relayTab(fileSystem, 'tab-b');
    const foreign = playHolder('relay-foreign', { sender: 'tab-a', epoch: 1, build: 'build-2' });
    const subscription = subscribe(relaying.launcher, 'relay-foreign');

    foreign.live(start('msg-1'));
    foreign.live(delta('msg-1', 'Unread'));
    foreign.heartbeat();
    await until(() => relaying.launcher.stoppability('relay-foreign') === 'other-build');
    seedRunningChat(fileSystem, 'relay-foreign');
    const rows = await relaying.launcher.readEvents({ chatId: 'relay-foreign', cursor: 0, limit: 10 });

    expect(await hasWaiting(subscription)).toBe(false);
    expect(foreign.asks).toEqual([]);
    expect(rows.events.map((row) => row.type)).toEqual([
      'run.lifecycle',
      'turn.history-projection-committed',
      'run.lifecycle',
    ]);
  });

  it('should keep no tail on the relaying worker and claim nothing by listening', async () => {
    const fileSystem = memoryFileSystem();
    const holder = relayTab(fileSystem, 'tab-a');
    const relaying = relayTab(fileSystem, 'tab-b');
    const { turn } = await startTurn(holder, 'relay-keeps-nothing', 'run-1');
    await turn.publishLive!(start('msg-1'));
    await turn.publishLive!(delta('msg-1', 'Relayed'));
    await hearHolder(relaying.launcher, 'relay-keeps-nothing');
    const first = subscribe(relaying.launcher, 'relay-keeps-nothing');
    await readUntil(first, isTailOf('msg-1'));

    const locks = await heldLocks();
    holder.finish();
    await holder.launcher.close();
    await until(() => relaying.launcher.stoppability('relay-keeps-nothing') === 'background-window');
    const after = subscribe(relaying.launcher, 'relay-keeps-nothing');

    expect(locks.filter((name) => name === chatLeadershipNames(projectId, 'relay-keeps-nothing').lock)).toHaveLength(1);
    expect(relaying.launcher.stoppability('relay-keeps-nothing')).toBe('background-window');
    expect(await hasWaiting(after)).toBe(false);
  });
});
