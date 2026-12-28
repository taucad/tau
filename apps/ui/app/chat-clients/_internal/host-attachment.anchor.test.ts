/**
 * D6: the page presents only anchored live text and keeps what it holds. One filter ahead of the projection withholds
 * an offset-less delta of a block no start or offset-0 delta anchored on the current subscription, and the first such
 * delta of a block makes the attachment subscribe once more, on the client it holds, which brings the host's tail.
 */
import { createActor } from 'xstate';
import { describe, expect, it, vi } from 'vitest';
import { createReplayFacts } from '@taucad/agent-host';
import type { ProjectionBatch, SourceLiveEvent } from '@taucad/agent-host';
import { chatProjectionLogic, chunksOf } from '#machines/chat-projection.logic.js';
import { lifecycleRow, logRow } from '#machines/chat-projection.fixture.js';
import { hostAttachment } from '#chat-clients/_internal/host-attachment.js';
import type { HostAttachmentInput, HostAttachmentStatus } from '#chat-clients/_internal/host-attachment.js';
import { testChatId, testMessageId, testToolCallId, testTurnId } from '#services/agent-ids.fixture.js';
import type { ChatId } from '@taucad/agent-host/wire';
import { storedRunIdSchema } from '@taucad/agent-host/wire';

const chatId = testChatId('chat_anchor');
const admitted = { ...lifecycleRow(0, 'admitted'), admission: { kind: 'tau', turnId: testTurnId('user_1') } };
const running = lifecycleRow(1, 'running');

const facts = (rows: readonly unknown[]): ProjectionBatch =>
  createReplayFacts(
    new TextEncoder().encode(rows.map((row) => `${JSON.stringify(row)}\n`).join('')),
    'own-file',
  ).projectionBatch({ chatId, cursor: 0, limit: 100, maxBytes: 1_000_000 });

type Kind = 'text' | 'thinking';
const block = (kind: Kind = 'text', runId = 'run_1', sourceGeneration = 'host-a') =>
  ({
    chatId,
    runId: storedRunIdSchema.parse(runId),
    messageId: testMessageId('assistant_1'),
    contentIndex: kind === 'text' ? 0 : 1,
    sourceGeneration,
  }) as const;
const start = (kind: Kind = 'text', runId?: string, generation?: string): SourceLiveEvent => ({
  type: kind === 'text' ? 'text-start' : 'thinking-start',
  ...block(kind, runId, generation),
});
const delta = (
  text: string,
  {
    offset,
    kind = 'text',
    runId,
    generation,
  }: Readonly<{ offset?: number; kind?: Kind; runId?: string; generation?: string }> = {},
): SourceLiveEvent => ({
  type: kind === 'text' ? 'text-delta' : 'thinking-delta',
  ...block(kind, runId, generation),
  delta: text,
  ...(offset === undefined ? {} : { offset }),
});
const end = (content: string, kind: Kind = 'text', runId?: string): SourceLiveEvent => ({
  type: kind === 'text' ? 'text-end' : 'thinking-end',
  ...block(kind, runId),
  content,
});
const checkpointRow = (sequence: number, text: string) =>
  logRow(sequence, {
    type: 'message.appended',
    message: {
      id: testMessageId('assistant_1'),
      role: 'assistant',
      content: [{ type: 'text', text }],
      metadata: { tauInternal: { kind: 'stream', streamState: 'checkpoint' } },
    },
  });

type Subscription = Readonly<{
  next: (chatId: ChatId, event: SourceLiveEvent) => void;
  ended: ((error?: unknown) => void) | undefined;
  release: ReturnType<typeof vi.fn>;
}>;

/**
 * A local placement over a host whose n-th subscription is sent `tailOf(n)` in the step that registers it, as a host
 * with a tail does; a subscription call can be made to throw.
 */
const attach = (
  options: Readonly<{
    tailOf?: (subscription: number) => readonly SourceLiveEvent[];
    throwOn?: number;
    read?: readonly unknown[];
  }> = {},
) => {
  const projection = createActor(chatProjectionLogic).start();
  if (options.read !== undefined) {
    projection.send({ type: 'facts', answer: facts(options.read) });
  }
  const subscriptions: Subscription[] = [];
  const statuses: HostAttachmentStatus[] = [];
  const onSubscribed = vi.fn();
  const close = vi.fn(async () => undefined);
  const connect = vi.fn(
    async () =>
      ({
        read: vi.fn(),
        catchUp: vi.fn(),
        subscribe: vi.fn(),
        subscribeLive: (
          _chatId: ChatId,
          next: (chatId: ChatId, event: SourceLiveEvent) => void,
          ended?: (error?: unknown) => void,
        ) => {
          if (subscriptions.length + 1 === options.throwOn) {
            subscriptions.push({ next, ended, release: vi.fn() });
            throw new Error('subscribe refused');
          }
          const release = vi.fn();
          subscriptions.push({ next, ended, release });
          for (const event of options.tailOf?.(subscriptions.length) ?? []) {
            next(chatId, event);
          }
          return release;
        },
        close,
      }) satisfies Awaited<ReturnType<HostAttachmentInput['connect']>>,
  );
  const attachment = createActor(hostAttachment, {
    input: {
      chatId,
      local: async () => true,
      onSubscribed,
      onStatus: (status) => statuses.push(status),
      connect,
      projection,
    },
  }).start();
  const shown = (kind: Kind = 'text'): string => {
    const id = `assistant_1:${kind}:${kind === 'text' ? 0 : 1}`;
    const { live, views } = projection.getSnapshot().context;
    return chunksOf(live?.chunks ?? views['run_1']?.chunks)
      .filter((chunk) => 'id' in chunk && chunk.id === id)
      .map((chunk) => ('delta' in chunk ? chunk.delta : chunk.type.endsWith('-start') ? '\u0000' : ''))
      .join('')
      .split('\u0000')
      .at(-1)!;
  };
  return {
    projection,
    attachment,
    connect,
    close,
    onSubscribed,
    statuses,
    shown,
    subscriptions,
    /** Deliver on the n-th subscription, from 1; the latest when omitted. */
    emit: (event: SourceLiveEvent, subscription = subscriptions.length) =>
      subscriptions[subscription - 1]?.next(chatId, event),
    read: (rows: readonly unknown[]) => {
      projection.send({ type: 'facts', answer: facts(rows) });
      attachment.send({ type: 'own-read' });
    },
    ready: async () =>
      vi.waitFor(() => {
        expect(onSubscribed).toHaveBeenCalledOnce();
      }),
    stop: () => {
      attachment.stop();
      projection.stop();
    },
  };
};

describe('hostAttachment anchored presentation (D6)', () => {
  it('should withhold an offset-less delta of an unanchored block, keep what the page held, then show the whole content at its end', async () => {
    const chat = attach({ read: [admitted, running] });
    await chat.ready();
    chat.emit(delta('world'));
    expect(chat.shown()).toBe('');
    expect(chat.subscriptions).toHaveLength(2);
    chat.emit(delta('!'));
    expect(chat.shown()).toBe('');
    chat.emit(end('Hello world!'));
    expect(chat.shown()).toBe('Hello world!');
    chat.stop();
  });

  it('should take one resubscription for a long block against a host with no tail, keep what it held and grow no further until its end', async () => {
    const chat = attach({ read: [admitted, running, checkpointRow(2, 'held ')] });
    await chat.ready();
    for (let index = 0; index < 50; index += 1) {
      chat.emit(delta(`d${index} `));
    }
    expect(chat.subscriptions).toHaveLength(2);
    expect(chat.shown()).toBe('held ');
    chat.emit(end('held and the rest'));
    expect(chat.shown()).toBe('held and the rest');
    chat.stop();
  });

  it('should take one resubscription for a block whose writer changes mid-block against a host with no tail', async () => {
    const chat = attach({ read: [admitted, running] });
    await chat.ready();
    chat.emit(delta('a'));
    expect(chat.subscriptions).toHaveLength(2);
    /* A writer or holder change: the same block's offset-less deltas now carry a new generation. */
    for (let index = 0; index < 5; index += 1) {
      chat.emit(delta(`b${index}`, { generation: 'host-b' }));
    }
    expect(chat.subscriptions).toHaveLength(2);
    expect(chat.shown()).toBe('');
    chat.stop();
  });

  it('should pass ACP deltas that state their offsets after a checkpoint fold, against a host with no tail, with no resubscription', async () => {
    const chat = attach({ read: [admitted, running, checkpointRow(2, 'Hello')] });
    await chat.ready();
    expect(chat.shown()).toBe('Hello');
    chat.emit(delta(' wor', { offset: 5 }));
    chat.emit(delta('ld', { offset: 9 }));
    expect(chat.shown()).toBe('Hello world');
    // A delta past what the page holds is dropped by the projection, as it is today, and causes no resubscription.
    chat.emit(delta('?', { offset: 20 }));
    expect(chat.shown()).toBe('Hello world');
    expect(chat.subscriptions).toHaveLength(1);
    chat.stop();
  });

  it('should show a tail once, over a checkpoint row and over text held from the previous subscription', async () => {
    const chat = attach({
      read: [admitted, running],
      tailOf: (n) =>
        n === 1
          ? []
          : [
              start(),
              delta('Hello wor', { offset: 0 }),
              start('thinking'),
              delta('ab', { offset: 0, kind: 'thinking' }),
            ],
    });
    await chat.ready();
    chat.emit(start());
    chat.emit(delta('Hel'));
    // Another block's orphan delta makes the attachment subscribe again; the text block keeps what it holds.
    chat.emit(delta('b', { kind: 'thinking' }));
    expect(chat.subscriptions).toHaveLength(2);
    expect(chat.shown()).toBe('Hello wor');
    expect(chat.shown('thinking')).toBe('ab');
    chat.emit(delta('ld'));
    expect(chat.shown()).toBe('Hello world');
    chat.stop();

    const folded = attach({
      read: [admitted, running, checkpointRow(2, 'Hello')],
      tailOf: () => [start(), delta('Hello wor', { offset: 0 })],
    });
    await folded.ready();
    expect(folded.shown()).toBe('Hello wor');
    folded.emit(delta('ld'));
    expect(folded.shown()).toBe('Hello world');
    expect(folded.subscriptions).toHaveLength(1);
    folded.stop();
  });

  it('should change nothing on a repeated tool start and set the whole input on the tool end', async () => {
    const tool = {
      chatId,
      runId: storedRunIdSchema.parse('run_1'),
      messageId: testMessageId('assistant_1'),
      contentIndex: 2,
      toolCallId: testToolCallId('call_1'),
      toolName: 'edit_file',
      sourceGeneration: 'host-a',
    };
    const chat = attach({ read: [admitted, running] });
    await chat.ready();
    chat.emit({ type: 'tool-input-start', ...tool });
    chat.emit({ type: 'tool-input-delta', ...tool, delta: '{"pa' });
    chat.emit({ type: 'tool-input-start', ...tool });
    chat.emit({ type: 'tool-input-end', ...tool, input: { path: 'a.ts' } });
    const chunks = chunksOf(chat.projection.getSnapshot().context.live?.chunks);
    expect(chunks.filter((chunk) => chunk.type === 'tool-input-start')).toHaveLength(1);
    expect(chunks).toContainEqual(expect.objectContaining({ type: 'tool-input-available', input: { path: 'a.ts' } }));
    expect(chat.subscriptions).toHaveLength(1);
    chat.stop();
  });

  it('should resubscribe on the client it holds, report no status, and never mark the overlay subscribed again', async () => {
    const chat = attach({ read: [admitted, running] });
    await chat.ready();
    const before = [...chat.statuses];
    chat.emit(delta('orphan'));
    expect(chat.subscriptions).toHaveLength(2);
    expect(chat.subscriptions[0]!.release).toHaveBeenCalledOnce();
    expect(chat.connect).toHaveBeenCalledOnce();
    expect(chat.close).not.toHaveBeenCalled();
    expect(chat.statuses).toEqual(before);
    expect(chat.onSubscribed).toHaveBeenCalledOnce();
    // The superseded subscription's handle reports nothing.
    chat.subscriptions[0]!.ended?.(new Error('late end'));
    expect(chat.statuses).toEqual(before);
    chat.stop();
  });

  it('should drop a late start of the superseded subscription, which anchors nothing, and keep withholding the block', async () => {
    const chat = attach({ read: [admitted, running] });
    await chat.ready();
    chat.emit(delta('first'));
    expect(chat.subscriptions).toHaveLength(2);
    chat.emit(start(), 1);
    chat.emit(delta('late'), 1);
    chat.emit(delta('new'), 2);
    expect(chat.shown()).toBe('');
    expect(chat.subscriptions).toHaveLength(2);
    chat.stop();
  });

  it('should report one loss when the client dies after a resubscription', async () => {
    const chat = attach({ read: [admitted, running] });
    await chat.ready();
    chat.emit(delta('orphan'));
    chat.subscriptions[1]!.ended?.(new Error('worker gone'));
    expect(chat.statuses.filter((status) => status.type === 'attachment.lost')).toEqual([
      expect.objectContaining({ reason: 'live subscriber ended' }),
    ]);
    chat.stop();
  });

  it('should report a resubscription call that throws as a loss', async () => {
    const chat = attach({ read: [admitted, running], throwOn: 2 });
    await chat.ready();
    chat.emit(delta('orphan'));
    expect(chat.statuses.filter((status) => status.type === 'attachment.lost')).toEqual([
      expect.objectContaining({ reason: 'subscribe refused' }),
    ]);
    chat.stop();
  });

  it('should discard events held from the superseded subscription without a second resubscription', async () => {
    const chat = attach();
    await chat.ready();
    // The run is not read yet: both blocks' events are held.
    chat.emit(start('thinking'));
    chat.emit(delta('think', { kind: 'thinking' }));
    chat.emit(delta('orphan'));
    chat.emit(delta(' more'));
    chat.read([admitted, running]);
    // The orphan delta takes the one resubscription; the rest of the old subscription's hold is discarded.
    expect(chat.subscriptions).toHaveLength(2);
    expect(chat.shown()).toBe('');
    expect(chat.shown('thinking')).toBe('think');
    chat.stop();
  });

  it("should discard held events of a run the ledger does not know against a host with no tail, show the run's rows on the fold and each open block at its end", async () => {
    const chat = attach();
    await chat.ready();
    chat.emit(start());
    chat.emit(delta('Hel'));
    chat.emit(delta('orphan', { runId: 'run_unknown' }));
    chat.read([admitted, running, checkpointRow(2, 'Hello')]);
    chat.emit(delta('lo'));
    expect(chat.shown()).toBe('Hello');
    chat.emit(end('Hello there'));
    expect(chat.shown()).toBe('Hello there');
    chat.stop();
  });
});
