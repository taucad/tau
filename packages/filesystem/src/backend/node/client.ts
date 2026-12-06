/**
 * Renderer-side half of the node filesystem backend.
 *
 * Runs inside the file-manager worker and forwards the 8 abstract provider
 * primitives to a host that owns `node:fs` (the Electron services utility, or
 * a plain Node peer in tests). Contains no `node:*` import by construction —
 * the browser barrel re-exports this file, so a stray one would drag `node:fs`
 * into the worker bundle.
 */

import type { z } from 'zod';
import { Topic } from '@taucad/events';
import { AbstractFileSystemProvider } from '#backend/abstract-provider.js';
import { batchBytes } from '#backend/batch.js';
import type { BatchEntry, BatchOptions, BatchReceipt } from '#changeset.js';
import { isLargeObjectSource } from '#changeset.js';
import type { CheckedFileWrite, CheckedFileWriteResult, FileWritePrecondition } from '@taucad/types';
import { streamChunkSize, validateFileReadStreamOptions } from '#backend/stream-utils.js';
import type {
  DirectoryEntry,
  ExternalChangeFact,
  FileMode,
  FileReadStreamOptions,
  FileStat,
  ProviderCapabilities,
  WatchRequest,
} from '#types.js';
import type { NodeFsPort } from '#backend/node/port.js';
import type {
  NodeFsHostDescription,
  NodeFsImportCopyReceipt,
  NodeFsImportSourceRow,
  NodeFsRequest,
  NodeFsResponse,
  NodeFsWatchEvent,
} from '#backend/node/protocol.js';
import {
  maximumHashFilesPaths,
  nodeFsProtocolVersion,
  nodeFsResponseSchema,
  maximumImportSourceReadBytes,
  nodeFsResultSchemas,
  parseNodeFsFrame,
} from '#backend/node/protocol.js';

/**
 * This process's own platform, when it has one; a browser worker has none and keeps the POSIX answer.
 *
 * @returns `false` on Windows.
 */
const localDiskKeepsFileModes = (): boolean =>
  (globalThis as { process?: { platform?: string } }).process?.platform !== 'win32';

type Pending = {
  readonly op: NodeFsRequest['op'];
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: unknown) => void;
};

/**
 * The channel to the filesystem host is gone — the host process died, or the
 * channel was disposed. Distinguishable on purpose: a caller can tell a dead
 * transport from a filesystem error (`ENOENT`, `EACCES`) and resync instead of
 * treating the root as broken.
 * @public
 */
/** The kernel's own cache burst must never reach the tree (blueprint Q-R3). */
const hostWatchExcludes = ['.tau/cache/**'];

/**
 * Translate one host watch event into the port's fact vocabulary.
 *
 * @param event - One event the host published for this root.
 * @returns The equivalent {@link ExternalChangeFact}.
 */
const toExternalChangeFact = (event: NodeFsWatchEvent): ExternalChangeFact => {
  if (event.type === 'reset') {
    return { kind: 'reset' };
  }
  return event.type === 'delete'
    ? { kind: 'deleted', path: event.path }
    : { kind: 'modified', path: event.path, entry: event.kind };
};

export class NodeFsChannelClosedError extends Error {
  public override readonly name = 'NodeFsChannelClosedError';

  /** @param message - What closed the channel. */
  public constructor(message = 'The node filesystem channel is closed.') {
    super(message);
  }
}

const toError = (frame: Extract<NodeFsResponse, { type: 'error' }>): Error => {
  const error = new Error(frame.message);
  if (frame.code !== undefined) {
    (error as NodeJS.ErrnoException).code = frame.code;
  }
  if (frame.applicationState !== undefined) {
    Object.assign(error, { applicationState: frame.applicationState });
  }
  return error;
};

/**
 * One multiplexed connection to a node filesystem host.
 *
 * A single port serves every node root: each request carries its `root`, which
 * is the rooted-view half of the process-seam contract (substrate invariant 1).
 * One port per concern, never a socket multiplexer.
 *
 * @public
 */
export class NodeFsChannel {
  private readonly _port: NodeFsPort;
  private readonly _pending = new Map<number, Pending>();
  private readonly _watchers = new Map<number, (events: readonly NodeFsWatchEvent[]) => void>();
  private readonly _close = new Topic<void>({ name: 'NodeFsChannel.close' });
  private _nextId = 1;
  private _closed = false;
  private _description: Promise<NodeFsHostDescription> | undefined;

  /**
   * Bind a channel to an already-connected port.
   *
   * @param port - Transport to the host; a browser `MessagePort` works as-is,
   * other flavours go through `toNodeFsPort`.
   */
  public constructor(port: NodeFsPort) {
    this._port = port;
    port.addEventListener('message', (event) => {
      this._receive(event.data);
    });
    // A dead host is otherwise invisible: nothing settles the pending map and
    // every in-flight request hangs forever. The far end disentangling fires
    // `close` here; `messageerror` means the wire itself is unusable.
    for (const event of ['close', 'messageerror'] as const) {
      port.addEventListener(event, () => {
        this.close();
      });
    }
    port.start?.();
  }

  /**
   * Ask the host about its disk, once per channel. A client in another process
   * than the host (a renderer worker, a relayed UI) cannot answer this from its
   * own platform: a Windows host keeps no file mode wherever its caller runs.
   *
   * @returns The host's description; a failed ask is retried on the next call.
   */
  public async describeHost(): Promise<NodeFsHostDescription> {
    this._description ??= this.request({ op: 'describe' });
    const description = this._description;
    try {
      return await description;
    } catch (error) {
      if (this._description === description) {
        this._description = undefined;
      }
      throw error;
    }
  }

  /** Whether the channel has been closed (host death or disposal). @returns `true` once closed. */
  public get closed(): boolean {
    return this._closed;
  }

  /**
   * Run `listener` when the channel closes, once. Callers that cache providers
   * bound to this channel use it to evict them.
   *
   * @param listener - Invoked on the single close transition.
   */
  public onClose(listener: () => void): void {
    if (this._closed) {
      listener();
      return;
    }
    this._close.subscribe(listener);
  }

  /**
   * Send one request and await its result.
   *
   * @param request - Request frame minus its version and id.
   * @returns The host's validated result for the requested operation.
   */
  public async request<Request extends Omit<NodeFsRequest, 'v' | 'id'>>(
    request: Request,
  ): Promise<z.infer<(typeof nodeFsResultSchemas)[Request['op']]>> {
    if (this._closed) {
      throw new NodeFsChannelClosedError();
    }
    const id = this._nextId++;
    return (await new Promise<unknown>((resolve, reject) => {
      this._pending.set(id, { op: request.op, resolve, reject });
      this._port.postMessage({ ...request, v: nodeFsProtocolVersion, id });
    })) as z.infer<(typeof nodeFsResultSchemas)[Request['op']]>;
  }

  /**
   * Subscribe to host-side watch events for `root`.
   *
   * Arming is asynchronous by construction: the watcher lives in another
   * process, so — unlike the runtime's in-process adapter, which arms
   * synchronously to close the subscribe-versus-read window — the caller must
   * await this promise before treating its own reads as watched.
   *
   * @param root - Absolute host directory the subscription is rooted at.
   * @param request - Paths (root-relative) and options to watch.
   * @param handler - Receives every event until the returned unsubscribe runs.
   * @returns Unsubscribe function once the host has armed; safe to call twice.
   */
  public async watch(
    root: string,
    request: WatchRequest,
    handler: (event: NodeFsWatchEvent) => void,
  ): Promise<() => void> {
    return this.watchBatches(root, request, (events) => {
      for (const event of events) {
        handler(event);
      }
    });
  }

  /**
   * {@link NodeFsChannel.watch}, delivering each frame's events together, in order.
   *
   * @param root - Absolute host directory the subscription is rooted at.
   * @param request - Paths (root-relative) and options to watch.
   * @param handler - Receives every batch until the returned unsubscribe runs.
   * @returns Unsubscribe function once the host has armed; safe to call twice.
   */
  public async watchBatches(
    root: string,
    request: WatchRequest,
    handler: (events: readonly NodeFsWatchEvent[]) => void,
  ): Promise<() => void> {
    const id = this._nextId++;
    this._watchers.set(id, handler);
    const unsubscribe = (): void => {
      if (!this._watchers.delete(id) || this._closed) {
        return;
      }
      this._port.postMessage({ v: nodeFsProtocolVersion, id, op: 'unwatch' });
    };
    try {
      await new Promise<void>((resolve, reject) => {
        this._pending.set(id, {
          op: 'watch',
          resolve: () => {
            resolve();
          },
          reject,
        });
        this._port.postMessage({
          v: nodeFsProtocolVersion,
          id,
          root,
          op: 'watch',
          request: { paths: request.paths, recursive: request.recursive, excludes: request.excludes },
        });
      });
    } catch (error) {
      this._watchers.delete(id);
      throw error;
    }
    return unsubscribe;
  }

  /** Fail every in-flight request and stop accepting new ones. */
  public close(): void {
    if (this._closed) {
      return;
    }
    this._closed = true;
    for (const pending of this._pending.values()) {
      pending.reject(new NodeFsChannelClosedError('The node filesystem channel closed before the request settled.'));
    }
    this._pending.clear();
    for (const handler of this._watchers.values()) {
      handler([{ type: 'reset' }]);
    }
    this._watchers.clear();
    this._port.close?.();
    this._close.emit();
  }

  private _receive(raw: unknown): void {
    let frame: NodeFsResponse;
    try {
      frame = parseNodeFsFrame(nodeFsResponseSchema, raw);
    } catch {
      // An unparseable frame is a host defect; dropping it is safer than
      // resolving a caller with an unvalidated value.
      return;
    }
    if (frame.type === 'watch') {
      this._watchers.get(frame.id)?.(frame.events);
      return;
    }
    const pending = this._pending.get(frame.id);
    if (!pending) {
      return;
    }
    this._pending.delete(frame.id);
    if (frame.type === 'error') {
      pending.reject(toError(frame));
      return;
    }
    const parsed = nodeFsResultSchemas[pending.op].safeParse(frame.value);
    if (parsed.success) {
      pending.resolve(parsed.data);
    } else {
      pending.reject(new Error(`The node filesystem host returned an invalid ${pending.op} result.`));
    }
  }
}

/**
 * `FileSystemProvider` over a {@link NodeFsChannel}, rooted at one host path.
 *
 * Derived operations (`exists`, `lstat`, recursive `mkdir`, `appendFile`) come
 * from {@link AbstractFileSystemProvider} so the node backend obeys the same
 * path-tree contract as every browser backend without a second implementation.
 *
 * ponytail: `lstat` therefore reports the target, not the link. Nothing in the
 * service distinguishes them today; forward a dedicated `lstat` op if that changes.
 *
 * @public
 */
export class NodeFsProviderClient extends AbstractFileSystemProvider {
  public readonly capabilities: ProviderCapabilities;
  /** Present only when the host's disk keeps an executable bit (`fileModes`). */
  public readonly getFileMode?: (path: string) => Promise<FileMode>;
  /** Present only when the host's disk keeps an executable bit (`fileModes`). */
  public readonly setFileMode?: (path: string, mode: FileMode) => Promise<void>;

  private readonly _channel: NodeFsChannel;
  private readonly _root: string;

  /**
   * @param channel - Shared connection to the host.
   * @param root - Absolute host directory this provider is rooted at.
   * @param options - `largeObjectSources`: the host was given a large-object
   *   store for this root, so a batch write may name an object by its id (EQ13).
   *   Only whoever admitted the root knows; the client never names the store.
   *   `fileModes`: the host's disk keeps an executable bit, so this provider
   *   exposes `getFileMode` and `setFileMode`. A caller in another process than
   *   the host passes {@link NodeFsChannel.describeHost}'s answer; omitted, it is
   *   this process's own platform, which is the host's only when it serves here.
   */
  public constructor(
    channel: NodeFsChannel,
    root: string,
    options?: Readonly<{ largeObjectSources?: boolean; fileModes?: boolean }>,
  ) {
    super();
    this._channel = channel;
    this._root = root;
    this.capabilities = {
      persistent: true,
      writable: true,
      quotaBased: false,
      durability: 'transactional-rewrite',
      trustworthyMtime: true,
      externallyEdited: true,
      movesInPlace: true,
      ...(options?.largeObjectSources === true ? { largeObjectSources: true } : {}),
    };
    if (options?.fileModes ?? localDiskKeepsFileModes()) {
      this.getFileMode = async (path) => {
        this._assertRootedPath(path);
        return this._channel.request({ root: this._root, op: 'getFileMode', path });
      };
      this.setFileMode = async (path, mode) => {
        this._assertRootedPath(path);
        await this._channel.request({ root: this._root, op: 'setFileMode', path, mode });
      };
    }
  }

  /**
   * Backend identifier, carrying the physical root so two node providers are
   * distinguishable in diagnostics.
   * @returns `node:<absolute host path>`.
   */
  public get id(): string {
    return `node:${this._root}`;
  }

  /** Absolute host directory this provider is rooted at. @returns The root path. */
  public get root(): string {
    return this._root;
  }

  public async writeFile(path: string, data: Uint8Array<ArrayBuffer> | string): Promise<void> {
    this._assertRootedPath(path);
    await this._channel.request({ root: this._root, op: 'writeFile', path, data });
  }

  /**
   * One changeset phase in one request (D16): the host stages, renames and
   * fsyncs it once per directory, under one authority claim, instead of paying
   * a round trip and two fsyncs per entry. A staged `Blob` is read here, since
   * its bytes cross the port either way. An abort stops the phase only before
   * it is sent: the host then applies all of it and answers each entry. A
   * reply lost to a closed channel answers every entry `uncertain`.
   *
   * @param entries - One phase's entries, in provider paths.
   * @param options - The changeset's abort signal.
   * @returns One receipt per entry, in entry order.
   */
  public override async applyBatch(entries: readonly BatchEntry[], options?: BatchOptions): Promise<BatchReceipt[]> {
    if (options?.signal?.aborted === true) {
      const { reason } = options.signal as { reason: unknown };
      return entries.map(() => ({ outcome: 'failed', error: reason }));
    }
    const wire = await Promise.all(
      entries.map(async (entry) =>
        entry.op === 'write' && !(entry.data instanceof Uint8Array) && !isLargeObjectSource(entry.data)
          ? { ...entry, data: await batchBytes(entry.data) }
          : entry,
      ),
    );
    /* A lost reply may follow entries the host applied, so each is answered uncertain, never thrown. */
    const answered = await this._channel.request({ root: this._root, op: 'applyBatch', entries: wire }).then(
      (receipts) => ({ receipts }),
      (error: unknown) => ({ lost: error }),
    );
    if ('lost' in answered) {
      return entries.map(() => ({ outcome: 'uncertain', error: answered.lost }));
    }
    return answered.receipts.map(({ error, ...receipt }) =>
      error === undefined
        ? receipt
        : {
            ...receipt,
            error: Object.assign(new Error(error.message), {
              ...(error.code === undefined ? {} : { code: error.code }),
              ...(error.name === undefined ? {} : { name: error.name }),
            }),
          },
    );
  }

  /**
   * Copy files of a source a person chose on the host into this root,
   * host-side (W7.4): the host resolves each `from` inside the grant it
   * minted, lands the file as a batch write does, and answers the facts it
   * hashed from what landed. No byte crosses the port. A lost reply answers
   * every entry `uncertain`.
   *
   * @param grant - The opaque grant the host minted for the source.
   * @param entries - Each file's path inside the source, its path in this root, and the size it was listed at.
   * @returns One receipt per entry, in order.
   */
  public async copyFromImportGrant(
    grant: string,
    entries: ReadonlyArray<Readonly<{ from: string; path: string; size: number }>>,
  ): Promise<NodeFsImportCopyReceipt[]> {
    for (const entry of entries) {
      this._assertRootedPath(entry.path);
    }
    const answered = await this._channel
      .request({ root: this._root, op: 'importCopy', grant, entries: entries.map((entry) => ({ ...entry })) })
      .then(
        (receipts) => ({ receipts }),
        (error: unknown) => ({ lost: error }),
      );
    if ('lost' in answered) {
      return entries.map(() => ({ outcome: 'uncertain', error: { message: String(answered.lost) } }));
    }
    return answered.receipts;
  }

  public async writeFileChecked(input: Omit<CheckedFileWrite, 'signal'>): Promise<CheckedFileWriteResult> {
    this._assertRootedPath(input.path);
    for (const precondition of input.preconditions) {
      this._assertRootedPath(precondition.path);
    }
    try {
      return await this._channel.request({ root: this._root, op: 'writeFileChecked', ...input });
    } catch (error) {
      if ((error as { applicationState?: unknown }).applicationState !== undefined) {
        throw error;
      }
      throw Object.assign(
        new Error('Checked write outcome is unknown because its reply was unavailable.', { cause: error }),
        {
          code: 'CHECKED_WRITE_POTENTIALLY_APPLIED',
          applicationState: 'potentially-applied',
        },
      );
    }
  }

  public async deleteFileChecked(input: {
    path: string;
    preconditions: readonly FileWritePrecondition[];
  }): Promise<CheckedFileWriteResult> {
    this._assertRootedPath(input.path);
    for (const precondition of input.preconditions) {
      this._assertRootedPath(precondition.path);
    }
    try {
      return await this._channel.request({ root: this._root, op: 'deleteFileChecked', ...input });
    } catch (error) {
      if ((error as { applicationState?: unknown }).applicationState !== undefined) {
        throw error;
      }
      throw Object.assign(
        new Error('Checked delete outcome is unknown because its reply was unavailable.', { cause: error }),
        {
          code: 'CHECKED_WRITE_POTENTIALLY_APPLIED',
          applicationState: 'potentially-applied',
        },
      );
    }
  }

  /**
   * Digest files on the host, beside their bytes: one round trip, no bodies.
   *
   * @param paths - Root-relative file paths.
   * @returns Each path's lowercase hexadecimal SHA-256, or `'missing'` when absent.
   */
  public async hashFiles(paths: readonly string[]): Promise<Record<string, string>> {
    for (const path of paths) {
      this._assertRootedPath(path);
    }
    const digests: Record<string, string> = {};
    for (let offset = 0; offset < paths.length; offset += maximumHashFilesPaths) {
      Object.assign(
        digests,
        // oxlint-disable-next-line no-await-in-loop -- requests are bounded, and almost every call is one.
        await this._channel.request({
          root: this._root,
          op: 'hashFiles',
          paths: paths.slice(offset, offset + maximumHashFilesPaths),
        }),
      );
    }
    return digests;
  }

  public async readdir(path: string): Promise<string[]> {
    this._assertRootedPath(path);
    return this._channel.request({ root: this._root, op: 'readdir', path });
  }

  /**
   * Read native child kinds in one request, without a stat request per child.
   *
   * @param path - Root-relative directory path.
   * @returns Admitted children with file or directory kinds.
   */
  public async readdirEntries(path: string): Promise<DirectoryEntry[]> {
    this._assertRootedPath(path);
    return this._channel.request({ root: this._root, op: 'readdirEntries', path });
  }

  /**
   * One request per directory instead of one per entry: the host already has to
   * `stat` each row, and each of those was a round trip across the seam.
   *
   * @param path - Absolute directory path to enumerate.
   * @returns Each entry's name paired with its stat metadata.
   */
  public async readdirWithStats(path: string): Promise<Array<{ name: string } & FileStat>> {
    this._assertRootedPath(path);
    return this._channel.request({ root: this._root, op: 'readdirWithStats', path });
  }

  public async stat(path: string): Promise<FileStat> {
    this._assertRootedPath(path);
    return this._channel.request({ root: this._root, op: 'stat', path });
  }

  /**
   * The host's real path of a path under this root (project identity OQ10).
   *
   * @param path - Root-relative path; `''` for the root itself.
   * @returns The absolute host path, links followed.
   */
  public async realPath(path: string): Promise<string> {
    this._assertRootedPath(path);
    return this._channel.request({ root: this._root, op: 'realPath', path });
  }

  public async unlink(path: string): Promise<void> {
    this._assertRootedPath(path);
    await this._channel.request({ root: this._root, op: 'unlink', path });
  }

  public async rmdir(path: string): Promise<void> {
    this._assertRootedPath(path);
    await this._channel.request({ root: this._root, op: 'rmdir', path });
  }

  public async rename(from: string, to: string): Promise<void> {
    this._assertRootedPath(from);
    this._assertRootedPath(to);
    await this._channel.request({ root: this._root, op: 'rename', from, to });
  }

  /**
   * Subscribe to host-side change events under this root.
   *
   * @param request - Root-relative paths and options to watch.
   * @param handler - Receives every event until the returned unsubscribe runs.
   * @returns Unsubscribe function, once the host has armed the watcher.
   */
  public async watch(request: WatchRequest, handler: (event: NodeFsWatchEvent) => void): Promise<() => void> {
    return this._channel.watch(this._root, request, handler);
  }

  /**
   * Observe this root through the host's own watcher (charter D13).
   *
   * The watcher lives with the bytes in the host; a `reset` event — the host lost
   * a watcher — becomes a `reset` fact, exactly as a lost browser observer does.
   * A node root has no snapshot fallback, so a refused arming rejects rather than
   * resolving `undefined`.
   *
   * @param listener - Receives every normalised fact batch.
   * @returns A disposer, once the host has armed the watcher.
   */
  public async observe(listener: (facts: readonly ExternalChangeFact[]) => void): Promise<() => void> {
    return this._channel.watchBatches(
      this._root,
      { paths: [''], recursive: true, excludes: hostWatchExcludes },
      (events) => {
        listener(events.map((event) => toExternalChangeFact(event)));
      },
    );
  }

  /**
   * Stream a file from the host one bounded chunk at a time, as `NodeFsProvider.readFileStream` does locally. Each
   * pull asks the host for the next chunk of the range; a short or empty chunk is the end of the file, and a
   * cancelled or aborted stream asks for nothing more.
   *
   * @param path - Rooted path of the file.
   * @param options - Byte range and abort signal.
   * @returns The file's bytes in chunks of at most `streamChunkSize`.
   */
  public readFileStream(path: string, options?: FileReadStreamOptions): ReadableStream<Uint8Array<ArrayBuffer>> {
    this._assertRootedPath(path);
    validateFileReadStreamOptions(options);
    const start = options?.position ?? 0;
    const { length } = options ?? {};
    if (length !== undefined && start > Number.MAX_SAFE_INTEGER - length) {
      throw new RangeError('position plus length must not exceed the safe integer range.');
    }
    const end = length === undefined ? Number.MAX_SAFE_INTEGER : start + length;
    let offset = start;
    return new ReadableStream({
      pull: async (controller) => {
        options?.signal?.throwIfAborted();
        const wanted = Math.min(streamChunkSize, end - offset);
        if (wanted <= 0) {
          controller.close();
          return;
        }
        const chunk = await this._channel.request({
          root: this._root,
          op: 'readFileRange',
          path,
          position: offset,
          length: wanted,
        });
        options?.signal?.throwIfAborted();
        if (chunk.byteLength > 0) {
          controller.enqueue(chunk);
          offset += chunk.byteLength;
        }
        if (chunk.byteLength < wanted) {
          controller.close();
        }
      },
    });
  }

  protected async readFileRaw(path: string): Promise<Uint8Array<ArrayBuffer>> {
    return this._channel.request({ root: this._root, op: 'readFile', path });
  }

  protected async mkdirSingle(path: string): Promise<void> {
    await this._channel.request({ root: this._root, op: 'mkdir', path });
  }
}

/**
 * The sources a person chose on the host for an import, as the importer asks
 * about them (W7.4): one directory's rows, or a preview of one file, by the
 * opaque grant the host minted. Paths are relative to the source; the host
 * resolves them (I6).
 *
 * @public
 */
export class NodeFsImportSources {
  private readonly _channel: NodeFsChannel;

  /** @param channel - Shared connection to the host. */
  public constructor(channel: NodeFsChannel) {
    this._channel = channel;
  }

  /**
   * One page of one directory of a granted source.
   *
   * @param grant - The source's grant.
   * @param path - The directory inside it, `''` for the source itself.
   * @param offset - Rows of the directory already read.
   * @returns A bounded page of rows (name, kind, size, modification time), and whether more follow.
   */
  public async list(
    grant: string,
    path: string,
    offset = 0,
  ): Promise<Readonly<{ rows: NodeFsImportSourceRow[]; more: boolean }>> {
    return this._channel.request({ op: 'importSourceList', grant, path, offset });
  }

  /**
   * The first bytes of one file of a granted source.
   *
   * @param grant - The source's grant.
   * @param path - The file inside it.
   * @param maximumBytes - The most bytes answered.
   * @returns The bytes.
   */
  public async read(grant: string, path: string, maximumBytes: number): Promise<Uint8Array<ArrayBuffer>> {
    /* A range per reply, so a preview of any size crosses in bounded frames. */
    const parts: Array<Uint8Array<ArrayBuffer>> = [];
    let position = 0;
    while (position < maximumBytes) {
      // oxlint-disable-next-line no-await-in-loop -- a file is read one range after another.
      const part = await this._channel.request({
        op: 'importSourceRead',
        grant,
        path,
        position,
        maximumBytes: Math.min(maximumImportSourceReadBytes, maximumBytes - position),
      });
      if (part.byteLength === 0) {
        break;
      }
      parts.push(part);
      position += part.byteLength;
    }
    const bytes = new Uint8Array(position);
    let offset = 0;
    for (const part of parts) {
      bytes.set(part, offset);
      offset += part.byteLength;
    }
    return bytes;
  }
}
