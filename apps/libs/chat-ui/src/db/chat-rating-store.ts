/**
 * This device's ratings of a project's runs (chat reconnect charter D11, W8).
 *
 * One record per project beside its composer records and queue files, keyed by chat and run: each entry is the
 * rating's value, when it was given on this device's clock, and whether every host it was delivered to answered that
 * it holds it. The first rating of a run stands. The Home filesystem is the authority: what the page shows of a rating
 * is what this record says, so a reload shows it again, and a rating never lives only in the page's memory. Nothing
 * here enters the chat log, the wire protocol or any model.
 */
import { z } from 'zod';
import { chatIdSchema, storedRunIdSchema } from '@taucad/agent-host/wire';
import { KeyedMutex } from '@taucad/utils/keyed-mutex';
import { isNotFound } from '#db/attachment-store.js';
import type { RunRating } from '@taucad/agent-observability/host-evidence';
import type { ComposerRecordClient } from '#db/composer-record-store.js';
import type { ChatName } from '@taucad/project-core/stored-chat-id';

/** A rating's value. */
export type RunRatingValue = 'positive' | 'negative';

/** One run's rating on this device. `delivered` once every host it was delivered to answered `held`. */
export type RunRatingEntry = Readonly<{ value: RunRatingValue; at: number; delivered?: true }>;

/** Every rating this device gave in one project: chat → run → entry. */
export type ChatRatingRecord = Readonly<{
  version: 1;
  chats: Readonly<Record<string, Readonly<Record<string, RunRatingEntry>>>>;
}>;

/** The run a rating names: its chat and run, as a host's evidence takes the rating (`host-evidence`'s `RunRating`). */
export type RatedRun = Readonly<Pick<RunRating, 'chatId' | 'runId'>>;

/** A transaction lock by name, held across tabs where the browser can. */
export type ChatRatingLock = <T>(name: string, task: () => Promise<T>) => Promise<T>;

/**
 * The record's path in a project's composer directory (`composerRecordPaths.project`): beside its composer records
 * and queue files, and removed with them.
 */
export const chatRatingPath = (projectDirectory: string): string => `${projectDirectory}/ratings.json`;

const entrySchema = z.strictObject({
  value: z.enum(['positive', 'negative']),
  at: z.number().nonnegative(),
  delivered: z.literal(true).optional(),
});
const recordSchema = z.strictObject({
  version: z.literal(1),
  chats: z.record(z.string().min(1), z.record(z.string().min(1), entrySchema)),
});
const emptyRecord: ChatRatingRecord = { version: 1, chats: {} };
/* A record a newer version of the page wrote: any shape beside a later version, read as far as this one knows it. */
const newerRecordSchema = z.looseObject({ version: z.number().int().gt(1), chats: z.unknown() });
/* An entry as this version knows it; fields a newer version added are left out. */
const understoodEntrySchema = z.object({
  value: z.enum(['positive', 'negative']),
  at: z.number().nonnegative(),
  delivered: z.literal(true).optional(),
});

/**
 * What this version understands of a newer record's ratings: each entry in the shape it knows, skipping any other.
 *
 * @param chats - The newer record's `chats`.
 * @returns The entries this version can show and deliver.
 */
const understoodChats = (chats: unknown): ChatRatingRecord['chats'] => {
  const understood: Record<string, Record<string, RunRatingEntry>> = {};
  if (typeof chats !== 'object' || chats === null || Array.isArray(chats)) {
    return understood;
  }
  for (const [chatId, runs] of Object.entries(chats as Record<string, unknown>)) {
    if (chatId === '' || typeof runs !== 'object' || runs === null || Array.isArray(runs)) {
      continue;
    }
    for (const [runId, entry] of Object.entries(runs as Record<string, unknown>)) {
      const parsed = understoodEntrySchema.safeParse(entry);
      if (runId !== '' && parsed.success) {
        understood[chatId] = { ...understood[chatId], [runId]: parsed.data };
      }
    }
  }
  return understood;
};

/** A record and whether a newer version wrote it, which this version reads but never writes over. */
type ParsedRecord = Readonly<{ record: ChatRatingRecord; newer: boolean }>;

/* Within this tab when the browser has no cross-tab locks (tests, older engines). */
const localLocks = new KeyedMutex<string>();

/** The default lock: the browser's, shared by every tab of this origin, else this tab's own. */
export const withChatRatingLock: ChatRatingLock = async (name, task) =>
  Reflect.has(globalThis, 'navigator') && Reflect.has(navigator, 'locks')
    ? navigator.locks.request(`tau-chat-ratings:${name}`, task)
    : localLocks.run(name, task);

/** One project's rating record. Every write re-reads under the lock, so two tabs never overwrite each other. */
export type ChatRatingStore = Readonly<{
  path: string;
  /**
   * The record as it is on disk; an absent record is empty, and an unreadable one rejects. The next write keeps the
   * unreadable bytes in the first free of `<path>.unreadable`, `.unreadable.2` and `.unreadable.3` (a fourth is
   * dropped with a logged reason) and starts from an empty record, so it never blocks rating. A record a newer version
   * wrote is read as far as this version understands it, and is never written over or kept aside: a write that would
   * change it rejects and writes nothing.
   */
  read: () => Promise<ChatRatingRecord>;
  /**
   * Record a run's rating unless it has one: the first rating stands. A write that fails rejects and records nothing.
   *
   * @returns The record after, whose entry for the run is the rating that stands.
   */
  rate: (run: RatedRun, value: RunRatingValue, at: number) => Promise<ChatRatingRecord>;
  /** Mark a run's rating delivered. A run with no rating, or one already marked, is left as it is. */
  markDelivered: (run: RatedRun) => Promise<ChatRatingRecord>;
  /**
   * Remove every rating of a permanently deleted chat; a chat with none is left as it is. It takes the chat's id as its
   * record names it, so a chat stored under an id no host accepts still loses its ratings with it.
   */
  forgetChat: (chatId: ChatName) => Promise<ChatRatingRecord>;
}>;

/**
 * Each rating the record holds that is not yet delivered, oldest first. The record keys a rating by its chat id as
 * text; a chat id that does not parse as one is no chat a host can report, so its ratings stay in the record undelivered,
 * and only they.
 *
 * @param record - The record.
 * @returns The runs and their entries.
 */
export const undeliveredRatings = (
  record: ChatRatingRecord,
): ReadonlyArray<Readonly<{ run: RatedRun; entry: RunRatingEntry }>> =>
  Object.entries(record.chats)
    .flatMap(([stored, runs]) => {
      const chat = chatIdSchema.safeParse(stored);
      return chat.success
        ? Object.entries(runs).map(([runId, entry]) => ({
            run: { chatId: chat.data, runId: storedRunIdSchema.parse(runId) },
            entry,
          }))
        : [];
    })
    .filter(({ entry }) => entry.delivered !== true)
    .toSorted((left, right) => left.entry.at - right.entry.at);

/**
 * Open one project's rating record.
 *
 * @param client - The worker filesystem client that reaches the Home workspace.
 * @param path - The record's path, from {@link chatRatingPath}.
 * @param lock - The transaction lock; the browser's by default.
 * @returns The store.
 */
export const createChatRatingStore = (
  client: Pick<ComposerRecordClient, 'readFile' | 'writeFile'>,
  path: string,
  lock: ChatRatingLock = withChatRatingLock,
): ChatRatingStore => {
  /* The bytes on disk, `undefined` when there are none; a failed read rejects, and is retried by the next call. */
  const readBytesAt = async (
    at: string,
  ): Promise<Awaited<ReturnType<ComposerRecordClient['readFile']>> | undefined> => {
    try {
      return await client.readFile(at);
    } catch (error) {
      if (isNotFound(error)) {
        return undefined;
      }
      throw error;
    }
  };
  const readBytes = async (): ReturnType<typeof readBytesAt> => readBytesAt(path);
  const parse = (bytes: NonNullable<Awaited<ReturnType<typeof readBytes>>>): ParsedRecord => {
    const raw: unknown = JSON.parse(new TextDecoder().decode(bytes));
    const newer = newerRecordSchema.safeParse(raw);
    return newer.success
      ? { record: { version: 1, chats: understoodChats(newer.data.chats) }, newer: true }
      : { record: recordSchema.parse(raw), newer: false };
  };
  const read = async (): Promise<ChatRatingRecord> => {
    const bytes = await readBytes();
    return bytes === undefined ? emptyRecord : parse(bytes).record;
  };
  /*
   * Under the lock: an unreadable record is kept aside in the first free of three backups and replaced. Three bound
   * the disk; the oldest are kept, since the first holds every rating from before the record was first lost. A record
   * lost once three are kept, or whose backup cannot be placed because no free slot reads as free, is dropped with a
   * logged reason rather than blocking the rating.
   */
  const keepAside = async (bytes: NonNullable<Awaited<ReturnType<typeof readBytes>>>): Promise<void> => {
    for (const backup of [`${path}.unreadable`, `${path}.unreadable.2`, `${path}.unreadable.3`]) {
      let free: boolean;
      try {
        // oxlint-disable-next-line eslint/no-await-in-loop -- the first free slot, in order.
        free = (await readBytesAt(backup)) === undefined;
      } catch {
        /* Unknown is not free: a backup that cannot be read is never written over. */
        free = false;
      }
      if (free) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- at most one write, then done.
        await client.writeFile(backup, bytes);
        return;
      }
    }
    console.warn(`Dropping an unreadable rating record at ${path}: three are already kept, or none could be read.`);
  };
  const readForWrite = async (): Promise<ParsedRecord> => {
    const bytes = await readBytes();
    if (bytes === undefined) {
      return { record: emptyRecord, newer: false };
    }
    try {
      return parse(bytes);
    } catch {
      await keepAside(bytes);
      return { record: emptyRecord, newer: false };
    }
  };
  const update = async (change: (record: ChatRatingRecord) => ChatRatingRecord): Promise<ChatRatingRecord> =>
    lock(path, async () => {
      const { record: current, newer } = await readForWrite();
      const next = change(current);
      if (next === current) {
        return current;
      }
      /* Writing would drop what this version does not understand of a newer version's record. */
      if (newer) {
        throw new Error(`The rating record at ${path} was written by a newer version of Tau; it is left as it is.`);
      }
      await client.writeFile(path, new TextEncoder().encode(`${JSON.stringify(recordSchema.parse(next))}\n`));
      return next;
    });
  const withEntry = (
    record: ChatRatingRecord,
    { chatId, runId }: RatedRun,
    entry: RunRatingEntry,
  ): ChatRatingRecord => ({
    ...record,
    chats: { ...record.chats, [chatId]: { ...record.chats[chatId], [runId]: entry } },
  });
  return {
    path,
    read,
    rate: async (run, value, at) =>
      update((record) =>
        record.chats[run.chatId]?.[run.runId] === undefined ? withEntry(record, run, { value, at }) : record,
      ),
    forgetChat: async (chatId) =>
      update((record) => {
        if (record.chats[chatId] === undefined) {
          return record;
        }
        const { [chatId]: _forgotten, ...chats } = record.chats;
        return { ...record, chats };
      }),
    markDelivered: async (run) =>
      update((record) => {
        const entry = record.chats[run.chatId]?.[run.runId];
        return entry === undefined || entry.delivered === true
          ? record
          : withEntry(record, run, { ...entry, delivered: true });
      }),
  };
};
