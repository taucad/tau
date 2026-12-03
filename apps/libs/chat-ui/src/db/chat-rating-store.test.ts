import { describe, expect, it, vi } from 'vitest';
import { KeyedMutex } from '@taucad/utils/keyed-mutex';
import { chatRatingPath, createChatRatingStore, undeliveredRatings } from '#db/chat-rating-store.js';
import { composerRecordPaths } from '#db/composer-record-store.js';

const fixture = () => {
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  const client = {
    readFile: async (path: string) => {
      const bytes = files.get(path);
      if (!bytes) {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      }
      return bytes;
    },
    writeFile: vi.fn(async (path: string, bytes: Uint8Array<ArrayBuffer>) => {
      files.set(path, bytes);
    }),
  };
  const mutex = new KeyedMutex<string>();
  const path = chatRatingPath(composerRecordPaths.project('project'));
  return { files, client, path, open: () => createChatRatingStore(client, path, mutex.run.bind(mutex)) };
};

const run = { chatId: 'chat', runId: 'run1' };

describe('chat rating store', () => {
  it('should keep the record beside the project composer records', () => {
    expect(chatRatingPath(composerRecordPaths.project('project'))).toBe('/.tau/composers/chats/project/ratings.json');
  });

  it('should read a rating back after the store is opened again, as after a reload', async () => {
    const f = fixture();
    await f.open().rate(run, 'negative', 10);

    const reopened = await f.open().read();

    expect(reopened.chats['chat']?.['run1']).toEqual({ value: 'negative', at: 10 });
  });

  it('should keep the first rating of a run and write nothing for a second', async () => {
    const f = fixture();
    await f.open().rate(run, 'negative', 10);
    f.client.writeFile.mockClear();

    const after = await f.open().rate(run, 'positive', 20);

    expect(after.chats['chat']?.['run1']).toEqual({ value: 'negative', at: 10 });
    expect(f.client.writeFile).not.toHaveBeenCalled();
  });

  it('should keep the first of two ratings given at once from two stores', async () => {
    const f = fixture();

    await Promise.all([f.open().rate(run, 'negative', 10), f.open().rate(run, 'positive', 11)]);

    const record = await f.open().read();
    expect(record.chats['chat']?.['run1']?.value).toBe('negative');
  });

  it('should record nothing when the write fails', async () => {
    const f = fixture();
    f.client.writeFile.mockRejectedValueOnce(new Error('disk full'));

    await expect(f.open().rate(run, 'positive', 10)).rejects.toThrow('disk full');

    const record = await f.open().read();
    expect(record.chats).toEqual({});
  });

  it('should list undelivered ratings oldest first until each is marked delivered', async () => {
    const f = fixture();
    const store = f.open();
    await store.rate({ chatId: 'other', runId: 'run2' }, 'positive', 20);
    await store.rate(run, 'negative', 10);

    expect(undeliveredRatings(await store.read()).map(({ run: rated }) => rated)).toEqual([
      run,
      { chatId: 'other', runId: 'run2' },
    ]);

    await store.markDelivered(run);
    f.client.writeFile.mockClear();
    await store.markDelivered(run);
    await store.markDelivered({ chatId: 'chat', runId: 'unrated' });

    expect(f.client.writeFile).not.toHaveBeenCalled();
    const after = await f.open().read();
    expect(undeliveredRatings(after).map(({ run: rated }) => rated)).toEqual([{ chatId: 'other', runId: 'run2' }]);
    expect(after.chats['chat']?.['run1']).toEqual({ value: 'negative', at: 10, delivered: true });
  });

  /* D21 round 1: a torn or foreign record never blocks rating for good; its bytes are kept beside it. */
  it('should keep an unreadable record aside and rate over it', async () => {
    const f = fixture();
    const bytes = new TextEncoder().encode('{"version":2}');
    f.files.set(f.path, bytes);

    await expect(f.open().read()).rejects.toThrow();
    const rated = await f.open().rate(run, 'positive', 10);

    expect(rated.chats).toEqual({ chat: { run1: { value: 'positive', at: 10 } } });
    expect(f.files.get(`${f.path}.unreadable`)).toEqual(bytes);
    const reread = await f.open().read();
    expect(reread).toEqual(rated);
  });

  it('should keep the first unreadable record aside when a later one is unreadable too', async () => {
    const f = fixture();
    const first = new TextEncoder().encode('{"version":2}');
    f.files.set(f.path, first);
    await f.open().rate(run, 'positive', 10);
    f.files.set(f.path, new TextEncoder().encode('{"version":3}'));

    await f.open().rate(run, 'negative', 20);

    expect(f.files.get(`${f.path}.unreadable`)).toEqual(first);
  });

  it('should forget a chat’s ratings and keep every other chat’s', async () => {
    const f = fixture();
    const store = f.open();
    await store.rate(run, 'negative', 10);
    await store.rate({ chatId: 'other', runId: 'run2' }, 'positive', 20);

    await store.forgetChat('chat');
    f.client.writeFile.mockClear();
    await store.forgetChat('chat');

    expect(f.client.writeFile).not.toHaveBeenCalled();
    const after = await f.open().read();
    expect(after.chats).toEqual({ other: { run2: { value: 'positive', at: 20 } } });
  });
});
