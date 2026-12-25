/**
 * The fill's wants (offline PWA blueprint KA5a, Packs, step 4): pack files a page loaded that the HTTP cache did not
 * keep. The worker's first use records a want (`kernel-pack-route.ts`); the catalogue's fill (`createFill` in
 * `service-worker-store.ts`) takes one once {@link wantMinimumAge} old at the head of a batch, fitted to the headroom
 * apart from the catalogue's entries, fetches it as a hashed catalogue file and stores it through the first-use write.
 *
 * **A want always ends.** Stored, it is deleted. Not named by this worker's pack list (a want another build wrote), it is
 * deleted before the batch, with no fetch. Failing its check, or classed `refused`, `blocked` or `slow` by its own
 * tracker (the fill's failure classes, the strike rule included), it is rewritten as dropped, which keeps a new want for
 * that URL away for a day. Aborted at the bound twice it is `slow` too: a want is never fetched alone. Each end is
 * reported. Wants never count toward whole or settled: their tracker is not the catalogue's.
 *
 * Imports nothing of the store, so the store takes it without a cycle; the fill passes its tracker and outcome type in.
 */
import type { OfflineReportEvent, OfflineReportProps } from '#offline/offline-report.js';

/** How old a want must be before the fill takes it: the page's own request may still be in flight. Milliseconds. */
export const wantMinimumAge = 2 * 60 * 1000;

/** Why a want ended without its file: its bytes failed the listed digest, or the fill's failure classes. */
export type WantDropReason = 'mismatch' | 'refused' | 'blocked' | 'slow';

/** A pending want: a listed pack file a page loaded that the HTTP cache did not keep, and when it was first missed. */
export type FillWant = Readonly<{ url: string; at: number }>;

/**
 * The pack store's wants as the fill reads and ends them. The fill fetches a wanted file as it fetches a hashed
 * catalogue file and stores it through the first-use write.
 */
export type FillWants = Readonly<{
  /** The pending wants (dropped ones left out). */
  read: () => Promise<readonly FillWant[]>;
  /** The size this worker's pack list gives a URL, or `undefined` when its list does not name it. */
  listedBytes: (url: string) => number | undefined;
  /** Delete a want: its file is stored, or this worker's list does not name it. */
  remove: (url: string) => Promise<void>;
  /** Rewrite a want as dropped, with its reason and the time. */
  drop: (url: string, reason: WantDropReason) => Promise<void>;
  /** The first-use write: the length and digest check, then the blob and the first-use entry. Never rejects. */
  store: (url: string, bytes: ArrayBuffer) => Promise<'stored' | 'mismatch' | 'refused'>;
}>;

/** A pending want this worker's list names, with its listed size. */
export type ListedWant = Readonly<{ url: string; at: number; bytes: number }>;

/** How one want of a batch ended, as the fill's batch reports it: its kind and its URL. */
type WantOutcome = Readonly<{ kind: string; entry: Readonly<{ url: string }> }>;

/** The wants' own tracker: the fill's failure classes, kept apart from the catalogue's. */
type WantTracker<Outcome extends WantOutcome> = Readonly<{
  record: (outcomes: readonly Outcome[]) => void;
  skipReason: (url: string) => WantDropReason | undefined;
}>;

/** A URL's path, for a report: Tau's own asset paths only. */
const assetPath = (url: string): string => {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
};

/**
 * The room a batch's catalogue entries that fit the headroom leave: wants are fitted in it, apart from them.
 *
 * @param estimate - `navigator.storage.estimate()`'s answer.
 * @param fitting - The catalogue entries that fit.
 * @param floorOf - The headroom kept free under a quota.
 * @returns The bytes left, or `undefined` without a quota (no cut).
 */
export const roomBeside = (
  estimate: Readonly<{ usage?: number; quota?: number }> | undefined,
  fitting: ReadonlyArray<Readonly<{ bytes: number }>>,
  floorOf: (quota: number) => number,
): number | undefined =>
  estimate?.quota === undefined
    ? undefined
    : estimate.quota -
      (estimate.usage ?? 0) -
      floorOf(estimate.quota) -
      fitting.reduce((sum, entry) => sum + entry.bytes, 0);

/**
 * The wants that fit in the room the batch's catalogue entries leave: each in turn, so a want that does not fit is left
 * out and never cuts the batch, and a want never takes the catalogue's room.
 *
 * @param wanted - The batch's wants, in order.
 * @param room - The bytes left beside the catalogue entries that fit, or `undefined` without a quota (every want fits).
 * @returns The wants that fit.
 */
export const fitWantsBeside = <Entry extends Readonly<{ bytes: number }>>(
  wanted: readonly Entry[],
  room: number | undefined,
): Entry[] => {
  if (room === undefined) {
    return [...wanted];
  }
  let left = room;
  const fitting: Entry[] = [];
  for (const entry of wanted) {
    if (entry.bytes <= left) {
      left -= entry.bytes;
      fitting.push(entry);
    }
  }
  return fitting;
};

/**
 * The wants of age as the fill's entries (keyed by URL, sized by this worker's pack list, in the `S4` group), and when
 * each younger one comes of age.
 *
 * @param wants - The pending wants this worker's list names, with their listed sizes.
 * @param now - The time, in epoch milliseconds.
 * @returns The wants at least {@link wantMinimumAge} old, as entries, and the times the others come of age.
 */
export const wantsOfAge = (
  wants: readonly ListedWant[],
  now: number,
): Readonly<{
  ofAge: Array<Readonly<{ url: string; cacheKey: string; group: 'S4'; bytes: number }>>;
  comesOfAge: number[];
}> => ({
  ofAge: wants
    .filter((want) => now - want.at >= wantMinimumAge)
    .map(
      (want): Readonly<{ url: string; cacheKey: string; group: 'S4'; bytes: number }> => ({
        url: want.url,
        cacheKey: want.url,
        group: 'S4',
        bytes: want.bytes,
      }),
    ),
  comesOfAge: wants.filter((want) => now - want.at < wantMinimumAge).map((want) => want.at + wantMinimumAge),
});

/**
 * A batch's write with its wants written through the first-use write (KA5a); every other entry goes to `write`. A
 * refused first-use write throws, so the batch counts it as a failed body, a network error as for any entry.
 *
 * @param write - The batch's gated write.
 * @param wantKeys - The cache keys of the batch's wants.
 * @param store - The first-use write, or `undefined` when the fill has no wants.
 * @returns The batch's write.
 */
export const writeThroughWants = <Written extends string>(
  write: (cacheKey: string, response: Response) => Promise<Written>,
  wantKeys: ReadonlySet<string>,
  store: FillWants['store'] | undefined,
): ((cacheKey: string, response: Response) => Promise<Written | 'stored' | 'mismatch'>) => {
  return async (cacheKey, response) => {
    if (!wantKeys.has(cacheKey) || store === undefined) {
      return write(cacheKey, response);
    }
    const written = await store(cacheKey, await response.arrayBuffer());
    if (written === 'refused') {
      throw new Error('The pack store refused the write');
    }
    return written;
  };
};

/**
 * The pending wants this worker's list names, with their listed sizes, read without ending any: the version-state
 * answer judges the fill's next batch with them (KA5a, review D1), and only the fill deletes a want its list lacks.
 *
 * @param wants - The pack store's wants.
 * @returns The listed pending wants, or none when they cannot be read.
 */
export const readListedWants = async (wants: FillWants): Promise<ListedWant[]> => {
  let pending: readonly FillWant[];
  try {
    pending = await wants.read();
  } catch {
    return [];
  }
  return pending.flatMap((want) => {
    const bytes = wants.listedBytes(want.url);
    return bytes === undefined ? [] : [{ url: want.url, at: want.at, bytes }];
  });
};

/**
 * One worker start's reading and ending of the wants.
 *
 * @param input - The pack store's wants, the wants' own tracker and the report write.
 * @returns `read`: the pending wants the list names (deleting those it does not); `end`: the ends of a batch's wants,
 *   answering how many it stored.
 */
export const createWantRun = <Outcome extends WantOutcome>(
  input: Readonly<{
    wants: FillWants;
    tracker: WantTracker<Outcome>;
    report?: (event: OfflineReportEvent, props: OfflineReportProps) => Promise<void>;
  }>,
): Readonly<{
  read: () => Promise<ListedWant[]>;
  end: (outcomes: readonly Outcome[]) => Promise<number>;
}> => {
  const { wants, tracker } = input;
  /** Each want's aborts at the bound this worker start: the second drops it as `slow`. */
  const aborts = new Map<string, number>();
  const dropReason = (outcome: Outcome): WantDropReason | undefined => {
    const { url } = outcome.entry;
    if (outcome.kind === 'mismatch') {
      return 'mismatch';
    }
    if (outcome.kind === 'aborted') {
      const count = (aborts.get(url) ?? 0) + 1;
      aborts.set(url, count);
      return count >= 2 ? 'slow' : undefined;
    }
    return tracker.skipReason(url);
  };
  return {
    read: async () => {
      let pending: readonly FillWant[];
      try {
        pending = await wants.read();
      } catch {
        return [];
      }
      const listed: ListedWant[] = [];
      for (const want of pending) {
        const bytes = wants.listedBytes(want.url);
        if (bytes === undefined) {
          // oxlint-disable-next-line no-await-in-loop -- rarely more than one want another build wrote.
          await wants.remove(want.url);
        } else {
          listed.push({ url: want.url, at: want.at, bytes });
        }
      }
      return listed;
    },
    end: async (outcomes) => {
      // Aborts are counted here: the tracker would make an entry aborted twice its solo candidate.
      tracker.record(outcomes.filter(({ kind }) => kind !== 'aborted'));
      let stored = 0;
      for (const outcome of outcomes) {
        const path = assetPath(outcome.entry.url);
        if (outcome.kind === 'stored') {
          stored += 1;
          // oxlint-disable-next-line no-await-in-loop -- a handful of wants, each ended in turn.
          await wants.remove(outcome.entry.url);
          // oxlint-disable-next-line no-await-in-loop -- as above.
          await input.report?.('first-use', { outcome: 'stored', path });
          continue;
        }
        const reason = dropReason(outcome);
        if (reason !== undefined) {
          // oxlint-disable-next-line no-await-in-loop -- as above.
          await wants.drop(outcome.entry.url, reason);
          // oxlint-disable-next-line no-await-in-loop -- as above.
          await input.report?.('first-use', { outcome: 'dropped', path, reason });
        }
      }
      return stored;
    },
  };
};
