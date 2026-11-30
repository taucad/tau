/**
 * The canary, the unmarked lock and the reset (STO-25 E1a sub-lane 3; Tau Brain
 * `research/filesystem-speed-unified-design.md`, End state A: "Where it lives", "A writer that cannot use the table",
 * "Raising the epoch" and the trust rule's rule 2).
 *
 * - The canary: an empty file `canary-<epoch>-<nonce>` in `<OPFS root>/.tau-staging` and in `<OPFS root>/.tau/staging`,
 *   its nonce committed with its epoch by the reset that planted it. Every build without the protocol sweeps one of the
 *   two when it starts, so both present means none has started since the epoch began.
 * - The unmarked lock, Web Lock `tau-fs-unmarked`: held shared by a realm writing without a mark, from before its
 *   first such write until its next successful table transaction; held exclusive, never queued for, by a reset.
 * - The reset raises the epoch: plant the next canary in both directories, check every held owner lock belongs to a
 *   registered realm at the table's protocol, commit the epoch and the canary's nonce, then remove the older canaries.
 *
 * Nothing is trusted yet: E1b reads rule 2 ({@link noUnmarkedWriter}) before each answer, and that read starts the
 * reset when the canary is gone and no unmarked writer is left.
 *
 * @module
 */
import { randomUuid } from '@taucad/utils/id';
import type { FileSystemProvider } from '#types.js';
import { isNotFoundError, WorkspaceMutationError } from '#workspace-errors.js';
import { liveRealmOwners } from '#backend/uncommitted-changesets.js';
import { withinTrustDeadline } from '#backend/trust-table.js';
import type { TrustTable } from '#backend/trust-table.js';

/** The two staging directories a canary is planted in: releases up to `ui@0.15.0` sweep the first, later the second. @internal */
export const canaryDirectories = ['.tau-staging', '.tau/staging'] as const;

/** The origin-wide Web Lock an unmarked writer holds shared and a reset exclusive. @internal */
export const unmarkedLockName = 'tau-fs-unmarked';

/** A canary's name before its epoch. @internal */
export const canaryPrefix = 'canary-';

/** What canaries are planted, read and removed through: a provider whose paths start at the OPFS root. @internal */
export type CanaryStore = Pick<FileSystemProvider, 'readdir' | 'unlink' | 'rmdir' | 'writeFile' | 'mkdir' | 'exists'>;

type Reset = Readonly<{ table: TrustTable; store: CanaryStore }>;

const webLocks = (): LockManager | undefined =>
  (globalThis as { navigator?: { locks?: LockManager } }).navigator?.locks;

const canaryNames = async (store: CanaryStore, directory: string): Promise<string[]> => {
  try {
    const names = await store.readdir(directory);
    return names.filter((name) => name.startsWith(canaryPrefix));
  } catch (error) {
    if (isNotFoundError(error)) {
      return [];
    }
    throw error;
  }
};

/**
 * The epoch a new table starts at: one above every canary in either staging directory, so none matches it. A name
 * reads as `canary-<epoch>-<nonce>`, or an older probe's `canary-<epoch>`.
 *
 * @internal
 * @param store - The OPFS root.
 * @returns The floor.
 */
export const canaryEpochFloor = async (store: CanaryStore): Promise<number> => {
  const epochs = await Promise.all(canaryDirectories.map(async (directory) => canaryNames(store, directory)));
  return Math.max(-1, ...epochs.flat().map((name) => Number.parseInt(name.slice(canaryPrefix.length), 10) || 0)) + 1;
};

/**
 * A reset's canary: its epoch and its own nonce, so a plant another reset abandoned at its deadline never matches.
 *
 * @internal
 * @param epoch - The epoch.
 * @param nonce - The reset's nonce, committed with the epoch.
 * @returns The canary's name.
 */
export const canaryName = (epoch: number, nonce: string): string => `${canaryPrefix}${epoch}-${nonce}`;

/**
 * Plant the canary `name` in each staging directory, checking `signal` before each step.
 *
 * @internal
 * @param store - The OPFS root.
 * @param name - The canary.
 * @param options - Where (both staging directories by default), and the reset's deadline.
 */
export const plantCanary = async (
  store: CanaryStore,
  name: string,
  { directories = canaryDirectories, signal }: Readonly<{ directories?: readonly string[]; signal?: AbortSignal }> = {},
): Promise<void> => {
  for (const directory of directories) {
    signal?.throwIfAborted();
    // oxlint-disable-next-line no-await-in-loop -- one directory, then the other.
    await store.mkdir(directory, { recursive: true });
    signal?.throwIfAborted();
    // oxlint-disable-next-line no-await-in-loop -- one directory, then the other.
    await store.writeFile(`${directory}/${name}`, '');
  }
};

/**
 * Whether the canary `name` is in both staging directories.
 *
 * @internal
 * @param store - The OPFS root.
 * @param name - The canary, or `undefined` for none.
 * @returns Whether both are present.
 */
export const canaryPresent = async (store: CanaryStore, name: string | undefined): Promise<boolean> => {
  if (name === undefined) {
    return false;
  }
  const present = await Promise.all(canaryDirectories.map(async (directory) => store.exists(`${directory}/${name}`)));
  return present.every(Boolean);
};

/**
 * The canary the table committed: its epoch with the nonce of the reset that raised it.
 *
 * @internal
 * @param table - The table.
 * @returns Its name, or `undefined` before the first reset or with no `origin` record.
 */
export const committedCanary = async (table: TrustTable): Promise<string | undefined> => {
  const origin = await table.origin();
  return origin?.nonce === undefined ? undefined : canaryName(origin.epoch, origin.nonce);
};

/**
 * Remove one entry and all it holds; one already gone is no failure.
 *
 * @param store - The OPFS root.
 * @param path - The entry.
 */
const removeEntry = async (store: CanaryStore, path: string): Promise<void> => {
  try {
    await store.unlink(path);
    return;
  } catch (error) {
    if ((error as { code?: string }).code !== 'EISDIR') {
      if (!isNotFoundError(error)) {
        throw error;
      }
      return;
    }
  }
  /* A canary an older probe left as a directory goes with what it holds. */
  let names: string[] = [];
  try {
    names = await store.readdir(path);
  } catch (error) {
    if (!isNotFoundError(error)) {
      throw error;
    }
    return;
  }
  for (const name of names) {
    // oxlint-disable-next-line no-await-in-loop -- each entry in turn.
    await removeEntry(store, `${path}/${name}`);
  }
  try {
    await store.rmdir(path);
  } catch (error) {
    if (!isNotFoundError(error)) {
      throw error;
    }
  }
};

/**
 * Remove every canary from both staging directories but `keep`, and, given `through`, only those of that epoch or an
 * older one: a reset removes nothing a newer reset committed.
 *
 * @param store - The OPFS root.
 * @param keep - The canary that stays, if any.
 * @param through - The newest epoch whose canaries go; every epoch when absent.
 */
const removeCanaries = async (store: CanaryStore, keep?: string, through = Infinity): Promise<void> => {
  for (const directory of canaryDirectories) {
    // oxlint-disable-next-line no-await-in-loop -- one directory, then the other.
    for (const name of await canaryNames(store, directory)) {
      if (name !== keep && (Number.parseInt(name.slice(canaryPrefix.length), 10) || 0) <= through) {
        // oxlint-disable-next-line no-await-in-loop -- each entry in turn.
        await removeEntry(store, `${directory}/${name}`);
      }
    }
  }
};

/** One realm's shared hold of the unmarked lock. */
type Hold = {
  /** Settles once the lock is granted; rejects when the request is refused. */
  held: Promise<unknown>;
  release?: () => void;
  /** Settles once the lock is let go (`unknown`: older DOM libraries type the request's result differently). */
  released: Promise<unknown>;
  writing: number;
  cleared: boolean;
};

const holds = new Map<string, Hold>();

/**
 * Request the unmarked lock shared, held until the hold's `release` is called.
 *
 * @param locks - The Web Locks.
 * @returns The hold, with no write counted yet.
 */
const requestHold = (locks: LockManager): Hold => {
  let granted: () => void = () => undefined;
  const grant = new Promise<void>((resolve) => {
    granted = resolve;
  });
  const hold: Hold = { held: grant, released: grant, writing: 0, cleared: false };
  hold.released = locks.request(unmarkedLockName, { mode: 'shared' }, async () => {
    granted();
    await new Promise<void>((resolve) => {
      hold.release = resolve;
    });
  });
  /* A refused request settles `released` before any grant: the hold is dead and its writes are refused. */
  hold.held = Promise.race([grant, hold.released]);
  return hold;
};

/**
 * Before a write the table did not mark: hold the unmarked lock shared for `realm` (waiting only for a reset in
 * progress, which the table's deadline bounds), and remove every canary once under that hold. No reset can plant one
 * while it is held, so the next write of the realm removes none. Without Web Locks the canaries are removed each time.
 *
 * @internal
 * @param realm - The writer's owner id.
 * @param store - The OPFS root.
 * @param path - The write's first versioned path, named by the refusal.
 * @throws WorkspaceMutationError (`OPERATION_FAILED`) when the lock is refused or a canary cannot be removed: the
 *   write must not run. A refused lock's hold is dropped, so the next write asks for the lock again.
 */
export const enterUnmarked = async (realm: string, store: CanaryStore, path: string): Promise<void> => {
  const locks = webLocks();
  let hold = holds.get(realm);
  if (hold === undefined) {
    hold =
      locks === undefined
        ? { held: Promise.resolve(), released: Promise.resolve(), writing: 0, cleared: false }
        : requestHold(locks);
    holds.set(realm, hold);
  }
  hold.writing += 1;
  try {
    await hold.held;
    if (!hold.cleared) {
      await removeCanaries(store);
      hold.cleared = locks !== undefined;
    }
  } catch (error) {
    hold.writing -= 1;
    if (locks !== undefined && hold.release === undefined && holds.get(realm) === hold) {
      holds.delete(realm);
    }
    throw new WorkspaceMutationError('OPERATION_FAILED', path, { cause: error });
  }
};

/**
 * After an unmarked write settled.
 *
 * @internal
 * @param realm - The writer's owner id.
 */
export const leaveUnmarked = (realm: string): void => {
  const hold = holds.get(realm);
  if (hold !== undefined) {
    hold.writing -= 1;
  }
};

/**
 * Whether this realm has a reset started by {@link resetLater} still running: at most one at a time, so reads of rule
 * 2 do not start a reset each.
 */
let resetting = false;

/**
 * Try a reset once `after` settles, with no one waiting on it, unless this realm already has one running; a failure
 * is only reported, and the next read of rule 2 tries again.
 *
 * @param input - The table and the OPFS root.
 * @param after - What to wait for first: a hold's release, which settles a tick after it is let go.
 */
const resetLater = async (input: Reset, after?: Promise<unknown>): Promise<void> => {
  if (resetting) {
    return;
  }
  resetting = true;
  try {
    await after;
    await resetEpoch(input);
  } catch (error) {
    console.warn('[filesystem] A reset could not start; the next read of rule 2 tries again.', error);
  } finally {
    resetting = false;
  }
};

/**
 * After a table transaction of `realm` committed: release its hold of the unmarked lock once none of its unmarked
 * writes is still running, then try a reset, since this realm may have been the last unmarked writer.
 *
 * @internal
 * @param realm - The writer's owner id.
 * @param store - The OPFS root.
 * @param table - The realm's table.
 */
export const tableAnswered = (realm: string, store: CanaryStore, table: TrustTable): void => {
  const hold = holds.get(realm);
  if (hold?.release === undefined || hold.writing > 0) {
    return;
  }
  holds.delete(realm);
  hold.release();
  void resetLater({ table, store }, hold.released);
};

/**
 * Release every hold (a test's teardown, or a tab that closes).
 *
 * @internal
 */
export const releaseUnmarkedHolds = (): void => {
  for (const hold of holds.values()) {
    hold.release?.();
  }
  holds.clear();
};

/**
 * Whether every held owner lock belongs to a registered realm at the table's protocol.
 *
 * @param table - The table.
 * @param signal - The reset's deadline.
 * @returns False too without Web Locks.
 */
const ownersRegistered = async (table: TrustTable, signal?: AbortSignal): Promise<boolean> => {
  const live = await liveRealmOwners();
  return live !== undefined && table.registered([...live], signal);
};

/**
 * Rule 2 of the trust rule: no writer without a mark can have written. The committed canary (the table's epoch with
 * its reset's nonce) is in both staging directories, every held owner lock belongs to a registered realm at the
 * table's protocol, and the unmarked lock is not held. False without Web Locks or an `origin` record.
 *
 * The read also drives the reset: finding the committed canary missing while the unmarked lock is free, it starts one
 * without waiting for it and answers false; a later read sees the new canary. A reset that fails or loses the lock is
 * tried again by the next such read.
 *
 * @internal
 * @param input - The table and the OPFS root.
 * @returns Whether rule 2 holds now.
 */
export const noUnmarkedWriter = async (input: Reset): Promise<boolean> => {
  const locks = webLocks();
  if (locks === undefined) {
    return false;
  }
  try {
    const origin = await input.table.origin();
    if (origin === undefined) {
      return false;
    }
    const { held = [] } = await locks.query();
    const unmarked = held.some(({ name }) => name === unmarkedLockName);
    const committed = origin.nonce === undefined ? undefined : canaryName(origin.epoch, origin.nonce);
    if (!(await canaryPresent(input.store, committed))) {
      if (!unmarked) {
        void resetLater(input);
      }
      return false;
    }
    return !unmarked && (await ownersRegistered(input.table));
  } catch (error) {
    console.warn('[filesystem] Rule 2 could not be read; nothing is trusted.', error);
    return false;
  }
};

/**
 * Raise the epoch. Asks for the unmarked lock exclusive and never queues: held, the reset does not run. Under it, and
 * under the table's deadline: plant the next epoch's canary, named with this reset's own nonce, in both directories;
 * stop if an owner lock is not a registered realm's at the table's protocol; commit the epoch and the nonce together;
 * remove the older canaries. On expiry the lock is released with nothing committed, and a plant still running then
 * never matches, since no other reset commits its nonce.
 *
 * The owner check also runs before the plant, so a reset an unregistered owner lock would stop plants nothing; one
 * that stops after its plant removes it, best effort (its nonce is never committed). A commit that lands after the
 * deadline removes no older canary, and no reset ever removes one of a newer epoch than its own. Never rejects.
 *
 * @internal
 * @param input - The table and the OPFS root.
 * @returns Whether the epoch was raised.
 */
export const resetEpoch = async ({ table, store }: Reset): Promise<boolean> => {
  const locks = webLocks();
  if (locks === undefined) {
    return false;
  }
  let planted: Readonly<{ name: string; nonce: string }> | undefined;
  const progress: { committed: boolean } = { committed: false };
  try {
    return await locks.request(unmarkedLockName, { mode: 'exclusive', ifAvailable: true }, async (lock) => {
      if (lock === null) {
        return false;
      }
      return withinTrustDeadline(async (signal) => {
        if (!(await ownersRegistered(table, signal))) {
          return false;
        }
        const epoch = await table.epoch();
        const nonce = randomUuid();
        const name = canaryName(epoch + 1, nonce);
        planted = { name, nonce };
        await plantCanary(store, name, { signal });
        signal.throwIfAborted();
        if (!(await ownersRegistered(table, signal)) || !(await table.raiseEpoch(epoch, nonce, signal))) {
          await removeOwnPlant(store, name);
          return false;
        }
        progress.committed = true;
        if (!signal.aborted) {
          await removeCanaries(store, name, epoch + 1);
        }
        return true;
      });
    });
  } catch (error) {
    console.warn('[filesystem] The epoch was not raised: nothing is trusted until a reset completes.', error);
    /* Not awaited: a removal that never settles must not hold the caller, nor `resetLater`'s one-at-a-time flag. */
    if (planted !== undefined && !progress.committed) {
      void removeUncommittedPlant(table, store, planted);
    }
    return false;
  }
};

/**
 * Remove a reset's plant unless the table committed its nonce after all (a commit that raced the deadline).
 *
 * @param table - The table.
 * @param store - The OPFS root.
 * @param planted - The plant's name and nonce.
 */
const removeUncommittedPlant = async (
  table: TrustTable,
  store: CanaryStore,
  planted: Readonly<{ name: string; nonce: string }>,
): Promise<void> => {
  try {
    const origin = await table.origin();
    if (origin?.nonce !== planted.nonce) {
      await removeOwnPlant(store, planted.name);
    }
  } catch (error) {
    console.warn('[filesystem] A reset could not remove its own uncommitted canary.', error);
  }
};

/**
 * Remove a reset's own canary, which it never committed; a failure leaves it, and it never matches.
 *
 * @param store - The OPFS root.
 * @param name - The canary.
 */
const removeOwnPlant = async (store: CanaryStore, name: string): Promise<void> => {
  for (const directory of canaryDirectories) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- one directory, then the other.
      await removeEntry(store, `${directory}/${name}`);
    } catch (error) {
      console.warn('[filesystem] A reset could not remove its own uncommitted canary.', error);
    }
  }
};

/**
 * Raise the epoch when its committed canary is missing from either staging directory (a realm's check at
 * registration).
 *
 * @internal
 * @param input - The table and the OPFS root.
 * @returns Whether a reset raised it.
 */
export const resetUnlessCanary = async (input: Reset): Promise<boolean> => {
  try {
    if (await canaryPresent(input.store, await committedCanary(input.table))) {
      return false;
    }
  } catch (error) {
    console.warn('[filesystem] The canary could not be read.', error);
    return false;
  }
  return resetEpoch(input);
};
