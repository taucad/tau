/**
 * Origin Private File System (OPFS) filesystem provider.
 *
 * OPFS exposes the same directory-handle API as File System Access, so this
 * provider only supplies initialization, identity, and initialization guards.
 */

import type { ExternalChangeFact, PathPolicy, ProviderCapabilities } from '#types.js';
import { FileSystemAccessProvider } from '#backend/fs-access-provider.js';
import { RootedFileSystemError } from '#workspace-errors.js';
import { holdRealmOwner, liveRealmOwners, realmOwnerId } from '#backend/uncommitted-changesets.js';
import type { UncommittedChangesetStore, UncommittedRecord } from '#backend/uncommitted-changesets.js';
import { randomUuid } from '@taucad/utils/id';
import { importStagingPrefix } from '#importer/staging.js';
import { exactPathKey, openTrustTable, registerRealm } from '#backend/trust-table.js';
import type { KeyChoice, PathKey, TrustTable } from '#backend/trust-table.js';
import {
  bindTrust,
  intendedNote,
  intendedReplace,
  noteWrite,
  openWriteScopes,
  recoverOwner,
  scopeCovers,
} from '#write-seam.js';
import { sha256Bytes } from '@taucad/utils/hash';
import { canaryEpochFloor, canaryPrefix, resetUnlessCanary } from '#backend/canary.js';
import { workerTimings } from '#worker-timings.js';

/**
 * Subset of `FileSystemSyncAccessHandle` this provider uses. Declared locally
 * because the type ships in TypeScript's `webworker` lib, not `dom`.
 */
type SyncAccessHandle = {
  getSize(): number;
  write(data: Uint8Array<ArrayBuffer>, options?: { at?: number }): number;
  truncate(size: number): void;
  flush(): void;
  close(): void;
};

type SyncAccessCapableFileHandle = FileSystemFileHandle & {
  createSyncAccessHandle?: () => Promise<SyncAccessHandle>;
};

/**
 * `FileSystemHandle.move()` as OPFS ships it. Declared locally because the DOM
 * lib does not type it yet, and absent in engines that never shipped it.
 */
type MovableFileHandle = FileSystemFileHandle & {
  move?: (destination: FileSystemDirectoryHandle, name: string) => Promise<void>;
};

type OPFSCapabilities = Omit<ProviderCapabilities, 'durability'> & {
  durability: NonNullable<ProviderCapabilities['durability']>;
};

const hasDomName = (error: unknown, name: string): boolean =>
  typeof error === 'object' && error !== null && 'name' in error && error.name === name;

/** A sync write that made no or impossible progress: how Firefox reports a full disk, without an exception. */
class ShortWriteError extends Error {}

/**
 * Whether a staged write failed for want of space: `QuotaExceededError`, or a write that came up short (E0 item 7).
 *
 * @param error - What the staged write threw.
 * @returns Whether to treat it as a full disk.
 */
const isNoSpace = (error: unknown): boolean =>
  hasDomName(error, 'QuotaExceededError') || error instanceof ShortWriteError;

/**
 * Read what a move's target holds, by size and time, as a row records a file.
 *
 * @param destination - The target's directory and name.
 * @returns `size:mtime`, `absent` or `directory`; `undefined` when it could not be read, which never matches.
 */
const targetState = async (
  destination: Readonly<{ directory: FileSystemDirectoryHandle; name: string }>,
): Promise<string | undefined> => {
  try {
    const handle = await destination.directory.getFileHandle(destination.name);
    const file = await handle.getFile();
    return `${file.size}:${file.lastModified}`;
  } catch (error) {
    return hasDomName(error, 'NotFoundError')
      ? 'absent'
      : hasDomName(error, 'TypeMismatchError')
        ? 'directory'
        : undefined;
  }
};

const writeAll = (handle: SyncAccessHandle, bytes: Uint8Array<ArrayBuffer>, offset: number): void => {
  let written = 0;
  while (written < bytes.byteLength) {
    const remaining = bytes.byteLength - written;
    const count = handle.write(bytes.subarray(written), { at: offset + written });
    if (!Number.isSafeInteger(count) || count <= 0 || count > remaining) {
      throw new ShortWriteError(`OPFS sync write made invalid progress after ${written} of ${bytes.byteLength} bytes.`);
    }
    written += count;
  }
};

/**
 * A refusal to complete a replace from a staged sibling that no open mark names as the replace's intended content, or
 * whose path a later write recorded. Nothing is moved.
 *
 * @internal
 */
export class SiblingRefusedError extends Error {
  public readonly code: string;

  public constructor(path: string) {
    super(`EREPLACE: no open mark names this staged sibling as the content of '${path}'; nothing was moved.`);
    this.name = 'SiblingRefusedError';
    this.code = 'EREPLACE';
  }
}

/** The root directory large writes stage in: the storage root's own `.tau/`, so never a project directory. */
export const opfsStagingDirectory = '.tau/staging';

/**
 * The staging directory's handle, one segment at a time: OPFS names a single
 * entry per call.
 *
 * @param root - The storage root's handle.
 * @param create - Whether to create the missing segments.
 * @returns The staging directory's handle; rejects when absent and `create` is false.
 */
const stagingHandle = async (root: FileSystemDirectoryHandle, create: boolean): Promise<FileSystemDirectoryHandle> => {
  let handle = root;
  for (const name of opfsStagingDirectory.split('/')) {
    // oxlint-disable-next-line no-await-in-loop -- each segment opens inside the last.
    handle = await handle.getDirectoryHandle(name, { create });
  }
  return handle;
};

/**
 * Open an owner's staged file.
 *
 * @param root - The OPFS root.
 * @param staged - The owner realm and the staged file's name.
 * @returns Its handle; rejects `NotFoundError` when it or its directory is gone.
 */
const stagedFile = async (
  root: FileSystemDirectoryHandle,
  { owner, stagedName }: Readonly<{ owner: string; stagedName: string }>,
): Promise<MovableFileHandle> => {
  const staging = await stagingHandle(root, false);
  const directory = await staging.getDirectoryHandle(owner);
  return directory.getFileHandle(stagedName);
};

/** Batch writes at or above this size stage through a sync handle and move into place (I1). */
export const opfsLargeWriteBytes = 8 * 1024 * 1024;

const readChunkBytes = 4 * 1024 * 1024;

/** This realm's trust table, opened once; its `table` is `undefined` without IndexedDB. */
let trustTable: Readonly<{ table: TrustTable | undefined }> | undefined;
/** This realm's registration, run once by the first OPFS provider to initialise. */
let realmRegistration: Promise<KeyChoice | undefined> | undefined;

/**
 * Whether the directory the engine folds one spelling of a name onto another: `written` is made, then `other` looked
 * up.
 */
const foldsOnto = async (
  directory: FileSystemDirectoryHandle,
  written: string,
  other: string,
): Promise<'exact' | 'folded'> => {
  await directory.getFileHandle(written, { create: true });
  try {
    await directory.getFileHandle(other);
    return 'folded';
  } catch (error) {
    if (hasDomName(error, 'NotFoundError')) {
      return 'exact';
    }
    throw error;
  }
};

/** Filesystem provider backed by the origin-private filesystem. @public */
export class OPFSProvider extends FileSystemAccessProvider {
  /**
   * OPFS backend identifier.
   *
   * @returns The OPFS backend identifier.
   */
  public override get id(): string {
    return 'opfs';
  }

  public override readonly capabilities: OPFSCapabilities = {
    persistent: true,
    writable: true,
    quotaBased: true,
    durability: 'exclusive-append',
    trustworthyMtime: true,
    streamsWrites: true,
    movesInPlace: true,
  };

  private _initialized = false;
  /**
   * Whether this engine's files have both primitives of a replace: a sync handle and a native `move`. Their presence,
   * not one acquisition, decides: a staged replace whose handle will not open falls back for that write alone.
   */
  private _stagesReplace = false;
  private readonly _storageRoot: string;
  private readonly _trustPolicy: PathPolicy | undefined;
  /** Told of each replace recovery completes ({@link OPFSProvider.observeRecovery}). */
  private readonly _recoveryListeners = new Set<(facts: readonly ExternalChangeFact[]) => void>();

  /**
   * Create an uninitialized provider. Call {@link initialize} before use.
   *
   * @param options - Where unsettled create changesets are recorded (I1):
   *   IndexedDB by default, `false` to keep no record; the storage-root key
   *   they are recorded under; who is told the paths a recovery removed; and
   *   the path policy that says which writes the trust table marks (STO-25
   *   E1a), without which the provider is not bound to it.
   */
  public constructor(
    options?: Readonly<{
      uncommitted?: UncommittedChangesetStore | false;
      root?: string;
      onRecovered?: (paths: readonly string[]) => void;
      /** @internal */
      trustPolicy?: PathPolicy;
    }>,
  ) {
    // oxlint-disable-next-line typescript/no-unsafe-argument -- Placeholder handle is replaced in initialize().
    super(undefined as unknown as FileSystemDirectoryHandle, {
      uncommitted: { root: options?.root ?? 'opfs:origin', store: options?.uncommitted },
      onRecovered: options?.onRecovered,
    });
    this._storageRoot = options?.root ?? 'opfs:origin';
    this._trustPolicy = options?.trustPolicy;
  }

  /**
   * Obtain the OPFS root directory handle.
   *
   * `navigator.storage.getDirectory` is a function in every WebKit session and
   * only the call separates a persistent profile from an ephemeral
   * (private-browsing) one, where it rejects with a bare
   * `UnknownError: The operation failed for an unknown transient reason (e.g.
   * out of memory).` — a message that is neither true nor actionable. Callers
   * get the typed root failure the filesystem bridge already carries instead.
   */
  public async initialize(): Promise<void> {
    this._initialized = false;
    try {
      this._rootHandle = await navigator.storage.getDirectory();
    } catch (error) {
      throw Object.assign(new RootedFileSystemError('ROOT_UNAVAILABLE'), { cause: error });
    }
    const probed = await this._probeWritePrimitives();
    this.capabilities.durability = probed.sync ? 'exclusive-append' : 'stream-append';
    this._stagesReplace = probed.syncMethod && probed.move;
    if (!this._stagesReplace) {
      workerTimings.count('fs.replace.downgraded');
    }
    this._initialized = true;
    await super.refresh();
    await this._register();
    await this._recoverDeadOwners();
  }

  /** Revoke the acquired OPFS root until the next successful initialize. */
  public override dispose(): void {
    this._initialized = false;
    super.dispose();
  }

  /**
   * Complete a replace a dead realm left part way from its staged sibling (QE0
   * amendment (b)): the sibling is moved over the target only when it holds
   * exactly the bytes the replace was writing. A sibling that fails the check
   * is kept. The caller is recovery by owner lock: it holds the path's token
   * and has found `owner`'s lock free.
   *
   * Refused, typed, unless the trust table says this sibling is the intended
   * content: an open mark of `owner` notes this staged name, length and digest
   * for the path, and no row of the path is newer than that mark.
   *
   * @internal
   * @param replace - The owner realm and staged name, the target's path, and the new length and SHA-256 the replace's
   *   mark recorded.
   * @returns `completed` when the target now holds the new bytes; `absent` when no sibling is left; `mismatch` when
   *   the sibling is short or its digest differs, and is kept. `absent` says the replace is over only for a mark that
   *   records a staged write: an engine without both primitives, and a batch file under 8 MiB, write with no sibling,
   *   so recovery must not read `absent` as done for them. `target-written` when the target holds bytes or a
   *   directory, `parent-gone` when its directory is gone, and `unsupported` without `move`: each keeps the sibling.
   *   Rejects with {@link SiblingRefusedError} when no mark says the sibling is the intended content.
   */
  public async completeReplaceFromSibling(
    replace: Readonly<{ owner: string; stagedName: string; path: string; size: number; sha256: string }>,
  ): Promise<'completed' | 'absent' | 'mismatch' | 'target-written' | 'parent-gone' | 'unsupported'> {
    this._assertReady();
    let intended = false;
    try {
      intended = await intendedReplace(this, replace);
    } catch (error) {
      throw Object.assign(new SiblingRefusedError(replace.path), { cause: error });
    }
    if (!intended) {
      throw new SiblingRefusedError(replace.path);
    }
    const segments = this._splitPath(replace.path);
    const name = segments.pop();
    if (name === undefined) {
      throw this._eisdir(replace.path);
    }
    /* Never recreates a parent: a directory removed since the replace means the person removed the file too. */
    let directory: FileSystemDirectoryHandle;
    try {
      directory = await this._resolveDirectoryHandle(segments.join('/'));
    } catch (error) {
      const { code } = error as { code?: unknown };
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        return 'parent-gone';
      }
      throw error;
    }
    /* Only an empty or absent target is what a killed replace leaves; any bytes there were written since. */
    try {
      const target = await directory.getFileHandle(name);
      const current = await target.getFile();
      if (current.size > 0) {
        return 'target-written';
      }
    } catch (error) {
      if (hasDomName(error, 'TypeMismatchError')) {
        return 'target-written';
      }
      if (!hasDomName(error, 'NotFoundError')) {
        throw error;
      }
    }
    let staged: MovableFileHandle;
    try {
      staged = await stagedFile(this._rootHandle, replace);
    } catch (error) {
      if (hasDomName(error, 'NotFoundError')) {
        return 'absent';
      }
      throw error;
    }
    // ponytail: hashes the sibling in one buffer, as the replace held it in hand.
    const file = await staged.getFile();
    if (
      file.size !== replace.size ||
      (await sha256Bytes(new Uint8Array(await file.arrayBuffer()))) !== replace.sha256
    ) {
      return 'mismatch';
    }
    if (typeof staged.move !== 'function') {
      return 'unsupported';
    }
    try {
      await staged.move(directory, name);
    } catch (error) {
      if (!hasDomName(error, 'NotFoundError')) {
        throw this._moveError(error, replace.path, replace.path);
      }
      return this._whichEndWent(error, replace, segments.join('/'));
    }
    this._forgetFileHandlesUnder(replace.path, 'file');
    for (const listener of this._recoveryListeners) {
      /* The move has landed: a listener that throws neither undoes it nor keeps the fact from the others. */
      try {
        listener([{ kind: 'modified', path: replace.path, entry: 'file' }]);
      } catch (error) {
        console.warn('[filesystem] A recovery listener threw; the replace stands.', error);
      }
    }
    return 'completed';
  }

  /**
   * Report each replace this provider's recovery completes from a staged copy: a change no write call made.
   *
   * @param listener - Receives each completion as a `modified` fact.
   * @returns A disposer.
   */
  public observeRecovery(listener: (facts: readonly ExternalChangeFact[]) => void): () => void {
    this._recoveryListeners.add(listener);
    return () => {
      this._recoveryListeners.delete(listener);
    };
  }

  /**
   * Remove staged files of this realm that its recovery settled: copies a failed move kept, once their mark no longer
   * needs them. The caller is recovery of this realm's own debt, under the paths' tokens.
   *
   * @internal
   * @param names - The staged files' names.
   */
  public async removeOwnStaged(names: readonly string[]): Promise<void> {
    this._assertReady();
    let directory: FileSystemDirectoryHandle;
    try {
      const staging = await stagingHandle(this._rootHandle, false);
      directory = await staging.getDirectoryHandle(realmOwnerId);
    } catch {
      return;
    }
    await Promise.all(names.map(async (name) => directory.removeEntry(name).catch(() => undefined)));
  }

  /**
   * Cut an append a dead realm left part way back to the length the file held before it (P28). The caller is
   * recovery by owner lock: it holds the path's token and has found `owner`'s lock free. Only a file at least its prior
   * length and shorter than its noted length is cut; any other file, an absent one, or an engine without sync handles
   * is left as it is, and recovery, which measures it again, flags it.
   *
   * Refused, typed (`EREPLACE`), unless an open mark of `owner` notes this append's prior and full length for the path
   * and no row of the path is newer than that mark.
   *
   * @internal
   * @param append - The owner realm, the file's path, and the prior and full lengths its mark noted.
   */
  public async truncateUnfinishedAppend(
    append: Readonly<{ owner: string; path: string; prior: number; size: number }>,
  ): Promise<void> {
    this._assertReady();
    const refused = (cause?: unknown): Error =>
      Object.assign(
        new Error(`EREPLACE: no open mark notes an unfinished append to '${append.path}'; nothing was cut.`),
        {
          code: 'EREPLACE',
          ...(cause === undefined ? {} : { cause }),
        },
      );
    let intended: boolean;
    try {
      intended = await intendedNote(this, {
        owner: append.owner,
        path: append.path,
        matches: (note) => note.prior === append.prior && note.size === append.size,
      });
    } catch (error) {
      throw refused(error);
    }
    if (!intended) {
      throw refused();
    }
    let file: SyncAccessCapableFileHandle;
    try {
      file = await this._resolveFileHandle(append.path);
    } catch (error) {
      if ((error as { code?: unknown }).code === 'ENOENT') {
        return;
      }
      throw error;
    }
    if (typeof file.createSyncAccessHandle !== 'function') {
      return;
    }
    const handle = await file.createSyncAccessHandle();
    try {
      const length = handle.getSize();
      if (length >= append.prior && length < append.size) {
        handle.truncate(append.prior);
        handle.flush();
      }
    } finally {
      handle.close();
    }
  }

  /**
   * Stage a large batch write through a sync access handle and move it over the target natively, as an edit is
   * ({@link OPFSProvider._stageReplace}): the target holds its old bytes or its new ones, or on Firefox an empty or
   * absent target whose staged sibling holds the new bytes (I1); a full disk refuses it `ENOSPC`, untouched. A replace
   * of an existing file is noted on its mark, so recovery completes it from that sibling; a file this batch created is
   * not, and a move that fails removes its staged copy, so the entry is `failed` and nothing lands later. Smaller
   * writes take the writable stream's swap, as today.
   *
   * ponytail: staging every batch file, which would need no engine check, cost about twice the writable stream on
   * Chromium (a 16 KiB x 200 batch: 196-233 ms against 96-107 ms, medians, 2026-12-01). WebKit's batches, whose
   * writable stream tore under a kill, wait on the coordinator's ruling.
   *
   * @param fileHandle - Handle for the target, created empty if it was absent.
   * @param data - The bytes, in hand or staged.
   * @param destination - The target's directory and name, its path where the batch knows it, and whether this batch
   *   created it.
   */
  protected override async _writeBatchData(
    fileHandle: FileSystemFileHandle,
    data: Uint8Array<ArrayBuffer> | Blob,
    destination: Readonly<{ directory: FileSystemDirectoryHandle; name: string; path?: string; created?: boolean }>,
  ): Promise<void> {
    const size = data instanceof Blob ? data.size : data.byteLength;
    const { path, created } = destination;
    if (
      this._stagesReplace &&
      size >= opfsLargeWriteBytes &&
      (await this._stageAndMove(
        data,
        destination,
        path,
        /* A replace of an existing file is noted as an edit's is, so a move that fails part way is completed from its
         * kept copy rather than the emptied target recorded. A file this batch created has no old version to lose: it
         * is not noted, and a failed move removes its staged copy and leaves the entry failed. */
        path === undefined || created === true ? undefined : this._noteStaged(path, data),
      ))
    ) {
      return;
    }
    await super._writeBatchData(fileHandle, data, destination);
  }

  /**
   * Replace a file whole, on every engine, by staging its bytes in the realm's
   * staging directory through a sync handle, `flush()`, then `move(directory,
   * name)` over it (STO-25 E1a, the replace table): a kill leaves the old file,
   * the new one, or on Firefox an empty or absent target whose staged sibling
   * holds the new bytes ({@link OPFSProvider.completeReplaceFromSibling}).
   * `createWritable` is never used for it.
   *
   * When the staged write finds no space, an edit that does not grow the
   * file is written in place, as main writes it; anything else, a tree write
   * included, is refused `ENOSPC` naming its path, with the file untouched.
   * A new file is not a replace: it is left to the caller's in-place write.
   *
   * @param path - The file's path.
   * @param bytes - Its full new contents.
   * @returns Whether the file now holds the bytes; `false` for a new file, or without sync handles or `move`.
   */
  protected override async _stageReplace(path: string, bytes: Uint8Array<ArrayBuffer>): Promise<boolean> {
    if (!this._stagesReplace) {
      return false;
    }
    const segments = this._splitPath(path);
    const name = segments.pop();
    if (name === undefined) {
      throw this._eisdir(path);
    }
    /* A new file, or one under a missing parent, has nothing to replace: the caller writes it in place, as main
     * does, so a create costs no move (S3: renames on an empty target = 0). The probe makes nothing: a parent made
     * here and removed again would race a sibling create that already holds it. */
    let directory: FileSystemDirectoryHandle;
    let existing: FileSystemFileHandle;
    try {
      directory = await this._resolveDirectoryHandle(segments.join('/'));
      existing = await directory.getFileHandle(name);
    } catch (error) {
      if (hasDomName(error, 'TypeMismatchError')) {
        throw this._eisdir(path);
      }
      const { code } = error as { code?: unknown };
      if (hasDomName(error, 'NotFoundError') || code === 'ENOENT' || code === 'ENOTDIR') {
        return false;
      }
      throw error;
    }
    let staged: boolean;
    try {
      /* The mark names the sibling, its length and digest before the move, so a Firefox kill inside the move, which
       * can leave the sibling the only whole copy, is completed from it. A note the table refuses leaves the path
       * undecided for recovery, which then keeps the sibling. */
      staged = await this._stageAndMove(bytes, { directory, name }, path, this._noteStaged(path, bytes));
    } catch (error) {
      if (
        (error as { code?: unknown }).code !== 'ENOSPC' ||
        !this._isEdit([...segments, name].join('/')) ||
        bytes.byteLength > (await this._sizeOf(existing))
      ) {
        throw error;
      }
      /* An edit that does not grow the file is written in place at a full disk, as main writes every edit, under its
       * mark flagged in place, so a kill here is flagged rather than recorded torn (P30). A mark that cannot take the
       * flag refuses the write, untouched: a deadline only ever refuses, never lets a torn file be recorded whole. A
       * write no mark names (an unmarked realm, or an unbound provider) has nothing to flag and goes ahead in place,
       * unflagged: trust is already void for it, by the canary it removed or the table it has not. */
      try {
        await noteWrite(this, path, () => ({ size: bytes.byteLength, inPlace: true }));
      } catch (flagError) {
        console.warn(
          '[filesystem] A full-disk edit could not be flagged in place on its mark; it is refused.',
          flagError,
        );
        throw error;
      }
      await this._writeBytes(existing, bytes);
      return true;
    }
    return staged;
  }

  /**
   * Publish a create whose record could not be kept by staging its bytes and
   * moving them into place, so its path never holds an empty file (I1).
   *
   * @param data - The bytes.
   * @param destination - The target's directory and name.
   * @returns Whether the file now holds the bytes; `false` without sync handles or `move`.
   */
  protected override async _stageCreate(
    data: Uint8Array<ArrayBuffer> | Blob,
    destination: Readonly<{ directory: FileSystemDirectoryHandle; name: string }>,
  ): Promise<boolean> {
    if (this.capabilities.durability !== 'exclusive-append') {
      return false;
    }
    return this._stageAndMove(data, destination);
  }

  /**
   * Stage a streamed write through a sync access handle, one chunk at a time,
   * and move it into place (W6.3): a crash leaves only the staged file, which
   * the next {@link initialize} removes once its owner's lock is gone.
   *
   * @param source - The bytes, in order.
   * @param destination - The target's directory, name and path, and whether it did not exist before the write.
   * @returns Whether the bytes were moved into place; `false` without sync handles or `move`.
   */
  protected override async _stageStream(
    source: ReadableStream<Uint8Array<ArrayBuffer>>,
    destination: Readonly<{ directory: FileSystemDirectoryHandle; name: string; path: string; created: boolean }>,
  ): Promise<boolean> {
    if (this.capabilities.durability !== 'exclusive-append') {
      return false;
    }
    /* As a large batch write: a replace of an existing file is noted, so a move that fails part way is completed from
     * its kept copy; a new file has no old version, and a failed move removes its staged copy. */
    const { path, created } = destination;
    return this._stageAndMove(source, destination, path, created ? undefined : this._noteStaged(path));
  }

  /**
   * Write through a sync access handle — one acquisition instead of the
   * writable stream's three awaits plus its `.crswap` sibling file.
   *
   * A sync handle is exclusive: a concurrent holder makes acquisition throw
   * `NoModificationAllowedError`. One microtask retry covers the common
   * back-to-back-write case; anything still failing falls back to the
   * writable stream so no write that used to succeed starts failing.
   *
   * @param fileHandle - Handle for the already-created target file.
   * @param bytes - Full new contents.
   */
  protected override async _writeBytes(
    fileHandle: FileSystemFileHandle,
    bytes: Uint8Array<ArrayBuffer>,
  ): Promise<void> {
    const acquire = (fileHandle as SyncAccessCapableFileHandle).createSyncAccessHandle;
    if (typeof acquire !== 'function') {
      await super._writeBytes(fileHandle, bytes);
      return;
    }

    let handle: SyncAccessHandle | undefined;
    for (let attempt = 0; attempt < 2 && handle === undefined; attempt++) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- The retry only exists to await a second attempt.
        handle = await acquire.call(fileHandle);
      } catch {
        // oxlint-disable-next-line no-await-in-loop -- Yield once so a same-tick holder can close.
        await Promise.resolve();
      }
    }
    if (handle === undefined) {
      await super._writeBytes(fileHandle, bytes);
      return;
    }

    try {
      // Write before truncate: a crash in between leaves the new content plus a
      // stale tail rather than an empty file.
      writeAll(handle, bytes, 0);
      handle.truncate(bytes.byteLength);
      handle.flush();
    } finally {
      handle.close();
    }
  }

  /**
   * Append at the sync handle's current size and flush before releasing exclusivity. An append writes in place, so a
   * kill can leave a torn tail: under a mark it first notes the length the file holds and the length it will hold
   * (P28), so recovery cuts an unfinished append back ({@link OPFSProvider.truncateUnfinishedAppend}). A mark that
   * cannot take the note leaves the append to be written as a whole-file replace, which leaves no torn tail.
   */
  protected override async _appendBytes(
    path: string,
    fileHandle: FileSystemFileHandle,
    bytes: Uint8Array<ArrayBuffer>,
  ): Promise<void> {
    try {
      await noteWrite(this, path, async () => {
        const prior = await this._sizeOf(fileHandle);
        return { size: prior + bytes.byteLength, prior };
      });
    } catch (error) {
      console.warn('[filesystem] An append was not noted on its mark; it is written as a whole-file replace.', error);
      await this._appendFileByRewrite(path, bytes);
      return;
    }
    const acquire = (fileHandle as SyncAccessCapableFileHandle).createSyncAccessHandle;
    if (typeof acquire !== 'function') {
      await super._appendBytes(path, fileHandle, bytes);
      return;
    }

    let handle: SyncAccessHandle | undefined;
    for (let attempt = 0; attempt < 2 && handle === undefined; attempt++) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- The retry only exists to await a second attempt.
        handle = await acquire.call(fileHandle);
      } catch {
        // oxlint-disable-next-line no-await-in-loop -- Yield once so a same-tick holder can close.
        await Promise.resolve();
      }
    }
    if (handle === undefined) {
      await super._appendBytes(path, fileHandle, bytes);
      return;
    }

    try {
      const prior = handle.getSize();
      try {
        writeAll(handle, bytes, prior);
      } catch (error) {
        /* A failed append leaves the file as it was (the full-disk rule): its torn tail is cut back to the prior
         * length and flushed before the error goes on. If the cut fails too, the original error goes on all the same,
         * and the mark the note named stays open as debt for recovery to cut or flag. */
        try {
          handle.truncate(prior);
          handle.flush();
        } catch (cutError) {
          console.warn('[filesystem] A failed append could not be cut back; its mark stays open.', cutError);
        }
        throw error;
      }
      handle.flush();
    } finally {
      handle.close();
    }
  }

  /**
   * Move one file with the platform's native `move()`: one metadata operation
   * instead of reading the bytes, writing and flushing a copy, and unlinking
   * the source — and atomic, so an interrupted move never leaves both or
   * neither. {@link FileSystemAccessProvider.rename} refuses an existing
   * destination with `EEXIST` first, so the platform's own overwrite behaviour
   * is reached only by a writer outside this provider that creates the target
   * between that check and the move. An engine without `move()`, or one that
   * refuses it as unsupported, takes the inherited copy path. Other platform
   * refusals surface as the errno codes callers already branch on, with the
   * DOM exception as `cause`.
   *
   * @param from - Source file path.
   * @param to - Absent destination file path.
   */
  protected override async _moveFile(from: string, to: string): Promise<void> {
    const source = (await this._resolveFileHandle(from)) as MovableFileHandle;
    const { move } = source;
    if (typeof move !== 'function') {
      await super._moveFile(from, to);
      return;
    }
    const segments = this._splitPath(to);
    const name = segments.pop()!;
    const { directoryHandle, createdDirectories } = await this._openDirectoryForWrite(segments.join('/'));
    try {
      await move.call(source, directoryHandle, name);
    } catch (error) {
      await this._cleanupCreatedDirectories(createdDirectories);
      if (hasDomName(error, 'NotSupportedError')) {
        await super._moveFile(from, to);
        return;
      }
      throw this._moveError(error, from, to);
    }
  }

  protected override _assertReady(): void {
    if (!this._initialized) {
      throw new Error('OPFSProvider is not initialized. Call initialize() first.');
    }
  }

  /**
   * Give up staging for one write, counted, so the caller writes it the way this engine wrote before staging.
   *
   * @param reason - Why the write could not stage.
   * @param cause - What refused, if anything did.
   * @returns `false`, the staged path's answer for a write it did not make.
   */
  private _downgrade(reason: string, cause?: unknown): false {
    workerTimings.count('fs.replace.downgraded');
    const name = cause === undefined ? 'unsupported' : (cause as { name?: unknown }).name;
    workerTimings.count(
      name === 'unsupported' ||
        name === 'NoModificationAllowedError' ||
        name === 'InvalidStateError' ||
        name === 'TypeMismatchError' ||
        name === 'NotFoundError' ||
        name === 'SecurityError'
        ? `fs.replace.downgraded.${name}`
        : 'fs.replace.downgraded.other',
    );
    console.warn(`[filesystem] An OPFS replace did not stage: ${reason}.`, cause);
    return false;
  }

  /**
   * Whether a write to `path` is an edit: no scope open on this provider that names it says otherwise.
   *
   * @param path - The provider path, trimmed.
   * @returns Whether the write's origin is `edit`.
   */
  private _isEdit(path: string): boolean {
    return openWriteScopes(this).every(
      (scope) => !scopeCovers(scope, path) || scope.origin === undefined || scope.origin === 'edit',
    );
  }

  /**
   * The size a file holds now.
   *
   * @param handle - The file.
   * @returns Its length in bytes.
   */
  private async _sizeOf(handle: FileSystemFileHandle): Promise<number> {
    const file = await handle.getFile();
    return file.size;
  }

  /**
   * Count a dead owner's staging directory the sweep kept, and the bytes its files hold: a sibling kept for a flag, a
   * path recovery could not decide, a token held, or an owner the table does not know.
   *
   * @param staging - The staging directory.
   * @param owner - The kept owner's directory name.
   */
  private async _countKept(staging: FileSystemDirectoryHandle, owner: string): Promise<void> {
    workerTimings.count('fs.staging.kept');
    try {
      const directory = (await staging.getDirectoryHandle(owner)) as FileSystemDirectoryHandle & {
        entries(): AsyncIterable<[string, FileSystemFileHandle | FileSystemDirectoryHandle]>;
      };
      let bytes = 0;
      for await (const [, entry] of directory.entries()) {
        if (entry.kind === 'file') {
          // oxlint-disable-next-line no-await-in-loop -- a kept directory holds a few staged files.
          bytes += await this._sizeOf(entry);
        }
      }
      workerTimings.count('fs.staging.keptBytes', bytes);
    } catch {
      // Its bytes go uncounted; the directory is still counted.
    }
  }

  /**
   * Recover a dead owner's marks, then remove from its staging directory only the files recovery names (each a settled
   * mark's noted sibling that no flag keeps) and its empty directories. Anything else stays.
   *
   * @param staging - The staging directory.
   * @param owner - The dead owner's directory name.
   * @returns Whether the owner still has open marks, so its directory stays, even empty, for a later sweep to list.
   */
  private async _sweepOwner(staging: FileSystemDirectoryHandle, owner: string): Promise<boolean> {
    let directory: FileSystemDirectoryHandle & { entries(): AsyncIterable<[string, FileSystemHandle]> };
    const files = new Set<string>();
    const directories: string[] = [];
    try {
      directory = (await staging.getDirectoryHandle(owner)) as typeof directory;
      for await (const [name, entry] of directory.entries()) {
        if (entry.kind === 'file') {
          files.add(name);
        } else {
          directories.push(name);
        }
      }
    } catch {
      return false;
    }
    const { removable, open } = (await recoverOwner(this, owner, files)) ?? { removable: [], open: false };
    /* Not recursive: a directory left in an owner's staging is removed only when empty. */
    await Promise.all(
      [...removable, ...directories].map(async (name) => directory.removeEntry(name).catch(() => undefined)),
    );
    return open;
  }

  /**
   * Translate a native `move()` refusal into the errno vocabulary of `rename`.
   *
   * @param error - What `move()` rejected with.
   * @param from - Source file path.
   * @param to - Destination file path.
   * @returns The errno error carrying `error` as its cause, or `error` itself when it has no errno equivalent.
   */
  private _moveError(error: unknown, from: string, to: string): unknown {
    const mapped = hasDomName(error, 'NotFoundError')
      ? this._enoent(from)
      : hasDomName(error, 'InvalidModificationError') || hasDomName(error, 'TypeMismatchError')
        ? this._eexist(to)
        : hasDomName(error, 'NoModificationAllowedError')
          ? this._errno('EBUSY', 'resource busy or locked', from)
          : undefined;
    return mapped === undefined ? error : Object.assign(mapped, { cause: error });
  }

  /**
   * Take this realm's owner lock and, where the realm has a trust table and a path policy, register it there and bind
   * this provider to it, so the write seam marks and records its writes (STO-25 E1a). Registration writes the
   * realm's row before the owner lock and chooses the row key after it, by a probe in the realm's own staging
   * directory; it runs once per realm.
   */
  private async _register(): Promise<void> {
    trustTable ??= { table: openTrustTable() };
    const { table } = trustTable;
    if (this._trustPolicy === undefined) {
      await holdRealmOwner();
      return;
    }
    if (table !== undefined) {
      realmRegistration ??= registerRealm({
        table,
        realm: realmOwnerId,
        holdOwner: holdRealmOwner,
        probe: async () => this._probeKey(),
        epochFloor: async () => canaryEpochFloor(this),
      });
    }
    const choice = await realmRegistration;
    await holdRealmOwner();
    /* A realm with no table, or that could not register, or whose key is untrusted, is bound without the table for
     * its life: it marks and records nothing, and every write to a versioned path is counted unmarked. */
    const trusted = choice?.trusted === true;
    bindTrust(this, {
      ...(trusted ? { table } : {}),
      realm: realmOwnerId,
      key: choice?.key ?? exactPathKey,
      layout: 'project-directories',
      policy: this._trustPolicy,
      storageRootKey: this._storageRoot,
    });
    /* A realm on the protocol that finds no canary for the table's epoch raises it (End state A, the reset). */
    if (trusted) {
      await resetUnlessCanary({ table: table!, store: this });
    }
  }

  /**
   * Ask the engine how it spells names (registration's probe): `Part.step` then `part.step` decide case, the NFC then
   * the NFD spelling of `é` decide normalisation, each pair in a fresh directory under the realm's own staging
   * directory, removed after.
   *
   * @returns The key the engine keeps, or `undefined` when the probe could not run.
   */
  private async _probeKey(): Promise<PathKey | undefined> {
    const name = `key-probe-${randomUuid()}`;
    let owner: FileSystemDirectoryHandle | undefined;
    try {
      const staging = await stagingHandle(this._rootHandle, true);
      owner = await staging.getDirectoryHandle(realmOwnerId, { create: true });
      const probe = await owner.getDirectoryHandle(name, { create: true });
      return {
        case: await foldsOnto(probe, 'Part.step', 'part.step'),
        normalization: await foldsOnto(probe, 'é.step', 'é.step'),
      };
    } catch (error) {
      console.warn('[filesystem] The row-key probe could not run.', error);
      return undefined;
    } finally {
      await owner?.removeEntry(name, { recursive: true }).catch(() => undefined);
    }
  }

  /**
   * Recover what owner realms that are gone left behind: their empty staging
   * directories, and create changesets recorded but never settled, whose files
   * are checked for the crash shape (I1). An owner whose lock is still held is
   * writing, so its leftovers stay.
   *
   * A dead owner's open marks are recovered before its staging is removed
   * (STO-25 E1a, the staging sweep): on Firefox a kill inside `move()` can
   * leave the target empty and its staged sibling the only whole copy, which
   * recovery completes. Recovery takes each path's tokens only if free, so a
   * held token keeps the owner's staging for a later sweep and `initialize()`
   * never waits on one.
   *
   * A crashed create's empty file is undone first, under its tokens taken only
   * if free, and then the owner's marks are recovered (the writer table: the
   * provider's own recovery runs as a reader's), so the row recovery writes
   * for the path measures what the undo left. A dead owner with records and no
   * staging directory has its marks recovered all the same.
   */
  private async _recoverDeadOwners(): Promise<void> {
    let staging: FileSystemDirectoryHandle | undefined;
    try {
      staging = await stagingHandle(this._rootHandle, false);
    } catch {
      staging = undefined;
    }
    // List the owner directories and records before asking which locks are
    // held. An owner takes its lock before it creates its directory or records
    // a changeset, so everything listed here belonged to an owner that held its
    // lock by then; querying first would miss an owner that started between
    // the query and the listing and remove what it is writing.
    const owners: string[] = [];
    if (staging !== undefined) {
      for await (const name of (staging as FileSystemDirectoryHandle & { keys(): AsyncIterable<string> }).keys()) {
        owners.push(name);
      }
    }
    let records: UncommittedRecord[] = [];
    if (this._uncommitted !== undefined) {
      try {
        records = await this._uncommitted.store.list(this._uncommitted.root);
      } catch (error) {
        console.error(`[filesystem] The unsettled creates of ${this._uncommitted.root} could not be listed.`, error);
      }
    }
    const live = await liveRealmOwners();
    if (live === undefined) {
      return;
    }
    await this._verifyUncommitted(live, records);
    const unstaged = new Set(
      records.map(({ owner }) => owner).filter((owner) => owner !== realmOwnerId && !live.has(owner)),
    );
    for (const owner of owners) {
      unstaged.delete(owner);
    }
    for (const owner of unstaged) {
      // oxlint-disable-next-line no-await-in-loop -- one dead owner's marks at a time.
      await recoverOwner(this, owner, new Set());
    }
    await Promise.all(
      owners
        /* An import's staging is its journal, kept until its operation commits or is discarded (D12). A realm on the
         * protocol keeps the canary: only a writer the table cannot see removes it. */
        .filter(
          (owner) =>
            owner !== realmOwnerId &&
            !live.has(owner) &&
            !owner.startsWith(importStagingPrefix) &&
            !(this._trustPolicy !== undefined && owner.startsWith(canaryPrefix)),
        )
        /* Recover before remove: the owner's open marks first, so a sibling that holds the only whole copy completes its
         * replace. Then only the staged files a settled mark's note names go, and empty directories; never recursive,
         * so a directory that still holds any other file is kept, counted. */
        .map(async (owner) => {
          /* An owner with open marks keeps its directory, even empty: it is how a later sweep finds the owner again. */
          if (await this._sweepOwner(staging!, owner)) {
            await this._countKept(staging!, owner);
            return;
          }
          try {
            await staging?.removeEntry(owner);
          } catch (error) {
            if (hasDomName(error, 'InvalidModificationError')) {
              await this._countKept(staging!, owner);
            }
          }
        }),
    );
  }

  /**
   * Write bytes to a staged file through a sync access handle, then move it
   * over the destination natively.
   *
   * @param data - The bytes, in hand or staged.
   * @param destination - The target's directory and name, and whether the caller created it empty: a created target
   *   has no old version, so a failed move always removes the staged file.
   * @param path - The target's path, for an `ENOSPC` refusal; its name when unknown.
   * @param beforeMove - Told the staged file's name once it holds every byte, flushed, before it is moved.
   * @returns Whether the bytes were moved into place; `false` when the engine lacks `move` or sync handles. A move
   *   that throws after changing the target rejects `EIO` and keeps the staged file, which may be the only whole copy.
   */
  // oxlint-disable-next-line max-params -- the replace's note rides beside the staged write's own arguments.
  private async _stageAndMove(
    data: Uint8Array<ArrayBuffer> | Blob | ReadableStream<Uint8Array<ArrayBuffer>>,
    destination: Readonly<{ directory: FileSystemDirectoryHandle; name: string; created?: boolean }>,
    path = destination.name,
    beforeMove?: (stagedName: string) => Promise<void>,
  ): Promise<boolean> {
    try {
      return await this._stageAndMoveUnmapped(data, destination, path, beforeMove);
    } catch (error) {
      throw isNoSpace(error)
        ? /* Marked so a batch reports it `failed`: the staged file is gone and the target untouched. */
          Object.assign(this._errno('ENOSPC', 'no space left on device', path), { cause: error, refused: true })
        : error;
    }
  }

  // oxlint-disable-next-line max-params -- as `_stageAndMove`.
  private async _stageAndMoveUnmapped(
    data: Uint8Array<ArrayBuffer> | Blob | ReadableStream<Uint8Array<ArrayBuffer>>,
    destination: Readonly<{ directory: FileSystemDirectoryHandle; name: string; created?: boolean }>,
    path: string,
    beforeMove: ((stagedName: string) => Promise<void>) | undefined,
  ): Promise<boolean> {
    let size = data instanceof Blob ? data.size : data instanceof ReadableStream ? 0 : data.byteLength;
    const stagedName = randomUuid();
    let staging: FileSystemDirectoryHandle;
    let staged: SyncAccessCapableFileHandle & MovableFileHandle;
    try {
      const stagingRoot = await stagingHandle(this._rootHandle, true);
      staging = await stagingRoot.getDirectoryHandle(realmOwnerId, { create: true });
      staged = (await staging.getFileHandle(stagedName, { create: true })) as SyncAccessCapableFileHandle &
        MovableFileHandle;
    } catch (error) {
      if (isNoSpace(error)) {
        throw error;
      }
      return this._downgrade('its staging directory could not be opened', error);
    }
    if (typeof staged.move !== 'function' || typeof staged.createSyncAccessHandle !== 'function') {
      await staging.removeEntry(stagedName).catch(() => undefined);
      return this._downgrade('the engine has no sync handle or move');
    }
    let handle: SyncAccessHandle;
    try {
      handle = await staged.createSyncAccessHandle();
    } catch (error) {
      await staging.removeEntry(stagedName).catch(() => undefined);
      if (isNoSpace(error)) {
        throw error;
      }
      return this._downgrade('its staged file’s sync handle did not open', error);
    }
    let found: string | undefined;
    try {
      try {
        if (data instanceof ReadableStream) {
          const reader = data.getReader();
          try {
            // oxlint-disable-next-line no-await-in-loop -- one chunk in memory at a time.
            for (let read = await reader.read(); !read.done; read = await reader.read()) {
              writeAll(handle, read.value, size);
              size += read.value.byteLength;
            }
          } catch (error) {
            await reader.cancel(error).catch(() => undefined);
            throw error;
          }
        } else if (data instanceof Blob) {
          for (let offset = 0; offset < size; offset += readChunkBytes) {
            // oxlint-disable-next-line no-await-in-loop -- one bounded chunk in memory at a time.
            const chunk = new Uint8Array(await data.slice(offset, offset + readChunkBytes).arrayBuffer());
            writeAll(handle, chunk, offset);
          }
        } else {
          writeAll(handle, data, 0);
        }
        handle.flush();
        /* Firefox can write short at a full disk without an exception (E0 item 7). The staged file is new, so its
         * length is what the writes stored: no truncate, which would pad a short file out to the full length. */
        if (handle.getSize() !== size) {
          throw new ShortWriteError(`OPFS staged write holds ${handle.getSize()} of ${size} bytes.`);
        }
      } finally {
        handle.close();
      }
      /* Measured beside the note, so a move that throws can tell whether it left the target as it found it. */
      [, found] = await Promise.all([beforeMove?.(stagedName), targetState(destination)]);
    } catch (error) {
      await staging.removeEntry(stagedName).catch(() => undefined);
      throw error;
    }
    try {
      await staged.move(destination.directory, destination.name);
    } catch (error) {
      /* A move that throws may have emptied or removed the target first (Firefox, E0 item 1n): the staged file is then
       * the only whole copy, kept for recovery to complete the replace from, under its mark left open as debt. It goes
       * only when the target is provably as the move found it. */
      /* A target created for this write counts only while it was measured empty or absent: another writer may have
       * made it whole since the caller looked, and the move may have emptied that version. */
      if (
        (destination.created === true && (found === 'absent' || found?.startsWith('0:') === true)) ||
        (found !== undefined && found === (await targetState(destination)))
      ) {
        await staging.removeEntry(stagedName).catch(() => undefined);
        const mapped = this._moveError(error, path, path);
        /* A create whose move failed leaves nothing: an errno says so, whatever the engine threw (E1b). */
        throw destination.created === true && typeof (mapped as { code?: unknown }).code !== 'string'
          ? Object.assign(this._errno('EIO', 'move failed, nothing created', path), { cause: error })
          : mapped;
      }
      throw Object.assign(this._errno('EIO', 'move failed part way, staged copy kept', path), {
        cause: error,
        stagedKept: true,
      });
    }
    return true;
  }

  /**
   * What a staged replace notes on its mark before its move: the staged file's name, the new length and SHA-256, so
   * recovery completes the replace from it after a kill or a move that fails part way (QE0 amendment (b)). A note the
   * table refuses leaves the path undecided for recovery, which then keeps the staged file.
   *
   * @param path - The target's path.
   * @param data - The new contents; a stream's are read back from its staged file, only once a mark names the path.
   * @returns The `beforeMove` of {@link OPFSProvider._stageAndMove}.
   */
  private _noteStaged(path: string, data?: Uint8Array<ArrayBuffer> | Blob): (stagedName: string) => Promise<void> {
    return async (stagedName) => {
      try {
        await noteWrite(this, path, async () => {
          let bytes = data;
          if (bytes === undefined) {
            const copy = await stagedFile(this._rootHandle, { owner: realmOwnerId, stagedName });
            bytes = await copy.getFile();
          }
          return {
            size: bytes instanceof Blob ? bytes.size : bytes.byteLength,
            staged: stagedName,
            // ponytail: hashes a large file in one buffer, as completing from its copy does.
            sha256: await sha256Bytes(bytes instanceof Blob ? new Uint8Array(await bytes.arrayBuffer()) : bytes),
          };
        });
      } catch (error) {
        console.warn('[filesystem] A staged replace was not noted on its mark; recovery keeps its sibling.', error);
      }
    };
  }

  /**
   * Say which end of a sibling's move was gone when it refused `NotFoundError`, each looked at itself: the sibling, or
   * the target's directory, resolved again past any kept handle. Both still there (a parent removed and made again) is
   * neither: the move's refusal is thrown, and the path stays undecided.
   *
   * @param error - The move's refusal.
   * @param replace - The owner, staged name and target path.
   * @param parent - The target's directory.
   * @returns `absent` when the sibling is gone; `parent-gone` when the directory is.
   */
  private async _whichEndWent(
    error: unknown,
    replace: Readonly<{ owner: string; stagedName: string; path: string }>,
    parent: string,
  ): Promise<'absent' | 'parent-gone'> {
    try {
      await stagedFile(this._rootHandle, replace);
    } catch (stagedError) {
      if (hasDomName(stagedError, 'NotFoundError')) {
        return 'absent';
      }
      throw stagedError;
    }
    try {
      await this.refresh([parent]);
      await this._resolveDirectoryHandle(parent);
    } catch (resolveError) {
      const { code } = resolveError as { code?: unknown };
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        return 'parent-gone';
      }
      throw resolveError;
    }
    throw this._moveError(error, replace.path, replace.path);
  }

  /**
   * Which write primitives this realm's files have: a sync access handle method, one that opens (asked twice, so a
   * handle held for a moment does not decide the realm's life), and a native `move()`.
   *
   * @returns Whether each is present.
   */
  private async _probeWritePrimitives(): Promise<{ sync: boolean; syncMethod: boolean; move: boolean }> {
    const probeName = `.tau-opfs-sync-probe-${randomUuid()}`;
    const fileHandle = await this._rootHandle.getFileHandle(probeName, { create: true });
    try {
      const move = typeof (fileHandle as MovableFileHandle).move === 'function';
      const acquire = (fileHandle as SyncAccessCapableFileHandle).createSyncAccessHandle;
      if (typeof acquire !== 'function') {
        return { sync: false, syncMethod: false, move };
      }
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          // oxlint-disable-next-line no-await-in-loop -- the second attempt only exists to follow the first.
          const handle = await acquire.call(fileHandle);
          handle.close();
          return { sync: true, syncMethod: true, move };
        } catch {
          // Held elsewhere, or refused: ask once more.
        }
      }
      return { sync: false, syncMethod: true, move };
    } finally {
      await this._rootHandle.removeEntry(probeName);
    }
  }
}
