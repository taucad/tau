import { describe, expect, it } from 'vitest';
import { KeyedMutex } from '@taucad/utils/keyed-mutex';
import { chatMessageQueuePath, createChatMessageQueueStore } from '#db/chat-message-queue-store.js';
import type { QueuedChatMessage } from '#db/chat-message-queue-store.js';
import { createPendingSendsStore, movePendingSends, pendingSendsPath } from '#db/pending-sends.js';

const item = (id: string): QueuedChatMessage => ({
  id,
  requestId: `req_${id}`,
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
  const queue = (chatId: string) => createChatMessageQueueStore(client, chatMessageQueuePath('project', chatId), lock);
  const pending = () => createPendingSendsStore(client, 'project', lock);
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
    expect(pendingSendsPath('project')).toBe('/.tau/composers/chats/project/pending.json');
  });

  it('should move the pending items into the bound chat once, in order, and empty the record', async () => {
    const d = device();
    await d.pending().enqueue(item('one'));
    await d.pending().enqueue(item('two'));

    await movePendingSends(d.client, { projectId: 'project', chatId: 'chat-a', lock: d.lock });

    expect(await d.ids('chat-a')).toEqual(['one', 'two']);
    const record = await d.queue('chat-a').read();
    expect(record.items.every((entry) => entry.movingTo === undefined)).toBe(true);
    expect(await d.pendingItems()).toEqual([]);
  });

  it('should leave nothing for a second tab that also sees focusedChat (a)', async () => {
    const d = device();
    await d.pending().enqueue(item('one'));

    await Promise.all([
      movePendingSends(d.client, { projectId: 'project', chatId: 'chat-a', lock: d.lock }),
      movePendingSends(d.client, { projectId: 'project', chatId: 'chat-a', lock: d.lock }),
    ]);

    expect(await d.ids('chat-a')).toEqual(['one']);
    expect(await d.pendingItems()).toEqual([]);
  });

  it('should send an item stamped before a crash only to its stamped chat (b, after the stamp; d)', async () => {
    const d = device();
    await d.pending().enqueue(item('one'));
    d.crashOn(chatMessageQueuePath('project', 'chat-a'));

    await expect(movePendingSends(d.client, { projectId: 'project', chatId: 'chat-a', lock: d.lock })).rejects.toThrow(
      'crashed',
    );
    expect(await d.pendingItems()).toMatchObject([{ id: 'one', movingTo: 'chat-a' }]);

    /* The rerun's tab binds a different chat: the stamped item never goes there. */
    await movePendingSends(d.client, { projectId: 'project', chatId: 'chat-b', lock: d.lock });
    expect(await d.ids('chat-b')).toEqual([]);
    expect(await d.pendingItems()).toMatchObject([{ id: 'one', movingTo: 'chat-a' }]);

    await movePendingSends(d.client, { projectId: 'project', chatId: 'chat-a', lock: d.lock });
    expect(await d.ids('chat-a')).toEqual(['one']);
    expect(await d.pendingItems()).toEqual([]);
  });

  it('should skip an item its chat already has after a crash past the queue write (b, after the queue write)', async () => {
    const d = device();
    await d.pending().enqueue(item('one'));
    /* The stamp is the pending record's first write; the removal its second. */
    d.crashOn(pendingSendsPath('project'), 1);

    await expect(movePendingSends(d.client, { projectId: 'project', chatId: 'chat-a', lock: d.lock })).rejects.toThrow(
      'crashed',
    );
    expect(await d.ids('chat-a')).toEqual(['one']);

    await movePendingSends(d.client, { projectId: 'project', chatId: 'chat-a', lock: d.lock });
    expect(await d.ids('chat-a')).toEqual(['one']);
    expect(await d.pendingItems()).toEqual([]);
  });

  it("should skip an item whose queue drained when the chat ledger's applied set holds its requestId (c)", async () => {
    const d = device();
    await d.pending().enqueue(item('one'));
    d.crashOn(pendingSendsPath('project'), 1);
    await expect(movePendingSends(d.client, { projectId: 'project', chatId: 'chat-a', lock: d.lock })).rejects.toThrow(
      'crashed',
    );
    /* Delivered and removed from the queue: the ledger applied its start command, whose id is its requestId. */
    await d.queue('chat-a').update((record) => ({ ...record, items: [] }));
    const applied = new Set(['req_one']);

    await movePendingSends(d.client, {
      projectId: 'project',
      chatId: 'chat-a',
      lock: d.lock,
      isApplied: (id) => applied.has(id),
    });

    expect(await d.ids('chat-a')).toEqual([]);
    expect(await d.pendingItems()).toEqual([]);
  });

  it('should leave a Send made during a move for the next move, not lose it', async () => {
    const d = device();
    await d.pending().enqueue(item('one'));
    await movePendingSends(d.client, { projectId: 'project', chatId: 'chat-a', lock: d.lock });
    await d.pending().enqueue(item('two'));

    await movePendingSends(d.client, { projectId: 'project', chatId: 'chat-a', lock: d.lock });

    expect(await d.ids('chat-a')).toEqual(['one', 'two']);
  });
});
