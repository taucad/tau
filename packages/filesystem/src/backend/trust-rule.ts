/**
 * The trust rule (E1b; Tau Brain `research/filesystem-speed-unified-design.md`, End state A: "Trust rule", the reader
 * protocol and the comparison), and the reads and checks built on it: a root's trusted entries, a measure, the flagged
 * paths, and a tree write's precondition answered from rows.
 *
 * A path's row answers for its bytes, with no read, only when all of these hold:
 * 1. **This root:** the root's `root-id` is the one the rows are keyed by, read before and after.
 * 2. **No unmarked writer can have written** ({@link noUnmarkedWriter}): both canaries of the table's epoch, every held
 *    owner lock a registered realm's, the unmarked lock free.
 * 3. **The row is current:** at the table's epoch, no open mark names its path or an ancestor, no newer row was
 *    recorded while the rule read, not flagged, not a tombstone, and no ancestor's tombstone is newer.
 * 4. **Stat identical:** the provider's size and mtime equal the row's.
 *
 * Rules 1 and 2 are read after the stat pass and again before every answer, each time at the epoch the rows are
 * judged at. The rows, open marks, version and epoch are one snapshot, read in one transaction after the stat pass; a
 * path that a mark open before the stat pass names, and that no mark names at the snapshot, was recorded while the
 * rule read (`newer-row`). Every small read is under the table's deadline, and a table that misses it trusts nothing;
 * the snapshot is not, since a table that answered in time is only slow on a large root (a snapshot of 20,000 rows took
 * 0.66 to 0.86 s in Chromium, measured), never stuck. The caller's signal lets go of any of them.
 *
 * Trusted means the row is current, not that it holds every id (ruling 20): a caller that needs an id the row lacks
 * measures. Nothing here is reached unless the trust switch is on for the provider's realm ({@link trustContextOf}).
 *
 * @module
 */
import { sha256Bytes } from '@taucad/utils/hash';
import { joinRelativePath } from '@taucad/utils/path';
import type { FileSystemProvider } from '#types.js';
import { isNotFoundError } from '#workspace-errors.js';
import { workerTimings } from '#worker-timings.js';
import { mapConcurrent } from '#concurrency.js';
import { rootOf, trustBindingOf } from '#write-seam.js';
import type { BoundProvider, TrustLayout } from '#write-seam.js';
import type { ExpectedFileCheck, RowAnswers } from '#tree-write.js';
import { noUnmarkedWriter } from '#backend/canary.js';
import { isTombstone, keyedPath, readRootId, withinTrustDeadline } from '#backend/trust-table.js';
import type {
  MeasuredRecord,
  PathKey,
  RowFlag,
  RowIds,
  TrustMark,
  TrustRow,
  TrustSnapshot,
  TrustTable,
} from '#backend/trust-table.js';
import { engineOf, trustEnabled } from '#backend/trust-switch.js';
import type { TrustMode } from '#backend/trust-switch.js';

/**
 * Why a path is not trusted, so it is measured:
 * - `other-root`: rule 1 failed, the root's `root-id` is not the table's;
 * - `unmarked-writer`: rule 2 failed, an unmarked writer can have written (a canary missing, an owner lock with no
 *   registration, the unmarked lock held);
 * - `marked`: an open mark names the path or an ancestor;
 * - `newer-row`: the path's row is newer than the version the tab read;
 * - `flagged`: the row is flagged as possibly incomplete, and never trusted;
 * - `tombstone`: the row records a removal, so it holds no file;
 * - `epoch`: the row is from another epoch;
 * - `stat`: the provider's size or mtime differs from the row's;
 * - `no-row`: the path has no row;
 * - `no-ids`: the row carries no ids (an E1a row, ruling 6).
 *
 * @public
 */
export type UntrustReason =
  | 'other-root'
  | 'unmarked-writer'
  | 'marked'
  | 'newer-row'
  | 'flagged'
  | 'tombstone'
  | 'epoch'
  | 'stat'
  | 'no-row'
  | 'no-ids';

/**
 * One path the rule trusts: its row's stat and ids, at the row's version. Trusted means the row is current, not that
 * it holds every id: a caller that needs an id the row lacks measures the path. The path is a view path, of a file
 * only, never keyed or folded. No mode: trust is OPFS-only for now, and OPFS reports none.
 *
 * @public
 */
export type TrustedEntry = Readonly<{
  path: string;
  size: number;
  mtimeMs: number;
  version: number;
  ids: RowIds;
}>;

/**
 * The rule's answer for a root: the paths it trusts and why each other path is not, at the epoch and root version it
 * read them in one transaction. Every path is a view path, of a file only, never keyed or folded.
 *
 * @public
 */
export type TrustAnswer = Readonly<{
  epoch: number;
  version: number;
  trusted: readonly TrustedEntry[];
  untrusted: ReadonlyArray<Readonly<{ path: string; reason: UntrustReason }>>;
}>;

/**
 * A path recovery flagged to the person (ruling 4): the fact and its read API only; the surface and the person's
 * choice are a named follow-up. `kept` says whether a staged copy is kept for it.
 *
 * @public
 */
export type FlaggedPath = Readonly<{
  path: string;
  reason: RowFlag['reason'];
  kept: boolean;
}>;

/**
 * What a measure read of one path, a view path of a file, never keyed or folded: its stat, read twice and equal, and
 * both ids it hashed, with whether its row was recorded. No `stat` means the path holds no file, and then it has no
 * ids.
 *
 * @public
 */
export type MeasuredFile = Readonly<
  | {
      path: string;
      stat: Readonly<{ size: number; mtimeMs: number }>;
      ids: Readonly<Required<{ blobOid: string; sha256: string }>>;
      recorded: boolean;
    }
  | { path: string; stat?: undefined; ids?: undefined; recorded: boolean }
>;

/** What the rule reads files and canaries through: a bound provider, whose paths start at the storage root. @internal */
export type TrustStore = BoundProvider;

/** What the rule reads a realm's environment from: the worker's user agent, and whether it has Web Locks. @internal */
export type TrustEnvironment = Readonly<{ userAgent: string | undefined; webLocks: boolean }>;

const realmEnvironment = (): TrustEnvironment => {
  const { navigator } = globalThis as { navigator?: { userAgent?: string; locks?: unknown } };
  return { userAgent: navigator?.userAgent, webLocks: navigator?.locks !== undefined };
};

let environment: () => TrustEnvironment = realmEnvironment;

/**
 * Read the realm's engine and Web Locks another way (a test's engine), until the returned function puts them back.
 *
 * @internal
 * @param override - The environment.
 * @returns What restores the realm's own.
 */
export const overrideTrustEnvironment = (override: () => TrustEnvironment): (() => void) => {
  const previous = environment;
  environment = override;
  return () => {
    environment = previous;
  };
};

/** What the rule needs of a provider whose realm has trust on: its table, its store and its row key. @internal */
export type TrustContext = Readonly<{
  table: TrustTable;
  store: TrustStore;
  key: PathKey;
  layout: TrustLayout;
  storageRootKey: string;
}>;

/**
 * The trust switch applied to one provider: its context while trust is on for its realm (the option `on`, an engine
 * the table allows, a trusted registration, which is what binds the table, and Web Locks), else `undefined`.
 *
 * @internal
 * @param provider - A provider, or a registry view of one.
 * @param mode - The `trust` option.
 * @returns The context, or `undefined` while trust is off.
 */
export const trustContextOf = (
  provider: Parameters<typeof trustBindingOf>[0],
  mode: TrustMode,
): TrustContext | undefined => {
  if (mode !== 'on') {
    return undefined;
  }
  const bound = trustBindingOf(provider);
  const { userAgent, webLocks } = environment();
  /* A realm whose registration was not trusted is bound without the table (`OPFSProvider._register`). */
  const table = bound?.table;
  if (
    bound === undefined ||
    table === undefined ||
    !trustEnabled({ mode, engine: engineOf(userAgent), registered: true, webLocks })
  ) {
    return undefined;
  }
  return { table, store: bound.provider, key: bound.key, layout: bound.layout, storageRootKey: bound.storageRootKey };
};

const trimmed = (path: string): string => path.replaceAll(/^\/+|\/+$/gu, '');

/** One file the stat pass found: its view path, its keyed provider path, and its size and mtime. @internal */
export type RuleFile = Readonly<{ path: string; keyed: string; size: number; mtimeMs: number }>;

/**
 * What open marks name, indexed so a file is judged by walking its own ancestors, not every mark (finding 4: 20,000
 * files against a 20,000-path mark took 6.7 s scanned pairwise).
 *
 * @internal
 */
export type MarkIndex = Readonly<{ named: ReadonlySet<string>; whole: boolean }>;

/**
 * Index open marks by every path and prefix they name; a `''` prefix names the whole root.
 *
 * @internal
 * @param marks - The open marks.
 * @returns The index.
 */
export const indexMarks = (marks: readonly TrustMark[]): MarkIndex => {
  const named = new Set<string>();
  let whole = false;
  for (const { paths, prefixes } of marks) {
    for (const path of paths) {
      named.add(path);
    }
    for (const prefix of prefixes) {
      if (prefix === '') {
        whole = true;
      }
      named.add(prefix);
    }
  }
  return { named, whole };
};

/**
 * Whether an open mark names a keyed path or an ancestor of it, by a path or a prefix.
 *
 * @internal
 * @param index - The marks, indexed.
 * @param keyed - A keyed path.
 * @returns Whether a mark names it.
 */
export const markNames = ({ named, whole }: MarkIndex, keyed: string): boolean => {
  if (whole || named.has(keyed)) {
    return true;
  }
  for (let at = keyed.lastIndexOf('/'); at > 0; at = keyed.lastIndexOf('/', at - 1)) {
    if (named.has(keyed.slice(0, at))) {
      return true;
    }
  }
  return false;
};

/** Whether a removal of an ancestor of `keyed` was recorded after `row`: the file it describes was removed since. */
const ancestorRemoved = (rows: ReadonlyMap<string, TrustRow>, keyed: string, row: TrustRow): boolean => {
  for (let at = keyed.lastIndexOf('/'); at > 0; at = keyed.lastIndexOf('/', at - 1)) {
    const ancestor = rows.get(keyed.slice(0, at));
    if (ancestor !== undefined && isTombstone(ancestor) && ancestor.version > row.version) {
      return true;
    }
  }
  return false;
};

/** Whether a row carries an id; one that does not (an E1a row, ruling 6) means "measure". */
const hasIds = (row: TrustRow): boolean => row.ids?.blobOid !== undefined || row.ids?.sha256 !== undefined;

/** One path's verdict: its row when trusted, else why not. */
type Verdict = Readonly<{ row: TrustRow; reason?: undefined } | { row?: undefined; reason: UntrustReason }>;

/** What the rule read of a root: its rows by keyed path, the marks open before the stat pass and at the snapshot. */
type RuleRead = Readonly<{
  rows: ReadonlyMap<string, TrustRow>;
  marks: MarkIndex;
  /** The marks open before the stat pass: a path one names that no mark names at the snapshot was recorded since. */
  earlier: MarkIndex;
  epoch: number;
}>;

/** Rules 3 and 4 for one file, against what the rule read. */
const verdictOf = (file: RuleFile, { rows, marks, earlier, epoch }: RuleRead): Verdict => {
  if (markNames(marks, file.keyed)) {
    return { reason: 'marked' };
  }
  if (markNames(earlier, file.keyed)) {
    return { reason: 'newer-row' };
  }
  const row = rows.get(file.keyed);
  if (row === undefined) {
    return { reason: 'no-row' };
  }
  if (row.flag !== undefined) {
    return { reason: 'flagged' };
  }
  if (isTombstone(row) || ancestorRemoved(rows, file.keyed, row)) {
    return { reason: 'tombstone' };
  }
  if (row.epoch !== epoch) {
    return { reason: 'epoch' };
  }
  if (row.size !== file.size || row.mtimeMs !== file.mtimeMs) {
    return { reason: 'stat' };
  }
  return hasIds(row) ? { row } : { reason: 'no-ids' };
};

/**
 * Settle a table read, or reject with the caller's abort: a stuck read is let go when the caller gives up.
 *
 * @param read - The read.
 * @param signal - The caller's signal.
 * @returns What it resolves to.
 */
const abortable = async <Result>(read: Promise<Result>, signal: AbortSignal | undefined): Promise<Result> => {
  if (signal === undefined) {
    return read;
  }
  signal.throwIfAborted();
  let abort: () => void = () => undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    abort = () => {
      reject(signal.reason as Error);
    };
    signal.addEventListener('abort', abort, { once: true });
  });
  try {
    return await Promise.race([read, aborted]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
};

/** The table's epoch, or `undefined` with no `origin` record. */
const epochOf = async (table: TrustTable, signal?: AbortSignal): Promise<number | undefined> =>
  withinTrustDeadline(async () => {
    const origin = await abortable(table.origin(), signal);
    return origin?.epoch;
  });

/**
 * A root's id, read without making one, under the table's deadline: what its rows are keyed by.
 *
 * @internal
 * @param context - The provider's trust context.
 * @param root - The root's provider path.
 * @returns The id, or `undefined` when the root has none.
 */
export const rootIdOf = async (context: TrustContext, root: string): Promise<string | undefined> =>
  withinTrustDeadline(async (signal) =>
    readRootId({
      provider: context.store,
      lockName: `tau-fs-root-id:${context.storageRootKey}/${root}`,
      root,
      create: false,
      signal,
    }),
  );

/**
 * Rules 1 and 2, read now, at the epoch the rows are judged at: the root's id is still `keyedAs`, no unmarked writer can
 * have written, and the epoch is still `epoch`. Without the last, a reset that lands after the epoch was read plants a
 * new canary, rule 2 holds again, and a row recorded before an unmarked write would be judged at its old epoch.
 *
 * @internal
 * @param context - The provider's trust context.
 * @param at - The root's provider path, the root id the rows were read under (`keyedAs`), and the epoch noted.
 * @returns Whether all three hold.
 */
export const rulesHold = async (
  context: TrustContext,
  { root, keyedAs, epoch, signal }: Readonly<{ root: string; keyedAs: string; epoch: number; signal?: AbortSignal }>,
): Promise<boolean> => {
  try {
    /* Rules 1 and 2 at once (E1b-2P): two reads of now, both of which must hold, rule 2 under the table's deadline
     * like rule 1 (one that misses it trusts nothing). The epoch is read only after rule 2 answered: rule 2 can hold
     * again once a reset planted its canary, and only an epoch read after it sees the reset. */
    const [id, unmarkedFree] = await Promise.all([
      rootIdOf(context, root),
      withinTrustDeadline(async () =>
        abortable(noUnmarkedWriter({ table: context.table, store: context.store }), signal),
      ),
    ]);
    return id === keyedAs && unmarkedFree && (await epochOf(context.table, signal)) === epoch;
  } catch (error) {
    if (signal?.aborted === true) {
      throw error;
    }
    console.warn('[filesystem] Rules 1 and 2 could not be read; nothing is trusted.', error);
    return false;
  }
};

const allUntrusted = (
  files: readonly RuleFile[],
  reason: UntrustReason,
  at: Readonly<{ epoch: number; version: number }>,
): TrustAnswer => ({ ...at, trusted: [], untrusted: files.map(({ path }) => ({ path, reason })) });

/**
 * The trust rule over one root, in the design's order: the root's id, the epoch and the open marks; the stat pass
 * (`files`); rules 1 and 2 at that epoch; one snapshot of the rows, marks, version and epoch; every file judged by
 * rules 3 and 4; and rules 1 and 2 read again before the answer. A table that cannot be read trusts nothing; the
 * caller's `signal` lets go of a read that does not answer.
 *
 * @internal
 * @param input - The provider's trust context, the root's provider path, the stat pass, which lists the files to
 *   judge, and the caller's signal.
 * @returns The rule's answer, at the snapshot's version.
 */
export const trustAnswer = async ({
  context,
  root,
  files,
  signal,
}: Readonly<{
  context: TrustContext;
  root: string;
  files: () => Promise<readonly RuleFile[]>;
  signal?: AbortSignal;
}>): Promise<TrustAnswer> => {
  const { table } = context;
  let id: string | undefined;
  let epoch: number | undefined;
  let earlier: TrustMark[] = [];
  try {
    [id, epoch] = await Promise.all([rootIdOf(context, root), epochOf(table, signal)]);
    if (id !== undefined) {
      const rootId = id;
      earlier = await withinTrustDeadline(async () => abortable(table.marks(rootId), signal));
    }
  } catch (error) {
    signal?.throwIfAborted();
    console.warn('[filesystem] The trust table could not be read; nothing is trusted.', error);
    return allUntrusted(await files(), 'unmarked-writer', { epoch: epoch ?? 0, version: 0 });
  }
  const listed = await files();
  if (id === undefined) {
    return allUntrusted(listed, 'other-root', { epoch: epoch ?? 0, version: 0 });
  }
  const at = { root, keyedAs: id, epoch: epoch ?? -1, ...(signal === undefined ? {} : { signal }) };
  if (epoch === undefined || !(await rulesHold(context, at))) {
    return allUntrusted(listed, 'unmarked-writer', { epoch: epoch ?? 0, version: 0 });
  }
  let snapshot: TrustSnapshot;
  try {
    /* Not under the deadline: the table answered in time, so a large root's rows are slow, not stuck. */
    snapshot = await abortable(table.snapshot(id), signal);
  } catch (error) {
    signal?.throwIfAborted();
    console.warn('[filesystem] The trust table could not be read; nothing is trusted.', error);
    return allUntrusted(listed, 'unmarked-writer', { epoch, version: 0 });
  }
  const { version } = snapshot;
  if (snapshot.epoch !== epoch) {
    return allUntrusted(listed, 'epoch', { epoch, version });
  }
  const read: RuleRead = {
    rows: new Map(snapshot.rows.map((row) => [row.path, row])),
    marks: indexMarks(snapshot.marks),
    earlier: indexMarks(earlier),
    epoch,
  };
  const trusted: TrustedEntry[] = [];
  const untrusted: Array<Readonly<{ path: string; reason: UntrustReason }>> = [];
  for (const file of listed) {
    const verdict = verdictOf(file, read);
    if (verdict.row === undefined) {
      untrusted.push({ path: file.path, reason: verdict.reason });
    } else {
      const { size, mtimeMs, version: rowVersion, ids } = verdict.row;
      trusted.push({ path: file.path, size, mtimeMs, version: rowVersion, ids: ids! });
    }
  }
  /* Rules 1 and 2 again, at the same epoch, before the answer: an unmarked writer or a reset seen now voids it whole. */
  if (trusted.length > 0 && !(await rulesHold(context, at))) {
    return allUntrusted(listed, 'unmarked-writer', { epoch, version });
  }
  return { epoch, version, trusted, untrusted };
};

const hex = (bytes: ArrayBuffer): string =>
  [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, '0')).join('');

/**
 * A file's git blob id: the SHA-1 of `blob <length>\0` and its bytes.
 *
 * @internal
 * @param content - The file's bytes.
 * @returns The 40-hex blob id.
 */
export const gitBlobOid = async (content: Uint8Array<ArrayBuffer>): Promise<string> => {
  const header = new TextEncoder().encode(`blob ${String(content.byteLength)}\0`);
  const framed = new Uint8Array(header.byteLength + content.byteLength);
  framed.set(header);
  framed.set(content, header.byteLength);
  return hex(await crypto.subtle.digest('SHA-1', framed));
};

/** A provider path's size and mtime, or `undefined` when it holds no file. */
const fileStat = async (
  provider: Pick<FileSystemProvider, 'stat'>,
  path: string,
): Promise<Readonly<{ size: number; mtimeMs: number }> | undefined> => {
  try {
    const stat = await provider.stat(path);
    return stat.type === 'file' ? { size: stat.size, mtimeMs: stat.mtimeMs } : undefined;
  } catch (error) {
    if (isNotFoundError(error) || (error as { code?: unknown }).code === 'ENOTDIR') {
      return undefined;
    }
    throw error;
  }
};

/** How many files a measure reads and hashes at once. */
const measureConcurrency = 4;

/** How many times a measure reads a file that keeps changing under it before it gives up. */
const measureAttempts = 3;

/**
 * What a measure of one file found: its stat read twice and equal around one read, and both ids of those bytes; no
 * stat when it holds no file. Throws `EAGAIN` when a writer kept changing it.
 */
const readSteady = async (
  provider: Pick<FileSystemProvider, 'stat' | 'readFile'>,
  path: string,
  signal: AbortSignal | undefined,
): Promise<
  Readonly<{
    stat?: Readonly<{ size: number; mtimeMs: number }>;
    ids?: Required<RowIds>;
  }>
> => {
  for (let attempt = 0; attempt < measureAttempts; attempt += 1) {
    signal?.throwIfAborted();
    // oxlint-disable-next-line no-await-in-loop -- a measure that saw the file change reads it again.
    const first = await fileStat(provider, path);
    if (first === undefined) {
      return {};
    }
    let content: Uint8Array<ArrayBuffer>;
    try {
      // oxlint-disable-next-line no-await-in-loop -- as above.
      content = await provider.readFile(path);
    } catch (error) {
      if (isNotFoundError(error)) {
        continue;
      }
      throw error;
    }
    /* A caller that gave up while the bytes were read gets no hash of them, and no record. */
    signal?.throwIfAborted();
    // oxlint-disable-next-line no-await-in-loop -- as above.
    const second = await fileStat(provider, path);
    if (second?.size === first.size && second.mtimeMs === first.mtimeMs && content.byteLength === first.size) {
      // oxlint-disable-next-line no-await-in-loop -- as above.
      const [blobOid, sha256] = await Promise.all([gitBlobOid(content), sha256Bytes(content)]);
      return { stat: first, ids: { blobOid, sha256 } };
    }
  }
  throw Object.assign(new Error(`EAGAIN: '${path}' kept changing while it was measured`), { code: 'EAGAIN' });
};

/**
 * Measure files by the reader protocol: note the table's epoch and each path's row version, stat, read and hash, stat
 * again and require it equal; then record every measure in one transaction, which keeps only those whose epoch, row
 * version and marks still allow it. A table that refuses the record (its `recordMeasured` is not built) refuses each,
 * counted, and the measure is answered all the same.
 *
 * @internal
 * @param input - The provider's trust context, the root, what reads the files, each file's view and provider path,
 *   and the caller's signal.
 * @returns What each measure found, in order.
 */
export const measureFiles = async ({
  context,
  root,
  read,
  files,
  signal,
}: Readonly<{
  context: TrustContext;
  root: string;
  read: Pick<FileSystemProvider, 'stat' | 'readFile'>;
  files: ReadonlyArray<Readonly<{ path: string; providerPath: string }>>;
  signal?: AbortSignal;
}>): Promise<MeasuredFile[]> => {
  const { table } = context;
  const id = await rootIdOf(context, root).catch(() => undefined);
  const epoch = id === undefined ? undefined : await epochOf(table).catch(() => undefined);
  /* A few files at a time, so a measure of many large files never holds all their bytes at once; in order. */
  const measured = await mapConcurrent(files, measureConcurrency, async ({ path, providerPath }) => {
    const keyed = keyedPath(context.key, providerPath);
    const row =
      id === undefined || epoch === undefined
        ? undefined
        : await withinTrustDeadline(async () => table.row(id, keyed)).catch(() => undefined);
    const found = await readSteady(read, providerPath, signal);
    const record: MeasuredRecord | undefined =
      id === undefined || epoch === undefined || found.stat === undefined
        ? undefined
        : {
            token: { root: id, path: keyed, epoch, version: row?.version },
            stat: found.stat,
            ids: found.ids!,
          };
    return { path, found, record };
  });
  const records = measured.flatMap(({ record }) => (record === undefined ? [] : [record]));
  let kept: readonly boolean[] = records.map(() => false);
  if (records.length > 0 && table.recordMeasured !== undefined) {
    signal?.throwIfAborted();
    try {
      /* The deadline's signal and the caller's together: once either aborts, no row of this measure commits. */
      kept = await withinTrustDeadline(async (deadline) =>
        table.recordMeasured!({
          records,
          signal: signal === undefined ? deadline : AbortSignal.any([deadline, signal]),
        }),
      );
    } catch (error) {
      signal?.throwIfAborted();
      console.warn('[filesystem] A measure could not be recorded; its paths are measured again next time.', error);
    }
  }
  for (const recorded of kept) {
    if (!recorded) {
      workerTimings.count('trust.measure-refused');
    }
  }
  let next = 0;
  return measured.map(({ path, found, record }): MeasuredFile => {
    const recorded = record === undefined ? false : kept[next++] === true;
    return found.stat === undefined ? { path, recorded } : { path, stat: found.stat, ids: found.ids!, recorded };
  });
};

/**
 * The paths recovery flagged as possibly incomplete under a view's base (ruling 4): the fact only. A path is spelled
 * as its row keys it, which is the view path on an engine that keeps every spelling apart.
 *
 * @internal
 * @param input - The provider's trust context, the root, the view's provider base path, and the caller's signal.
 * @returns Each flagged path, its reason, and whether a staged copy is kept for it.
 */
export const flaggedPaths = async ({
  context,
  root,
  base,
  signal,
}: Readonly<{ context: TrustContext; root: string; base: string; signal?: AbortSignal }>): Promise<FlaggedPath[]> => {
  const id = await rootIdOf(context, root);
  if (id === undefined) {
    return [];
  }
  const rows = await abortable(context.table.rows(id), signal);
  const prefix = trimmed(keyedPath(context.key, base));
  return rows.flatMap(({ path, flag }) => {
    if (flag === undefined || (prefix !== '' && path !== prefix && !path.startsWith(`${prefix}/`))) {
      return [];
    }
    return [
      {
        path: prefix === '' ? path : path.slice(prefix.length + 1),
        reason: flag.reason,
        kept: flag.staged !== undefined,
      },
    ];
  });
};

/** Whether a trusted row's ids are those of `content`, by whichever id the row holds. */
const sameIds = async (ids: RowIds, content: Uint8Array<ArrayBuffer>): Promise<boolean> =>
  ids.sha256 === undefined ? ids.blobOid === (await gitBlobOid(content)) : ids.sha256 === (await sha256Bytes(content));

/**
 * A tree write's precondition answered from trusted rows, on the authority route only (ruling 7: the bare-provider
 * route never asks). `answer` judges each check whose path is expected to hold a file, on a provider whose realm has
 * trust on and which keeps no file mode (rows hold none): a trusted row answers whether the file is the one expected,
 * by its ids, and any other path is left to be measured. `holds` reads rules 1 and 2 again, under the token, after
 * the precondition and before the write: when it fails, the paths answered from rows are measured.
 *
 * @internal
 * @param mode - The `trust` option.
 * @returns The answers, or `undefined` while trust is off.
 */
export const rowAnswers = (mode: TrustMode): RowAnswers | undefined => {
  if (mode !== 'on') {
    return undefined;
  }
  const asked: Array<Readonly<{ context: TrustContext; root: string; id: string; epoch: number }>> = [];
  const answerGroup = async (
    context: TrustContext,
    root: string,
    group: ReadonlyArray<
      Readonly<{
        index: number;
        check: ExpectedFileCheck;
        content: Uint8Array<ArrayBuffer>;
      }>
    >,
  ): Promise<Array<readonly [number, boolean]>> => {
    const { table } = context;
    const id = await rootIdOf(context, root);
    const epoch = id === undefined ? undefined : await epochOf(table);
    if (id === undefined || epoch === undefined || !(await rulesHold(context, { root, keyedAs: id, epoch }))) {
      return [];
    }
    const keyed = group.map(({ check }) => keyedPath(context.key, trimmed(check.path)));
    const rowsOf = async (): Promise<Map<string, TrustRow>> => {
      const rows = await Promise.all(keyed.map(async (path) => withinTrustDeadline(async () => table.row(id, path))));
      return new Map(rows.filter((row) => row !== undefined).map((row) => [row.path, row]));
    };
    const before = await rowsOf();
    const stats = await Promise.all(group.map(async ({ check }) => fileStat(check.provider, check.path)));
    const marks = await withinTrustDeadline(async () => table.marks(id));
    const after = await rowsOf();
    if ((await epochOf(table)) !== epoch) {
      return [];
    }
    asked.push({ context, root, id, epoch });
    /* A path whose row moved between the two reads was recorded meanwhile: it is judged as a mark names it. */
    const moved = keyed.filter((path) => before.get(path)?.version !== after.get(path)?.version);
    const read: RuleRead = {
      rows: after,
      marks: indexMarks([
        ...marks,
        { root: id, realm: '', sequence: -1, paths: moved, prefixes: [], origin: 'edit', version: 0 },
      ]),
      earlier: indexMarks([]),
      epoch,
    };
    const answered = await Promise.all(
      group.map(async ({ index, content }, position) => {
        const stat = stats[position];
        if (stat === undefined) {
          return undefined;
        }
        const verdict = verdictOf({ path: keyed[position]!, keyed: keyed[position]!, ...stat }, read);
        return verdict.row === undefined ? undefined : ([index, await sameIds(verdict.row.ids!, content)] as const);
      }),
    );
    return answered.filter((entry) => entry !== undefined);
  };
  return {
    answer: async (checks) => {
      const groups = new Map<
        string,
        {
          context: TrustContext;
          root: string;
          members: Array<{
            index: number;
            check: ExpectedFileCheck;
            content: Uint8Array<ArrayBuffer>;
          }>;
        }
      >();
      const contexts = new Map<unknown, TrustContext | undefined>();
      for (const [index, check] of checks.entries()) {
        const { expected } = check;
        if ('absent' in expected || check.provider.getFileMode !== undefined) {
          continue;
        }
        if (!contexts.has(check.provider)) {
          contexts.set(check.provider, trustContextOf(check.provider, mode));
        }
        const context = contexts.get(check.provider);
        const root = context === undefined ? undefined : rootOf(context.layout, check.path);
        if (context === undefined || root === undefined) {
          continue;
        }
        const key = `${context.storageRootKey}\u0000${root}`;
        const group = groups.get(key) ?? { context, root, members: [] };
        group.members.push({ index, check, content: expected.content });
        groups.set(key, group);
      }
      const answers = Array.from<boolean | undefined>({
        length: checks.length,
      });
      for (const { context, root, members } of groups.values()) {
        try {
          // oxlint-disable-next-line no-await-in-loop -- one root's reads at a time.
          for (const [index, unchanged] of await answerGroup(context, root, members)) {
            answers[index] = unchanged;
          }
        } catch (error) {
          console.warn('[filesystem] A precondition could not be answered from rows; it is measured.', error);
        }
      }
      return answers;
    },
    holds: async () => {
      for (const { context, root, id, epoch } of asked) {
        // oxlint-disable-next-line no-await-in-loop -- each root's rules in turn.
        if (!(await rulesHold(context, { root, keyedAs: id, epoch }))) {
          return false;
        }
      }
      return true;
    },
  };
};

/**
 * Each file under a view's base that the stat pass lists, keyed for the rows: `entries` are view paths with their
 * size and mtime.
 *
 * @internal
 * @param context - The provider's trust context.
 * @param base - The view's provider base path.
 * @param entries - The stat pass's files.
 * @returns The files to judge.
 */
export const ruleFiles = (
  context: TrustContext,
  base: string,
  entries: ReadonlyArray<Readonly<{ path: string; size: number; mtimeMs: number }>>,
): RuleFile[] =>
  entries.map(({ path, size, mtimeMs }) => ({
    path,
    keyed: keyedPath(context.key, trimmed(joinRelativePath(base, path))),
    size,
    mtimeMs,
  }));
