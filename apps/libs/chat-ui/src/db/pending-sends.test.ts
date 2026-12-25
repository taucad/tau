import { chatIdSchema } from '@taucad/project-core/chat-id';
import { describe, expect, it, vi } from 'vitest';
import { KeyedMutex } from '@taucad/utils/keyed-mutex';
import { chatMessageQueuePath, createChatMessageQueueStore } from '#db/chat-message-queue-store.js';
import type { QueuedChatMessage } from '#db/chat-message-queue-store.js';
import { createPendingSendsStore, movePendingSends, pendingSendsPath } from '#db/pending-sends.js';
import { runIdSchema, startCommandIdOf } from '@taucad/agent-host/wire';
import { idPrefix } from '@taucad/ids';
import { examplePrefixedId, exampleId } from '@taucad/ids/testing';
import { workingCopyIdSchema } from '@taucad/project-core/project-id';
import { messageIdSchema } from '@taucad/project-core/chat-history-id';

const copyExample = exampleId(workingCopyIdSchema, 'project');

const item = (id: string): QueuedChatMessage => ({
  id: messageIdSchema.parse(id),
  requestId: runIdSchema.parse(examplePrefixedId(idPrefix.run, id.replaceAll('-', ''))),
  message: { id, role: 'user', parts: [{ type: 'text', text: id }] },
});

/* One device's Home filesystem, shared by its tabs, with one lock table (the browser's) and an injectable crash. */
const device = () => {
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  const crash = { path: undefined as string | undefined, after: 0 };
  const client = {
    readFile: async (path: string) => {
      const bytes = files.get(path);
      if (!bytes) {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      }
      return bytes;
    },
    writeFile: async (path: string, bytes: Uint8Array<ArrayBuffer>) => {
      if (crash.path === path) {
        if (crash.after === 0) {
          crash.path = undefined;
          throw new Error('crashed');
        }
        crash.after -= 1;
      }
      files.set(path, bytes);
    },
    unlink: async (path: string) => {
      files.delete(path);
    },
  };
  const mutex = new KeyedMutex<string>();
  const lock = mutex.run.bind(mutex);
  const queue = (chatId: string) =>
    createChatMessageQueueStore(client, chatMessageQueuePath(copyExample, chatIdSchema.parse(chatId)), lock);
  const pending = () => createPendingSendsStore(client, copyExample, lock);
  return {
    client,
    lock,
    queue,
    pending,
    crashOn: (path: string, after = 0) => {
      crash.path = path;
      crash.after = after;
    },
    ids: async (chatId: string) => {
      const record = await queue(chatId).read();
      return record.items.map((entry) => entry.id);
    },
    pendingItems: async () => {
      const record = await pending().read();
      return record.items;
    },
  };
};

// P36 (STO-25 E2d): a Send made before `focusedChat` on a route that names no chat reaches one chat once per device.
describe('pending sends (P36)', () => {
  it('should keep a Send in the pending record, durably, until a chat binds', async () => {
    const d = device();
    await d.pending().enqueue(item('one'));

    /* A reopened tab reads it from the record, not from memory. */
    const items = await d.pendingItems();
    expect(items.map((entry) => entry.id)).toEqual(['one']);
    expect(pendingSendsPath(copyExample)).toBe(`/.tau/composers/chats/${copyExample}/pending.json`);
  });

  it('should move the pending items into the bound chat once, in order, and empty the record', async () => {
    const d = device();
    await d.pending().enqueue(item('one'));
    await d.pending().enqueue(item('two'));

    await movePendingSends(d.client, { projectId: copyExample, chatId: chatIdSchema.parse('chat-a'), lock: d.lock });

    expect(await d.ids('chat-a')).toEqual(['one', 'two']);
    const record = await d.queue('chat-a').read();
    expect(record.items.every((entry) => entry.movingTo === undefined)).toBe(true);
    expect(await d.pendingItems()).toEqual([]);
  });

  it('should keep a send an earlier version left in the pending record set aside through a move (OQ-B5)', async () => {
    const d = device();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const requestId = examplePrefixedId(idPrefix.request, 'old');
    const legacy = {
      id: 'old',
      requestId,
      message: { id: 'old', role: 'user', parts: [{ type: 'text', text: 'old' }] },
      tab: 'tab-gone',
    };
    const path = pendingSendsPath(copyExample);
    const saved = async (file: string): Promise<unknown> =>
      JSON.parse(new TextDecoder().decode(await d.client.readFile(file))) as unknown;
    await d.client.writeFile(path, new TextEncoder().encode(JSON.stringify({ version: 1, items: [legacy] })));
    await d.pending().enqueue(item('one'));
    expect(await saved(path)).toEqual({ version: 1, items: [item('one')], setAside: [legacy] });

    await movePendingSends(d.client, { projectId: copyExample, chatId: chatIdSchema.parse('chat-a'), lock: d.lock });

    expect(await d.ids('chat-a')).toEqual(['one']);
    expect(await saved(chatMessageQueuePath(copyExample, chatIdSchema.parse('chat-a')))).toEqual({
      version: 1,
      items: [item('one')],
    });
    expect(await saved(path)).toEqual({ version: 1, items: [], setAside: [legacy] });
    expect(await d.pending().read()).toEqual({ version: 1, items: [], setAsideCount: 1 });
    warn.mockRestore();
  });

  it('should leave nothing for a second tab that also sees focusedChat (a)', async () => {
    const d = device();
    await d.pending().enqueue(item('one'));

    await Promise.all([
      movePendingSends(d.client, { projectId: copyExample, chatId: chatIdSchema.parse('chat-a'), lock: d.lock }),
      movePendingSends(d.client, { projectId: copyExample, chatId: chatIdSchema.parse('chat-a'), lock: d.lock }),
    ]);

    expect(await d.ids('chat-a')).toEqual(['one']);
    expect(await d.pendingItems()).toEqual([]);
  });

  it('should send an item stamped before a crash only to its stamped chat (b, after the stamp; d)', async () => {
    const d = device();
    await d.pending().enqueue(item('one'));
    d.crashOn(chatMessageQueuePath(copyExample, chatIdSchema.parse('chat-a')));

    await expect(
      movePendingSends(d.client, { projectId: copyExample, chatId: chatIdSchema.parse('chat-a'), lock: d.lock }),
    ).rejects.toThrow('crashed');
    expect(await d.pendingItems()).toMatchObject([{ id: 'one', movingTo: 'chat-a' }]);

    /* The rerun's tab binds a different chat: the stamped item never goes there. */
    await movePendingSends(d.client, { projectId: copyExample, chatId: chatIdSchema.parse('chat-b'), lock: d.lock });
    expect(await d.ids('chat-b')).toEqual([]);
    expect(await d.pendingItems()).toMatchObject([{ id: 'one', movingTo: 'chat-a' }]);

    await movePendingSends(d.client, { projectId: copyExample, chatId: chatIdSchema.parse('chat-a'), lock: d.lock });
    expect(await d.ids('chat-a')).toEqual(['one']);
    expect(await d.pendingItems()).toEqual([]);
  });

  it('should skip an item its chat already has after a crash past the queue write (b, after the queue write)', async () => {
    const d = device();
    await d.pending().enqueue(item('one'));
    /* The stamp is the pending record's first write; the removal its second. */
    d.crashOn(pendingSendsPath(copyExample), 1);

    await expect(
      movePendingSends(d.client, { projectId: copyExample, chatId: chatIdSchema.parse('chat-a'), lock: d.lock }),
    ).rejects.toThrow('crashed');
    expect(await d.ids('chat-a')).toEqual(['one']);

    await movePendingSends(d.client, { projectId: copyExample, chatId: chatIdSchema.parse('chat-a'), lock: d.lock });
    expect(await d.ids('chat-a')).toEqual(['one']);
    expect(await d.pendingItems()).toEqual([]);
  });

  it("should skip an item whose queue drained when the chat ledger's applied set holds its start command (c)", async () => {
    const d = device();
    await d.pending().enqueue(item('one'));
    d.crashOn(pendingSendsPath(copyExample), 1);
    await expect(
      movePendingSends(d.client, { projectId: copyExample, chatId: chatIdSchema.parse('chat-a'), lock: d.lock }),
    ).rejects.toThrow('crashed');
    /* Delivered and removed from the queue: the ledger applied its start command, keyed `startCommandIdOf(requestId)`. */
    await d.queue('chat-a').update((record) => ({ ...record, items: [] }));
    const applied = new Set<string>([startCommandIdOf(item('one').requestId)]);

    await movePendingSends(d.client, {
      projectId: copyExample,
      chatId: chatIdSchema.parse('chat-a'),
      lock: d.lock,
      isApplied: (id) => applied.has(id),
    });

    expect(await d.ids('chat-a')).toEqual([]);
    expect(await d.pendingItems()).toEqual([]);
  });

  it('should leave a Send made during a move for the next move, not lose it', async () => {
    const d = device();
    await d.pending().enqueue(item('one'));
    await movePendingSends(d.client, { projectId: copyExample, chatId: chatIdSchema.parse('chat-a'), lock: d.lock });
    await d.pending().enqueue(item('two'));

    await movePendingSends(d.client, { projectId: copyExample, chatId: chatIdSchema.parse('chat-a'), lock: d.lock });

    expect(await d.ids('chat-a')).toEqual(['one', 'two']);
  });
});

describe('pending record tab ownership (E2d fix 4)', () => {
  it("should not move another open tab's Send into this tab's chat, and move it once that tab is gone", async () => {
    const d = device();
    /* Tab X sent with no chat on its route; tab Y binds chat-y. Liveness is the tabs' locks, here a set. */
    await d.pending().enqueue({ ...item('from-x'), tab: 'x' });
    const live = new Set(['x', 'y']);
    const moveForY = async () =>
      movePendingSends(d.client, {
        projectId: copyExample,
        chatId: chatIdSchema.parse('chat-y'),
        lock: d.lock,
        tab: 'y',
        liveTabs: async () => live,
      });

    await moveForY();
    expect(await d.ids('chat-y')).toEqual([]);
    expect(await d.pendingItems()).toEqual([{ ...item('from-x'), tab: 'x' }]);

    /* X closed: its lock is released. */
    live.delete('x');
    await moveForY();

    expect(await d.ids('chat-y')).toEqual(['from-x']);
    /* The queue item carries neither the stamp nor the tab. */
    const queued = await d.queue('chat-y').read();
    expect(queued.items[0]).toEqual(item('from-x'));
    expect(await d.pendingItems()).toEqual([]);
  });

  it("should read a tab as open while it holds its tab lock, and say when it is gone, with the browser's locks", async () => {
    /* A minimal exclusive Web Locks manager: one holder per name, the rest wait in order. */
    const holders = new Map<string, Array<() => void>>();
    const release = new Map<string, () => void>();
    const locks = {
      request: async (name: string, task: () => Promise<unknown>) => {
        const queue = holders.get(name) ?? [];
        holders.set(name, queue);
        const granted = new Promise<void>((resolve) => {
          queue.push(resolve);
        });
        if (queue.length === 1) {
          queue[0]!();
        }
        await granted;
        const done = Promise.withResolvers<void>();
        release.set(name, done.resolve);
        const result = await Promise.race([task(), done.promise]);
        queue.shift();
        queue[0]?.();
        return result;
      },
      query: async () => ({
        held: [...holders].filter(([, queue]) => queue.length > 0).map(([name]) => ({ name })),
        pending: [],
      }),
    };
    vi.stubGlobal('navigator', { locks });
    vi.resetModules();
    const { outboxTab, liveOutboxTabs, whenOutboxTabGone } = await import('#db/pending-sends.js');
    try {
      const x = outboxTab();
      expect(outboxTab()).toBe(x);
      expect(await liveOutboxTabs()).toEqual(new Set([x]));

      let isGone = false;
      const waitGone = async (): Promise<void> => {
        await whenOutboxTabGone(x);
        isGone = true;
      };
      const gone = waitGone();
      await Promise.resolve();
      expect(isGone).toBe(false);

      /* The tab closes: the browser releases its lock. */
      release.get(`tau-outbox-tab-${x}`)!();
      await gone;
      expect(isGone).toBe(true);
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it("should move this tab's own Send while other tabs are open", async () => {
    const d = device();
    await d.pending().enqueue({ ...item('mine'), tab: 'y' });

    await movePendingSends(d.client, {
      projectId: copyExample,
      chatId: chatIdSchema.parse('chat-y'),
      lock: d.lock,
      tab: 'y',
      liveTabs: async () => new Set(['x', 'y']),
    });

    expect(await d.ids('chat-y')).toEqual(['mine']);
  });
});
