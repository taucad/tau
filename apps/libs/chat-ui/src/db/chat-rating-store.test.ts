import { describe, expect, it, vi } from 'vitest';
import { KeyedMutex } from '@taucad/utils/keyed-mutex';
import { chatNameSchema } from '@taucad/project-core/stored-chat-id';
import { chatRatingPath, createChatRatingStore, undeliveredRatings } from '#db/chat-rating-store.js';
import { composerRecordPaths } from '#db/composer-record-store.js';
import { chatIdSchema, storedRunIdSchema } from '@taucad/agent-host/wire';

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

const run = { chatId: chatIdSchema.parse('chat'), runId: storedRunIdSchema.parse('run1') };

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
    await store.rate({ chatId: chatIdSchema.parse('other'), runId: storedRunIdSchema.parse('run2') }, 'positive', 20);
    await store.rate(run, 'negative', 10);

    expect(undeliveredRatings(await store.read()).map(({ run: rated }) => rated)).toEqual([
      run,
      { chatId: chatIdSchema.parse('other'), runId: storedRunIdSchema.parse('run2') },
    ]);

    await store.markDelivered(run);
    f.client.writeFile.mockClear();
    await store.markDelivered(run);
    await store.markDelivered({ chatId: chatIdSchema.parse('chat'), runId: storedRunIdSchema.parse('unrated') });

    expect(f.client.writeFile).not.toHaveBeenCalled();
    const after = await f.open().read();
    expect(undeliveredRatings(after).map(({ run: rated }) => rated)).toEqual([
      { chatId: chatIdSchema.parse('other'), runId: storedRunIdSchema.parse('run2') },
    ]);
    expect(after.chats['chat']?.['run1']).toEqual({ value: 'negative', at: 10, delivered: true });
  });

  /* D21 round 1: a torn or foreign record never blocks rating for good; its bytes are kept beside it. */
  it('should keep an unreadable record aside and rate over it', async () => {
    const f = fixture();
    const bytes = new TextEncoder().encode('{"version":1,"chats":[');
    f.files.set(f.path, bytes);

    await expect(f.open().read()).rejects.toThrow();
    const rated = await f.open().rate(run, 'positive', 10);

    expect(rated.chats).toEqual({ chat: { run1: { value: 'positive', at: 10 } } });
    expect(f.files.get(`${f.path}.unreadable`)).toEqual(bytes);
    const reread = await f.open().read();
    expect(reread).toEqual(rated);
  });

  it('should keep up to three unreadable records aside, oldest first, and drop a fourth with a logged reason', async () => {
    const f = fixture();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const unreadable = [2, 3, 4, 5].map((chats) => new TextEncoder().encode(`{"version":1,"chats":${chats}}`));
    for (const [index, bytes] of unreadable.entries()) {
      f.files.set(f.path, bytes);
      // oxlint-disable-next-line eslint/no-await-in-loop -- each record is lost after the previous one was replaced.
      await f
        .open()
        .rate({ chatId: chatIdSchema.parse('chat'), runId: storedRunIdSchema.parse(`run${index}`) }, 'positive', index);
    }

    expect(f.files.get(`${f.path}.unreadable`)).toEqual(unreadable[0]);
    expect(f.files.get(`${f.path}.unreadable.2`)).toEqual(unreadable[1]);
    expect(f.files.get(`${f.path}.unreadable.3`)).toEqual(unreadable[2]);
    expect([...f.files.keys()].filter((key) => key.includes('.unreadable'))).toHaveLength(3);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('three are already kept'));
    const after = await f.open().read();
    expect(after.chats).toEqual({ chat: { run3: { value: 'positive', at: 3 } } });
    warn.mockRestore();
  });

  it('should rate over an unreadable record when a backup cannot be read', async () => {
    const f = fixture();
    const bytes = new TextEncoder().encode('{"version":1,"chats":[');
    f.files.set(f.path, bytes);
    const { readFile } = f.client;
    f.client.readFile = async (path: string) => {
      if (path === `${f.path}.unreadable`) {
        throw Object.assign(new Error('EIO'), { code: 'EIO' });
      }
      return readFile(path);
    };

    const rated = await f.open().rate(run, 'positive', 10);

    expect(rated.chats).toEqual({ chat: { run1: { value: 'positive', at: 10 } } });
    expect(f.files.get(`${f.path}.unreadable.2`)).toEqual(bytes);
  });

  /* W8b: a record a newer version of the page wrote is read as far as this version understands it: its entries in the
   * shape this version knows, without the fields it does not. */
  it('should keep the ratings of a chat stored under an id no host accepts, undelivered, and list every other (OQ-B5)', async () => {
    const f = fixture();
    f.files.set(
      f.path,
      new TextEncoder().encode(
        JSON.stringify({
          version: 1,
          chats: { 'my chat': { run1: { value: 'positive', at: 10 } }, chat: { run2: { value: 'negative', at: 11 } } },
        }),
      ),
    );
    const store = f.open();
    const record = await store.read();

    expect(undeliveredRatings(record).map(({ run: rated }) => rated)).toEqual([
      { chatId: chatIdSchema.parse('chat'), runId: storedRunIdSchema.parse('run2') },
    ]);
    expect(record.chats['my chat']).toEqual({ run1: { value: 'positive', at: 10 } });
    await expect(store.forgetChat(chatNameSchema.parse('my chat'))).resolves.toEqual({
      version: 1,
      chats: { chat: { run2: { value: 'negative', at: 11 } } },
    });
  });

  it('should read a record from a newer version as far as this version understands it', async () => {
    const f = fixture();
    f.files.set(
      f.path,
      new TextEncoder().encode(
        JSON.stringify({
          version: 2,
          origin: 'device-1',
          chats: {
            chat: {
              run1: { value: 'positive', at: 10, delivered: true, note: 'kept by the newer version' },
              run2: { value: 'neutral', at: 11 },
            },
            other: { run3: { value: 'negative', at: 12 } },
          },
        }),
      ),
    );

    const record = await f.open().read();

    expect(record).toEqual({
      version: 1,
      chats: {
        chat: { run1: { value: 'positive', at: 10, delivered: true } },
        other: { run3: { value: 'negative', at: 12 } },
      },
    });
  });

  /* W8b: this version writes nothing over a newer record, which it would lose fields of, and never keeps it aside as
   * unreadable. A write rejects, as a failed write does, so the rating is shown as not saved and stays undelivered. */
  it('should never overwrite a record from a newer version or keep it aside, and reject a write over it', async () => {
    const f = fixture();
    const bytes = new TextEncoder().encode(
      JSON.stringify({ version: 2, chats: { chat: { run1: { value: 'positive', at: 10, source: 'newer' } } } }),
    );
    f.files.set(f.path, bytes);
    const store = f.open();

    await expect(
      store.rate({ chatId: chatIdSchema.parse('chat'), runId: storedRunIdSchema.parse('run2') }, 'negative', 20),
    ).rejects.toThrow(/newer/u);
    await expect(store.markDelivered(run)).rejects.toThrow(/newer/u);
    await expect(store.forgetChat(chatIdSchema.parse('chat'))).rejects.toThrow(/newer/u);
    const standing = await store.rate(run, 'negative', 30);

    expect(standing.chats['chat']?.['run1']).toEqual({ value: 'positive', at: 10 });
    expect(f.client.writeFile).not.toHaveBeenCalled();
    expect(f.files.get(f.path)).toEqual(bytes);
    expect([...f.files.keys()].filter((key) => key.includes('.unreadable'))).toEqual([]);
  });

  it('should forget a chat’s ratings and keep every other chat’s', async () => {
    const f = fixture();
    const store = f.open();
    await store.rate(run, 'negative', 10);
    await store.rate({ chatId: chatIdSchema.parse('other'), runId: storedRunIdSchema.parse('run2') }, 'positive', 20);

    await store.forgetChat(chatIdSchema.parse('chat'));
    f.client.writeFile.mockClear();
    await store.forgetChat(chatIdSchema.parse('chat'));

    expect(f.client.writeFile).not.toHaveBeenCalled();
    const after = await f.open().read();
    expect(after.chats).toEqual({ other: { run2: { value: 'positive', at: 20 } } });
  });
});
