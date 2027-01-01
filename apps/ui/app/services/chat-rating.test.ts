import { storedRunIdSchema } from '@taucad/agent-host/wire';
import { describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { KeyedMutex } from '@taucad/utils/keyed-mutex';
import { chatRatingPath } from '@taucad/chat-ui/db/chat-rating-store';
import { composerRecordPaths } from '@taucad/chat-ui/db/composer-record-store';
import { lifecycleRow, logRow, publishLogPage, publishLogRows } from '#machines/chat-projection.fixture.js';
import { ChatRatings, selectRatableRun, selectRunRating } from '#services/chat-rating.js';
import type { RatingAnswer, RatingDelivery, RunRating } from '#services/chat-rating.js';
import { ChatSessionStore } from '#services/chat-session-store.js';
import type { ChatSessionDeps } from '#services/chat-session-store.js';
import { testChatId } from '#services/agent-ids.fixture.js';
import { exampleId } from '@taucad/ids/testing';
import { turnIdSchema } from '@taucad/project-core/chat-history-id';
import { routeKeyFixture } from '#machines/route-key.fixture.js';

const turn1 = exampleId(turnIdSchema, 'turn-1');
const project1 = routeKeyFixture('project_1');

const chatId = testChatId('chat_rated');

/** A run that answered the turn `turn-1` from `sequence`, open or ended (the traces of `chat-session-rating.test.ts`). */
const rows = (ended: boolean, runId = 'run_1', sequence = 0): Array<Record<string, unknown>> => [
  lifecycleRow(sequence, 'admitted', runId),
  logRow(sequence + 1, {
    runId,
    type: 'turn.history-projection-committed',
    retainedMessageIds: [],
    message: { id: 'turn-1', role: 'user', content: 'hello' },
    context: { version: 1, systemPrompt: '', initialMessages: [], postCompactionMessages: [] },
  }),
  lifecycleRow(sequence + 2, 'running', runId),
  ...(ended ? [lifecycleRow(sequence + 3, 'completed', runId)] : []),
];

/** A store that has read `events` to the log's end, in one answer. */
const readStore = (events: ReadonlyArray<Record<string, unknown>>): ChatSessionStore => {
  const store = new ChatSessionStore();
  publishLogRows(store, chatId, events);
  expect(store.getProjection(chatId)?.ledger.position.cursor).toBe(events.length);
  return store;
};

describe('selectRatableRun', () => {
  it('should select the ended run that answered a turn, and no run for another turn', () => {
    const projection = readStore(rows(true)).getProjection(chatId);

    expect(selectRatableRun(projection, turn1)).toBe('run_1');
    expect(selectRatableRun(projection, exampleId(turnIdSchema, 'turn-other'))).toBeUndefined();
  });

  it('should select nothing before the chat has a projection', () => {
    expect(selectRatableRun(undefined, turn1)).toBeUndefined();
  });

  it('should select nothing for a run that is still open', () => {
    expect(selectRatableRun(readStore(rows(false)).getProjection(chatId), turn1)).toBeUndefined();
  });

  it('should select nothing for a paused run, whose attempt ended but whose reply resumes', () => {
    const projection = readStore([...rows(false), lifecycleRow(3, 'paused')]).getProjection(chatId);

    expect(projection?.ledger.runs['run_1']?.appendState).toBe('terminal');
    expect(selectRatableRun(projection, turn1)).toBeUndefined();
  });

  it('should select the newest run of a regenerated turn, never the ended run it replaced', () => {
    const open = readStore([...rows(true), ...rows(false, 'run_2', 4)]).getProjection(chatId);
    const ended = readStore([...rows(true), ...rows(true, 'run_2', 4)]).getProjection(chatId);

    expect(selectRatableRun(open, turn1)).toBeUndefined();
    expect(selectRatableRun(ended, turn1)).toBe('run_2');
  });

  it('should select the run only once the log is read past the page that folded its end', () => {
    const store = new ChatSessionStore();
    const log = [...rows(true), logRow(4, { type: 'turn.finalized', turnId: 'turn-1' })];

    publishLogPage(store, chatId, log.slice(0, 3), { cursor: 0, endCursor: 3 });
    expect(selectRatableRun(store.getProjection(chatId), turn1)).toBeUndefined();

    publishLogPage(store, chatId, log.slice(3, 4), { cursor: 3, endCursor: log.length });
    expect(store.getProjection(chatId)?.ledger.runs['run_1']?.lifecycle).toBe('completed');
    expect(selectRatableRun(store.getProjection(chatId), turn1)).toBeUndefined();

    publishLogPage(store, chatId, log.slice(4), { cursor: 4, endCursor: log.length });
    expect(selectRatableRun(store.getProjection(chatId), turn1)).toBe('run_1');
  });
});

/** This device's Home filesystem, which outlives a page: a new `ChatRatings` over it is a reload. */
const device = () => {
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  const writes: string[] = [];
  const client = {
    readFile: async (path: string) => {
      const bytes = files.get(path);
      if (!bytes) {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      }
      return bytes;
    },
    writeFile: vi.fn(async (path: string, bytes: Uint8Array<ArrayBuffer>) => {
      writes.push(path);
      files.set(path, bytes);
    }),
  };
  const mutex = new KeyedMutex<string>();
  return {
    client,
    writes,
    /** What the record on disk says, read without any page. */
    stored: () => {
      const bytes = files.get(chatRatingPath(composerRecordPaths.project(project1)));
      return bytes === undefined ? undefined : (JSON.parse(new TextDecoder().decode(bytes)) as unknown);
    },
    open: () => new ChatRatings({ client: () => client, lock: mutex.run.bind(mutex), now: () => 1000 }),
  };
};

const runId = storedRunIdSchema.parse('run1');
const run = { chatId, runId };

/** A project's hosts, answering each delivery with `answers` (one per host), and recording what each was given. */
const hosts = (...answers: RatingAnswer[]) => {
  const delivered: RunRating[] = [];
  const deliver = vi.fn<RatingDelivery>(async (rating) => {
    delivered.push(rating);
    return answers;
  });
  return { deliver, delivered };
};

/**
 * The tested page's own delivery has settled: `deliver` was called as `check` expects, each answer it gave is in, and
 * what the pass does after an answer (marking the record on this in-memory device, promise steps only) has run.
 */
const settled = async (deliver: Mock<RatingDelivery>, check: () => void): Promise<void> => {
  await vi.waitFor(check);
  await Promise.allSettled(deliver.mock.results.map(async (result) => result.value as unknown));
  await new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
};

describe('ChatRatings', () => {
  it('should show a rating after a reload, from the device record alone', async () => {
    const disk = device();
    const page = disk.open();

    await expect(page.rateRun(project1, run, 'negative')).resolves.toBe('negative');

    const reloaded = disk.open();
    const woken = vi.fn();
    reloaded.subscribe(project1, woken);
    await vi.waitFor(() => {
      expect(woken).toHaveBeenCalled();
    });
    expect(selectRunRating(reloaded.snapshot(project1), chatId, runId)).toBe('negative');
  });

  /* D21 round 1: a read that left before a rating was written never shows the run unrated after it. */
  it('should keep showing a rating when an older read of the record answers after it was written', async () => {
    const disk = device();
    const page = disk.open();
    const { readFile } = disk.client;
    const late = Promise.withResolvers<void>();
    const stale = vi.spyOn(disk.client, 'readFile').mockImplementationOnce(async (path: string) => {
      /* What the file held when this read left: nothing yet. */
      const before = readFile(path);
      /* Settling both together keeps an early rejection handled while the read is held back. */
      await Promise.allSettled([before, late.promise]);
      return before;
    });
    page.subscribe(project1, () => undefined);
    expect(stale).toHaveBeenCalledOnce();

    await page.rateRun(project1, run, 'negative');
    expect(selectRunRating(page.snapshot(project1), chatId, runId)).toBe('negative');
    late.resolve();
    await vi.waitFor(async () => {
      await expect(stale.mock.results[0]?.value).rejects.toThrow('ENOENT');
    });
    /* Past every step of the late read. */
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });

    expect(selectRunRating(page.snapshot(project1), chatId, runId)).toBe('negative');
  });

  it('should keep showing what a later read found when an earlier read of the record answers after it', async () => {
    const disk = device();
    const page = disk.open();
    const { readFile } = disk.client;
    const late = Promise.withResolvers<void>();
    const stale = vi.spyOn(disk.client, 'readFile').mockImplementationOnce(async (path: string) => {
      /* What the file held when this read left: nothing yet. */
      const before = readFile(path);
      await Promise.allSettled([before, late.promise]);
      return before;
    });
    page.subscribe(project1, () => undefined);
    expect(stale).toHaveBeenCalledOnce();
    /* Another page rates the run; this page reads it when its host connector is published. */
    await disk.open().rateRun(project1, run, 'positive');
    const { deliver } = hosts('pending');
    await page.publishDelivery(project1, deliver).redeliver();
    expect(selectRunRating(page.snapshot(project1), chatId, runId)).toBe('positive');

    late.resolve();
    await vi.waitFor(async () => {
      await expect(stale.mock.results[0]?.value).rejects.toThrow('ENOENT');
    });
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });

    expect(selectRunRating(page.snapshot(project1), chatId, runId)).toBe('positive');
  });

  it('should change nothing on a second rating of the same run', async () => {
    const disk = device();
    const { deliver } = hosts('held');
    const page = disk.open();
    page.publishDelivery(project1, deliver);
    await page.rateRun(project1, run, 'negative');
    await settled(deliver, () => {
      expect(deliver).toHaveBeenCalledOnce();
    });
    const before = disk.stored();

    await expect(page.rateRun(project1, run, 'positive')).resolves.toBe('negative');
    await expect(disk.open().rateRun(project1, run, 'positive')).resolves.toBe('negative');

    expect(disk.stored()).toEqual(before);
    expect(deliver).toHaveBeenCalledOnce();
  });

  it('should write the rating before any delivery, and leave it undelivered when the delivery throws', async () => {
    const disk = device();
    const page = disk.open();
    const deliver = vi.fn<RatingDelivery>(async () => {
      expect(disk.stored()).toMatchObject({ chats: { [chatId]: { run1: { value: 'positive', at: 1000 } } } });
      throw new Error('worker gone');
    });
    page.publishDelivery(project1, deliver);

    await page.rateRun(project1, run, 'positive');
    await settled(deliver, () => {
      expect(deliver).toHaveBeenCalledOnce();
    });

    expect(disk.stored()).toEqual({ version: 1, chats: { [chatId]: { run1: { value: 'positive', at: 1000 } } } });
  });

  it('should not record or deliver a rating whose write failed', async () => {
    const disk = device();
    const { deliver } = hosts('held');
    const page = disk.open();
    page.publishDelivery(project1, deliver);
    disk.client.writeFile.mockRejectedValueOnce(new Error('disk full'));

    await expect(page.rateRun(project1, run, 'positive')).rejects.toThrow('disk full');

    expect(selectRunRating(page.snapshot(project1), chatId, runId)).toBeUndefined();
    expect(disk.stored()).toBeUndefined();
    expect(deliver).not.toHaveBeenCalled();
  });

  it('should leave a rating a host holds as pending undelivered, and deliver it again on the next connection', async () => {
    const disk = device();
    const page = disk.open();
    const pending = hosts('held', 'pending');
    const withdraw = page.publishDelivery(project1, pending.deliver);
    await page.rateRun(project1, run, 'negative');
    await settled(pending.deliver, () => {
      expect(pending.deliver).toHaveBeenCalledOnce();
    });
    expect(disk.stored()).toEqual({ version: 1, chats: { [chatId]: { run1: { value: 'negative', at: 1000 } } } });
    withdraw.withdraw();

    /* The project's host connector is published again: a new worker, or the page reloaded. */
    const held = hosts('held', 'held');
    const next = disk.open();
    next.publishDelivery(project1, held.deliver);
    await settled(held.deliver, () => {
      expect(held.delivered).toEqual([{ ...run, value: 'negative', at: 1000 }]);
    });

    expect(disk.stored()).toEqual({
      version: 1,
      chats: { [chatId]: { run1: { value: 'negative', at: 1000, delivered: true } } },
    });
    /* Delivered: a later connection does not deliver it again. */
    const later = hosts('held');
    await disk.open().publishDelivery(project1, later.deliver).redeliver();
    expect(later.deliver).not.toHaveBeenCalled();
  });

  it('should keep a rating an older desktop host answered nothing for undelivered, and still show it', async () => {
    const disk = device();
    const page = disk.open();
    /* The desktop bridge answers `pending` for a shell that answers nothing. */
    const { deliver } = hosts('held', 'pending');
    page.publishDelivery(project1, deliver);

    await page.rateRun(project1, run, 'positive');
    await settled(deliver, () => {
      expect(deliver).toHaveBeenCalledOnce();
    });

    expect(selectRunRating(page.snapshot(project1), chatId, runId)).toBe('positive');
    expect(disk.stored()).toEqual({ version: 1, chats: { [chatId]: { run1: { value: 'positive', at: 1000 } } } });
  });

  it('should record a rating made while no host of the project is open, and deliver it when one opens', async () => {
    const disk = device();
    const page = disk.open();
    /* The connector is published, but the project's browser host has not opened yet: it answers `pending`. */
    let opened = false;
    const deliver = vi.fn<RatingDelivery>(async () => [opened ? 'held' : 'pending']);
    const delivery = page.publishDelivery(project1, deliver);

    await page.rateRun(project1, run, 'positive');
    await settled(deliver, () => {
      expect(deliver).toHaveBeenCalledOnce();
    });
    expect(disk.stored()).toEqual({ version: 1, chats: { [chatId]: { run1: { value: 'positive', at: 1000 } } } });

    opened = true;
    await delivery.redeliver();

    expect(deliver).toHaveBeenCalledTimes(2);
    expect(disk.stored()).toMatchObject({ chats: { [chatId]: { run1: { delivered: true } } } });
  });

  it('should deliver a rating made with no connector published once one is', async () => {
    const disk = device();
    const page = disk.open();
    await page.rateRun(project1, run, 'negative');
    const { deliver, delivered } = hosts('held');

    await page.publishDelivery(project1, deliver).redeliver();

    expect(delivered).toEqual([{ ...run, value: 'negative', at: 1000 }]);
    expect(disk.stored()).toMatchObject({ chats: { [chatId]: { run1: { delivered: true } } } });
  });

  it('should keep nothing about a rating in the page: the store keeps no rating of its own', async () => {
    const disk = device();
    /* Only the record calls reach this client; any other call throws, which fails the row. */
    const client = mock<ChatSessionDeps['client']>(
      { readFile: disk.client.readFile, writeFile: disk.client.writeFile },
      {
        fallbackMockImplementation: () => {
          throw new Error('Only the rating record is read and written.');
        },
      },
    );
    const files = { get: () => ({ client }), subscribe: () => () => undefined };
    const store = new ChatSessionStore({ files });

    await store.ratings.rateRun(project1, run, 'positive');

    expect(disk.writes).toEqual([chatRatingPath(composerRecordPaths.project(project1))]);
    expect('rateRun' in store || 'ratingOf' in store).toBe(false);
    const reloaded = new ChatSessionStore({ files });
    reloaded.ratings.subscribe(project1, () => undefined);
    await vi.waitFor(() => {
      expect(selectRunRating(reloaded.ratings.snapshot(project1), chatId, runId)).toBe('positive');
    });
  });
});
