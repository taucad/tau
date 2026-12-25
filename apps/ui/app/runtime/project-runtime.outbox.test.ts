/**
 * The chat lane's input half (STO-25 E2d): typing on the route fact, Send to the outbox from `entryOnce`, the pending
 * record's move on `focusedChat`, and the composer-binding deadline. P36 and P37 at the lane; the move's crash and
 * dedupe cases are `@taucad/chat-ui`'s `pending-sends.test.ts`.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createActor } from 'xstate';
import type { ActorRefFrom } from 'xstate';
import { KeyedMutex } from '@taucad/utils/keyed-mutex';
import { chatMessageQueuePath, createChatMessageQueueStore } from '@taucad/chat-ui/db/chat-message-queue-store';
import { createPendingSendsStore, movePendingSends, pendingSendsPath } from '@taucad/chat-ui/db/pending-sends';
import {
  earlyTextAttribute,
  handOffBoxAttribute,
  handOffSendAttribute,
  installHandOffTracker,
  queuedSendAttribute,
  queuedSendStatusSlot,
} from '#components/hand-off/hand-off.js';
import type { HandOffElement } from '#components/hand-off/hand-off.js';
import { admissionLogic, selectAdmissionOutputs } from '#machines/admission.logic.js';
import type { AdmissionFacts } from '#machines/admission.logic.js';
import type { editorMachine } from '#machines/editor.machine.js';
import { composerBindingDeadline, outboxWriteFailedStatus, startOutboxLane } from '#runtime/project-runtime.outbox.js';
import type { OutboxPorts } from '#runtime/project-runtime.outbox.js';
import { testRunId } from '#services/agent-ids.fixture.js';
import { routeKeyFixture } from '#machines/route-key.fixture.js';
import { chatIdSchema } from '@taucad/project-core/chat-id';
import { messageIdSchema } from '@taucad/project-core/chat-history-id';

const project = routeKeyFixture('project');

/* One device: its Home filesystem (shared by its tabs), its lock table, and a write that can be made to fail. */
const device = () => {
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  const failing = new Set<string>();
  /* The record watch (`watchRecordFile`): told after each write to its path. */
  const watchers = new Map<string, Set<() => void>>();
  const client = {
    readFile: async (path: string) => {
      const bytes = files.get(path);
      if (!bytes) {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      }
      return bytes;
    },
    writeFile: async (path: string, bytes: Uint8Array<ArrayBuffer>) => {
      if (failing.has(path)) {
        throw new Error('quota');
      }
      files.set(path, bytes);
      for (const listener of watchers.get(path) ?? []) {
        queueMicrotask(listener);
      }
    },
    unlink: async (path: string) => {
      files.delete(path);
    },
  };
  const mutex = new KeyedMutex<string>();
  const lock = mutex.run.bind(mutex);
  let sent = 0;
  return {
    client,
    lock,
    failing,
    /* Message ids are the device's: two tabs never mint the same one. */
    nextId: () => `msg_${String(++sent)}`,
    watch: (path: string, listener: () => void) => {
      const set = watchers.get(path) ?? new Set();
      set.add(listener);
      watchers.set(path, set);
      return () => {
        set.delete(listener);
      };
    },
    pending: async () => {
      const record = await createPendingSendsStore(client, project, lock).read();
      return record.items;
    },
    queue: async (chatId: string) => {
      const record = await createChatMessageQueueStore(
        client,
        chatMessageQueuePath(project, chatIdSchema.parse(chatId)),
        lock,
      ).read();
      return record.items;
    },
  };
};

/* One tab: its fold, its editor's chat facts, its served input in a hand-off box, and its input lane. */
/* Other tabs' pending Sends, and the wait on their tab locks, for a test that sets them. */
type OtherTabs = Readonly<{ pending: readonly string[]; gone: (tab: string) => Promise<void> }>;

const tab = (
  d: ReturnType<typeof device>,
  route: Readonly<{ chatId?: string; watch?: true; tabs?: OtherTabs }> = {},
) => {
  const admission = createActor(admissionLogic).start();
  const listeners = new Set<(snapshot: unknown) => void>();
  let context = { projectId: project, requestedChatId: route.chatId, focusedChatId: undefined as string | undefined };
  const editor = {
    getSnapshot: () => ({ context }),
    subscribe: (listener: (snapshot: unknown) => void) => {
      listeners.add(listener);
      return {
        unsubscribe: () => {
          listeners.delete(listener);
        },
      };
    },
  } as unknown as ActorRefFrom<typeof editorMachine>;
  const box = document.createElement('div');
  box.setAttribute(handOffBoxAttribute, '');
  const status = document.createElement('span');
  status.dataset['slot'] = queuedSendStatusSlot;
  const input = document.createElement('textarea') as HandOffElement;
  const send = document.createElement('button');
  send.setAttribute(handOffSendAttribute, '');
  box.append(status, input, send);
  document.body.append(box);
  installHandOffTracker(input, { queueSubmit: true });
  const refreshMessageQueue = vi.fn();
  /* The chat store's outbox methods over this device's files, as `ChatSessionStore` composes them. */
  const ports: OutboxPorts = {
    chats: {
      earlyOutbox: (projectId, chatId) =>
        chatId === undefined
          ? { store: createPendingSendsStore(d.client, projectId, d.lock), path: pendingSendsPath(projectId) }
          : {
              store: createChatMessageQueueStore(d.client, chatMessageQueuePath(projectId, chatId), d.lock),
              path: chatMessageQueuePath(projectId, chatId),
            },
      queueEarlySend: async (projectId, chatId, text) => {
        const store =
          chatId === undefined
            ? createPendingSendsStore(d.client, projectId, d.lock)
            : createChatMessageQueueStore(d.client, chatMessageQueuePath(projectId, chatId), d.lock);
        const id = d.nextId();
        return store.enqueue({
          id: messageIdSchema.parse(id),
          requestId: testRunId(id),
          message: { id, role: 'user', parts: [{ type: 'text', text }] },
        });
      },
      /* Off unless a test asks: the lane's own moves must not lean on the watch. */
      watchEarlyOutbox: (path, listener) => (route.watch ? d.watch(path, listener) : undefined),
      pendingSendTabs: async () => route.tabs?.pending ?? [],
      whenSendTabGone: async (tab) => route.tabs?.gone(tab),
      movePendingSends: async (projectId, chatId) => {
        const moved = await movePendingSends(d.client, { projectId, chatId, lock: d.lock });
        if (moved !== undefined) {
          refreshMessageQueue(chatId);
        }
        return moved !== undefined;
      },
      refreshMessageQueue,
    },
    /* Each tab's own input: the tabs share one test document. The box is still found by its attribute (`closest`). */
    served: () => input,
  };
  const lane = startOutboxLane(ports, { admission, editor, projectId: project });
  lane.attach(true);
  return {
    admission,
    box,
    input,
    status,
    lane,
    refreshMessageQueue,
    facts: (facts: Partial<AdmissionFacts>) => {
      admission.send({ type: 'admission.facts', facts });
    },
    outputs: () => selectAdmissionOutputs(admission.getSnapshot().context),
    type: (text: string) => {
      input.value = text;
      input.dispatchEvent(new Event('input'));
    },
    enter: () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));
    },
    /* A tap on the box's Send: on a phone, where return is a line break, the only way to send early. */
    tapSend: () => {
      send.click();
    },
    focus: (chatId: string | undefined) => {
      context = { ...context, focusedChatId: chatId };
      for (const listener of listeners) {
        listener({ context });
      }
    },
    close: () => {
      lane.stop();
      admission.stop();
      box.remove();
    },
  };
};

/* Every pending promise the lane started has settled: the stores' writes are awaited microtasks. */
const settle = async (): Promise<void> => {
  for (let index = 0; index < 20; index++) {
    // oxlint-disable-next-line no-await-in-loop -- one macrotask per turn lets each chained write land in order.
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  }
};

const cold = { route: 'ok', checkout: 'c0', remote: 'r0', readiness: 'connected' } as const;

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe('input lane (P36)', () => {
  it('should keep text typed before entryOnce in the composer, unbound, and not send it', async () => {
    const d = device();
    const t = tab(d);
    t.facts(cold);
    t.type('make it taller');

    t.enter();
    await settle();

    expect(t.outputs()).toMatchObject({ inputTypeable: true, inputSendable: false, inputReason: 'opening' });
    expect(t.input.value).toBe('make it taller');
    /* Unbound: the composer that adopts it keeps the chat's stored draft too (O6). */
    expect(t.input.tauHandOff?.unbound).toBe(true);
    expect(await d.pending()).toEqual([]);
    t.close();
  });

  it('should write a Send made after entryOnce and before chatsOnce to the pending record when the route names no chat, keep it across a reopen, and move it once on focusedChat', async () => {
    const d = device();
    const first = tab(d);
    first.facts(cold);
    first.type('make it taller');
    first.facts({ readiness: 'entryReady', chats: 'loading' });
    expect(first.outputs()).toMatchObject({ inputSendable: true, chatBound: false });
    expect(first.input.value).toBe('make it taller');

    first.enter();
    await settle();

    const pending = await d.pending();
    expect(pending.map((item) => item.message.parts)).toEqual([[{ type: 'text', text: 'make it taller' }]]);
    expect(first.input.value).toBe('');
    expect(first.lane.getSnapshot().items.map((item) => item.text)).toEqual(['make it taller']);

    /* Closed and reopened before the records land: the reopened tab shows it as queued, from the record. */
    first.close();
    const reopened = tab(d);
    reopened.facts({ ...cold, readiness: 'entryReady', chats: 'loading' });
    await settle();
    expect(reopened.lane.getSnapshot().items.map((item) => item.text)).toEqual(['make it taller']);

    /* A second tab of the device sees the same focusedChat: the move happens once (a). */
    const second = tab(d);
    second.facts({ ...cold, readiness: 'entryReady', chats: 'ready' });
    reopened.facts({ chats: 'ready', focused: 'known' });
    reopened.focus('chat-a');
    second.focus('chat-a');
    await settle();

    const moved = await d.queue('chat-a');
    expect(moved.map((item) => item.message.parts)).toEqual([[{ type: 'text', text: 'make it taller' }]]);
    expect(await d.pending()).toEqual([]);
    expect(reopened.refreshMessageQueue.mock.calls.length + second.refreshMessageQueue.mock.calls.length).toBe(1);
    reopened.close();
    second.close();
  });

  it("should write a Send to the route's chat's queue when the route names a chat", async () => {
    const d = device();
    const t = tab(d, { chatId: 'chat-r' });
    t.facts({ ...cold, readiness: 'entryReady' });
    t.type('add a fillet');

    t.enter();
    await settle();

    expect(await d.queue('chat-r')).toHaveLength(1);
    expect(await d.pending()).toEqual([]);
    expect(t.refreshMessageQueue).toHaveBeenCalledWith('chat-r');
    t.close();
  });

  it('should move an Enter queued on the element before entryOnce into the outbox at entryOnce', async () => {
    const d = device();
    const t = tab(d);
    t.facts(cold);
    t.type('hello');
    t.enter();
    await settle();
    expect(await d.pending()).toEqual([]);
    expect(t.box.hasAttribute(queuedSendAttribute)).toBe(true);
    expect(t.box.hasAttribute(earlyTextAttribute)).toBe(true);

    t.facts({ readiness: 'entryReady' });
    await settle();

    expect(await d.pending()).toHaveLength(1);
    expect(t.input.tauHandOff?.submitQueued).toBe(false);
    /* The lane's copies of `hand-off.ts`'s attributes are the recorder's. */
    expect(t.box.hasAttribute(queuedSendAttribute)).toBe(false);
    expect(t.box.hasAttribute(earlyTextAttribute)).toBe(false);
    t.close();
  });

  it("should write a tap on the box's Send to the outbox as it writes an Enter", async () => {
    const d = device();
    const t = tab(d, { chatId: 'chat-r' });
    t.facts({ ...cold, readiness: 'entryReady' });
    t.type('add a fillet');

    t.tapSend();
    await settle();

    const queued = await d.queue('chat-r');
    expect(queued.map((item) => item.message.parts)).toEqual([[{ type: 'text', text: 'add a fillet' }]]);
    expect(t.input.value).toBe('');
    expect(t.box.hasAttribute(queuedSendAttribute)).toBe(false);
    t.close();
  });

  it('should write a second tap on Send during the first write once, and say Send has nothing left to send', async () => {
    const d = device();
    const t = tab(d, { chatId: 'chat-r' });
    t.facts({ ...cold, readiness: 'entryReady' });
    t.type('add a fillet');

    /* The second tap lands while the first write is in flight. */
    t.tapSend();
    t.tapSend();
    await settle();

    const queued = await d.queue('chat-r');
    expect(queued.map((item) => item.message.parts)).toEqual([[{ type: 'text', text: 'add a fillet' }]]);
    expect(t.input.value).toBe('');
    expect(t.input.tauHandOff?.submitQueued).toBe(false);
    expect(t.box.hasAttribute(queuedSendAttribute)).toBe(false);
    expect(t.lane.getSnapshot().writeFailed).toBe(false);
    /* The write emptied the input without an input event: Send says it has nothing to send. */
    expect(t.box.querySelector(`[${handOffSendAttribute}]`)?.getAttribute('aria-disabled')).toBe('true');
    t.close();
  });

  it('should not take a Send while no page of this project is attached', async () => {
    const d = device();
    const t = tab(d);
    t.lane.attach(false);
    t.facts({ ...cold, readiness: 'entryReady' });
    t.type('for another project');

    t.enter();
    await settle();

    expect(await d.pending()).toEqual([]);
    expect(t.input.value).toBe('for another project');
    expect(t.input.tauHandOff?.unbound).toBeUndefined();
    t.close();
  });

  it('should leave an unedited painted draft to the composer', async () => {
    const d = device();
    const t = tab(d);
    t.input.value = 'stored draft';
    t.input.tauHandOff!.prefill = 'stored draft';
    t.facts({ ...cold, readiness: 'entryReady' });

    t.enter();
    await settle();

    expect(await d.pending()).toEqual([]);
    expect(t.input.value).toBe('stored draft');
    t.close();
  });
});

describe('input lane, Sends around the bind (E2d fix 1)', () => {
  it('should move a Send made during and after the bind into the chat, with no watch to lean on', async () => {
    const d = device();
    const t = tab(d);
    t.facts({ ...cold, readiness: 'entryReady', chats: 'ready', focused: 'known' });

    /* During: the bind and the Enter in one turn, so the write may land after the bind's move read the record. */
    t.type('first');
    t.focus('chat-a');
    t.enter();
    await settle();
    /* After: the bind's move has run for this chat. */
    t.type('second');
    t.enter();
    await settle();

    const queued = await d.queue('chat-a');
    expect(queued.map((item) => item.message.parts)).toEqual([
      [{ type: 'text', text: 'first' }],
      [{ type: 'text', text: 'second' }],
    ]);
    expect(await d.pending()).toEqual([]);
    t.close();
  });
});

describe('input lane failures (P37)', () => {
  it.each([
    ['chatsFailed', { chats: 'failed' }],
    ['the focus error', { chats: 'ready', focused: 'error' }],
  ] as const)(
    'should keep a Send made before chatsOnce queued through %s, never on a timer, and continue on the next bind',
    async (_name, failure) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
      const d = device();
      const t = tab(d);
      t.facts({ ...cold, readiness: 'entryReady', chats: 'loading' });
      t.type('make it taller');
      t.enter();
      await settle();

      t.facts(failure);
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      await settle();

      expect(await d.pending()).toHaveLength(1);
      expect(t.lane.getSnapshot().items).toHaveLength(1);
      expect(t.outputs().transcript).not.toBe('empty');
      expect(t.outputs().inputSendable).toBe(true);

      /* The next chats landing, or the person's retry, binds the chat: the move continues it once. */
      t.facts({ chats: 'ready', focused: 'known', history: 'loading' });
      t.focus('chat-a');
      await settle();
      expect(await d.queue('chat-a')).toHaveLength(1);
      expect(await d.pending()).toEqual([]);
      t.close();
    },
  );

  it('should say a failed outbox write at the composer and keep the text', async () => {
    const d = device();
    d.failing.add(pendingSendsPath(project));
    const t = tab(d);
    t.facts({ ...cold, readiness: 'entryReady' });
    t.type('make it taller');

    t.enter();
    await settle();

    expect(t.input.value).toBe('make it taller');
    expect(t.status.textContent).toBe(outboxWriteFailedStatus);
    expect(t.lane.getSnapshot().writeFailed).toBe(true);

    /* On a phone return is a line break, so the retry it names is Send, which works on every device. */
    expect(outboxWriteFailedStatus).toContain('Send');
    expect(outboxWriteFailedStatus).not.toContain('Enter');

    d.failing.clear();
    t.tapSend();
    await settle();
    expect(await d.pending()).toHaveLength(1);
    expect(t.status.textContent).toBe('');
    t.close();
  });
});

describe('composer-binding deadline (E2d)', () => {
  it('should start on chatsOnce, yield only the typed failure, and clear on the bind', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const d = device();
    const t = tab(d);
    t.facts({ ...cold, readiness: 'entryReady', chats: 'loading' });
    vi.advanceTimersByTime(composerBindingDeadline * 2);
    expect(t.outputs().laneFailed).toBeUndefined();

    t.facts({ chats: 'ready' });
    vi.advanceTimersByTime(composerBindingDeadline - 1);
    expect(t.outputs().laneFailed).toBeUndefined();
    vi.advanceTimersByTime(1);

    expect(t.outputs()).toMatchObject({ laneFailed: 'stalled', inputSendable: true, chatBound: false });

    t.facts({ focused: 'known', history: 'loading' });
    expect(t.outputs()).toMatchObject({ laneFailed: undefined, chatBound: true });
    expect(t.admission.getSnapshot().context.bindingStalled).toBe(false);
    t.close();
  });
});

describe('input lane, a failed move (E2d fix 2)', () => {
  it('should show a failed move and run it again on the next change to the pending record', async () => {
    const d = device();
    const t = tab(d, { watch: true });
    t.facts({ ...cold, readiness: 'entryReady', chats: 'loading' });
    t.type('make it taller');
    t.enter();
    await settle();

    d.failing.add(chatMessageQueuePath(project, chatIdSchema.parse('chat-a')));
    t.facts({ chats: 'ready', focused: 'known' });
    t.focus('chat-a');
    await settle();
    expect(t.lane.getSnapshot().moveFailed).toBe(true);
    expect(await d.pending()).toHaveLength(1);
    expect(await d.queue('chat-a')).toEqual([]);

    /* The store recovers; another tab's Send changes the pending record, and this tab's move runs again. */
    d.failing.clear();
    const other = tab(d);
    other.facts({ ...cold, readiness: 'entryReady', chats: 'loading' });
    other.type('and wider');
    other.enter();
    await settle();

    expect(t.lane.getSnapshot().moveFailed).toBe(false);
    const queued = await d.queue('chat-a');
    expect(queued.map((item) => item.message.parts)).toEqual([
      [{ type: 'text', text: 'make it taller' }],
      [{ type: 'text', text: 'and wider' }],
    ]);
    expect(await d.pending()).toEqual([]);
    other.close();
    t.close();
  });
});

describe("input lane, another tab's Sends (E2d fix 4)", () => {
  it('should wait on each other tab once, however many moves run, and again after that wait ends', async () => {
    const d = device();
    const lockRelease = Promise.withResolvers<void>();
    const gone = vi.fn(async () => lockRelease.promise);
    const t = tab(d, { tabs: { pending: ['x'], gone } });
    t.facts({ ...cold, readiness: 'entryReady', chats: 'ready', focused: 'known' });

    /* Three moves: the bind's, and one after each Send. */
    t.focus('chat-a');
    await settle();
    t.type('first');
    t.enter();
    await settle();
    t.type('second');
    t.enter();
    await settle();
    expect(gone.mock.calls).toEqual([['x']]);

    /* Tab x closes: the move runs again, and the next move waits on it anew. */
    lockRelease.resolve();
    await settle();
    t.type('third');
    t.enter();
    await settle();
    expect(gone.mock.calls).toEqual([['x'], ['x']]);
    t.close();
  });
});
