/**
 * The trust table's rows, marks and registration (STO-25 E1a sub-lane 2; Tau Brain
 * `research/filesystem-speed-unified-design.md`, End state A: "Where it lives", the writer protocol's mark and record,
 * and registration).
 *
 * One IndexedDB database, `tau-fs-trust`, with five stores:
 * - `rows`, keyed by root id and path: what a writer last recorded for a file (size, mtime, the root's version, the
 *   origin's epoch, the write's origin).
 * - `marks`, keyed by root id, realm and sequence: the paths, or directory prefixes, a lock set is about to write, and
 *   the root's version when it opened. A mark stays open until its writer records, and a record removes its paths from
 *   every older mark. A mark left open is the realm's debt: its paths are not to be trusted until they are measured.
 * - `realms`, keyed by owner id: the protocol each realm speaks.
 * - `origin`, one record: the epoch, the table's protocol and the row key chosen at registration.
 * - `roots`, keyed by root id: the root's version counter, raised by each record, and the root's `treeWrite` row while
 *   a tree write is open on it. Each mark of a tree write commits only if that row's generation and owner realm are
 *   the write's own (sub-lane 4). Opening the row and raising its generation are E4c's.
 *
 * Nothing here is trusted yet: E1b reads the rows. The canary, the unmarked lock and the reset, which raises the epoch,
 * are `backend/canary.ts` (sub-lane 3).
 *
 * A root's id is `<root>/.tau/index/root-id`, made once. OPFS has no exclusive create, so a realm that finds none makes
 * it under the Web Lock `tau-fs-root-id:<storage root>/<root>`.
 *
 * @module
 */
import { checkoutIdSchema, treeIdSchema } from '@taucad/project-core/checkout-id';
import type { CheckoutId, TreeId } from '@taucad/project-core/checkout-id';
import { revisionId } from '@taucad/project-core/revision-id';
import type { RevisionId } from '@taucad/project-core/revision-id';
import { randomUuid } from '@taucad/utils/id';
import { joinRelativePath } from '@taucad/utils/path';
import type { FileSystemProvider } from '#types.js';
import { isNotFoundError } from '#workspace-errors.js';

/** The protocol this build speaks. A table whose protocol is newer marks nothing for it (P17). @internal */
export const trustProtocol = 1;

/**
 * How long a mark or record may take before the writer stops waiting for it (the design's provisional table deadline).
 * Expiry only ever removes trust: a mark that completes late is left open, as debt.
 *
 * @internal
 */
export const trustDeadlineMilliseconds = 1000;

/**
 * Where a write came from: a person's or an agent's edit, a tree write (by its id and the generation it holds), or the
 * removal of the whole root. A tree write's origin rides on its changeset (`tree-write.ts`); the seam marks it only for
 * the `treeWrite` row's owner at its generation.
 *
 * @internal
 */
export type WriteOrigin = 'edit' | 'remove-root' | Readonly<{ treeWrite: string; generation: number }>;

/** How rows, marks and path tokens spell a path: each axis exact, or folded as the engine folds it. @internal */
export type PathKey = Readonly<{ case: 'exact' | 'folded'; normalization: 'exact' | 'folded' }>;

/** The key of an engine that keeps every spelling apart. @internal */
export const exactPathKey: PathKey = { case: 'exact', normalization: 'exact' };

/**
 * A path as a key spells it, for rows and marks: NFC on a folded normalisation axis, lower case on a folded case axis.
 * Lower case alone, so `ß` and `ss`, or `ﬁ` and `fi`, which an engine keeps apart, never share a row.
 *
 * @internal
 * @param key - The key.
 * @param path - A provider path.
 * @returns Its keyed spelling.
 */
export const keyedPath = (key: PathKey, path: string): string => {
  const normalized = key.normalization === 'folded' ? path.normalize('NFC') : path;
  return key.case === 'folded' ? normalized.toLowerCase() : normalized;
};

/**
 * A lock token as a folded key spells it: coarser than {@link keyedPath} (full case folding through upper case), so
 * every spelling an engine may fold onto one file shares a token. Over-folding a token only serialises more.
 *
 * @internal
 * @param key - The fold.
 * @param token - A lock token.
 * @returns Its folded spelling.
 */
export const foldedToken = (key: PathKey, token: string): string => {
  const normalized = key.normalization === 'folded' ? token.normalize('NFC') : token;
  return key.case === 'folded' ? normalized.toUpperCase().toLowerCase() : normalized;
};

/**
 * A root's open tree write: its id, the realm that owns it and the generation it holds. E4c opens it and raises its
 * generation; the seam only reads it.
 *
 * @internal
 */
export type TreeWriteRow = Readonly<{ id: string; owner: string; generation: number }>;

/**
 * Why recovery flagged a path to the person (sub-lane 5): it may hold neither version, so its row is not to be trusted
 * as a record of what was meant. `owner` and `staged` name a staged sibling kept for it, which the sweep keeps until the
 * flag is cleared: by a later record of the path, by its removal, or by the person's choice.
 *
 * @internal
 */
export type RowFlag = Readonly<{ reason: 'possibly-incomplete'; owner?: string; staged?: string }>;

/**
 * A file's raw ids (E1b, ruling 3): its git blob id, its SHA-256, or both, as a write or a measure knew them; never
 * neither. Revisions derives the entry id from them; a row without ids, as every E1a row is, means "measure" (ruling
 * 6).
 *
 * @public
 */
export type RowIds = Readonly<{ blobOid: string; sha256?: string } | { blobOid?: string; sha256: string }>;

/**
 * What a writer read back of one keyed path it recorded (E1b-VI): the ids it carried and the row version its own
 * record stamped.
 *
 * @internal
 */
export type ConfirmedIds = Readonly<{ path: string; ids: RowIds; version: number }>;

/** One recorded file. @internal */
export type TrustRow = Readonly<{
  root: string;
  path: string;
  size: number;
  mtimeMs: number;
  version: number;
  epoch: number;
  origin: string;
  flag?: RowFlag;
  /** The file's raw ids, when its writer or a measure knew them; missing means "measure" (E1b). */
  ids?: RowIds;
  /**
   * The ids a changeset carried for the bytes it wrote, held back until its writer has read those bytes back
   * (E1b-VI, ruling 22): no reader takes them, so the row means "measure" until {@link TrustTable.confirmIds} makes
   * them its `ids`. A writer that dies first, or finds other bytes, leaves the row measuring.
   */
  heldIds?: RowIds;
}>;

/**
 * What a mark says of one path's write beyond its name (sub-lane 5), so recovery can tell what a dead writer left: a
 * staged replace's sibling, by its name in the realm's staging directory, with the new length and SHA-256 it was to
 * hold; a write in place, which may leave the file torn, with its new length; or an append (P28), with the length the
 * file held before it (`prior`) and the length it holds once the append finished (`size`).
 *
 * @internal
 */
export type MarkNote = Readonly<{
  size: number;
  staged?: string;
  sha256?: string;
  inPlace?: true;
  prior?: number;
  /**
   * The table's epoch when the note was written, stamped by {@link TrustTable.note}. Recovery acts on the note (a cut,
   * a completion from a sibling) only while the epoch is still this one: a reset since means a writer the table could not
   * see may have written the path after this write.
   */
  epoch?: number;
}>;

/**
 * What a mark's write does to one keyed path (E1b), written in the mark's transaction, so recovery can tell a dead
 * realm's finished delete from an emptying write.
 *
 * @internal
 */
export type MarkOperation = 'write' | 'replace' | 'append' | 'delete' | 'remove-prefix' | 'mode';

/** One open mark. @internal */
export type TrustMark = Readonly<{
  root: string;
  realm: string;
  sequence: number;
  paths: readonly string[];
  prefixes: readonly string[];
  origin: string;
  /** The root's version when the mark was opened. */
  version: number;
  /** By keyed path, what the writer noted of each write before it made it. */
  notes?: Readonly<Record<string, MarkNote>>;
  /**
   * By keyed path, what the write does to it, written with the mark (E1b). A path with no entry, as on every E1a mark,
   * means "unknown": recovery treats it conservatively.
   */
  operations?: Readonly<Record<string, MarkOperation>>;
}>;

/** What one root's mark names, in keyed paths. @internal */
export type MarkRequest = Readonly<{
  root: string;
  paths: readonly string[];
  prefixes: readonly string[];
  /**
   * By keyed path, what the write does to it, written in the mark's transaction (E1b). A path with no entry means
   * "unknown": recovery treats it conservatively.
   */
  operations?: Readonly<Record<string, MarkOperation>>;
}>;

/** One path's record: its stat, or none when the path holds no file. @internal */
export type RowChange = Readonly<{
  root: string;
  path: string;
  stat?: Readonly<{ size: number; mtimeMs: number }>;
  flag?: RowFlag;
  /** The file's raw ids, when the writer knew them; missing means "measure" (E1b). */
  ids?: RowIds;
  /** Ids the writer has not yet verified against the bytes it wrote: kept as the row's `heldIds` (E1b-VI). */
  heldIds?: RowIds;
  /**
   * The path holds a directory now (E1b): the record writes its removal only over a live file row there (the file it
   * replaced had nothing under it), and otherwise writes nothing, since a row at a directory reads as its subtree's.
   */
  directory?: true;
}>;

/**
 * What a reader noted before its first stat of a path (the reader protocol, E1b): the root, the keyed path, the
 * table's epoch, and the path's row version, `undefined` when it had no row. A measure records only while all three
 * still hold in the recording transaction.
 *
 * @internal
 */
export type MeasureToken = Readonly<{
  root: string;
  path: string;
  epoch: number;
  version: number | undefined;
  /**
   * The root's version the reader noted, when it did: a path it found with no row then records only while no record
   * has raised the root since, so a file made and removed again meanwhile is never recorded as there.
   */
  rootVersion?: number;
}>;

/** What a measure found of one path: its token, the stat it read twice and equal, and the ids it hashed. @internal */
export type MeasuredRecord = Readonly<{
  token: MeasureToken;
  stat: Readonly<{ size: number; mtimeMs: number }>;
  ids: RowIds;
}>;

/**
 * A checkout's last answered comparison (E1b), kept on its root's `roots` record by checkout id: the tree id it
 * answered, at which epoch and root version, the head it compared against, the revision rules' fingerprint (ruling 3)
 * and the ignore context. It holds on a reopen only while every one of them is still so.
 *
 * @public
 */
export type AnsweredRow = Readonly<{
  checkoutId: CheckoutId;
  treeId: TreeId;
  epoch: number;
  /**
   * The root version the tree id was answered at. A measured record ({@link TrustTable.recordMeasured}) does not
   * raise the root version (ruling 19), yet it can store content that changed since the answer (a write no record
   * saw, measured later), so an equal version alone does not show the tree id is current: `entries` must be equal
   * too (ruling 25).
   */
  version: number;
  head: RevisionId | undefined;
  rules: string;
  ignores: string;
  /**
   * A digest of the trusted entries the tree id was computed from (E1b ruling 25): a measured record stores changed
   * content without raising the root version, so the version alone cannot show that an answer went stale. E1b-3
   * computes and compares it; a stored row without it reads as no answered row.
   */
  entries: string;
}>;

/**
 * A root's `roots` record: its version counter, the open tree write's row, and each checkout's answered row by
 * checkout id (E1b; no schema change, ruling 6). Every writer of the record spreads what it read, so a field an
 * older or newer build wrote is kept.
 *
 * @internal
 */
export type RootRecord = Readonly<{
  root: string;
  version: number;
  treeWrite?: TreeWriteRow;
  answered?: Readonly<Partial<Record<CheckoutId, AnsweredRow>>>;
  /** The paths whose rows may be tombstones, so compaction reads those rows only (E1b). */
  tombstones?: readonly string[];
}>;

type OriginRecord = { epoch: number; protocol: number; key?: PathKey; nonce?: string };

/** The epoch, and the nonce a reset named its canary with. @internal */
export type EpochRecord = Readonly<{ epoch: number; nonce?: string }>;

/** What registration chose for this realm. @internal */
export type KeyChoice = Readonly<{
  /** The key rows and marks use: the one recorded in `origin`, or the probe's when none was. */
  key: PathKey;
  /** The fold path tokens take: folded on every axis that a reading folds or that no reading decided. */
  tokens: PathKey;
  /** False when the probe could not run and no key was recorded, or when it disagreed with the recorded one. */
  trusted: boolean;
}>;

/** One root as one transaction read it. @internal */
export type TrustSnapshot = Readonly<{
  rows: TrustRow[];
  marks: TrustMark[];
  version: number;
  epoch: number | undefined;
}>;

/** The table's transactions. @internal */
export type TrustTable = Readonly<{
  /** Write the realm's `realms` row. */
  register: (realm: string) => Promise<void>;
  /**
   * Record the probe's key in `origin` when none is, and say what the realm uses. A new `origin` starts at epoch
   * `floor` (0 by default).
   */
  chooseKey: (probed: PathKey | undefined, floor?: number) => Promise<KeyChoice>;
  /** The origin's epoch; rejects when the table has no `origin` record. */
  epoch: () => Promise<number>;
  /** The origin's epoch and the nonce of its canary (none before the first reset), or `undefined` with no record. */
  origin: () => Promise<EpochRecord | undefined>;
  /**
   * Raise the epoch from `from` by one and commit `nonce`, the canary's, with it; only if it is still `from` and the
   * table speaks this build's protocol.
   */
  raiseEpoch: (from: number, nonce: string, signal?: AbortSignal) => Promise<boolean>;
  /** Whether every owner has a `realms` row at the table's protocol. */
  registered: (owners: readonly string[], signal?: AbortSignal) => Promise<boolean>;
  /**
   * Open one mark per request, in one transaction, for `realm` and its write's `origin`; refused when the table's
   * protocol is newer. It never writes `origin`: only {@link TrustTable.chooseKey} does, with a probed key.
   */
  mark: (
    input: Readonly<{
      realm: string;
      requests: readonly MarkRequest[];
      origin: string;
      /**
       * A tree write's origin: the transaction rejects with {@link TreeWriteRefusedError}, opening no mark, unless
       * every request's root holds a `treeWrite` row of this id and generation that `realm` owns.
       */
      treeWrite?: Exclude<WriteOrigin, string>;
    }>,
  ) => Promise<TrustMark[]>;
  /**
   * In one transaction: raise each root's version, write and remove rows, remove the rows under each prefix, remove
   * the writer's marks, and remove the recorded paths from every other mark of those roots. A record that removes
   * (a tombstone or a prefix) also compacts its root's older tombstones that no open mark is older than. Once `signal`
   * aborts (the deadline passed, and the writer's locks may be gone) the transaction is not opened, and one still open
   * is aborted; one that committed before the abort stays committed. Resolves each raised root's committed version.
   */
  record: (
    input: Readonly<{
      own: readonly TrustMark[];
      rows: readonly RowChange[];
      prefixes: ReadonlyArray<Readonly<{ root: string; prefix: string }>>;
      signal?: AbortSignal;
    }>,
  ) => Promise<ReadonlyMap<string, number> | undefined>;
  /** Remove a root's rows, marks and version; not opened, and aborted while still open, once `signal` aborts. */
  dropRoot: (root: string, signal?: AbortSignal) => Promise<void>;
  /**
   * Add what a writer notes of one keyed path's write to its open mark, stamped with the table's epoch; rejects when the
   * mark is gone.
   */
  note: (input: Readonly<{ mark: TrustMark; path: string; note: MarkNote; signal?: AbortSignal }>) => Promise<void>;
  /**
   * Recover an open mark (sub-lane 5), in one transaction: write or remove each row, unless the path's row is newer
   * than the mark (a later writer recorded it); remove the rows under each prefix; remove `settled` paths and prefixes
   * from the mark, and the mark once it names nothing. Resolves `false`, writing nothing, when the mark is gone.
   */
  recover: (
    input: Readonly<{
      mark: TrustMark;
      rows: readonly RowChange[];
      prefixes: readonly string[];
      settled: readonly string[];
      /** Keep the mark, naming nothing, once it is settled: its notes still name a staged sibling a flag keeps. */
      retain?: boolean;
      signal?: AbortSignal;
    }>,
  ) => Promise<boolean>;
  /** One path's row. */
  row: (root: string, path: string) => Promise<TrustRow | undefined>;
  /** Every open mark of a realm, across roots. */
  realmMarks: (realm: string) => Promise<TrustMark[]>;
  /** Every flagged row whose kept staged sibling is in `owner`'s staging directory. */
  keptBy: (owner: string) => Promise<TrustRow[]>;
  /** Every row of a root. */
  rows: (root: string) => Promise<TrustRow[]>;
  /** Every open mark of a root. */
  marks: (root: string) => Promise<TrustMark[]>;
  /**
   * A root's rows (tombstones included: read them through {@link liveRows}), its open marks, its version and the
   * table's epoch (`undefined` with no `origin` record), read in one transaction, so no record lands between them
   * (E1b's trust rule).
   */
  snapshot: (root: string) => Promise<TrustSnapshot>;
  /**
   * Record what measures found (E1b), in one transaction: each record commits only while the table's epoch is its
   * token's, the path's row version is unchanged and no open mark names the path or an ancestor. Resolves, in order,
   * whether each was recorded. A measured record does not raise the root version (ruling 19): the rows it writes are
   * stamped at the root's current version. Its content may differ from what an answered row's tree id was computed
   * from, so that row holds only while its `entries` digest is equal too (ruling 25). A flagged row is never measured
   * over: only a write or the person clears a flag.
   */
  recordMeasured?: (
    input: Readonly<{ records: readonly MeasuredRecord[]; signal?: AbortSignal }>,
  ) => Promise<boolean[]>;
  /**
   * A checkout's answered row on a root, or `undefined` when it has none (E1b). The stored row is untyped storage: its
   * `checkoutId`, `treeId` and `head` are parsed with `checkoutIdSchema`, `treeIdSchema` and the revision id's check
   * (ruling 18), and a row that fails to parse reads as no answered row.
   */
  answered?: (root: string, checkoutId: CheckoutId) => Promise<AnsweredRow | undefined>;
  /**
   * Keep a checkout's answered row on a root, only while the root's version is still the row's (E1b). Resolves whether
   * it was kept.
   */
  keepAnswered?: (input: Readonly<{ root: string; row: AnsweredRow; signal?: AbortSignal }>) => Promise<boolean>;
  /**
   * Make each keyed path's held ids its `ids` (E1b-VI): its writer read the bytes back and they are the ones the ids
   * name. In one transaction, and only for a row that is still the writer's own record: held ids equal, field by
   * field, to the ones it carried, at the version its record stamped, with no flag and no open mark naming the path.
   * A row any other record, measure or recovery wrote since, even one holding the same ids, is never confirmed. The
   * root version stays as it is: the ids describe the content the record at that version wrote, as a measure's do
   * (ruling 19). Resolves, in order, whether each was confirmed.
   */
  confirmIds?: (
    input: Readonly<{ root: string; entries: readonly ConfirmedIds[]; signal?: AbortSignal }>,
  ) => Promise<boolean[]>;
  /**
   * Strip each keyed path's ids, held or not (E1b-VI, rulings 22, 27 and 28): a write could not verify the bytes they
   * name. In one transaction; each row keeps its stat, version and flag and reads as "measure" from then on, in every
   * realm. When it strips any, it raises the root's version, so no answered row computed from the stripped ids holds
   * and no keep of one computed before the void commits after it (`keepAnswered`). The rows' own versions stay, so a
   * dead writer's open mark is still recovered over them. Resolves the raised version, or `undefined` when no row had
   * ids.
   */
  voidIds?: (
    input: Readonly<{ root: string; paths: readonly string[]; signal?: AbortSignal }>,
  ) => Promise<number | undefined>;
}>;

const settle = async <Result>(request: IDBRequest<Result>): Promise<Result> =>
  new Promise((resolve, reject) => {
    request.addEventListener('success', () => {
      resolve(request.result);
    });
    request.addEventListener('error', () => {
      reject(request.error ?? new Error('IndexedDB request failed.'));
    });
  });

const committed = async (transaction: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    transaction.addEventListener('complete', () => {
      resolve();
    });
    transaction.addEventListener('error', () => {
      reject(transaction.error ?? new Error('IndexedDB transaction failed.'));
    });
    transaction.addEventListener('abort', () => {
      reject(transaction.error ?? new Error('IndexedDB transaction aborted.'));
    });
  });

const sameKey = (left: PathKey, right: PathKey): boolean =>
  left.case === right.case && left.normalization === right.normalization;

/** Exact only when some reading decided the axis and every reading that did says exact. */
const tokenAxis = (axis: keyof PathKey, ...readings: ReadonlyArray<PathKey | undefined>): 'exact' | 'folded' => {
  const decided = readings.filter((reading) => reading !== undefined);
  return decided.length > 0 && decided.every((reading) => reading[axis] === 'exact') ? 'exact' : 'folded';
};

const markId = (mark: Pick<TrustMark, 'root' | 'realm' | 'sequence'>): [string, string, number] => [
  mark.root,
  mark.realm,
  mark.sequence,
];

type RowStamp = Readonly<{ version: number; epoch: number; origin: string }>;

/**
 * Write one row change: its stat as a row, with its flag if recovery set one and its ids if the writer knew them. A
 * path that holds no file keeps a row at size and mtime -1, which no file's stat equals: a tombstone stamped with the
 * version that removed it, so a dead writer's older mark is never recovered over a later removal; or, with a flag, the
 * flag, so it lasts. A change without ids drops the old row's: they described the old content (E1b).
 */
const putRow = (store: IDBObjectStore, { root, path, stat, flag, ids, heldIds }: RowChange, stamp: RowStamp): void => {
  store.put({
    root,
    path,
    size: stat?.size ?? -1,
    mtimeMs: stat?.mtimeMs ?? -1,
    ...stamp,
    ...(flag === undefined ? {} : { flag }),
    ...(stat !== undefined && hasId(ids) ? { ids } : {}),
    ...(stat !== undefined && hasId(heldIds) ? { heldIds } : {}),
  } satisfies TrustRow);
};

/**
 * Whether ids name some id (ruling 20): a non-empty blob id or SHA-256.
 *
 * @internal
 * @param ids - Ids, as a writer or storage hands them.
 * @returns Whether they name one.
 */
export const hasId = (ids: RowIds | undefined): ids is RowIds =>
  (ids?.blobOid ?? '') !== '' || (ids?.sha256 ?? '') !== '';

/** The keyed paths a change list leaves as tombstones in `root`: each removed prefix, and each path with no file. */
const tombstonesIn = (
  root: string,
  rows: readonly RowChange[],
  prefixes: ReadonlyArray<Readonly<{ root: string; prefix: string }>>,
): string[] => [
  ...prefixes.filter((named) => named.root === root).map(({ prefix }) => prefix),
  ...rows
    .filter((row) => row.root === root && row.stat === undefined && row.flag === undefined)
    .map(({ path }) => path),
];

/**
 * Whether a row is a tombstone: the record of a removal, holding no file and no flag.
 *
 * @internal
 * @param row - A row.
 * @returns Whether it records a removal.
 */
export const isTombstone = (row: TrustRow): boolean => row.size === -1 && row.flag === undefined;

/**
 * A root's rows as every reader of {@link TrustTable.rows} takes them (E1b): a tombstone is no file, so it is left out.
 * A flagged row stays, so it is never trusted.
 *
 * @internal
 * @param rows - Rows of one root.
 * @returns Those that record a file, or a flag.
 */
export const liveRows = (rows: readonly TrustRow[]): TrustRow[] => rows.filter((row) => !isTombstone(row));

/**
 * Whether open marks name a keyed path or an ancestor of it, by a path or a prefix (`''` names the whole root).
 *
 * @internal
 * @param named - Every path and prefix the root's open marks name.
 * @param path - A keyed path of the root.
 * @returns Whether a write under one of them may change the path.
 */
export const marksPath = (named: ReadonlySet<string>, path: string): boolean => {
  for (let current = path; ; current = current.slice(0, current.lastIndexOf('/'))) {
    if (named.has(current)) {
      return true;
    }
    if (!current.includes('/')) {
      return named.has('');
    }
  }
};

/**
 * An answered row as storage holds it, parsed (ruling 18).
 *
 * @param stored - What the `roots` record holds under the checkout's id.
 * @param checkoutId - The checkout asked for.
 * @returns The row, or `undefined` unless it is the checkout's and every field is well formed.
 */
const parseAnswered = (stored: unknown, checkoutId: string): AnsweredRow | undefined => {
  const row = (stored ?? {}) as Readonly<Record<keyof AnsweredRow, unknown>>;
  const { epoch, version, head, rules, ignores, entries } = row;
  try {
    return row.checkoutId === checkoutId &&
      Number.isInteger(epoch) &&
      Number.isInteger(version) &&
      (head === undefined || typeof head === 'string') &&
      typeof rules === 'string' &&
      typeof ignores === 'string' &&
      typeof entries === 'string' &&
      entries !== ''
      ? {
          checkoutId: checkoutIdSchema.parse(checkoutId),
          treeId: treeIdSchema.parse(row.treeId),
          epoch: epoch as number,
          version: version as number,
          head: head === undefined ? undefined : revisionId(head),
          rules,
          ignores,
          entries,
        }
      : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Compact a root's tombstones (E1b): one at or below `floor`, the oldest open mark's version, can no longer stop a
 * recovery, so it reads as no row does. Only the rows its `roots` record lists are read, so the work is bounded by the
 * tombstones, not the root's rows.
 *
 * @param store - The `rows` store, in a write transaction.
 * @param root - The root.
 * @param listed - The paths whose rows may be tombstones.
 * @param floor - The highest version that goes.
 * @returns The paths still holding a tombstone.
 */
// oxlint-disable-next-line max-params -- one root's list and its floor.
const compact = async (
  store: IDBObjectStore,
  root: string,
  listed: ReadonlySet<string>,
  floor: number,
): Promise<string[]> => {
  const left: string[] = [];
  for (const path of listed) {
    // oxlint-disable-next-line no-await-in-loop -- one transaction, read in order.
    const row = (await settle(store.get([root, path]))) as TrustRow | undefined;
    if (row !== undefined && isTombstone(row)) {
      if (row.version <= floor) {
        store.delete([root, path]);
      } else {
        left.push(path);
      }
    }
  }
  return left;
};

/**
 * Remove a directory operation's rows: every row under `prefix` goes, and the prefix itself keeps one tombstone stamped
 * with the version, so a later reader sees the removal on each path's ancestor (ponytail: one row per prefix, not one
 * per removed path).
 */
const removeUnder = (
  store: IDBObjectStore,
  { root, prefix, under }: Readonly<{ root: string; prefix: string; under: IDBKeyRange }>,
  stamp: RowStamp,
): void => {
  store.delete(under);
  putRow(store, { root, path: prefix }, stamp);
};

/**
 * The trust table in IndexedDB, or `undefined` where the realm has none.
 *
 * @internal
 * @param databaseName - The database.
 * @returns The table.
 */
export const openTrustTable = (databaseName = 'tau-fs-trust'): TrustTable | undefined => {
  if (typeof indexedDB === 'undefined') {
    return undefined;
  }
  let opened: Promise<IDBDatabase> | undefined;
  const database = async (): Promise<IDBDatabase> => {
    opened ??= (async () => {
      const request = indexedDB.open(databaseName, 1);
      request.addEventListener('upgradeneeded', () => {
        const created = request.result;
        created.createObjectStore('rows', { keyPath: ['root', 'path'] });
        created.createObjectStore('marks', { keyPath: ['root', 'realm', 'sequence'] }).createIndex('root', 'root');
        created.createObjectStore('realms', { keyPath: 'owner' });
        created.createObjectStore('origin');
        created.createObjectStore('roots', { keyPath: 'root' });
      });
      const connection = await settle(request);
      /* A newer build's upgrade, or a deletion, must not wait on this tab: let go, and open afresh next time. */
      connection.addEventListener('versionchange', () => {
        connection.close();
        opened = undefined;
      });
      return connection;
    })();
    try {
      return await opened;
    } catch (error) {
      opened = undefined;
      throw error;
    }
  };
  /**
   * One transaction: its body's reads are awaited in order, and it resolves once the transaction commits. A cancelled
   * `signal` refuses to open it, or aborts it before it commits.
   */
  const run = async <Result>(
    stores: readonly string[],
    { mode, signal }: Readonly<{ mode: IDBTransactionMode; signal?: AbortSignal }>,
    body: (transaction: IDBTransaction) => Promise<Result>,
  ): Promise<Result> => {
    const connection = await database();
    signal?.throwIfAborted();
    const transaction = connection.transaction([...stores], mode);
    const done = committed(transaction);
    /* While the transaction is open, an abort of `signal` aborts it, so nothing commits after it. */
    const abort = (): void => {
      try {
        transaction.abort();
      } catch {
        // Already committed or aborted.
      }
    };
    signal?.addEventListener('abort', abort, { once: true });
    try {
      const result = await body(transaction);
      signal?.throwIfAborted();
      await done;
      return result;
    } catch (error) {
      try {
        transaction.abort();
      } catch {
        // Already finished.
      }
      try {
        await done;
      } catch {
        // The abort this caused.
      }
      throw error;
    } finally {
      signal?.removeEventListener('abort', abort);
    }
  };
  let sequence = 0;
  const rowsUnder = (root: string, prefix?: string): IDBKeyRange =>
    prefix === undefined
      ? IDBKeyRange.bound([root, ''], [root, '￿'])
      : IDBKeyRange.bound([root, `${prefix}/`], [root, `${prefix}/￿`]);
  return {
    register: async (realm) =>
      run(['realms'], { mode: 'readwrite' }, async (transaction) => {
        transaction.objectStore('realms').put({ owner: realm, protocol: trustProtocol });
      }),
    chooseKey: async (probed, floor = 0) =>
      run(['origin'], { mode: 'readwrite' }, async (transaction) => {
        const store = transaction.objectStore('origin');
        const stored = (await settle(store.get('origin'))) as OriginRecord | undefined;
        const recorded = stored?.key;
        if (recorded === undefined && probed !== undefined) {
          /* A new table starts at `floor`, above every canary an older table left, so none matches its epoch. */
          store.put(
            { epoch: stored?.epoch ?? floor, protocol: stored?.protocol ?? trustProtocol, key: probed },
            'origin',
          );
        }
        return {
          key: recorded ?? probed ?? { case: 'folded', normalization: 'folded' },
          tokens: {
            case: tokenAxis('case', recorded, probed),
            normalization: tokenAxis('normalization', recorded, probed),
          },
          trusted: probed === undefined ? recorded !== undefined : recorded === undefined || sameKey(recorded, probed),
        };
      }),
    epoch: async () =>
      run(['origin'], { mode: 'readonly' }, async (transaction) => {
        const stored = (await settle(transaction.objectStore('origin').get('origin'))) as OriginRecord | undefined;
        if (stored === undefined) {
          throw new Error('The trust table has no origin record.');
        }
        return stored.epoch;
      }),
    origin: async () =>
      run(['origin'], { mode: 'readonly' }, async (transaction) => {
        const stored = (await settle(transaction.objectStore('origin').get('origin'))) as OriginRecord | undefined;
        return stored === undefined
          ? undefined
          : { epoch: stored.epoch, ...(stored.nonce === undefined ? {} : { nonce: stored.nonce }) };
      }),
    raiseEpoch: async (from, nonce, signal) =>
      run(['origin'], { mode: 'readwrite', signal }, async (transaction) => {
        const store = transaction.objectStore('origin');
        const stored = (await settle(store.get('origin'))) as OriginRecord | undefined;
        /* Compare and set: a reset raises the epoch it read, once, and only on a table at this build's protocol. */
        if (stored?.epoch !== from || stored.protocol !== trustProtocol) {
          return false;
        }
        store.put({ ...stored, epoch: from + 1, nonce }, 'origin');
        return true;
      }),
    registered: async (owners, signal) =>
      run(['origin', 'realms'], { mode: 'readonly', signal }, async (transaction) => {
        const stored = (await settle(transaction.objectStore('origin').get('origin'))) as OriginRecord | undefined;
        const realms = transaction.objectStore('realms');
        for (const owner of owners) {
          // oxlint-disable-next-line no-await-in-loop -- one transaction, read in order.
          const row = (await settle(realms.get(owner))) as { protocol: number } | undefined;
          if (stored === undefined || row?.protocol !== stored.protocol) {
            return false;
          }
        }
        return true;
      }),
    mark: async ({ realm, requests, origin, treeWrite }) =>
      run(['origin', 'realms', 'roots', 'marks'], { mode: 'readwrite' }, async (transaction) => {
        const stored = (await settle(transaction.objectStore('origin').get('origin'))) as OriginRecord | undefined;
        if (stored !== undefined && stored.protocol > trustProtocol) {
          throw new Error(`The trust table speaks protocol ${stored.protocol}; this build speaks ${trustProtocol}.`);
        }
        /* A cleared database lost the realm's row: write it again. */
        const realms = transaction.objectStore('realms');
        if ((await settle(realms.get(realm))) === undefined) {
          realms.put({ owner: realm, protocol: trustProtocol });
        }
        const marks: TrustMark[] = [];
        for (const request of requests) {
          // oxlint-disable-next-line no-await-in-loop -- one transaction, read in order.
          const root = (await settle(transaction.objectStore('roots').get(request.root))) as RootRecord | undefined;
          if (
            treeWrite !== undefined &&
            (root?.treeWrite?.id !== treeWrite.treeWrite ||
              root.treeWrite.generation !== treeWrite.generation ||
              root.treeWrite.owner !== realm)
          ) {
            throw new TreeWriteRefusedError(treeWrite.treeWrite);
          }
          sequence += 1;
          const mark: TrustMark = { ...request, realm, sequence, origin, version: root?.version ?? 0 };
          transaction.objectStore('marks').put(mark);
          marks.push(mark);
        }
        return marks;
      }),
    record: async ({ own, rows, prefixes, signal }) =>
      run(['origin', 'roots', 'rows', 'marks'], { mode: 'readwrite', signal }, async (transaction) => {
        const stored = (await settle(transaction.objectStore('origin').get('origin'))) as OriginRecord | undefined;
        /* A cleared database has no epoch to stamp a row with: refused, so the mark stays open as debt. */
        if (stored === undefined) {
          throw new Error('The trust table has no origin record.');
        }
        const { epoch } = stored;
        const roots = transaction.objectStore('roots');
        const rowStore = transaction.objectStore('rows');
        const markStore = transaction.objectStore('marks');
        /* Every root the record writes in: a prefix's too, when no mark or row of the record names its root. */
        const touched = new Set([
          ...own.map(({ root }) => root),
          ...rows.map(({ root }) => root),
          ...prefixes.map(({ root }) => root),
        ]);
        const versions = new Map<string, number>();
        const records = new Map<string, RootRecord | undefined>();
        /* A record of nothing written (marks removed for a write that never ran) leaves every version as it is. */
        for (const root of rows.length === 0 && prefixes.length === 0 ? [] : touched) {
          // oxlint-disable-next-line no-await-in-loop -- one transaction, read in order.
          const current = (await settle(roots.get(root))) as RootRecord | undefined;
          const version = (current?.version ?? 0) + 1;
          /* The root's `treeWrite` row rides on the same record and is kept. */
          roots.put({ ...current, root, version });
          versions.set(root, version);
          records.set(root, current);
        }
        const origins = new Map(own.map((mark) => [mark.root, mark.origin]));
        const stamp = (root: string): RowStamp => ({
          version: versions.get(root)!,
          epoch,
          origin: origins.get(root) ?? 'edit',
        });
        for (const { root, prefix } of prefixes) {
          removeUnder(rowStore, { root, prefix, under: rowsUnder(root, prefix) }, stamp(root));
        }
        /* A directory's path: its removal only over the live file row it replaced (E1b-1 review). */
        const existing = await Promise.all(
          rows.map(async (row) =>
            row.directory === true
              ? ((await settle(rowStore.get([row.root, row.path]))) as TrustRow | undefined)
              : undefined,
          ),
        );
        for (const [index, row] of rows.entries()) {
          const replaced = existing[index];
          if (row.directory !== true) {
            putRow(rowStore, row, stamp(row.root));
          } else if (replaced !== undefined && !isTombstone(replaced) && replaced.flag === undefined) {
            /* Stamped at the replaced row's own version, not a raised one: it clears the stale file, and no mark the
             * stale row did not already settle sees anything newer above it (E1b-1 review T1). Never over a flagged row:
             * its flag may name a kept staged copy, the only whole one, which the flag's removal would free. */
            putRow(rowStore, { root: row.root, path: row.path }, { ...stamp(row.root), version: replaced.version });
          }
        }
        const mine = new Set(own.map((mark) => markId(mark).join('\0')));
        for (const mark of own) {
          markStore.delete(markId(mark));
        }
        for (const root of touched) {
          const recorded = new Set(
            rows.filter((row) => row.root === root && row.directory !== true).map(({ path }) => path),
          );
          // oxlint-disable-next-line no-await-in-loop -- one transaction, read in order.
          const open = (await settle(markStore.index('root').getAll(root))) as TrustMark[];
          const others = open.filter((mark) => !mine.has(markId(mark).join('\0')));
          /* Only a record that removes compacts, reading the tombstones its root lists; the ones it writes now are kept.
           * A mark that names nothing (kept only for the staged copies its notes name) guards no path. */
          const written = tombstonesIn(root, rows, prefixes);
          if (written.length > 0) {
            const floor = Math.min(
              versions.get(root)! - 1,
              ...others.filter((mark) => mark.paths.length + mark.prefixes.length > 0).map(({ version }) => version),
            );
            const current = records.get(root);
            // oxlint-disable-next-line no-await-in-loop -- one transaction, read in order.
            const tombstones = await compact(
              rowStore,
              root,
              new Set([...(current?.tombstones ?? []), ...written]),
              floor,
            );
            roots.put({ ...current, root, version: versions.get(root)!, tombstones } satisfies RootRecord);
          }
          for (const mark of others) {
            const paths = mark.paths.filter((path) => !recorded.has(path));
            if (paths.length === mark.paths.length) {
              continue;
            }
            /* An older mark keeps its other paths; a prefix mark is not removed by a record of one path under it; a mark
             * whose notes name staged siblings stays, naming nothing, until a sweep removes what they name. */
            if (
              paths.length === 0 &&
              mark.prefixes.length === 0 &&
              !Object.values(mark.notes ?? {}).some(({ staged }) => staged !== undefined)
            ) {
              markStore.delete(markId(mark));
            } else {
              markStore.put({ ...mark, paths });
            }
          }
        }
        return versions;
      }),
    note: async ({ mark, path, note, signal }) =>
      run(['origin', 'marks'], { mode: 'readwrite', signal }, async (transaction) => {
        const store = transaction.objectStore('marks');
        const current = (await settle(store.get(markId(mark)))) as TrustMark | undefined;
        if (current === undefined) {
          throw new Error('The mark to note is no longer open.');
        }
        const stored = (await settle(transaction.objectStore('origin').get('origin'))) as OriginRecord | undefined;
        store.put({
          ...current,
          notes: { ...current.notes, [path]: { ...note, ...(stored === undefined ? {} : { epoch: stored.epoch }) } },
        });
      }),
    recover: async ({ mark, rows, prefixes, settled, retain, signal }) =>
      run(['origin', 'roots', 'rows', 'marks'], { mode: 'readwrite', signal }, async (transaction) => {
        const markStore = transaction.objectStore('marks');
        const current = (await settle(markStore.get(markId(mark)))) as TrustMark | undefined;
        if (current === undefined) {
          return false;
        }
        const stored = (await settle(transaction.objectStore('origin').get('origin'))) as OriginRecord | undefined;
        if (stored === undefined) {
          throw new Error('The trust table has no origin record.');
        }
        const rowStore = transaction.objectStore('rows');
        const fresh: RowChange[] = [];
        for (const row of rows) {
          // oxlint-disable-next-line no-await-in-loop -- one transaction, read in order.
          const existing = (await settle(rowStore.get([row.root, row.path]))) as TrustRow | undefined;
          /* A row newer than the mark: a later writer recorded the path, so the mark only loses it. */
          if (existing === undefined || existing.version <= current.version) {
            fresh.push(row);
          }
        }
        if (fresh.length > 0 || prefixes.length > 0) {
          const roots = transaction.objectStore('roots');
          const root = (await settle(roots.get(current.root))) as RootRecord | undefined;
          const version = (root?.version ?? 0) + 1;
          /* The tombstones recovery writes are listed for compaction, as a record's are. */
          const written = tombstonesIn(
            current.root,
            fresh,
            prefixes.map((prefix) => ({ root: current.root, prefix })),
          );
          roots.put({
            ...root,
            root: current.root,
            version,
            ...(written.length === 0 ? {} : { tombstones: [...new Set([...(root?.tombstones ?? []), ...written])] }),
          } satisfies RootRecord);
          const stamp: RowStamp = { version, epoch: stored.epoch, origin: current.origin };
          for (const prefix of prefixes) {
            removeUnder(rowStore, { root: current.root, prefix, under: rowsUnder(current.root, prefix) }, stamp);
          }
          for (const row of fresh) {
            putRow(rowStore, row, stamp);
          }
        }
        const done = new Set(settled);
        const paths = current.paths.filter((path) => !done.has(path));
        const left = current.prefixes.filter((prefix) => !done.has(prefix));
        if (paths.length === 0 && left.length === 0 && retain !== true) {
          markStore.delete(markId(current));
        } else {
          markStore.put({ ...current, paths, prefixes: left });
        }
        return true;
      }),
    row: async (root, path) =>
      run(
        ['rows'],
        { mode: 'readonly' },
        async (transaction) =>
          (await settle(transaction.objectStore('rows').get([root, path]))) as TrustRow | undefined,
      ),
    // ponytail: both scan a whole store; open marks are few, and only a sweep that finds a dead owner's files asks.
    realmMarks: async (realm) =>
      run(['marks'], { mode: 'readonly' }, async (transaction) => {
        const marks = (await settle(transaction.objectStore('marks').getAll())) as TrustMark[];
        return marks.filter((mark) => mark.realm === realm);
      }),
    keptBy: async (owner) =>
      run(['rows'], { mode: 'readonly' }, async (transaction) => {
        const rows = (await settle(transaction.objectStore('rows').getAll())) as TrustRow[];
        return rows.filter((row) => row.flag?.owner === owner);
      }),
    dropRoot: async (root, signal) =>
      run(['roots', 'rows', 'marks'], { mode: 'readwrite', signal }, async (transaction) => {
        transaction.objectStore('rows').delete(rowsUnder(root));
        transaction.objectStore('roots').delete(root);
        const markStore = transaction.objectStore('marks');
        for (const key of await settle(markStore.index('root').getAllKeys(root))) {
          markStore.delete(key);
        }
      }),
    rows: async (root) =>
      run(['rows'], { mode: 'readonly' }, async (transaction) =>
        settle(transaction.objectStore('rows').getAll(rowsUnder(root))),
      ) as Promise<TrustRow[]>,
    marks: async (root) =>
      run(['marks'], { mode: 'readonly' }, async (transaction) =>
        settle(transaction.objectStore('marks').index('root').getAll(root)),
      ) as Promise<TrustMark[]>,
    snapshot: async (root) =>
      run(['origin', 'roots', 'rows', 'marks'], { mode: 'readonly' }, async (transaction) => {
        const [rows, marks, current, stored] = await Promise.all([
          settle(transaction.objectStore('rows').getAll(rowsUnder(root))) as Promise<TrustRow[]>,
          settle(transaction.objectStore('marks').index('root').getAll(root)) as Promise<TrustMark[]>,
          settle(transaction.objectStore('roots').get(root)) as Promise<RootRecord | undefined>,
          settle(transaction.objectStore('origin').get('origin')) as Promise<OriginRecord | undefined>,
        ]);
        return { rows, marks, version: current?.version ?? 0, epoch: stored?.epoch };
      }),
    recordMeasured: async ({ records, signal }) =>
      run(['origin', 'roots', 'rows', 'marks'], { mode: 'readwrite', signal }, async (transaction) => {
        const stored = (await settle(transaction.objectStore('origin').get('origin'))) as OriginRecord | undefined;
        const rowStore = transaction.objectStore('rows');
        /* Each root's version and the paths and prefixes its open marks name, read once: a measure changes neither. */
        const rootsRead = new Map<string, Readonly<{ version: number; named: ReadonlySet<string> }>>();
        const recorded: boolean[] = [];
        for (const { token, stat, ids } of records) {
          const { root, path } = token;
          /* oxlint-disable no-await-in-loop -- one transaction, read in order. */
          let read = rootsRead.get(root);
          if (read === undefined) {
            const marks = (await settle(transaction.objectStore('marks').index('root').getAll(root))) as TrustMark[];
            const current = (await settle(transaction.objectStore('roots').get(root))) as RootRecord | undefined;
            read = {
              version: current?.version ?? 0,
              named: new Set(marks.flatMap((mark) => [...mark.paths, ...mark.prefixes])),
            };
            rootsRead.set(root, read);
          }
          const existing = (await settle(rowStore.get([root, path]))) as TrustRow | undefined;
          /* oxlint-enable no-await-in-loop */
          /* The reader protocol: the epoch and the row as the reader noted them (and, for a path it found with no row,
           * the root's version when it noted one), no mark over the path, never over a flag, and some id (ruling 20).
           * Stamped at the root's version, which a measure does not raise (ruling 19). */
          const fresh =
            stored?.epoch === token.epoch &&
            existing?.version === token.version &&
            (token.version !== undefined || token.rootVersion === undefined || token.rootVersion === read.version) &&
            existing?.flag === undefined &&
            hasId(ids) &&
            !marksPath(read.named, path);
          if (fresh) {
            putRow(
              rowStore,
              { root, path, stat, ids },
              { version: read.version, epoch: token.epoch, origin: existing?.origin ?? 'measure' },
            );
          }
          recorded.push(fresh);
        }
        return recorded;
      }),
    answered: async (root, checkoutId) =>
      run(['roots'], { mode: 'readonly' }, async (transaction) => {
        const stored = (await settle(transaction.objectStore('roots').get(root))) as RootRecord | undefined;
        return parseAnswered(stored?.answered?.[checkoutId], checkoutId);
      }),
    keepAnswered: async ({ root, row, signal }) =>
      run(['roots'], { mode: 'readwrite', signal }, async (transaction) => {
        const store = transaction.objectStore('roots');
        const current = (await settle(store.get(root))) as RootRecord | undefined;
        /* Only while no record raised the version since the row was answered. */
        const parsed = parseAnswered(row, row.checkoutId);
        if ((current?.version ?? 0) !== row.version || parsed === undefined) {
          return false;
        }
        /* The parsed row, so nothing beyond its fields is stored. */
        store.put({
          ...current,
          root,
          version: row.version,
          answered: { ...current?.answered, [row.checkoutId]: parsed },
        } satisfies RootRecord);
        return true;
      }),
    confirmIds: async ({ root, entries, signal }) =>
      run(['rows', 'marks'], { mode: 'readwrite', signal }, async (transaction) => {
        const rowStore = transaction.objectStore('rows');
        const marks = (await settle(transaction.objectStore('marks').index('root').getAll(root))) as TrustMark[];
        const named = new Set(marks.flatMap((mark) => [...mark.paths, ...mark.prefixes]));
        const confirmed: boolean[] = [];
        for (const { path, ids, version } of entries) {
          // oxlint-disable-next-line no-await-in-loop -- one transaction, read in order.
          const row = (await settle(rowStore.get([root, path]))) as TrustRow | undefined;
          if (
            row?.version === version &&
            row.flag === undefined &&
            hasId(row.heldIds) &&
            row.heldIds.blobOid === ids.blobOid &&
            row.heldIds.sha256 === ids.sha256 &&
            !marksPath(named, path)
          ) {
            const { heldIds, ...rest } = row;
            rowStore.put({ ...rest, ids: heldIds } satisfies TrustRow);
            confirmed.push(true);
          } else {
            confirmed.push(false);
          }
        }
        return confirmed;
      }),
    voidIds: async ({ root, paths, signal }) =>
      run(['roots', 'rows'], { mode: 'readwrite', signal }, async (transaction) => {
        const rowStore = transaction.objectStore('rows');
        const stripped: TrustRow[] = [];
        for (const path of paths) {
          // oxlint-disable-next-line no-await-in-loop -- one transaction, read in order.
          const row = (await settle(rowStore.get([root, path]))) as TrustRow | undefined;
          if (row !== undefined && (hasId(row.ids) || hasId(row.heldIds))) {
            const { ids: _ids, heldIds: _held, ...rest } = row;
            stripped.push(rest);
          }
        }
        if (stripped.length === 0) {
          return undefined;
        }
        const roots = transaction.objectStore('roots');
        const current = (await settle(roots.get(root))) as RootRecord | undefined;
        const version = (current?.version ?? 0) + 1;
        roots.put({ ...current, root, version } satisfies RootRecord);
        for (const row of stripped) {
          rowStore.put(row);
        }
        return version;
      }),
  };
};

/**
 * A changeset that names a tree write it does not own: no `treeWrite` row of that id, or another generation, or another
 * owner realm. Refused before anything is written.
 *
 * @internal
 */
export class TreeWriteRefusedError extends Error {
  public readonly code: string;

  public constructor(treeWrite: string) {
    super(`ETREEWRITE: this realm does not own tree write '${treeWrite}' at its generation; nothing was written.`);
    this.name = 'TreeWriteRefusedError';
    this.code = 'ETREEWRITE';
  }
}

/** What {@link withinTrustDeadline} rejects with when the deadline passes first. @internal */
export class TrustDeadlineError extends Error {
  public constructor() {
    super('The trust table did not answer before its deadline.');
    this.name = 'TrustDeadlineError';
  }
}

/**
 * Settle `work`, or reject with {@link TrustDeadlineError} at the table's deadline. The work is handed a signal that
 * aborts at the deadline: a transaction that honours it is not opened, or not committed, after it.
 *
 * @internal
 * @param work - A table transaction, given the deadline's signal.
 * @returns What it resolves to.
 */
export const withinTrustDeadline = async <Result>(work: (signal: AbortSignal) => Promise<Result>): Promise<Result> => {
  const deadline = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work(deadline.signal),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          deadline.abort();
          reject(new TrustDeadlineError());
        }, trustDeadlineMilliseconds);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

/** The fold this realm's path tokens take, once registration chose it: none until then. */
let tokenFold: PathKey | undefined;

/**
 * The fold this realm's path tokens take beside their exact names, or `undefined` when they take none.
 *
 * @internal
 * @returns The fold.
 */
export const pathTokenFold = (): PathKey | undefined => tokenFold;

/**
 * Set the fold this realm's path tokens take (registration sets it; a test resets it).
 *
 * @internal
 * @param fold - The fold, or `undefined` for exact tokens only.
 */
export const setPathTokenFold = (fold: PathKey | undefined): void => {
  tokenFold = fold === undefined || sameKey(fold, exactPathKey) ? undefined : fold;
};

/**
 * Register this realm: its `realms` row first, then its owner lock, then the key, chosen by a probe the engine answers
 * and recorded in `origin`.
 *
 * @internal
 * @param input - The table; this realm's owner id; what takes the realm's owner lock; the probe, which reads the
 *   key from the engine, or `undefined` when it cannot run; and the epoch a new table starts at.
 * @returns What registration chose, or `undefined` when the realm could not register.
 */
export const registerRealm = async ({
  table,
  realm,
  holdOwner,
  probe,
  epochFloor,
}: Readonly<{
  table: TrustTable;
  realm: string;
  holdOwner: () => Promise<void>;
  probe: () => Promise<PathKey | undefined>;
  /** The lowest epoch no canary in either staging directory names, for a table that has none yet. */
  epochFloor?: () => Promise<number>;
}>): Promise<KeyChoice | undefined> => {
  let registered = true;
  try {
    await withinTrustDeadline(async () => table.register(realm));
  } catch (error) {
    registered = false;
    console.warn('[filesystem] The realm could not register in the trust table; it writes unmarked.', error);
  }
  await holdOwner();
  if (!registered) {
    return undefined;
  }
  try {
    const probed = await probe();
    /* Only a table with no origin record needs the floor, listed before it is made: no other table plants a canary
     * between, so it still holds then. */
    const existing = await withinTrustDeadline(async () => table.origin());
    const floor = existing === undefined ? await epochFloor?.() : undefined;
    const choice = await withinTrustDeadline(async () => table.chooseKey(probed, floor));
    setPathTokenFold(choice.tokens);
    return choice;
  } catch (error) {
    console.warn('[filesystem] The realm could not choose its row key; it writes unmarked.', error);
    return undefined;
  }
};

/** Where a root keeps its id, relative to the root. */
const rootIdPath = '.tau/index/root-id';

/**
 * A root's id, read from `<root>/.tau/index/root-id`; made when absent and `create` is set, under the root's
 * `tau-fs-root-id:` Web Lock and read again under it.
 *
 * @internal
 * @param input - The root's provider; its `tau-fs-root-id:` lock; its provider path; whether to make an id it lacks;
 *   and the deadline's signal.
 * @returns The id, or `undefined` when the root has none and none was made.
 */
export const readRootId = async ({
  provider,
  lockName,
  root,
  create,
  signal,
}: Readonly<{
  provider: Pick<FileSystemProvider, 'readFile' | 'writeFile' | 'mkdir'>;
  lockName: string;
  root: string;
  create: boolean;
  /** The table's deadline: once it aborts, no lock is waited for and nothing more is written. */
  signal?: AbortSignal;
}>): Promise<string | undefined> => {
  const path = joinRelativePath(root, rootIdPath);
  const read = async (): Promise<string | undefined> => {
    try {
      const content = await provider.readFile(path, 'utf8');
      const id = content.trim();
      return id === '' ? undefined : id;
    } catch (error) {
      if (isNotFoundError(error)) {
        return undefined;
      }
      throw error;
    }
  };
  const existing = await read();
  if (existing !== undefined || !create) {
    return existing;
  }
  const make = async (): Promise<string> => {
    const again = await read();
    if (again !== undefined) {
      return again;
    }
    /* Abandoned at the deadline, the writer's locks may be gone: a late id would bring back a removed root. */
    signal?.throwIfAborted();
    const id = randomUuid();
    /*
     * The root's ancestors (a checkout's `.tau/checkouts/<project>`) at once; then the root, its `.tau` and its index
     * one level at a time, never recursive, each only before the deadline. A level that lands late finds its parent
     * gone and throws, so a removed root comes back at worst as an empty directory, which is no project and an
     * `empty` removal, never as one holding `.tau`.
     */
    const parent = root.includes('/') ? root.slice(0, root.lastIndexOf('/')) : '';
    if (parent !== '') {
      await provider.mkdir(parent, { recursive: true });
    }
    for (const directory of root === '' ? ['.tau', '.tau/index'] : [root, `${root}/.tau`, `${root}/.tau/index`]) {
      signal?.throwIfAborted();
      try {
        // oxlint-disable-next-line no-await-in-loop -- the parent before its child.
        await provider.mkdir(directory);
      } catch (error) {
        if ((error as { code?: string }).code !== 'EEXIST') {
          throw error;
        }
      }
    }
    signal?.throwIfAborted();
    await provider.writeFile(path, id);
    return id;
  };
  const locks = (globalThis as { navigator?: { locks?: LockManager } }).navigator?.locks;
  return locks === undefined
    ? make()
    : locks.request(lockName, { mode: 'exclusive', ...(signal === undefined ? {} : { signal }) }, make);
};
