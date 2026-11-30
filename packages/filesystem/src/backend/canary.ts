/**
 * The canary, the unmarked lock and the reset (STO-25 E1a sub-lane 3; Tau Brain
 * `research/filesystem-speed-unified-design.md`, End state A: "Where it lives", "A writer that cannot use the table",
 * "Raising the epoch" and the trust rule's rule 2).
 *
 * - The canary: an empty file `canary-<epoch>` in `<OPFS root>/.tau-staging` and in `<OPFS root>/.tau/staging`. Every
 *   build without the protocol sweeps one of the two when it starts, so both present means none has started since the
 *   epoch began.
 * - The unmarked lock, Web Lock `tau-fs-unmarked`: held shared by a realm writing without a mark, from before its
 *   first such write until its next successful table transaction; held exclusive, never queued for, by a reset.
 * - The reset raises the epoch: plant the next canary in both directories, check every held owner lock belongs to a
 *   registered realm at the table's protocol, commit the epoch, then remove the older canaries.
 *
 * Nothing is trusted yet: E1b reads rule 2 ({@link noUnmarkedWriter}) before each answer.
 *
 * @module
 */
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
 * The epoch a new table starts at: one above every canary in either staging directory, so none matches it.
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
 * Plant `canary-<epoch>` in each staging directory.
 *
 * @internal
 * @param store - The OPFS root.
 * @param epoch - The epoch.
 * @param directories - Where; both staging directories by default.
 */
export const plantCanary = async (
  store: CanaryStore,
  epoch: number,
  directories: readonly string[] = canaryDirectories,
): Promise<void> => {
  for (const directory of directories) {
    // oxlint-disable-next-line no-await-in-loop -- one directory, then the other.
    await store.mkdir(directory, { recursive: true });
    // oxlint-disable-next-line no-await-in-loop -- one directory, then the other.
    await store.writeFile(`${directory}/${canaryPrefix}${epoch}`, '');
  }
};

/**
 * Whether the epoch's canary is in both staging directories.
 *
 * @internal
 * @param store - The OPFS root.
 * @param epoch - The epoch.
 * @returns Whether both are present.
 */
export const canaryPresent = async (store: CanaryStore, epoch: number): Promise<boolean> => {
  const present = await Promise.all(
    canaryDirectories.map(async (directory) => store.exists(`${directory}/${canaryPrefix}${epoch}`)),
  );
  return present.every(Boolean);
};

/**
 * Remove one canary; one already gone is no failure, and one an older probe left as an empty directory goes as one.
 *
 * @param store - The OPFS root.
 * @param path - The canary.
 */
const removeCanary = async (store: CanaryStore, path: string): Promise<void> => {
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
  try {
    await store.rmdir(path);
  } catch (error) {
    if (!isNotFoundError(error)) {
      throw error;
    }
  }
};

/**
 * Remove every canary from both staging directories but `keep`.
 *
 * @param store - The OPFS root.
 * @param keep - The epoch whose canary stays, if any.
 */
const removeCanaries = async (store: CanaryStore, keep?: number): Promise<void> => {
  for (const directory of canaryDirectories) {
    // oxlint-disable-next-line no-await-in-loop -- one directory, then the other.
    for (const name of await canaryNames(store, directory)) {
      if (name !== `${canaryPrefix}${keep}`) {
        // oxlint-disable-next-line no-await-in-loop -- each entry in turn.
        await removeCanary(store, `${directory}/${name}`);
      }
    }
  }
};

/** One realm's shared hold of the unmarked lock. */
type Hold = {
  held: Promise<void>;
  release?: () => void;
  /** Settles once the lock is let go (`unknown`: older DOM libraries type the request's result differently). */
  released: Promise<unknown>;
  writing: number;
  cleared: boolean;
};

const holds = new Map<string, Hold>();

/**
 * Before a write the table did not mark: hold the unmarked lock shared for `realm` (waiting only for a reset in
 * progress, which the table's deadline bounds), and remove every canary once under that hold. No reset can plant one
 * while it is held, so the next write of the realm removes none. Without Web Locks the canaries are removed each time.
 *
 * @internal
 * @param realm - The writer's owner id.
 * @param store - The OPFS root.
 * @param path - The write's first versioned path, named by the refusal.
 * @throws WorkspaceMutationError (`OPERATION_FAILED`) when a canary cannot be removed: the write must not run.
 */
export const enterUnmarked = async (realm: string, store: CanaryStore, path: string): Promise<void> => {
  const locks = webLocks();
  let hold = holds.get(realm);
  if (hold === undefined) {
    const created: Hold = { held: Promise.resolve(), released: Promise.resolve(), writing: 0, cleared: false };
    if (locks !== undefined) {
      created.held = new Promise((resolve) => {
        created.released = locks.request(unmarkedLockName, { mode: 'shared' }, async () => {
          resolve();
          await new Promise<void>((resolve) => {
            created.release = resolve;
          });
        });
      });
    }
    hold = created;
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
  void resetOnceReleased(hold, { table, store });
};

/**
 * Once the lock is let go (a release settles a tick later), try a reset: never queued, so it waits on no writer.
 *
 * @param hold - The hold just released.
 * @param input - The table and the OPFS root.
 */
const resetOnceReleased = async (hold: Hold, input: Reset): Promise<void> => {
  await hold.released;
  await resetEpoch(input);
};

/**
 * Release every hold (a test's teardown).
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
 * Rule 2 of the trust rule: no writer without a mark can have written. The epoch's canary is in both staging
 * directories, every held owner lock belongs to a registered realm at the table's protocol, and the unmarked lock is
 * not held. False without Web Locks.
 *
 * @internal
 * @param input - The table and the OPFS root.
 * @returns Whether rule 2 holds now.
 */
export const noUnmarkedWriter = async ({ table, store }: Reset): Promise<boolean> => {
  const locks = webLocks();
  if (locks === undefined || !(await canaryPresent(store, await table.epoch()))) {
    return false;
  }
  const { held = [] } = await locks.query();
  return !held.some(({ name }) => name === unmarkedLockName) && ownersRegistered(table);
};

/**
 * Raise the epoch. Asks for the unmarked lock exclusive and never queues: held, the reset does not run. Under it, and
 * under the table's deadline: plant the next canary in both directories, stop if an owner lock is not a registered
 * realm's at the table's protocol, commit the epoch, remove the older canaries. On expiry the lock is released with
 * nothing committed.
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
  return locks.request(unmarkedLockName, { mode: 'exclusive', ifAvailable: true }, async (lock) => {
    if (lock === null) {
      return false;
    }
    try {
      return await withinTrustDeadline(async (signal) => {
        const epoch = await table.epoch();
        signal.throwIfAborted();
        await plantCanary(store, epoch + 1);
        signal.throwIfAborted();
        if (!(await ownersRegistered(table, signal)) || !(await table.raiseEpoch(epoch, signal))) {
          return false;
        }
        await removeCanaries(store, epoch + 1);
        return true;
      });
    } catch (error) {
      console.warn('[filesystem] The epoch was not raised: nothing is trusted until a reset completes.', error);
      return false;
    }
  });
};

/**
 * Raise the epoch when its canary is missing from either staging directory (a realm's check at registration).
 *
 * @internal
 * @param input - The table and the OPFS root.
 * @returns Whether a reset raised it.
 */
export const resetUnlessCanary = async (input: Reset): Promise<boolean> => {
  try {
    if (await canaryPresent(input.store, await input.table.epoch())) {
      return false;
    }
  } catch (error) {
    console.warn('[filesystem] The canary could not be read.', error);
    return false;
  }
  return resetEpoch(input);
};
