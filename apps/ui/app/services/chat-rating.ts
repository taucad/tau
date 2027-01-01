import { readStored } from '@taucad/ids';
import { storedRunIdSchema } from '@taucad/agent-host/wire';
import type { StoredRunId } from '@taucad/agent-host/wire';
import type { ChatId } from '@taucad/project-core/chat-id';
import { Topic } from '@taucad/events';
import { chatRatingPath, createChatRatingStore, undeliveredRatings } from '@taucad/chat-ui/db/chat-rating-store';
import type {
  ChatRatingLock,
  ChatRatingRecord,
  RatedRun,
  RunRatingEntry,
  RunRatingValue,
} from '@taucad/chat-ui/db/chat-rating-store';
import { composerRecordPaths } from '@taucad/chat-ui/db/composer-record-store';
import type { ComposerRecordClient } from '@taucad/chat-ui/db/composer-record-store';
import type { BrowserRunRating } from '#services/agent-host-client.js';
import { selectCaughtUp } from '#machines/chat-projection.logic.js';
import type { ChatProjection } from '#machines/chat-projection.logic.js';
import type { TurnId } from '@taucad/project-core/chat-history-id';
import type { WorkingCopyId } from '@taucad/project-core/project-id';

/**
 * The ended run that answered a turn, which the account may rate (T12): the turn's last run that ended and whose
 * current attempt appended its end, in a log read to its end. A live, unread or legacy run that names no turn is not
 * ratable. Read it inside the chat selector, so the rating control is woken by the projection and appears as soon as
 * the log, read to its end, says the turn's run ended (D10, I11).
 *
 * @param projection - The chat's projection, if this page read any of its log.
 * @param turnId - The turn's user-message id.
 * @returns The run id, or `undefined`.
 * @public
 */
export const selectRatableRun = (projection: ChatProjection | undefined, turnId: TurnId): StoredRunId | undefined => {
  if (projection === undefined || !selectCaughtUp(projection)) {
    return undefined;
  }
  /* The turn's newest run, as a regenerated turn's earlier run stays in the ledger; an open one is not yet rated. */
  const [runId, run] = Object.entries(projection.ledger.runs).findLast(([, entry]) => entry.turnId === turnId) ?? [
    undefined,
    undefined,
  ];
  /* A native pause also ends its attempt, but the run resumes: only an ended lifecycle closes the reply. */
  const ended = run?.lifecycle === 'completed' || run?.lifecycle === 'failed' || run?.lifecycle === 'cancelled';
  return ended && (run.appendState === 'terminal' || run.appendState === 'settled')
    ? readStored(storedRunIdSchema, runId)
    : undefined;
};

/** The account's rating of one ended run, on this device's clock, as it is delivered to a project's hosts (T12). */
export type RunRating = RatedRun & Readonly<{ value: RunRatingValue; at: number }>;

/** The project a rating's record and delivery belong to: the project route's id, as a project host is named. */
type RatedProject = BrowserRunRating['projectId'];

/** One host's answer to a delivered rating (D11): `held` once it settled it, `pending` until it can. */
export type RatingAnswer = 'held' | 'pending';

/** Deliver a rating to each of a project's hosts; answers one answer per host it was delivered to. */
export type RatingDelivery = (rating: RunRating) => Promise<readonly RatingAnswer[]>;

/**
 * The rating this device gave a run, read from the device's rating record (D10, D11). Read it from a snapshot of
 * {@link ChatRatings}, so the control is woken when the record is written.
 *
 * @param ratings - The project's rating record as last read, if it was read.
 * @param chatId - The chat.
 * @param runId - The run, from {@link selectRatableRun}.
 * @returns The rating that stands, or `undefined`.
 * @public
 */
export const selectRunRating = (
  ratings: ChatRatingRecord | undefined,
  chatId: ChatId,
  runId: StoredRunId,
): RunRatingValue | undefined => ratings?.chats[chatId]?.[runId]?.value;

/** What the ratings read and write through. */
export type ChatRatingsDeps = Readonly<{
  /** The worker filesystem client that reaches the Home workspace's records. */
  client: () => Pick<ComposerRecordClient, 'readFile' | 'writeFile'>;
  lock?: ChatRatingLock;
  now?: () => number;
}>;

/**
 * This device's ratings (chat reconnect charter D11): each project's rating record, delivered to its hosts until each
 * answers `held`.
 *
 * - A rating is written to the record before anything else; a write that fails rejects and leaves the run unrated. The
 *   first rating of a run stands.
 * - What the page shows is the record as last read or written: nothing about a rating is kept in the page's memory
 *   alone, so a reload shows what was shown before it.
 * - Once written, a rating is delivered to the project's hosts through the delivery its host connector published, and
 *   marked delivered once every host it was delivered to answered `held`. Every entry still unmarked is delivered
 *   again when the project's connector is next published or its host next opens; there is no timer. The hosts count a
 *   repeated delivery once.
 */
export class ChatRatings {
  readonly #deps: ChatRatingsDeps;
  /* Each project's record as last read from or written to the device: a view of the file, never a source of its own. */
  readonly #records = new Map<string, ChatRatingRecord>();
  readonly #reading = new Set<string>();
  /* How many writes this page published per project: a read that left before one is older than what is shown. */
  readonly #writes = new Map<string, number>();
  /* Per project: how many reads this page started, and the latest of them to show: an earlier read never shows after. */
  readonly #readsStarted = new Map<string, number>();
  readonly #readShown = new Map<string, number>();
  readonly #changes = new Map<string, Topic<void>>();
  readonly #deliveries = new Map<string, RatingDelivery>();
  /* One delivery pass at a time per project, so an entry is not delivered twice at once by this page. */
  readonly #passes = new Map<string, Promise<void>>();

  public constructor(deps: ChatRatingsDeps) {
    this.#deps = deps;
  }

  /**
   * Hear each change of a project's record as this page reads or writes it; the first listener reads it.
   *
   * @param projectId - The project.
   * @param listener - Called after each change.
   * @returns The unsubscribe.
   */
  public subscribe(projectId: RatedProject, listener: () => void): () => void {
    let changes = this.#changes.get(projectId);
    if (changes === undefined) {
      changes = new Topic<void>({ name: 'chat-ratings' });
      this.#changes.set(projectId, changes);
    }
    const unsubscribe = changes.subscribe(listener);
    if (!this.#records.has(projectId)) {
      void this.#read(projectId);
    }
    return unsubscribe;
  }

  /**
   * A project's record as last read or written, for {@link selectRunRating}.
   *
   * @param projectId - The project.
   * @returns The record, or `undefined` before it was read.
   */
  public snapshot(projectId: RatedProject): ChatRatingRecord | undefined {
    return this.#records.get(projectId);
  }

  /**
   * Rate an ended run once (T12): write the rating to the device's record, then deliver it to the project's hosts.
   *
   * @param projectId - The project.
   * @param run - The chat and the run, from {@link selectRatableRun}.
   * @param value - The rating.
   * @returns The rating that stands, once it is on the device.
   * @throws When the record could not be written; nothing is then recorded or delivered.
   */
  public async rateRun(projectId: RatedProject, run: RatedRun, value: RunRatingValue): Promise<RunRatingValue> {
    const at = (this.#deps.now ?? Date.now)();
    const record = await this.#store(projectId).rate(run, value, at);
    this.#publishWritten(projectId, record);
    const entry = record.chats[run.chatId]?.[run.runId];
    if (entry === undefined) {
      throw new Error('The rating was not recorded.');
    }
    if (entry.delivered !== true) {
      void this.#pass(projectId, async (deliver) => this.#deliver(projectId, deliver, { run, entry }));
    }
    return entry.value;
  }

  /**
   * Publish how a project's ratings reach its hosts, while its host connector is published, and deliver each rating
   * not yet delivered.
   *
   * @param projectId - The project.
   * @param deliver - Delivers one rating to each of the project's hosts.
   * @returns `redeliver`, for when the project's host next opens, and `withdraw`.
   */
  public publishDelivery(
    projectId: RatedProject,
    deliver: RatingDelivery,
  ): Readonly<{ redeliver: () => Promise<void>; withdraw: () => void }> {
    this.#deliveries.set(projectId, deliver);
    const redeliver = async (): Promise<void> => {
      if (this.#deliveries.get(projectId) !== deliver) {
        return;
      }
      await this.#pass(projectId, async (current) => {
        const publishRead = this.#readPublisher(projectId);
        let record: ChatRatingRecord;
        try {
          record = await this.#store(projectId).read();
        } catch {
          return;
        }
        publishRead(record);
        for (const { run, entry } of undeliveredRatings(record)) {
          // oxlint-disable-next-line no-await-in-loop -- one rating at a time, oldest first.
          await this.#deliver(projectId, current, { run, entry });
        }
      });
    };
    void redeliver();
    return {
      redeliver,
      withdraw: () => {
        if (this.#deliveries.get(projectId) === deliver) {
          this.#deliveries.delete(projectId);
        }
      },
    };
  }

  #store(projectId: WorkingCopyId) {
    return createChatRatingStore(
      this.#deps.client(),
      chatRatingPath(composerRecordPaths.project(projectId)),
      this.#deps.lock,
    );
  }

  async #read(projectId: WorkingCopyId): Promise<void> {
    if (this.#reading.has(projectId)) {
      return;
    }
    this.#reading.add(projectId);
    const publishRead = this.#readPublisher(projectId);
    try {
      publishRead(await this.#store(projectId).read());
    } catch {
      /* Unreadable: no rating is shown, and the next rating's write reports it. */
    } finally {
      this.#reading.delete(projectId);
    }
  }

  #show(projectId: WorkingCopyId, record: ChatRatingRecord): void {
    this.#records.set(projectId, record);
    this.#changes.get(projectId)?.emit(undefined);
  }

  /** Show what a write left on disk: newer than any read still in flight. */
  #publishWritten(projectId: WorkingCopyId, record: ChatRatingRecord): void {
    this.#writes.set(projectId, (this.#writes.get(projectId) ?? 0) + 1);
    this.#show(projectId, record);
  }

  /**
   * Called as a read leaves: shows its record only if no write was published meanwhile, and no read that left after it
   * was shown already.
   */
  #readPublisher(projectId: WorkingCopyId): (record: ChatRatingRecord) => void {
    const writes = this.#writes.get(projectId) ?? 0;
    const read = (this.#readsStarted.get(projectId) ?? 0) + 1;
    this.#readsStarted.set(projectId, read);
    return (record) => {
      if ((this.#writes.get(projectId) ?? 0) === writes && read > (this.#readShown.get(projectId) ?? 0)) {
        this.#readShown.set(projectId, read);
        this.#show(projectId, record);
      }
    };
  }

  /** Run `step` with the project's published delivery after the pass before it; nothing when none is published. */
  async #pass(projectId: WorkingCopyId, step: (deliver: RatingDelivery) => Promise<void>): Promise<void> {
    const previous = this.#passes.get(projectId) ?? Promise.resolve();
    const next = (async () => {
      await previous;
      const deliver = this.#deliveries.get(projectId);
      if (deliver !== undefined) {
        await step(deliver);
      }
    })();
    const settled = (async () => {
      try {
        await next;
      } catch {
        /* Each pass reports its own failure; the next runs all the same. */
      }
    })();
    this.#passes.set(projectId, settled);
    await settled;
    if (this.#passes.get(projectId) === settled) {
      this.#passes.delete(projectId);
    }
  }

  async #deliver(
    projectId: WorkingCopyId,
    deliver: RatingDelivery,
    { run, entry }: Readonly<{ run: RatedRun; entry: RunRatingEntry }>,
  ): Promise<void> {
    let answers: readonly RatingAnswer[];
    try {
      answers = await deliver({ ...run, value: entry.value, at: entry.at });
    } catch {
      return;
    }
    if (answers.length === 0 || answers.some((answer) => answer !== 'held')) {
      return;
    }
    try {
      this.#publishWritten(projectId, await this.#store(projectId).markDelivered(run));
    } catch {
      /* Left unmarked: it is delivered again, and the hosts count it once. */
    }
  }
}
