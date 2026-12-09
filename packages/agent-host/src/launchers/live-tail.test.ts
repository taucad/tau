/*
 * The host's live tail as a pure module (chat reconnect charter D5, invariant I7): what a generation keeps, what each
 * appended row retires, and what a cap drops. The launcher's wiring of the same rules is in
 * `agent-launcher.live-tail.test.ts`.
 */

import { describe, expect, it } from 'vitest';

import { createLiveTail } from '#launchers/live-tail.js';
import type { LiveTail } from '#launchers/live-tail.js';
import type { EventLogAppendOutcome } from '#log/event-log-appender.js';
import type { AgentLogEvent, ProviderMessage } from '#log/event-types.js';
import type { SourceLiveEvent } from '#waist/ports.js';

const chatId = 'chat-tail';
const runId = 'run-tail';

const at = (generation: string) => ({ chatId, runId, sourceGeneration: generation, contentIndex: 0 }) as const;

const start = (messageId: string, generation = 'g1'): SourceLiveEvent => ({
  ...at(generation),
  type: 'text-start',
  messageId,
});

const delta = (
  messageId: string,
  text: string,
  { generation = 'g1', offset }: Readonly<{ generation?: string; offset?: number }> = {},
): SourceLiveEvent => ({
  ...at(generation),
  type: 'text-delta',
  messageId,
  delta: text,
  ...(offset === undefined ? {} : { offset }),
});

const row = (fields: Record<string, unknown>): AgentLogEvent =>
  ({
    version: 1,
    leaderEpoch: 'term',
    sequence: 1,
    recordedAt: '2026-12-09T00:00:00.000Z',
    runId,
    ...fields,
  }) as unknown as AgentLogEvent;

const assistant = (id: string, checkpoint = false): AgentLogEvent =>
  row({
    type: 'message.appended',
    message: {
      id,
      role: 'assistant',
      content: [{ type: 'text', text: 'whatever' }],
      ...(checkpoint ? { metadata: { tauInternal: { kind: 'stream-checkpoint', streamState: 'checkpoint' } } } : {}),
    } satisfies ProviderMessage,
  });

const appended: EventLogAppendOutcome = { appended: true, endCursor: 1 };
const notAppended: EventLogAppendOutcome = { appended: false, endCursor: 0 };

/** The messages, in order, whose text the tail would send a subscriber that joins now. */
const sent = (tail: LiveTail): string[] =>
  tail
    .snapshot(chatId)
    .events.flatMap((event) => (event.type === 'text-delta' ? [`${event.messageId}:${event.delta}`] : []));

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
      { ...at('g1'), type: 'text-delta', messageId: 'msg-a', delta: 'Hello, world', offset: 0 },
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
    tail.observe({ ...at('g1'), type: 'tool-input-start', messageId: 'msg-b', toolCallId: 'call-1', toolName: 'read' });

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
    tail.observe({ ...start('msg-other'), runId: 'run-other' });
    tail.observe({ ...delta('msg-other', 'other'), runId: 'run-other' });

    tail.retire(
      chatId,
      [assistant('msg-a', true), row({ type: 'run.lifecycle', state: 'paused' })],
      [appended, appended],
    );
    expect(sent(tail)).toEqual(['msg-a:open', 'msg-other:other']);

    tail.retire(chatId, [row({ type: 'run.lifecycle', state: 'completed' })], [appended]);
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

    tail.retire(chatId, [row({ type: 'run.lifecycle', state: 'completed' })], [appended]);
    tail.observe(start('msg-large'));
    tail.observe(delta('msg-large', 'next run'));
    expect(sent(tail)).toEqual(['msg-large:next run']);
  });

  it('should drop the largest message of any chat past the process cap', () => {
    const tail = createLiveTail({ chatBytes: 100, processBytes: 150 });
    for (const [chat, size] of [
      ['chat-1', 40],
      ['chat-2', 45],
    ] as const) {
      tail.begin(chat, 'g1');
      tail.observe({ ...start('msg-big'), chatId: chat });
      tail.observe({ ...delta('msg-big', 'b'.repeat(size)), chatId: chat });
    }
    expect(tail.snapshot('chat-1').events).toHaveLength(2);
    expect(tail.snapshot('chat-2').events).toEqual([]);
    expect(tail.bytes).toBe(80);
  });

  it('should replay a tool call as its start and end, its latest progress, and withhold a streaming input', () => {
    const tail = opened();
    const call = { ...at('g1'), messageId: 'msg-tool', toolName: 'read' } as const;
    tail.observe({ ...call, type: 'tool-input-start', toolCallId: 'call-done' });
    tail.observe({ ...call, type: 'tool-input-delta', toolCallId: 'call-done', delta: '{}' });
    tail.observe({ ...call, type: 'tool-input-end', toolCallId: 'call-done', input: {} });
    tail.observe({ ...call, type: 'tool-output-update', toolCallId: 'call-done', output: 1, isError: false });
    tail.observe({ ...call, type: 'tool-output-update', toolCallId: 'call-done', output: 2, isError: false });
    tail.observe({ ...call, type: 'tool-input-start', toolCallId: 'call-streaming' });
    tail.observe({ ...call, type: 'tool-input-delta', toolCallId: 'call-streaming', delta: '{"a"' });

    expect(tail.snapshot(chatId)).toEqual({
      events: [
        { ...call, type: 'tool-input-start', toolCallId: 'call-done' },
        { ...call, type: 'tool-input-end', toolCallId: 'call-done', input: {} },
        { ...call, type: 'tool-output-update', toolCallId: 'call-done', output: 2, isError: false },
        { ...call, type: 'tool-input-start', toolCallId: 'call-streaming' },
      ],
      withheldInputs: new Set(['call-streaming']),
    });
  });
});
