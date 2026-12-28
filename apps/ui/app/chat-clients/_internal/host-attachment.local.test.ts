/**
 * HA1: on a local placement the attachment carries only the live overlay. No host read; a superseded writer's deltas
 * are dropped per subscription; deltas for a run the ledger does not hold yet wait for the own read that admits it.
 */
import { createActor } from 'xstate';
import { describe, expect, it, vi } from 'vitest';
import { createReplayFacts } from '@taucad/agent-host';
import type { ProjectionBatch, SourceLiveEvent } from '@taucad/agent-host';
import type { AgentHostClient } from '#services/agent-host-client.js';
import { chatProjectionLogic, chunksOf } from '#machines/chat-projection.logic.js';
import { lifecycleRow } from '#machines/chat-projection.fixture.js';
import { hostAttachment } from '#chat-clients/_internal/host-attachment.js';
import { testChatId, testMessageId } from '#services/agent-ids.fixture.js';
import { storedRunIdSchema } from '@taucad/agent-host/wire';

const chatId = testChatId('chat_local');
const admitted = { ...lifecycleRow(0, 'admitted'), admission: { kind: 'tau', turnId: 'user_1' } };
const running = lifecycleRow(1, 'running');

/** The rows as the own source pages them from the file. */
const facts = (rows: readonly unknown[]): ProjectionBatch =>
  createReplayFacts(
    new TextEncoder().encode(rows.map((row) => `${JSON.stringify(row)}\n`).join('')),
    'own-file',
  ).projectionBatch({ chatId, cursor: 0, limit: 100, maxBytes: 1_000_000 });

const delta = (text: string, sourceGeneration: string, runId = 'run_1'): SourceLiveEvent => ({
  type: 'text-delta',
  chatId,
  runId: storedRunIdSchema.parse(runId),
  messageId: testMessageId('assistant_1'),
  contentIndex: 0,
  delta: text,
  sourceGeneration,
});

/** `tail`: what the host sends in the step that registers the subscription, as a host with a tail does (D5). */
const openBlock: SourceLiveEvent = {
  type: 'text-start',
  chatId,
  runId: storedRunIdSchema.parse('run_1'),
  messageId: testMessageId('assistant_1'),
  contentIndex: 0,
  sourceGeneration: 'host-a',
};

/** A tail's replayed delta: the block so far, from offset 0. */
const tailDelta = (text: string): SourceLiveEvent => ({
  type: 'text-delta',
  chatId,
  runId: storedRunIdSchema.parse('run_1'),
  messageId: testMessageId('assistant_1'),
  contentIndex: 0,
  delta: text,
  offset: 0,
  sourceGeneration: 'host-a',
});

const attach = (
  options: Readonly<{
    local?: () => Promise<boolean>;
    tail?: readonly SourceLiveEvent[];
    /** The tail of the n-th subscription, from 1, in place of `tail`. */
    tailOf?: (subscription: number) => readonly SourceLiveEvent[];
  }> = {},
) => {
  const projection = createActor(chatProjectionLogic).start();
  let listener: ((chatId: string, event: SourceLiveEvent) => void) | undefined;
  let subscriptions = 0;
  const released: Array<ReturnType<typeof vi.fn>> = [];
  const read = vi.fn();
  const catchUp = vi.fn();
  const onSubscribed = vi.fn();
  const close = vi.fn(async () => undefined);
  const connect = vi.fn(
    async () =>
      ({
        read,
        catchUp,
        subscribe: vi.fn(),
        subscribeLive: (_chatId: string, next: (chatId: string, event: SourceLiveEvent) => void) => {
          listener = next;
          subscriptions += 1;
          for (const event of options.tailOf?.(subscriptions) ?? options.tail ?? []) {
            next(chatId, event);
          }
          const release = vi.fn();
          released.push(release);
          return release;
        },
        close,
      }) as unknown as AgentHostClient,
  );
  const attachment = createActor(hostAttachment, {
    input: {
      chatId,
      local: options.local ?? (async () => true),
      onSubscribed,
      connect,
      projection,
    },
  }).start();
  const text = (): string =>
    chunksOf(projection.getSnapshot().context.live?.chunks)
      .map((chunk) => ('delta' in chunk ? chunk.delta : ''))
      .join('');
  return {
    projection,
    attachment,
    read,
    catchUp,
    onSubscribed,
    connect,
    close,
    text,
    subscriptions: (): number => subscriptions,
    released,
    emit: (event: SourceLiveEvent) => listener?.(chatId, event),
    ready: async () =>
      vi.waitFor(() => {
        expect(listener).toBeDefined();
      }),
  };
};

/**
 * A local placement decided only once the connection is open, with its run already read: the host's tail meets the
 * attachment before `local()` answers whenever the attachment subscribes before it asks.
 */
const attachUndecided = async (tail: readonly SourceLiveEvent[]) => {
  const placement = Promise.withResolvers<boolean>();
  const chat = attach({ local: async () => placement.promise, tail });
  chat.projection.send({ type: 'facts', answer: facts([admitted, running]) });
  await vi.waitFor(() => {
    expect(chat.connect).toHaveBeenCalledOnce();
  });
  await chat.connect.mock.results[0]!.value;
  placement.resolve(true);
  return chat;
};

describe('hostAttachment on a local placement (HA1)', () => {
  it('should read nothing from the host and report each live subscribe to the settler', async () => {
    const chat = attach();
    await chat.ready();
    await vi.waitFor(() => {
      expect(chat.onSubscribed).toHaveBeenCalledOnce();
    });
    expect(chat.read).not.toHaveBeenCalled();
    expect(chat.catchUp).not.toHaveBeenCalled();
    chat.attachment.stop();
  });

  it('should hold deltas that arrive before the own read admits their run, then show them', async () => {
    const chat = attach();
    await chat.ready();
    chat.emit(openBlock);
    chat.emit(delta('Hel', 'host-a'));
    chat.emit(delta('lo', 'host-a'));
    expect(chat.text()).toBe('');

    chat.projection.send({ type: 'facts', answer: facts([admitted, running]) });
    chat.attachment.send({ type: 'own-read' });

    expect(chat.text()).toBe('Hello');
    chat.attachment.stop();
  });

  it('should show a tail the host sends before the placement is known to be local (D5, W2)', async () => {
    const chat = await attachUndecided([openBlock, tailDelta('Tau Host completed')]);

    await vi.waitFor(() => {
      expect(chat.text()).toBe('Tau Host completed');
    });
    chat.attachment.stop();
  });

  it('should show the whole stream when early events larger than the local hold meet an admitted run', async () => {
    const stream = ['a'.repeat(64_000), 'b'.repeat(2000), 'c'];
    const chat = await attachUndecided([openBlock, ...stream.map((text) => delta(text, 'host-a'))]);
    await vi.waitFor(() => {
      expect(chat.onSubscribed).toHaveBeenCalledOnce();
    });

    /* The run was read before the subscription, so nothing is held: every event is shown as it arrives. */
    await vi.waitFor(() => {
      expect(chat.text()).toBe(stream.join(''));
    });
    chat.attachment.stop();
  });

  // D6 (AR3-7 amended): a first step larger than the hold is discarded whole, not kept as a beginning, and is shown after
  // one resubscription when the own read admits its run.
  it('should discard a first step larger than the local hold whole and show it after one resubscription on the fold', async () => {
    const stream = ['a'.repeat(64_000), 'b'.repeat(2000), 'c'];
    const chat = attach({
      tailOf: (subscription) => (subscription === 1 ? [] : [openBlock, tailDelta(stream.join(''))]),
    });
    await chat.ready();
    chat.emit(openBlock);
    for (const text of stream) {
      chat.emit(delta(text, 'host-a'));
    }
    expect(chat.subscriptions()).toBe(1);
    chat.projection.send({ type: 'facts', answer: facts([admitted, running]) });
    chat.attachment.send({ type: 'own-read' });

    /* Nothing of the discarded beginning is shown; the resubscription's tail shows the step whole, once. */
    expect(chat.subscriptions()).toBe(2);
    expect(chat.released[0]).toHaveBeenCalledOnce();
    expect(chat.text()).toBe(stream.join(''));

    chat.emit(delta('d', 'host-a'));
    expect(chat.text()).toBe(`${stream.join('')}d`);
    expect(chat.subscriptions()).toBe(2);
    expect(chat.onSubscribed).toHaveBeenCalledOnce();
    chat.attachment.stop();
  });

  it('should keep the shown text a prefix of the stream when a step larger than the local hold meets a host with no tail, with one resubscription (I5)', async () => {
    const chat = attach();
    await chat.ready();
    const stream = ['a'.repeat(64_000), 'b'.repeat(2000), 'c'];
    chat.emit(openBlock);
    for (const text of stream) {
      chat.emit(delta(text, 'host-a'));
    }
    chat.projection.send({ type: 'facts', answer: facts([admitted, running]) });
    chat.attachment.send({ type: 'own-read' });

    /* The hold was discarded whole and the host has no tail: nothing is shown, and no later delta lands past a hole. */
    expect(chat.subscriptions()).toBe(2);
    expect(chat.text()).toBe('');
    chat.emit(delta('d', 'host-a'));
    chat.emit(delta('e', 'host-a'));
    expect(chat.text()).toBe('');
    /* The fold's resubscription was the block's one: its offset-less deltas wait for its end and ask for none. */
    expect(chat.subscriptions()).toBe(2);

    /* The block's end carries its whole content: the page shows it, the discarded beginning included. */
    chat.emit({ ...openBlock, type: 'text-end', content: `${stream.join('')}de` });
    expect(chat.text()).toBe(`${stream.join('')}de`);
    chat.attachment.stop();
  });

  it('should close a dialled connection when stopped before the placement is ever decided', async () => {
    const chat = attach({
      local: async () =>
        new Promise<boolean>(() => {
          /* Never settles. */
        }),
    });
    await vi.waitFor(() => {
      expect(chat.connect).toHaveBeenCalledOnce();
    });
    await chat.connect.mock.results[0]!.value;

    chat.attachment.stop();

    await vi.waitFor(() => {
      expect(chat.close).toHaveBeenCalledOnce();
    });
  });

  it("should drop a fenced writer's deltas once the resumed run's newer writer has been seen", async () => {
    const chat = attach();
    await chat.ready();
    chat.projection.send({ type: 'facts', answer: facts([admitted, running]) });
    chat.emit({ ...openBlock, sourceGeneration: 'writer-old' });
    chat.emit(delta('A', 'writer-old'));
    chat.emit(delta('B', 'writer-new'));
    chat.emit(delta('zombie', 'writer-old'));
    chat.emit(delta('C', 'writer-new'));

    expect(chat.text()).toBe('ABC');
    chat.attachment.stop();
  });

  it('should drop held deltas once the own read shows another run admitted instead', async () => {
    const chat = attach();
    await chat.ready();
    chat.emit(delta('stale', 'host-a', 'run_gone'));
    chat.projection.send({ type: 'facts', answer: facts([admitted, running]) });
    chat.attachment.send({ type: 'own-read' });
    chat.emit(openBlock);
    chat.emit(delta('fresh', 'host-a'));

    expect(chat.text()).toBe('fresh');
    chat.attachment.stop();
  });
});
