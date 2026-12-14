import { randomUUID } from 'node:crypto';
import { link, mkdir, open, readdir, readFile, realpath, rename, stat, unlink } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import type { FileHandle } from 'node:fs/promises';
import { uptime } from 'node:os';
import { basename, dirname, join, relative, sep } from 'node:path';
import { isMainThread } from 'node:worker_threads';
import { acquireNodeAuthorityWriter, NodeAuthorityWriterError, watchTree } from '@taucad/filesystem/backend/node';
import type { NodeAuthorityWriter, TreeWatcher } from '@taucad/filesystem/backend/node';
import { EventLogError } from '#log/event-log-error.js';
import { createEventLogAppender } from '#log/event-log-appender.js';
import type { EventLogAppender, EventLogStorage } from '#log/event-log-appender.js';
import { parseEventLogBytes } from '#log/serialization.js';
import { isMarkerFresh, isProviderMarker, newestRowAt } from '#log/writer-marker.js';
import type { AgentLogEvent } from '#log/event-types.js';
import type { ChatLogSegment } from '#log/segments.js';
import { chatAttachmentPath } from '#harness/session-record.js';
import type { AttachmentReader } from '#harness/session-record.js';
import {
  chatRecordFileName,
  chatSegmentsDirectoryName,
  createChatSegmentsReader,
  createChatStore,
  readOrAbsent,
  isPurgedChatRecord,
  purgedChatError,
  requireChatPathSegment,
} from '#launchers/chat-store.js';
import type { ChatStore, ChatWriterOpen } from '#launchers/chat-store.js';
import { createNodeLeadership } from '#launchers/node/node-leadership.js';
import type { ChatId } from '@taucad/project-core/chat-id';

/* A host-saved tool result (the MCP endpoint's oversized `test_model` verdict) shares the chat's attachment directory
 * but is never a durable `file-ref`, so the shared writer admits it beside the durable shapes. */
const hostResultPathPattern = /^attachments\/[\da-f]{64}\.json$/u;

const writablePath = (chatId: ChatId, path: string): string =>
  hostResultPathPattern.test(path)
    ? `.tau/chats/${requireChatPathSegment(chatId)}/${path}`
    : chatAttachmentPath(chatId, path);

/** Filesystems without hard links (exFAT, some network shares) refuse `link` with one of these. */
const noHardLinkCodes = new Set(['EPERM', 'ENOTSUP', 'EXDEV', 'EOPNOTSUPP']);

/**
 * Whether a file holds exactly some bytes.
 *
 * @param path - The file.
 * @param bytes - The bytes it should hold.
 * @returns `false` when the file is absent or holds other bytes.
 */
const holdsBytes = async (path: string, bytes: Uint8Array<ArrayBuffer>): Promise<boolean> => {
  try {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).equals(await readFile(path));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return false;
    }
    throw error;
  }
};

const contentAddressConflict = (path: string): Error =>
  Object.assign(new Error(`Chat attachment "${path}" already holds different bytes.`), { code: 'EEXIST' });

/**
 * Publish content-addressed bytes under their final name, whole or not at all (D-UI-04).
 *
 * The bytes are written to a fresh temporary file and synced, then linked into place, so the final name never
 * names a torn file. A name already present must hold the same bytes. The directory is synced after a publish,
 * so the name survives power loss before the row naming it is appended; on Windows, which cannot sync a directory,
 * a power loss just after a publish can still lose the name.
 *
 * @param absolutePath - The final, content-addressed name.
 * @param bytes - The bytes it names.
 */
const publishAttachment = async (absolutePath: string, bytes: Uint8Array<ArrayBuffer>): Promise<void> => {
  const directory = dirname(absolutePath);
  await mkdir(directory, { recursive: true });
  const temporaryPath = `${absolutePath}.${randomUUID()}.tmp`;
  const temporary = await open(temporaryPath, 'wx');
  try {
    try {
      await temporary.writeFile(bytes);
      await temporary.datasync();
    } finally {
      await temporary.close();
    }
    try {
      await link(temporaryPath, absolutePath);
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code === 'EEXIST') {
        if (await holdsBytes(absolutePath, bytes)) {
          return;
        }
        throw contentAddressConflict(absolutePath);
      }
      if (code === undefined || !noHardLinkCodes.has(code)) {
        throw error;
      }
      // No hard links here: `rename` replaces, so check the name first; content addressing makes the race benign.
      if (await holdsBytes(absolutePath, bytes)) {
        return;
      }
      if ((await stat(absolutePath).catch(() => undefined)) !== undefined) {
        throw contentAddressConflict(absolutePath);
      }
      await rename(temporaryPath, absolutePath);
    }
    await syncDirectory(directory);
  } finally {
    await unlink(temporaryPath).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
    });
  }
};

/**
 * Read and write chat attachments in a workspace on the Node filesystem (D15, D-UI-04).
 *
 * The writer is the chat-log owner's: it writes beside `events.jsonl` with the same raw `node:fs` discipline, and a
 * session writes before it appends the row naming the bytes.
 *
 * @param workspaceRoot - Absolute root whose `.tau/chats` holds each chat.
 * @returns A reader answering `undefined` for bytes not on this machine (any other I/O failure rejects), and a
 * writer that publishes content-addressed bytes atomically and rejects different bytes at an existing path.
 * @public
 */
export const createNodeAttachmentReader = (workspaceRoot: string): AttachmentReader => ({
  read: async (chatId, path) => {
    try {
      // A copy: a Node `Buffer` may be a view over a shared pool, and a reader answers owned bytes.
      return new Uint8Array(await readFile(join(workspaceRoot, chatAttachmentPath(chatId, path))));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return undefined;
      }
      throw error;
    }
  },
  write: async (chatId, path, bytes) => {
    const absolutePath = join(workspaceRoot, writablePath(chatId, path));
    /* Every Node writer of chat media (captures, ACP media, host results) comes through here, so the purge fence does. */
    if (await isNodeChatPurged(workspaceRoot, chatId)) {
      throw purgedChatError(chatId);
    }
    await publishAttachment(absolutePath, bytes);
  },
});

/**
 * Whether a chat's record on the Node filesystem carries a permanent delete's tombstone (OQ2).
 *
 * @param workspaceRoot - Absolute root whose `.tau/chats` holds each chat.
 * @param chatId - The chat.
 * @returns `true` when its `chat.json` carries `purgedAt`; `false` with no record.
 */
const isNodeChatPurged = async (workspaceRoot: string, chatId: ChatId): Promise<boolean> =>
  isPurgedChatRecord(
    await readFile(
      join(workspaceRoot, '.tau', 'chats', requireChatPathSegment(chatId), chatRecordFileName),
      'utf8',
    ).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return undefined;
      }
      throw error;
    }),
  );

/** Node event-log options. @public */
export type NodeEventLogOptions = {
  /** Exact filesystem path for `.tau/chats/<chatId>/events.jsonl`. */
  readonly filePath: string;
  /**
   * `read` never creates the file or its directory and takes no lock: each read reads the file as it is (W6 RH-A18).
   * `write` creates the file, syncs its directory once, and holds the chat's writer lock for the log's life.
   */
  readonly access: 'read' | 'write';
};

/** A read-only open: no handle, lock or writer is kept between reads. @public */
export type EventLogReader = Pick<EventLogAppender, 'read' | 'close'>;

/** A write open: the appender, whose `append` answers the end cursor. @public */
export type EventLogWriter = EventLogAppender;

// The log a lock was taken on, resolved through symlinks so two spellings of one log compare equal.
const resolveLogPath = async (filePath: string): Promise<string> =>
  join(await realpath(dirname(filePath)).catch(() => dirname(filePath)), basename(filePath));

/** How far two derivations of one boot's start may differ: a wall-clock step moves the derived start (H33). */
const bootStartToleranceSeconds = 60;

/**
 * This machine's boot (H33). A pid recorded under another boot cannot be alive, whatever holds it now.
 *
 * @returns Linux's `boot_id`, exact for each boot; elsewhere (Darwin, Windows), or where it is unreadable, the boot's
 *   start in epoch seconds, derived from the uptime.
 */
const currentBoot = async (): Promise<string> => {
  try {
    const id = await readFile('/proc/sys/kernel/random/boot_id', 'utf8');
    return id.trim();
  } catch {
    return String(Math.round(Date.now() / 1000 - uptime()));
  }
};

const bootKind = (boot: string): 'id' | 'start' | undefined =>
  /^\d+$/u.test(boot) ? 'start' : /^[\da-f-]{36}$/u.test(boot) ? 'id' : undefined;

/* A marker without a boot (older builds), an unrecognised one, or one of the other kind is judged by its pid alone. */
const isOtherBoot = (recorded: string | undefined, current: string): boolean => {
  const kind = recorded === undefined ? undefined : bootKind(recorded);
  if (recorded === undefined || kind === undefined || kind !== bootKind(current)) {
    return false;
  }
  return kind === 'start'
    ? Math.abs(Number(recorded) - Number(current)) > bootStartToleranceSeconds
    : recorded !== current;
};

/**
 * Whether a marker is fresh by HA-I10: the newer of its touch and the log's newest row is within the XD3 bound.
 *
 * @param path - The marker.
 * @param logPath - The log it guards.
 * @returns Whether its writer must be honoured.
 */
const isLockFresh = async (path: string, logPath: string): Promise<boolean> => {
  const touchedAt = await stat(path).then(
    ({ mtimeMs }) => mtimeMs,
    () => undefined,
  );
  const log = await readFile(logPath).catch(() => undefined);
  return isMarkerFresh(Date.now(), touchedAt, newestRowAt(log === undefined ? undefined : new Uint8Array(log)));
};

// A lock whose recorded writer pid no longer exists was left behind by a crashed or killed host; nothing will ever
// release it, so it may be taken over. One recorded under another boot is taken over only once it is also stale by
// HA-I10, since a wall-clock step moves a derived boot start. Unreadable or non-numeric content counts as held.
// ponytail: a pid reused within one boot still reads as live until that process exits; a process start time would
// catch it, at the cost of a per-platform process query.
const isStaleLock = async (path: string, logPath: string): Promise<boolean> => {
  const contents = await readFile(path, 'utf8').catch(() => '');
  /* A browser writer's marker names no process: it is stale past the XD3 bound by its touch or newest row (HA-I10). */
  if (isProviderMarker(contents)) {
    return !(await isLockFresh(path, logPath));
  }
  const [pidLine = '', recordedPath, recordedBoot] = contents.split('\n');
  const pid = Number.parseInt(pidLine, 10);
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  // A directory copied while Tau runs (duplicate project, restore from a copy) brings the lock with it,
  // naming a live pid that writes the original log, not this one. Locks written before this line record
  // no path and are still judged by pid alone.
  if (recordedPath !== undefined && recordedPath !== '' && recordedPath !== logPath) {
    return true;
  }
  // After a reboot the pid may name an unrelated live process (H33); a live writer whose clock stepped stays fresh.
  if (isOtherBoot(recordedBoot, await currentBoot()) && !(await isLockFresh(path, logPath))) {
    return true;
  }
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
};

const openLock = async (path: string): Promise<FileHandle | undefined> => {
  try {
    return await open(path, 'wx');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      return undefined;
    }
    throw error;
  }
};

/* The legacy pid marker, kept as a courtesy for builds that honour only it until the desktop support window ends
 * (CL-S11). Every takeover of a stale marker is verified after a settle window: a writer holding the kernel lock can
 * still race one that holds none (a Darwin worker thread, an unsupported platform, an older build). */
const acquireWriterLock = async (filePath: string): Promise<{ readonly handle: FileHandle; readonly path: string }> => {
  const path = `${filePath}.lock`;
  const logPath = await resolveLogPath(filePath);
  const locked = (): EventLogError =>
    new EventLogError('WRITER_LOCKED', `Event log "${filePath}" already has an active Node writer.`);
  let handle = await openLock(path);
  let tookOver = false;
  if (handle === undefined && (await isStaleLock(path, logPath))) {
    await unlink(path).catch(() => undefined);
    handle = await openLock(path);
    tookOver = true;
  }
  // A lock released between the EEXIST and the pid read reads as held; one more try before refusing.
  handle ??= await openLock(path);
  if (handle === undefined) {
    throw locked();
  }
  try {
    await handle.writeFile(`${process.pid}\n${logPath}\n${await currentBoot()}\n`);
    await handle.sync();
  } catch (error) {
    await handle.close().catch(() => undefined);
    await unlink(path).catch(() => undefined);
    throw error;
  }
  if (tookOver) {
    // Two takers can both unlink one stale lock, so both `wx` creates succeed and the earlier file is gone. Only the
    // handle whose inode the path still names holds the lock; the other stands down without unlinking.
    // ponytail: verify-after-settle narrows the race to sub-millisecond straggling (0/40 measured), not a proof; the
    // kernel lock is the sound fence wherever the helper holds one.
    await sleep(200);
    const [mine, onDisk] = await Promise.all([handle.stat(), stat(path).catch(() => undefined)]);
    if (onDisk?.ino !== mine.ino) {
      await handle.close().catch(() => undefined);
      throw locked();
    }
  }
  return { handle, path };
};

/**
 * The chat's kernel writer lock (EQ2): `lockf` on Darwin and `flock` on Linux on `authority.writer.lock` in the chat's
 * directory, held for the log's life. It is per open file description, so a second writer in this process is refused,
 * and the kernel releases it when the holder dies. Taken from a worker thread it does not hold on Darwin (the helper's
 * child locks a description the worker does not keep), so a Darwin worker takes none. There, and on platforms the
 * helper refuses, the pid marker is the only fence: advisory (CL-Q5), with each takeover verified after a settle window.
 */
const acquireKernelLock = async (filePath: string): Promise<NodeAuthorityWriter | undefined> => {
  if (process.platform === 'darwin' && !isMainThread) {
    // Owed to the filesystem owners (RV8-F3): until the helper holds from a worker, the pid marker fences alone.
    return undefined;
  }
  try {
    return await acquireNodeAuthorityWriter({ authorityRoot: dirname(filePath) });
  } catch (error) {
    if (error instanceof NodeAuthorityWriterError && error.code === 'AUTHORITY_ALREADY_OWNED') {
      throw new EventLogError('WRITER_LOCKED', `Event log "${filePath}" already has an active Node writer.`, {
        cause: error,
      });
    }
    if (error instanceof NodeAuthorityWriterError && error.code === 'AUTHORITY_LOCK_UNSUPPORTED') {
      return undefined;
    }
    throw error;
  }
};

const releaseWriterLock = async (lock: { readonly handle: FileHandle; readonly path: string }): Promise<void> => {
  // A straggling taker past the settle window may already own the path; unlinking it would admit a
  // third writer, so only the lock the path still names is removed (6-review C1).
  const [mine, onDisk] = await Promise.all([lock.handle.stat(), stat(lock.path).catch(() => undefined)]);
  try {
    await lock.handle.close();
  } finally {
    if (onDisk?.ino === mine.ino) {
      await unlink(lock.path).catch(() => undefined);
    }
  }
};

const readIfPresent = async (filePath: string): Promise<Uint8Array<ArrayBuffer>> => {
  try {
    return new Uint8Array(await readFile(filePath));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return new Uint8Array(new ArrayBuffer(0));
    }
    throw error;
  }
};

/**
 * Sync a directory so a file created in it survives power loss (L4 D-107). Windows refuses `fsync` on a directory
 * handle, so there this is a no-op and a new name is only as durable as NTFS's metadata journal makes it.
 */
const syncDirectory = async (directory: string): Promise<void> => {
  /* Windows refuses `fsync` on a directory handle (EPERM), which failed every chat write there. The file's own
   * handle is synced before this, and NTFS journals the rename or create that this sync would make durable. */
  if (process.platform === 'win32') {
    return;
  }
  const handle = await open(directory, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
};

/**
 * Every other device's segment beside a chat log (XD1): `events/<deviceId>.jsonl`, as sync projected it. A segment
 * whose size and modification time did not change is not read again.
 *
 * @param directory - The chat's `events/` directory.
 * @returns A read of the segments; none while the directory does not exist.
 */
const nodeSegmentsReader = (directory: string): (() => Promise<readonly ChatLogSegment[]>) =>
  createChatSegmentsReader({
    list: async () => readOrAbsent(async () => readdir(directory), []),
    stat: async (name) =>
      readOrAbsent(async () => {
        const { size, mtimeMs } = await stat(join(directory, name));
        return { size, modifiedAt: mtimeMs };
      }, undefined),
    read: async (name) => readOrAbsent(async () => new Uint8Array(await readFile(join(directory, name))), undefined),
  });

/**
 * Open a chat log's writer.
 *
 * @param filePath - The log this device appends to.
 * @param segmentsDirectory - The chat's `events/` directory, whose other devices' segments the history merges in; a
 *   bare log file has none.
 * @returns The appender.
 */
const openWriter = async (
  filePath: string,
  segmentsDirectory?: string,
  writerOpen?: ChatWriterOpen,
): Promise<EventLogAppender> => {
  await mkdir(dirname(filePath), { recursive: true });
  const kernelLock = await acquireKernelLock(filePath);
  const releaseKernelLock = async (): Promise<void> => kernelLock?.release();
  let lock: { readonly handle: FileHandle; readonly path: string };
  try {
    lock = await acquireWriterLock(filePath);
  } catch (error) {
    await releaseKernelLock();
    throw error;
  }
  const releaseLocks = async (): Promise<void> => {
    try {
      await releaseWriterLock(lock);
    } finally {
      await releaseKernelLock();
    }
  };
  let file: FileHandle;
  try {
    const created = await open(filePath, 'wx').then(
      async (handle) => {
        await handle.close();
        return true;
      },
      (error: unknown) => {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
          return false;
        }
        throw error;
      },
    );
    if (created) {
      await syncDirectory(dirname(filePath));
    }
    file = await open(filePath, 'a+');
  } catch (error) {
    await releaseLocks();
    throw error;
  }
  const storage: EventLogStorage = {
    read: async () => {
      const { size } = await file.stat();
      const bytes = new Uint8Array(size);
      let offset = 0;
      while (offset < size) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- Sequential positional reads share one file handle.
        const result = await file.read(bytes, offset, size - offset, offset);
        if (result.bytesRead <= 0) {
          throw new EventLogError('STORAGE_SHORT_READ', `Node stopped after reading ${offset} of ${size} bytes.`);
        }
        offset += result.bytesRead;
      }
      return bytes;
    },
    append: async (bytes) => {
      await file.appendFile(bytes);
      await file.sync();
    },
    /* A batch's rows are appended back to back and synced once (WP-10 step A). */
    write: async (bytes) => {
      await file.appendFile(bytes);
    },
    sync: async () => {
      await file.sync();
    },
    truncate: async (size) => {
      await file.truncate(size);
      await file.sync();
    },
    size: async () => {
      const stats = await file.stat();
      return stats.size;
    },
    // The kernel lock is held for the log's life, so every section is already exclusive.
    exclusive: async (section) => section(),
    ...(segmentsDirectory === undefined ? {} : { segments: nodeSegmentsReader(segmentsDirectory) }),
    /* `futimes` on the held handle: a taker's successor marker at the same path is never touched (HA-I10). */
    touch: async () => {
      const at = new Date();
      await lock.handle.utimes(at, at);
    },
    close: async () => {
      try {
        await file.close();
      } finally {
        await releaseLocks();
      }
    },
  };

  try {
    return await createEventLogAppender(storage, { segmentReadMilliseconds: writerOpen?.segmentReadMilliseconds });
  } catch (error) {
    try {
      await file.close();
    } finally {
      await releaseLocks();
    }
    throw error;
  }
};

/**
 * Open a Node filesystem event log.
 *
 * A write open holds the chat's kernel writer lock for the log's life (a writer that finds it held is refused
 * `WRITER_LOCKED`), appends with an fsync per line (per batch for `appendMany`), and syncs the directory once after creating the file. A torn final
 * line is repaired by the first append, never at open. Every append is fenced: it lands only if the log is still the
 * log this writer read (`LOG_FENCED`, D5). A read open creates nothing, takes no lock and keeps no handle.
 *
 * @param options - Exact event-log file path and access mode.
 * @returns A reader or an initialized, leader-epoch-idempotent writer.
 * @public
 */
export function createNodeEventLog(options: NodeEventLogOptions & { readonly access: 'read' }): Promise<EventLogReader>;
export function createNodeEventLog(
  options: NodeEventLogOptions & { readonly access: 'write' },
): Promise<EventLogWriter>;
/** Implements both access overloads of {@link createNodeEventLog}. @public */
export async function createNodeEventLog(options: NodeEventLogOptions): Promise<EventLogReader | EventLogWriter> {
  if (options.access === 'write') {
    return openWriter(options.filePath);
  }
  let closed = false;
  return {
    read: async (): Promise<readonly AgentLogEvent[]> => {
      if (closed) {
        throw new EventLogError('LOG_CLOSED', 'The event log reader is closed.');
      }
      return parseEventLogBytes(await readIfPresent(options.filePath)).events;
    },
    close: async () => {
      closed = true;
    },
  };
}

/** Options for {@link createNodeChatStore}. @public */
export type NodeChatStoreOptions = Readonly<{
  /** Absolute workspace root; each chat's log lives at `.tau/chats/<chatId>/events.jsonl` under it. */
  workspaceRoot: string;
}>;

/**
 * The Node half of a launcher (W6 RH-S2): chat logs under a workspace directory, written under the chat's kernel lock,
 * with one process leading every chat it opens. A read never creates the chat's directory, file or lock (RH-R1).
 *
 * @param options - The workspace root.
 * @returns The opaque store `createAgentLauncher` takes.
 * @public
 *
 * @example <caption>One launcher over a workspace</caption>
 * ```typescript
 * import { createNodeChatStore } from '@taucad/agent-host/node';
 *
 * const chats = createNodeChatStore({ workspaceRoot: process.cwd() });
 * ```
 */
export const createNodeChatStore = (options: NodeChatStoreOptions): ChatStore => {
  const filePath = (chatId: ChatId): string =>
    join(options.workspaceRoot, '.tau', 'chats', requireChatPathSegment(chatId), 'events.jsonl');
  let observer: TreeWatcher | undefined;
  const subscriptions = new Map<
    symbol,
    Readonly<{
      path: string;
      onChange: () => void;
      onError: (error: unknown) => void;
    }>
  >();
  return createChatStore({
    platform: 'node',
    /* `appendFile` then `sync()` per append or batch, and the directory synced once at creation (W3 §11). */
    durability: 'exclusive-append',
    attachments: createNodeAttachmentReader(options.workspaceRoot),
    readBytes: async (chatId) => readIfPresent(filePath(chatId)),
    purged: async (chatId) => isNodeChatPurged(options.workspaceRoot, chatId),
    observeBytes: async (chatId, { signal, onChange, onError }) => {
      const key = Symbol(chatId);
      /* `/`-separated, as `watchTree` reports paths on every platform. */
      const logPath = relative(options.workspaceRoot, filePath(chatId)).split(sep).join('/');
      subscriptions.set(key, { path: logPath, onChange, onError });
      if (observer === undefined) {
        try {
          /*
           * One binding-owned watch also sees creation of a missing chat's ancestors. `watchTree`
           * survives a directory in the workspace replaced by a file of the same name, which
           * Node's recursive watch on Linux turns into an uncaught `ENOTDIR` (#2977).
           */
          const watching = watchTree(
            options.workspaceRoot,
            {
              change: (path) => {
                if (observer !== watching) {
                  return;
                }
                for (const subscription of subscriptions.values()) {
                  if (path === undefined || path === subscription.path || subscription.path.startsWith(`${path}/`)) {
                    subscription.onChange();
                  }
                }
              },
              error: (error) => {
                if (observer !== watching) {
                  return;
                }
                /* The watch has closed itself; the next subscription opens a fresh one. */
                observer = undefined;
                // oxlint-disable-next-line unicorn/no-useless-spread -- callbacks can release or replace subscriptions.
                for (const subscription of [...subscriptions.values()]) {
                  subscription.onError(error);
                }
              },
            },
            { persistent: true },
          );
          observer = watching;
        } catch (error) {
          subscriptions.delete(key);
          throw error;
        }
      }
      const release = (): void => {
        signal.removeEventListener('abort', release);
        subscriptions.delete(key);
        if (subscriptions.size === 0) {
          const watching = observer;
          observer = undefined;
          watching?.close();
        }
      };
      signal.addEventListener('abort', release, { once: true });
      if (signal.aborted) {
        release();
      }
      return release;
    },
    /* The writer appends to this device's file only; its history also reads the other devices' segments (XD1). */
    openWriter: async (chatId, writerOpen) =>
      openWriter(filePath(chatId), join(dirname(filePath(chatId)), chatSegmentsDirectoryName), writerOpen),
    leadership: createNodeLeadership,
  });
};
