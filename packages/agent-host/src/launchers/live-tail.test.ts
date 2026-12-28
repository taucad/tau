/*
 * The host's live tail as a pure module (chat reconnect charter D5, invariant I7): what a generation keeps, what each
 * appended row retires, and what a cap drops. The launcher's wiring of the same rules is in
 * `agent-launcher.live-tail.test.ts`.
 */

import { describe, expect, it, vi } from 'vitest';

import { createLiveTail, liveTailSubscriberBytes } from '#launchers/live-tail.js';
import type { LiveTail } from '#launchers/live-tail.js';
import type { EventLogAppendOutcome } from '#log/event-log-appender.js';
import type { AgentLogEvent, ProviderMessage, RunLifecycleState } from '#log/event-types.js';
import type { SourceLiveEvent } from '#waist/ports.js';
import { testChatId, testMessageId, testToolCallId } from '#test/wire-ids.fixture.js';
import { storedRunIdSchema } from '#wire/stored-ids.js';

const chatId = testChatId('chat-tail');
const runId = storedRunIdSchema.parse('run-tail');

const at = (generation: string) => ({ chatId, runId, sourceGeneration: generation, contentIndex: 0 }) as const;

const start = (messageId: string, generation = 'g1'): SourceLiveEvent => ({
  ...at(generation),
  type: 'text-start',
  messageId: testMessageId(messageId),
});

const delta = (
  messageId: string,
  text: string,
  { generation = 'g1', offset }: Readonly<{ generation?: string; offset?: number }> = {},
): SourceLiveEvent => ({
  ...at(generation),
  type: 'text-delta',
  messageId: testMessageId(messageId),
  delta: text,
  ...(offset === undefined ? {} : { offset }),
});

const base = {
  version: 1,
  leaderEpoch: 'term',
  sequence: 1,
  recordedAt: '2026-12-09T00:00:00.000Z',
  runId,
} as const;

const lifecycle = (state: RunLifecycleState): AgentLogEvent => ({ ...base, type: 'run.lifecycle', state });

const assistant = (id: string, checkpoint = false): AgentLogEvent => {
  const message: ProviderMessage = {
    id: testMessageId(id),
    role: 'assistant',
    content: [{ type: 'text', text: 'whatever' }],
    ...(checkpoint ? { metadata: { tauInternal: { kind: 'stream-checkpoint', streamState: 'checkpoint' } } } : {}),
  };
  return { ...base, type: 'message.appended', message };
};

const appended: EventLogAppendOutcome = { appended: true, endCursor: 1 };
const notAppended: EventLogAppendOutcome = { appended: false, endCursor: 0 };

/** The messages, in order, whose text the tail would send a subscriber that joins now. */
const sent = (tail: LiveTail): string[] =>
  tail
    .snapshot(chatId)
    .events.flatMap((event) => (event.type === 'text-delta' ? [`${event.messageId}:${event.delta}`] : []));

/** What the page's early staging (U17) charges for events: each one's UTF-8 JSON, as it goes on the wire. */
const wireBytes = (events: readonly SourceLiveEvent[]): number =>
  events.reduce((sum, event) => sum + new TextEncoder().encode(JSON.stringify(event)).byteLength, 0);

/** A tail at the default caps holding one open block of `text` and a call whose input is streaming. */
const holding = (text: string): LiveTail => {
  const tail = createLiveTail();
  tail.begin(chatId, 'g1');
  tail.observe(start('msg-a'));
  tail.observe(delta('msg-a', text));
  const call = {
    ...at('g1'),
    messageId: testMessageId('msg-tool'),
    toolName: 'read',
    toolCallId: testToolCallId('call-streaming'),
  } as const;
  tail.observe({ ...call, type: 'tool-input-start' });
  tail.observe({ ...call, type: 'tool-input-delta', delta: '{"a"' });
  return tail;
};

const opened = (generation = 'g1'): LiveTail => {
  const tail = createLiveTail({ chatBytes: 100, processBytes: 1000 });
  tail.begin(chatId, generation);
  return tail;
};

describe('createLiveTail', () => {
  it('should keep a block only from its start, and send it from offset 0', () => {
    const tail = opened();
    tail.observe(delta('msg-before', 'no start'));
    tail.observe(start('msg-a'));
    tail.observe(delta('msg-a', 'Hello, '));
    tail.observe(delta('msg-a', 'world'));

    expect(tail.snapshot(chatId).events).toEqual([
      start('msg-a'),
      { ...at('g1'), type: 'text-delta', messageId: testMessageId('msg-a'), delta: 'Hello, world', offset: 0 },
    ]);
  });

  it('should give a block that started before a new generation began no entry', () => {
    const tail = opened('g1');
    tail.observe(start('msg-a', 'g1'));
    tail.begin(chatId, 'g2');
    tail.observe(delta('msg-a', 'later', { generation: 'g2' }));
    tail.observe(delta('msg-a', 'stale', { generation: 'g1' }));

    expect(tail.snapshot(chatId).events).toEqual([]);
    expect(tail.bytes).toBe(0);
  });

  it('should keep nothing after a fence, though it still tracks a call whose input is streaming', () => {
    const tail = opened();
    tail.observe(start('msg-a'));
    tail.observe(delta('msg-a', 'kept'));
    tail.kill(chatId, 'fenced');
    tail.observe(delta('msg-a', ' after'));
    tail.observe(start('msg-b'));
    tail.observe({
      ...at('g1'),
      type: 'tool-input-start',
      messageId: testMessageId('msg-b'),
      toolCallId: testToolCallId('call-1'),
      toolName: 'read',
    });

    expect(tail.snapshot(chatId)).toEqual({ events: [], withheldInputs: new Set(['call-1']) });
    expect(tail.bytes).toBe(0);
  });

  it('should hold nothing for a chat whose writer closed', () => {
    const tail = opened();
    tail.observe(start('msg-a'));
    tail.observe(delta('msg-a', 'kept'));
    tail.kill(chatId, 'closed');
    tail.observe(start('msg-b'));

    expect(tail.snapshot(chatId)).toEqual({ events: [], withheldInputs: new Set() });
    expect(tail.bytes).toBe(0);
  });

  it('should retire nothing for a refused or failed append, and per appended outcome of a batch', () => {
    const tail = opened();
    for (const id of ['msg-a', 'msg-b', 'msg-c']) {
      tail.observe(start(id));
      tail.observe(delta(id, id));
    }
    tail.retire(chatId, [assistant('msg-a')], [notAppended]);
    tail.retire(chatId, [assistant('msg-a')], []);
    expect(sent(tail)).toEqual(['msg-a:msg-a', 'msg-b:msg-b', 'msg-c:msg-c']);

    tail.retire(chatId, [assistant('msg-a'), assistant('msg-b'), assistant('msg-c')], [appended, notAppended]);

    expect(sent(tail)).toEqual(['msg-b:msg-b', 'msg-c:msg-c']);
  });

  it('should retire nothing on a checkpoint row or a pause, and every entry of the run on its end only', () => {
    const tail = opened();
    tail.observe(start('msg-a'));
    tail.observe(delta('msg-a', 'open'));
    tail.observe({ ...start('msg-other'), runId: storedRunIdSchema.parse('run-other') });
    tail.observe({ ...delta('msg-other', 'other'), runId: storedRunIdSchema.parse('run-other') });

    tail.retire(chatId, [assistant('msg-a', true), lifecycle('paused')], [appended, appended]);
    expect(sent(tail)).toEqual(['msg-a:open', 'msg-other:other']);

    tail.retire(chatId, [lifecycle('completed')], [appended]);
    expect(sent(tail)).toEqual(['msg-other:other']);
  });

  it('should drop a block whose delta states an offset other than its end, and keep none of its later deltas', () => {
    const tail = opened();
    tail.observe(start('msg-a'));
    tail.observe(delta('msg-a', 'abc', { offset: 0 }));
    tail.observe(delta('msg-a', 'xyz', { offset: 5 }));
    tail.observe(delta('msg-a', 'def', { offset: 3 }));

    expect(tail.snapshot(chatId).events).toEqual([]);
  });

  it('should drop the largest message past the chat cap, for the rest of its run, and keep the others', () => {
    const tail = opened();
    tail.observe(start('msg-small'));
    tail.observe(delta('msg-small', 'small'));
    tail.observe(start('msg-large'));
    tail.observe(delta('msg-large', 'x'.repeat(44)));
    expect(sent(tail)).toHaveLength(2);

    tail.observe(delta('msg-large', 'y'));
    tail.observe(delta('msg-large', 'z'));
    tail.observe(start('msg-large'));

    expect(sent(tail)).toEqual(['msg-small:small']);
    expect(tail.bytes).toBe('small'.length * 2);

    tail.retire(chatId, [lifecycle('completed')], [appended]);
    tail.observe(start('msg-large'));
    tail.observe(delta('msg-large', 'next run'));
    expect(sent(tail)).toEqual(['msg-large:next run']);
  });

  it("should charge a block's retained phase or reasoning summary against the chat cap", () => {
    const tail = opened();
    const thinking = { ...at('g1'), messageId: testMessageId('msg-summary'), contentIndex: 0 } as const;
    tail.observe(start('msg-small'));
    tail.observe(delta('msg-small', 'small'));
    tail.observe({ ...thinking, type: 'thinking-start', reasoningSummary: 's'.repeat(20) });
    expect(tail.bytes).toBe(('small'.length + 20) * 2);

    tail.observe({ ...thinking, type: 'thinking-delta', delta: 'x', reasoningSummary: 'r'.repeat(40) });

    /* Its text is one unit, but the summaries it holds pass the 100-byte cap: the block is dropped. */
    expect(tail.snapshot(chatId).events.filter((event) => event.messageId === testMessageId('msg-summary'))).toEqual(
      [],
    );
    expect(sent(tail)).toEqual(['msg-small:small']);
    expect(tail.bytes).toBe('small'.length * 2);
  });

  it('should send a block whose only change since its start is its reasoning summary, as it charges it', () => {
    /* At the default caps: the summary fits the chat cap and, on the wire, the subscriber budget. */
    const tail = createLiveTail();
    tail.begin(chatId, 'g1');
    const thinking = { ...at('g1'), messageId: testMessageId('msg-summary') } as const;
    const summary = 's'.repeat(30_000);
    tail.observe({ ...thinking, type: 'thinking-start' });
    tail.observe({ ...thinking, type: 'thinking-delta', delta: '', offset: 0, reasoningSummary: summary });

    /* The summary is charged and is what the block holds: it goes on the wire, on the delta from offset 0. */
    expect(tail.bytes).toBe(summary.length * 2);
    expect(tail.snapshot(chatId).events).toEqual([
      { ...thinking, type: 'thinking-start' },
      { ...thinking, type: 'thinking-delta', delta: '', offset: 0, reasoningSummary: summary },
    ]);
  });

  it('should drop the largest message of any chat past the process cap', () => {
    const tail = createLiveTail({ chatBytes: 100, processBytes: 150 });
    for (const [chat, size] of [
      [testChatId('chat-1'), 40],
      [testChatId('chat-2'), 45],
    ] as const) {
      tail.begin(chat, 'g1');
      tail.observe({ ...start('msg-big'), chatId: chat });
      tail.observe({ ...delta('msg-big', 'b'.repeat(size)), chatId: chat });
    }
    expect(tail.snapshot(testChatId('chat-1')).events).toHaveLength(2);
    expect(tail.snapshot(testChatId('chat-2')).events).toEqual([]);
    expect(tail.bytes).toBe(80);
  });

  it('should replay a tool call as its start and end, its latest progress, and withhold a streaming input', () => {
    const tail = opened();
    const call = { ...at('g1'), messageId: testMessageId('msg-tool'), toolName: 'read' } as const;
    tail.observe({ ...call, type: 'tool-input-start', toolCallId: testToolCallId('call-done') });
    tail.observe({ ...call, type: 'tool-input-delta', toolCallId: testToolCallId('call-done'), delta: '{}' });
    tail.observe({ ...call, type: 'tool-input-end', toolCallId: testToolCallId('call-done'), input: {} });
    tail.observe({
      ...call,
      type: 'tool-output-update',
      toolCallId: testToolCallId('call-done'),
      output: 1,
      isError: false,
    });
    tail.observe({
      ...call,
      type: 'tool-output-update',
      toolCallId: testToolCallId('call-done'),
      output: 2,
      isError: false,
    });
    tail.observe({ ...call, type: 'tool-input-start', toolCallId: testToolCallId('call-streaming') });
    tail.observe({ ...call, type: 'tool-input-delta', toolCallId: testToolCallId('call-streaming'), delta: '{"a"' });

    expect(tail.snapshot(chatId)).toEqual({
      events: [
        { ...call, type: 'tool-input-start', toolCallId: testToolCallId('call-done') },
        { ...call, type: 'tool-input-end', toolCallId: testToolCallId('call-done'), input: {} },
        { ...call, type: 'tool-output-update', toolCallId: testToolCallId('call-done'), output: 2, isError: false },
        { ...call, type: 'tool-input-start', toolCallId: testToolCallId('call-streaming') },
      ],
      withheldInputs: new Set(['call-streaming']),
    });
  });

  it("should send the whole tail while it fits the page's early staging, measured as the page does (U17)", () => {
    const overhead = wireBytes(holding('').snapshot(chatId).events) + wireBytes([delta('msg-a', '', { offset: 0 })]);
    const tail = holding('x'.repeat(liveTailSubscriberBytes - overhead));

    const snapshot = tail.snapshot(chatId);

    expect(wireBytes(snapshot.events)).toBe(liveTailSubscriberBytes);
    expect(snapshot.events.map((event) => event.type)).toEqual(['text-start', 'text-delta', 'tool-input-start']);
    expect(snapshot.withheldInputs).toEqual(new Set(['call-streaming']));
  });

  it("should send no tail at all, and withhold nothing, once it is past the page's early staging (U17)", () => {
    const overhead = wireBytes(holding('').snapshot(chatId).events) + wireBytes([delta('msg-a', '', { offset: 0 })]);

    expect(holding('x'.repeat(liveTailSubscriberBytes - overhead + 1)).snapshot(chatId)).toEqual({
      events: [],
      withheldInputs: new Set(),
    });
    /* UTF-8, not the cap's UTF-16 count: 25,000 two-byte characters are 50,000 bytes on the wire. */
    expect(holding('é'.repeat(25_000)).snapshot(chatId).events).toEqual([]);
    expect(holding('e'.repeat(25_000)).snapshot(chatId).events).toHaveLength(3);
  });

  it('should not encode a tail whose text alone is past the budget', () => {
    const tail = holding('x'.repeat(liveTailSubscriberBytes + 1));
    const stringify = vi.spyOn(JSON, 'stringify');
    try {
      expect(tail.snapshot(chatId)).toEqual({ events: [], withheldInputs: new Set() });
      expect(stringify).not.toHaveBeenCalled();
    } finally {
      stringify.mockRestore();
    }
  });
});
