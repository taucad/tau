/**
 * One root's Project Index: a validated stat cache, not an unverified truth
 * (charter D5, H3).
 *
 * It holds the tree, each entry's head metadata, and — when something measured
 * them — the content facts of a file's current bytes, keyed by the
 * `(size, mtimeMs)` they were measured at, the way git's index keys a blob id.
 * Every path is relative to the root it indexes; {@link ProjectIndexes} owns
 * the set of them, their I/O and the absolute paths.
 *
 * Three things keep it honest:
 *
 * - **Observation merges, never discards.** A scan or a compare is an
 *   observation that started at a generation; a mutation the index learns of
 *   meanwhile wins over what the observation listed for that path, so a write
 *   during a scan neither loses the scan nor the write.
 * - **Facts carry their key.** Facts are answered only while the entry's
 *   `(size, mtimeMs)` still equals the one they were measured at. On a
 *   provider whose mtime cannot key them, every re-observation drops them.
 * - **Trust has a racy guard.** An oid offered to a cut must come from facts
 *   measured more than {@link timestampGranularityMilliseconds} after the bytes'
 *   own modification time; a younger stat cannot prove the bytes it describes
 *   are the bytes that were read (git's racy rule; closeout EQ7, C3). On a
 *   root whose trust switch is on, a trusted row that vouches for the facts
 *   decides instead, with no clock (E1b, ruling 5).
 *
 * @module
 */

import type { StatContentMetadata } from '@taucad/types';
import { randomUuid } from '@taucad/utils/id';
import type { PendingObject } from '#pending-content.js';
import type { ContentFacts, FileStatEntry } from '#types.js';

/** The coarsest modification time a filesystem we index reports: FAT's two seconds. @public */
export const timestampGranularityMilliseconds = 2000;

/**
 * What the trust rule answers for a file it trusts (E1b, its `TrustedEntry`): the row's size, mtime and raw ids.
 *
 * @public
 */
export type VouchingRow = Readonly<{
  size: number;
  mtimeMs: number;
  ids: Readonly<{ blobOid?: string; sha256?: string }>;
}>;

/** A digest a cut may take from held facts. @public */
export type IndexDigest = 'blobOid' | 'sha256';

/**
 * What a trusted row vouches for (E1b): the row, and the digests the caller takes from the held facts. @public
 */
export type Vouch = Readonly<{ row: VouchingRow; digests: readonly IndexDigest[] }>;

/**
 * Whether a trusted row vouches for the digests asked of an entry's facts: the same size and mtime, every id both hold
 * equal, and every digest asked held by the row and equal to the facts'. A digest the row does not hold is never
 * vouched for by another it does: facts may be merged from reads of different bytes. No clock.
 */
const rowVouches = (
  { row, digests }: Vouch,
  at: Readonly<{ size: number; mtimeMs: number }>,
  facts?: ContentFacts,
): boolean => {
  if (facts === undefined || digests.length === 0 || row.size !== at.size || row.mtimeMs !== at.mtimeMs) {
    return false;
  }
  for (const id of ['blobOid', 'sha256'] as const) {
    const held = row.ids[id];
    const measured = facts[id];
    if (held !== undefined && measured !== undefined && held !== measured) {
      return false;
    }
  }
  return digests.every((digest) => row.ids[digest] !== undefined && row.ids[digest] === facts[digest]);
};

/** What kind of entry a path is. @public */
export type IndexEntryKind = 'file' | 'dir';

/** The metadata a file's facts were measured at, and when. @public */
export type FactsAt = Readonly<{
  size: number;
  /** `undefined` while a write-path measurement waits for the provider's own mtime. */
  mtimeMs: number | undefined;
  /** Clock reading taken no earlier than the bytes were read. */
  observedAt: number;
}>;

/** One entry as the index answers it. @public */
export type IndexEntry = Readonly<{
  path: string;
  kind: IndexEntryKind;
  size: number;
  mtimeMs: number;
  /** The index generation that last changed this entry. */
  generation: number;
  facts?: ContentFacts;
  factsAt?: FactsAt;
  /**
   * Present on a pending entry: the file holds the pointer of this large
   * object, which has not reached the device yet. Reads go through to the
   * object (see `pending-content.ts`); a write, or an observation that finds
   * the bytes changed, ends it.
   */
  pending?: PendingObject;
}>;

/**
 * How many removals an index remembers (S10). Past it the oldest is dropped,
 * and a caller whose `since` is older than the dropped one is told to rescan.
 *
 * @public
 */
export const indexRemovalLimit = 4096;

/**
 * One path an index stopped holding, and the generation that removed it: the
 * path and everything that was under it are gone. A path removed and then
 * written again is listed both here and among the changed entries.
 *
 * @public
 */
export type IndexRemoval = Readonly<{ path: string; kind: IndexEntryKind; generation: number }>;

/**
 * What changed in an index after a generation: the index's generation and
 * epoch now, which the caller passes as `since` and `epoch` next time, every
 * entry it still holds whose generation is newer, and every path it removed
 * since (S10). With `rescan`, the index cannot say what changed since then —
 * its removal record no longer reaches back that far, or the `epoch` is not
 * one this index continues — and both lists are empty: the caller walks.
 *
 * @public
 */
export type IndexChanges = Readonly<{
  generation: number;
  epoch: string;
  entries: readonly IndexEntry[];
  removed: readonly IndexRemoval[];
  rescan?: true;
}>;

/**
 * The removal record as a snapshot stores it (S10): the epoch that wrote it,
 * the generation it is complete from, and each removal as `[path, kind, generation]`.
 *
 * @internal
 */
export type RemovalSnapshot = Readonly<{
  epoch: string;
  floor: number;
  removed: ReadonlyArray<readonly [path: string, kind: 'f' | 'd', generation: number]>;
}>;

/** Options for a {@link ProjectIndex}. @public */
export type ProjectIndexOptions = Readonly<{
  /** The generation to continue from (a loaded snapshot's); `0` for a new root. */
  generation?: number;
  /**
   * Whether the provider's mtime changes with every content change, so
   * `(size, mtimeMs)` can key facts. Unset, facts last only until the path is
   * next observed or invalidated.
   */
  trustworthyMtime?: boolean;
}>;

/**
 * One entry of a tree being written, known before its bytes land (D10): its
 * size, the large object it is a placeholder for where it is one, and whether
 * this write lands it (`false` for an entry the checkout already holds).
 *
 * @public
 */
export type ExpectedEntry = Readonly<{ path: string; size: number; pending?: PendingObject; arriving: boolean }>;

/**
 * One placeholder the revision layer declares (D9): the large object its pointer names, and the pointer's size, which
 * the file must still have to be it.
 *
 * @public
 */
export type DeclaredPlaceholder = Readonly<{ object: PendingObject; pointerSize: number }>;

/**
 * What one declaration speaks for: every path under a directory (`''` for the whole root), or exactly these paths.
 *
 * @public
 */
export type DeclarationScope = Readonly<{ under: string }> | Readonly<{ paths: readonly string[] }>;

/** One row an observation of the provider listed: head metadata only. @public */
export type ObservedRow = Readonly<{ path: string; kind: IndexEntryKind; size: number; mtimeMs: number }>;

/** Which entries an index query may answer with (a composed view's mask). @public */
export type IndexAdmits = (relativePath: string, kind: IndexEntryKind) => boolean;

/** Options every index search takes. @public */
export type IndexSearchOptions = {
  readonly maxResults?: number;
  readonly includeDirectories?: boolean;
  readonly admits?: IndexAdmits;
  /** Stops a query still waiting for its root's index to open. */
  readonly signal?: AbortSignal;
  /** Answer a pending entry as its object: its size, `pending`, and none of the pointer's facts (D9). */
  readonly asObjects?: boolean;
};

/** What one head-metadata compare found (D5). @public */
export type IndexCompareResult = Readonly<{
  /** Entries the provider listed. */
  checked: number;
  /** Paths created, removed, or whose size or mtime differed: their facts were dropped. */
  mismatched: readonly string[];
  /** Paths whose facts are kept but not trusted until re-read (racy guard). */
  racy: readonly string[];
}>;

/** One serialized entry: `[path, kind, size, mtimeMs, facts?, factsAt?]`. @internal */
export type SnapshotRow = readonly [
  path: string,
  kind: 'f' | 'd',
  size: number,
  mtimeMs: number,
  facts?: ContentFacts,
  factsAt?: FactsAt,
];

type Node = {
  kind: IndexEntryKind;
  size: number;
  mtimeMs: number;
  generation: number;
  /** A write recorded this node before the provider reported its mtime. */
  pendingMtime?: boolean;
  facts?: ContentFacts;
  factsAt?: FactsAt;
  pending?: PendingObject;
  children?: Map<string, Node>;
};

/** What a stat row reads of an entry or a node: its size, mtime, facts and pending object. */
type NodeFacts = Pick<Node, 'size' | 'mtimeMs' | 'facts' | 'factsAt' | 'pending'>;

const defaultSearchMaxResults = 100;

const segmentsOf = (path: string): string[] => path.split('/').filter(Boolean);

/**
 * How a search query matches a path: a substring, or a glob when it holds `*` or `?` (D18).
 *
 * @param query - The query as typed.
 * @returns A case-insensitive matcher over an entry's relative path and name.
 */
const searchMatcher = (query: string): ((path: string, name: string) => boolean) => {
  const lower = query.toLowerCase();
  if (!/[*?]/u.test(lower)) {
    return (path) => path.toLowerCase().includes(lower);
  }
  let source = '';
  for (let index = 0; index < lower.length; index++) {
    const character = lower[index]!;
    if (character === '*' && lower[index + 1] === '*') {
      if (lower[index + 2] === '/') {
        source += '(?:.*/)?';
        index += 2;
      } else {
        source += '.*';
        index++;
      }
    } else if (character === '*') {
      source += '[^/]*';
    } else if (character === '?') {
      source += '[^/]';
    } else {
      source += String.raw`\^$.*+?()[]{}|`.includes(character) ? `\\${character}` : character;
    }
  }
  const pattern = new RegExp(`^${source}$`, 'u');
  return lower.includes('/')
    ? (path) => pattern.test(path.toLowerCase())
    : (_path, name) => pattern.test(name.toLowerCase());
};

const joinPath = (prefix: string, name: string): string => (prefix === '' ? name : `${prefix}/${name}`);

const isUnder = (path: string, prefix: string): boolean =>
  prefix === '' || path === prefix || path.startsWith(`${prefix}/`);

const directoryNode = (generation: number, mtimeMs = 0): Node => ({
  kind: 'dir',
  size: 0,
  mtimeMs,
  generation,
  children: new Map(),
});

/**
 * The content facts a stat may carry: only the classification and count, and
 * only when known (I3).
 *
 * @param facts - Facts the index holds, if any.
 * @returns Stat fields for those facts.
 */
const statFields = (facts: ContentFacts | undefined): StatContentMetadata => {
  if (facts?.contentKind === 'binary') {
    return { contentKind: 'binary' };
  }
  if (facts?.contentKind === 'text') {
    return facts.lineCount === undefined
      ? { contentKind: 'text' }
      : { contentKind: 'text', lineCount: facts.lineCount };
  }
  return {};
};

/**
 * The tree, metadata and facts of one root.
 *
 * @public
 */
export class ProjectIndex {
  /**
   * Rebuild an index from a persisted snapshot. It is not complete until a
   * compare has validated it against the provider. Only a root whose mtime can
   * key facts keeps a snapshot, so the index trusts its provider's mtime.
   * Every loaded row carries `generation`, as the snapshot does not keep each
   * row's own, so a caller continuing the snapshot's epoch from an earlier
   * generation is answered the whole tree as changed (S10).
   *
   * @param rows - Serialized entries.
   * @param generation - The snapshot's generation.
   * @param stored - What the snapshot kept beside its rows: the pending entries by path (D9), as
   *   {@link ProjectIndex.pendingSnapshot} gave them, whether they were declared for the whole root, and the removal
   *   record (S10), as {@link ProjectIndex.removalSnapshot} gave it.
   * @returns The index.
   */
  public static fromSnapshot(
    rows: readonly SnapshotRow[],
    generation: number,
    stored?: Readonly<{
      pending?: Readonly<Record<string, PendingObject>>;
      declared?: boolean;
      removals?: RemovalSnapshot;
    }>,
  ): ProjectIndex {
    const { pending, declared, removals } = stored ?? {};
    const index = new ProjectIndex({ generation, trustworthyMtime: true });
    index._declared = declared === true;
    /* The snapshot is the writer's state at `generation`, so a `since` it
     * issued up to there is answered here; one past it may name generations
     * the writer issued after storing, which this index issues again: rescan. */
    if (removals !== undefined && removals.floor <= generation) {
      index._inherited = { epoch: removals.epoch, generation };
      index._removedFloor = removals.floor;
      for (const [path, kind, removedAt] of removals.removed) {
        if (removedAt > removals.floor && removedAt <= generation) {
          index._removed.delete(path);
          index._removed.set(path, { kind: kind === 'd' ? 'dir' : 'file', generation: removedAt });
        }
      }
    }
    for (const [path, kind, size, mtimeMs, facts, factsAt] of rows) {
      const object = kind === 'f' && pending !== undefined && Object.hasOwn(pending, path) ? pending[path] : undefined;
      const node: Node =
        kind === 'd'
          ? directoryNode(generation, mtimeMs)
          : {
              kind: 'file',
              size,
              mtimeMs,
              generation,
              ...(facts === undefined ? {} : { facts, factsAt }),
              ...(object === undefined ? {} : { pending: object }),
            };
      index._place(path, node, false);
    }
    return index;
  }

  private readonly _root: Node = directoryNode(0);
  private readonly _trustworthyMtime: boolean;
  private _generation: number;
  private _complete = false;
  /**
   * Paths changed while an observation is in flight, each with a stamp on {@link ProjectIndex._clock}: what a mutation
   * touched (stamped when it happened), and what an observation merged (stamped when that observation began, so one
   * begun earlier never overwrites it; STO-25 E1b-2P). An observation keeps its own view of every path at or under one
   * stamped after it began.
   */
  private readonly _touched = new Map<string, number>();
  /**
   * Paths an external fact left unknown while an observation is in flight, stamped when it happened. An observation
   * still merges what it listed there, but leaves the path unknown when the fact came after it began: the listing may
   * predate it.
   */
  private readonly _invalidated = new Map<string, number>();
  /** The observations in flight, by the stamp each began at. */
  private readonly _observing = new Set<number>();
  /** Stamps in the order things happened: an observation's beginning, a mutation, an external fact. */
  private _clock = 0;
  /** Paths an external fact left unknown; the next refresh re-observes them. */
  private readonly _stale = new Set<string>();
  /** Write-path mtimes an observation adopted since {@link ProjectIndex.takeAdoptedMtimes} last ran. */
  private _adoptedMtimes = 0;
  /** The entries a tree write announced and has not landed yet (D10); `undefined` while no write expects any. */
  private _arriving: Map<string, ExpectedEntry> | undefined;
  /** This index's lineage of generations: a `since` from another epoch names other changes. */
  private readonly _epoch = randomUuid();
  /** The epoch and generation of the snapshot this index was loaded from, whose `since` it continues. */
  private _inherited: Readonly<{ epoch: string; generation: number }> | undefined;
  /** Removed paths by path, oldest first (S10). */
  private readonly _removed = new Map<string, Readonly<{ kind: IndexEntryKind; generation: number }>>();
  /** The record holds every removal after this generation. */
  private _removedFloor: number;
  /** Whether the revision layer has declared this whole root, so its marks are the whole answer (D9). */
  private _declared = false;

  /**
   * @param options - The generation to continue from, and whether the provider's mtime can key facts.
   */
  public constructor(options: ProjectIndexOptions = {}) {
    this._generation = options.generation ?? 0;
    this._removedFloor = this._generation;
    this._trustworthyMtime = options.trustworthyMtime === true;
  }

  /** This index's lineage, which {@link ProjectIndex.changes} answers `since` in. */
  public get epoch(): string {
    return this._epoch;
  }

  /** Monotonic per root; bumped by every change the index records. */
  public get generation(): number {
    return this._generation;
  }

  /**
   * How many write-path mtimes observations adopted since the last call, and
   * reset. Adopting one changes no entry's generation (its bytes are the ones
   * recorded), but a snapshot stored before it holds the write's clock instead
   * of the provider's mtime, so every later load would find the file changed.
   *
   * @returns The count since the last call.
   */
  public takeAdoptedMtimes(): number {
    const adopted = this._adoptedMtimes;
    this._adoptedMtimes = 0;
    return adopted;
  }

  /**
   * Whether the revision layer has declared this whole root (D9): its marks are then every placeholder it holds, and
   * a snapshot keeps the stamp so a reload answers by them at once.
   */
  public get declared(): boolean {
    return this._declared;
  }

  /**
   * Drop the declared stamp: something since may have written a placeholder the marks do not name (D9).
   *
   * @returns Whether the stamp was set.
   */
  public forgetDeclared(): boolean {
    const was = this._declared;
    this._declared = false;
    return was;
  }

  /** Whether an observation of the whole root has completed (a scan, or a load and its compare). */
  public get isComplete(): boolean {
    return this._complete;
  }

  /** Paths an external fact left unknown since the last refresh. */
  public get stalePaths(): readonly string[] {
    return [...this._stale];
  }

  /**
   * Pending entries a write recorded before the provider reported their mtime
   * (D9). A snapshot would store a guessed mtime for them, which the reload's
   * compare takes for a change and drops the entry's pending object with.
   */
  public get unmeasuredPendingPaths(): readonly string[] {
    const paths: string[] = [];
    for (const entry of this.walk('', { kinds: ['file'] })) {
      if (entry.pending !== undefined && this._resolve(segmentsOf(entry.path))?.pendingMtime === true) {
        paths.push(entry.path);
      }
    }
    return paths;
  }

  /**
   * One entry.
   *
   * @param path - Root-relative path, `''` for the root.
   * @returns The entry, or `undefined` when the index does not hold it.
   */
  public entry(path: string): IndexEntry | undefined {
    const node = this._resolve(segmentsOf(path));
    return node === undefined ? undefined : this._entryOf(path, node);
  }

  /**
   * One directory level, sorted by name.
   *
   * @param path - Root-relative directory path.
   * @returns Its children, or none when it is not a directory the index holds.
   */
  public children(path: string): readonly IndexEntry[] {
    const node = this._resolve(segmentsOf(path));
    if (node?.children === undefined) {
      return [];
    }
    return [...node.children.entries()]
      .toSorted(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([name, child]) => this._entryOf(joinPath(path, name), child));
  }

  /**
   * Every entry below a directory, depth-first, parents before children.
   *
   * @param prefix - Root-relative directory to walk, `''` for the root.
   * @param options - A mask asked before every descent, and the kinds to yield.
   * @yields Each admitted entry.
   */
  public *walk(
    prefix: string,
    options?: { readonly admits?: IndexAdmits; readonly kinds?: readonly IndexEntryKind[] },
  ): Generator<IndexEntry> {
    const start = this._resolve(segmentsOf(prefix));
    if (start?.children === undefined) {
      return;
    }
    const visit = function* (path: string, node: Node): Generator<IndexEntry> {
      for (const [name, child] of node.children!) {
        const childPath = joinPath(path, name);
        if (options?.admits?.(childPath, child.kind) === false) {
          continue;
        }
        if (options?.kinds === undefined || options.kinds.includes(child.kind)) {
          yield entryOf(childPath, child);
        }
        if (child.children !== undefined) {
          yield* visit(childPath, child);
        }
      }
    };
    const entryOf = (path: string, node: Node): IndexEntry => this._entryOf(path, node);
    yield* visit(prefix, start);
  }

  /**
   * Counts below a directory.
   *
   * @param prefix - Root-relative directory.
   * @returns Files, directories and file bytes below it.
   */
  public stats(prefix: string): { files: number; dirs: number; bytes: number } {
    const totals = { files: 0, dirs: 0, bytes: 0 };
    for (const entry of this.walk(prefix)) {
      if (entry.kind === 'file') {
        totals.files += 1;
        totals.bytes += entry.size;
      } else {
        totals.dirs += 1;
      }
    }
    return totals;
  }

  /**
   * Entries changed after a generation, for incremental capture and watch catch-up.
   *
   * Only entries the index still holds: a removal leaves nothing to list.
   *
   * @param since - A generation this index reported earlier.
   * @param options - Optional mask, asked before a descent.
   * @returns Every admitted entry whose generation is newer.
   */
  public changedSince(since: number, options?: { readonly admits?: IndexAdmits }): readonly IndexEntry[] {
    return [...this.walk('', { admits: options?.admits })].filter((entry) => entry.generation > since);
  }

  /**
   * Everything that changed after a generation: entries and removals (S10).
   * Reads no content (I3).
   *
   * `since` means something only with the epoch it was reported in, so a
   * caller without one is answered `rescan` unless it starts from `0`: a
   * reload or a new lineage could otherwise read an old generation as recent
   * and miss what was removed in between. After a reload every loaded row
   * carries the snapshot's generation, so a caller that continues the
   * snapshot's epoch from before it gets the whole tree as changed, with the
   * removals the snapshot kept: more than changed, never less.
   *
   * The mask is asked about each removal's ancestors, as directories, and then
   * the removal itself, as {@link walk} asks before each descent, so entries
   * and removals agree for one mask.
   *
   * @param since - A generation this index, or the snapshot it was loaded from, reported.
   * @param options - Optional mask, and the epoch `since` was reported in.
   * @returns The changes, or `rescan` when they cannot be told.
   */
  public changes(
    since: number,
    options?: { readonly admits?: IndexAdmits; readonly epoch?: string | undefined },
  ): IndexChanges {
    const epoch = options?.epoch ?? (since === 0 ? this._epoch : undefined);
    const inherited = this._inherited;
    const continued =
      epoch === this._epoch || (inherited !== undefined && epoch === inherited.epoch && since <= inherited.generation);
    if (!continued || since < this._removedFloor || since > this._generation) {
      return { generation: this._generation, epoch: this._epoch, entries: [], removed: [], rescan: true };
    }
    const admits = options?.admits;
    const admitted = (path: string, kind: IndexEntryKind): boolean => {
      if (admits === undefined) {
        return true;
      }
      for (let at = path.indexOf('/'); at !== -1; at = path.indexOf('/', at + 1)) {
        if (!admits(path.slice(0, at), 'dir')) {
          return false;
        }
      }
      return admits(path, kind);
    };
    const removed: IndexRemoval[] = [];
    for (const [path, { kind, generation }] of this._removed) {
      if (generation > since && admitted(path, kind)) {
        removed.push({ path, kind, generation });
      }
    }
    return {
      generation: this._generation,
      epoch: this._epoch,
      entries: this.changedSince(since, options),
      removed,
    };
  }

  /**
   * The removal record as a snapshot stores it, under this index's epoch.
   *
   * @returns The record.
   */
  public removalSnapshot(): RemovalSnapshot {
    return {
      epoch: this._epoch,
      floor: this._removedFloor,
      removed: [...this._removed].map(([path, { kind, generation }]) => [path, kind === 'dir' ? 'd' : 'f', generation]),
    };
  }

  /**
   * Every file below a directory as stat rows relative to it: what the rooted
   * `statTree` answers, with content facts only where known (I3).
   *
   * @param prefix - Root-relative directory.
   * @param options - Optional mask, asked before a descent, and whether a pending entry is answered as its object.
   * @returns File rows relative to `prefix`.
   */
  public statTree(
    prefix: string,
    options?: { readonly admits?: IndexAdmits; readonly asObjects?: boolean },
  ): FileStatEntry[] {
    const rows: FileStatEntry[] = [];
    const start = this._resolve(segmentsOf(prefix));
    if (start?.children === undefined) {
      return rows;
    }
    const admits = options?.admits;
    const asObjects = options?.asObjects === true;
    /* The warm row of EQ5 (6,265 files in 10 ms): one pass over the nodes, paths built relative to `prefix` and the
     * name taken from the child's key, with no intermediate entry or generator step per file. */
    const visit = (relative: string, node: Node): void => {
      for (const [name, child] of node.children!) {
        const path = relative === '' ? name : `${relative}/${name}`;
        if (admits !== undefined && !admits(path, child.kind)) {
          continue;
        }
        if (child.kind === 'file') {
          rows.push(this._fileRow(child, { path, name }, asObjects));
        }
        if (child.children !== undefined) {
          visit(path, child);
        }
      }
    };
    visit('', start);
    return rows;
  }

  /**
   * Case-insensitive search over paths: a substring, or, when the query holds a
   * glob character (`*`, `?`), a glob (D18). `**` spans directories, `*` and `?`
   * stay inside one segment, and a pattern without a `/` matches the entry's name.
   *
   * @param query - Substring or glob to match.
   * @param options - Result cap, whether directories match, and the mask.
   * @returns Matches relative to the root.
   */
  public search(query: string, options?: IndexSearchOptions): FileStatEntry[] {
    const maxResults = options?.maxResults ?? defaultSearchMaxResults;
    const matches = searchMatcher(query);
    const results: FileStatEntry[] = [];
    for (const entry of this.walk('', { admits: options?.admits })) {
      if (results.length >= maxResults) {
        break;
      }
      const name = entry.path.split('/').at(-1) ?? entry.path;
      if (!matches(entry.path, name)) {
        continue;
      }
      if (entry.kind === 'file') {
        results.push(this._fileRow(entry, { path: entry.path, name }, options?.asObjects === true));
      } else if (options?.includeDirectories === true) {
        results.push({ path: entry.path, name, type: 'dir', size: 0, mtimeMs: entry.mtimeMs });
      }
    }
    return results;
  }

  /**
   * Record a completed file write. Facts come from the bytes the writer had in
   * hand; the provider's mtime is unknown until the next observation adopts it.
   *
   * @param path - Root-relative file path.
   * @param written - Byte size, the provider's mtime when known, and facts of the written bytes.
   */
  public recordFile(
    path: string,
    written: Readonly<{ size: number; mtimeMs?: number; facts?: ContentFacts; observedAt?: number }>,
  ): void {
    const generation = this._bump(path);
    const pendingMtime = written.mtimeMs === undefined;
    this._place(
      path,
      {
        kind: 'file',
        size: written.size,
        mtimeMs: written.mtimeMs ?? Date.now(),
        generation,
        ...(pendingMtime ? { pendingMtime } : {}),
        ...(written.facts === undefined
          ? {}
          : {
              facts: written.facts,
              factsAt: { size: written.size, mtimeMs: written.mtimeMs, observedAt: written.observedAt ?? Date.now() },
            }),
      },
      true,
    );
    this._land(path);
  }

  /**
   * Record a created directory and any missing ancestors.
   *
   * @param path - Root-relative directory path.
   */
  public recordDirectory(path: string): void {
    const generation = this._bump(path);
    if (this._resolve(segmentsOf(path))?.kind !== 'dir') {
      this._place(path, directoryNode(generation, Date.now()), true);
    }
  }

  /**
   * Record a removed file or directory, and everything below it.
   *
   * @param path - Root-relative path.
   */
  public remove(path: string): void {
    const kind = this._resolve(segmentsOf(path))?.kind ?? 'file';
    this._removedAt(path, kind, this._bump(path));
    this._detach(path);
  }

  /**
   * Record a rename. A source the index does not hold leaves the target
   * unknown: it is marked stale and re-observed by the next refresh. So is a
   * target moved while an observation is in flight, or before the index is
   * complete: the source's metadata is then a listing taken before the move, or
   * a snapshot no compare has validated yet.
   *
   * @param from - Root-relative source path.
   * @param to - Root-relative target path.
   */
  public move(from: string, to: string): void {
    const fromSegments = segmentsOf(from);
    const node = this._resolve(fromSegments);
    this._removedAt(from, node?.kind ?? 'file', this._bump(from));
    const generation = this._bump(to);
    if (node === undefined) {
      this._stale.add(to);
      return;
    }
    this._resolve(fromSegments.slice(0, -1))?.children?.delete(fromSegments.at(-1)!);
    const renumber = (current: Node): void => {
      current.generation = generation;
      for (const child of current.children?.values() ?? []) {
        renumber(child);
      }
    };
    renumber(node);
    this._place(to, node, true);
    if (this._observing.size > 0 || !this._complete) {
      this._stale.add(to);
    }
    this._land(to);
  }

  /**
   * Mark a path unknown after an external fact (another tab, an observer). The
   * next refresh re-observes it; no entry is trusted meanwhile.
   *
   * @param path - Root-relative path, `''` for the whole root.
   */
  public invalidate(path: string): void {
    this._stale.add(path);
    /* An observation in flight may have listed it before the fact: its merge keeps the path unknown. */
    if (this._observing.size > 0) {
      this._invalidated.set(path, ++this._clock);
    }
    if (!this._trustworthyMtime) {
      this._dropFacts(this._resolve(segmentsOf(path)));
    }
  }

  /**
   * Begin an observation of the provider (a scan, a compare or a scoped refresh).
   *
   * @returns Its token, to hand back to {@link ProjectIndex.completeObservation}: later-begun observations have
   *   greater tokens.
   */
  public beginObservation(): number {
    this._observing.add(++this._clock);
    return this._clock;
  }

  /**
   * Merge what an observation listed under `prefix` with what changed meanwhile.
   *
   * A path a mutation touched after the observation began keeps what the
   * mutation recorded, and a path an observation begun later already merged
   * keeps what that one listed (merges are monotone in the order observations
   * began, so a slow older listing never replaces a newer one's); every other
   * listed row replaces the index's view of that path, keeping its facts only
   * while `(size, mtimeMs)` is unchanged; an indexed path the observation did
   * not list is removed. Ends the observation either way.
   *
   * @param start - What {@link ProjectIndex.beginObservation} returned.
   * @param prefix - The subtree the rows completely describe; `''` for the root.
   * @param rows - Every entry under `prefix` the provider listed, head metadata
   *   only; rows for `''` complete the index. `undefined` for a failed listing.
   * @returns What changed and what is racy.
   */
  public completeObservation(
    start: number,
    prefix: string,
    rows: readonly ObservedRow[] | undefined,
  ): IndexCompareResult {
    try {
      if (rows === undefined) {
        return { checked: 0, mismatched: [], racy: [] };
      }
      const result = this._merge(start, prefix, rows);
      this._touch(prefix, start);
      return result;
    } finally {
      this._endObservation(start);
    }
  }

  /**
   * Merge what an observation found at exactly one path: its head metadata, or
   * nothing when it is gone. A mutation recorded meanwhile wins. Ends the observation.
   *
   * @param start - What {@link ProjectIndex.beginObservation} returned.
   * @param path - Root-relative path observed.
   * @param row - Its metadata, or `undefined` when it is absent.
   */
  public completePathObservation(start: number, path: string, row: ObservedRow | undefined): void {
    try {
      if (this._touchedSince(path, start)) {
        return;
      }
      /* What it found, a file, a directory or nothing, is newer than anything an earlier observation lists there. */
      this._touch(path, start);
      this._unstale(path, start);
      const node = this._resolve(segmentsOf(path));
      if (row === undefined) {
        if (node !== undefined) {
          this._detach(path);
          this._generation += 1;
          this._removedAt(path, node.kind, this._generation);
        }
        return;
      }
      if (
        node?.kind === row.kind &&
        (row.kind === 'dir' || (node.size === row.size && (node.mtimeMs === row.mtimeMs || node.pendingMtime === true)))
      ) {
        /* A write's own entry learns the provider's mtime, keeping what the write knew (its pending object, D9). */
        this._adoptMtime(node, row.mtimeMs);
        if (!this._trustworthyMtime) {
          this._dropFacts(node);
        }
        return;
      }
      this._generation += 1;
      this._place(
        path,
        row.kind === 'dir'
          ? directoryNode(this._generation, row.mtimeMs)
          : { kind: 'file', size: row.size, mtimeMs: row.mtimeMs, generation: this._generation },
        false,
      );
    } finally {
      this._endObservation(start);
    }
  }

  /**
   * Facts for one file, if they still describe its current bytes.
   *
   * @param path - Root-relative file path.
   * @returns The facts, or `undefined` when unknown or stale.
   */
  public factsFor(path: string): ContentFacts | undefined {
    const entry = this.entry(path);
    return entry === undefined ? undefined : this._validFacts(entry);
  }

  /**
   * True when a file's facts may be offered to a cut: they match its current
   * `(size, mtimeMs)`, no external fact left it unknown, and either they were
   * measured more than {@link timestampGranularityMilliseconds} after the bytes
   * changed (the racy guard) or, on a root whose trust switch is on, the trust
   * rule's row for the path vouches for them (E1b, ruling 5).
   *
   * A row decides alone, with no clock: it vouches only at the entry's exact
   * size and mtime, only when every id both it and the facts hold is equal,
   * and only for the digests the caller takes, each of which the row must hold
   * and equal. A row that disagrees, or lacks a digest asked, trusts nothing.
   *
   * @param path - Root-relative file path.
   * @param vouch - The trust rule's trusted row for the path and the digests taken, on a trusted root only.
   * @returns Whether the facts are trusted.
   */
  public trusted(path: string, vouch?: Vouch): boolean {
    const entry = this.entry(path);
    if (entry?.factsAt?.mtimeMs === undefined || this._validFacts(entry) === undefined || this._isStale(path)) {
      return false;
    }
    if (vouch !== undefined) {
      return rowVouches(vouch, entry, entry.facts);
    }
    return entry.factsAt.observedAt - entry.factsAt.mtimeMs > timestampGranularityMilliseconds;
  }

  /**
   * True when facts a read measured may key on this entry's metadata: no
   * observation is in flight and no external fact left the path unknown, so
   * the entry is the freshest account of the file there is.
   *
   * @param path - Root-relative file path.
   * @returns Whether a read may record facts here.
   */
  public settled(path: string): boolean {
    return this._complete && this._observing.size === 0 && !this._isStale(path);
  }

  /**
   * Record facts measured from bytes just read, at the metadata a head stat
   * reported before the read. The entry takes that metadata too: it is the
   * freshest observation of the path.
   *
   * @param path - Root-relative file path.
   * @param facts - What the bytes are.
   * @param at - Size and mtime of the bytes, and when they were read.
   */
  public recordFacts(
    path: string,
    facts: ContentFacts,
    at: Readonly<{ size: number; mtimeMs: number; observedAt: number }>,
  ): void {
    const node = this._resolve(segmentsOf(path));
    if (node?.kind !== 'file') {
      return;
    }
    /* What the facts held before were read from the bytes at this stat only when the path was not left unknown, they
     * were keyed on a known mtime (a write's own facts wait for the provider's, and a same-size rewrite may land
     * first), the read was outside the racy window (a same-size rewrite at the same mtime is otherwise possible), and
     * it is not newer than this one; otherwise they are replaced, never merged, so no facts mix reads of two bytes. */
    const previous = node.factsAt;
    const mergeable =
      previous !== undefined &&
      !this._isStale(path) &&
      at.observedAt >= previous.observedAt &&
      previous.mtimeMs !== undefined &&
      previous.observedAt - previous.mtimeMs > timestampGranularityMilliseconds;
    if (node.size !== at.size || node.mtimeMs !== at.mtimeMs || node.pendingMtime === true) {
      if (node.size !== at.size) {
        delete node.pending;
      }
      node.size = at.size;
      node.mtimeMs = at.mtimeMs;
      delete node.pendingMtime;
      node.generation = this._bump(path);
    }
    const merged = mergeable && node.facts !== undefined && this._validFacts(this._entryOf(path, node)) !== undefined;
    node.facts = merged ? { ...node.facts, ...facts } : facts;
    node.factsAt = { size: at.size, mtimeMs: at.mtimeMs, observedAt: at.observedAt };
    this._stale.delete(path);
  }

  /**
   * Make one file a pending entry: it holds the pointer of `object`. A write
   * over it, or an observation that finds its bytes changed, ends it. Kept in
   * the snapshot with every other mark (see {@link ProjectIndex.pendingSnapshot}).
   *
   * @param path - Root-relative file path.
   * @param object - The large object its pointer names.
   * @param observed - The size the pointer was written at: a file of another size is not the pointer, and is left
   *   as it is.
   */
  public markPending(path: string, object: PendingObject, observed?: Readonly<{ size: number }>): void {
    const node = this._resolve(segmentsOf(path));
    if (
      node?.kind !== 'file' ||
      (node.pending?.oid === object.oid && node.pending.size === object.size) ||
      (observed !== undefined && node.size !== observed.size)
    ) {
      return;
    }
    node.pending = object;
    node.generation = this._bump(path);
  }

  /**
   * Keep what the revision layer says the placeholders are (D9): it is their only writer, and reads the attributes
   * that make a pointer one. Each declared file the index holds at its pointer's size is pending on its object; every
   * other pending entry the declaration speaks for stops being one. A file of another size was written since, and is
   * left as it is.
   *
   * @param declared - The placeholders, by root-relative path.
   * @param scope - The paths the declaration speaks for; `under: ''` speaks for the whole root and stamps it declared.
   * @returns Whether a mark or the stamp changed.
   */
  public declarePending(declared: ReadonlyMap<string, DeclaredPlaceholder>, scope: DeclarationScope): boolean {
    let changed = 'under' in scope && scope.under === '' && !this._declared;
    if (changed) {
      this._declared = true;
    }
    const spoken =
      'paths' in scope
        ? scope.paths
        : [...this.walk(scope.under, { kinds: ['file'] })].flatMap((entry) =>
            entry.pending === undefined ? [] : [entry.path],
          );
    for (const path of spoken) {
      const node = this._resolve(segmentsOf(path));
      if (node?.pending !== undefined && !declared.has(path)) {
        delete node.pending;
        node.generation = this._bump(path);
        changed = true;
      }
    }
    for (const [path, { object, pointerSize }] of declared) {
      const node = this._resolve(segmentsOf(path));
      if (
        node?.kind === 'file' &&
        node.size === pointerSize &&
        (node.pending?.oid !== object.oid || node.pending.size !== object.size)
      ) {
        node.pending = object;
        node.generation = this._bump(path);
        changed = true;
      }
    }
    return changed;
  }

  /**
   * Know a tree's entries before its write lands them (D10). Each one the
   * checkout already holds is known now, a placeholder among them as a pending
   * entry; each one the write lands stays arriving until a write or a move puts
   * it at its path. A placeholder is not readable as its pointer: it stays
   * arriving, pending once its pointer lands, until its object's bytes do.
   * Replaces whatever an earlier write expected.
   *
   * @param entries - Every entry of the tree.
   */
  public expect(entries: readonly ExpectedEntry[]): void {
    this._arriving = new Map();
    for (const entry of entries) {
      if (entry.arriving || entry.pending !== undefined) {
        this._arriving.set(entry.path, entry);
      }
      if (!entry.arriving) {
        this._land(entry.path);
      }
    }
  }

  /** Whether a tree write expects entries now. */
  public get expecting(): boolean {
    return this._arriving !== undefined;
  }

  /**
   * Whether a path of the expected tree has not landed yet.
   *
   * @param path - Root-relative file path.
   * @returns `true` while it is arriving.
   */
  public arriving(path: string): boolean {
    return this._arriving?.has(path) === true;
  }

  /** End the expectation: the tree write is over, landed or not. */
  public endExpectation(): void {
    this._arriving = undefined;
  }

  /**
   * The large object a pending entry names.
   *
   * @param path - Root-relative file path.
   * @returns The object, or `undefined` when the path is not pending.
   */
  public pendingFor(path: string): PendingObject | undefined {
    return this._resolve(segmentsOf(path))?.pending;
  }

  /**
   * Every entry as snapshot rows. Facts are written only with a known mtime.
   *
   * @returns Serialized entries, parents before children.
   */
  public toSnapshot(): SnapshotRow[] {
    const rows: SnapshotRow[] = [];
    for (const entry of this.walk('')) {
      if (entry.kind === 'dir') {
        rows.push([entry.path, 'd', 0, entry.mtimeMs]);
        continue;
      }
      const facts = this._validFacts(entry);
      rows.push(
        facts === undefined || entry.factsAt?.mtimeMs === undefined
          ? [entry.path, 'f', entry.size, entry.mtimeMs]
          : [entry.path, 'f', entry.size, entry.mtimeMs, facts, entry.factsAt],
      );
    }
    return rows;
  }

  /**
   * Every pending entry by path, stored beside the snapshot rows so a reload
   * knows them without reading a file (D9, I3).
   *
   * @returns The pending objects by path.
   */
  public pendingSnapshot(): Record<string, PendingObject> {
    const pending: Record<string, PendingObject> = {};
    for (const entry of this.walk('', { kinds: ['file'] })) {
      if (entry.pending !== undefined) {
        pending[entry.path] = entry.pending;
      }
    }
    return pending;
  }

  /*
   * An arriving entry lands: its bytes are at its path now, pending when they are its placeholder's. Only bytes the
   * tree's size could be land it: a failed step's move-back puts the old file there, which is not the tree (I7).
   */
  private _land(path: string): void {
    const expected = this._arriving?.get(path);
    if (expected === undefined) {
      return;
    }
    const size = this._resolve(segmentsOf(path))?.size;
    const { pending } = expected;
    if (pending === undefined ? size === expected.size : size === pending.size) {
      this._arriving!.delete(path);
    } else if (pending !== undefined && size === expected.size) {
      this.markPending(path, pending);
    }
  }

  private _merge(start: number, prefix: string, rows: readonly ObservedRow[]): IndexCompareResult {
    /* What a mutation changed, or an observation begun later merged, since this one began: it keeps its own view. */
    const touchedSince = (path: string): boolean => this._touchedSince(path, start);
    const mismatched: string[] = [];
    const racy: string[] = [];
    const listed = new Set(rows.map((row) => row.path));
    /* Indexed paths the provider no longer lists. */
    const gone: string[] = [];
    for (const entry of this.walk(prefix)) {
      if (!listed.has(entry.path) && !this._touchedSince(entry.path, start, true)) {
        gone.push(entry.path);
      }
    }
    /* Detached after the walk, which a live detach would cut short; a gone
     * directory takes its gone descendants with it. */
    for (const path of gone) {
      const node = this._resolve(segmentsOf(path));
      if (node !== undefined) {
        this._detach(path);
        this._generation += 1;
        this._removedAt(path, node.kind, this._generation);
        mismatched.push(path);
      }
    }
    for (const row of rows) {
      if (touchedSince(row.path)) {
        continue;
      }
      const node = this._resolve(segmentsOf(row.path));
      if (node?.kind === row.kind) {
        if (row.kind === 'dir') {
          continue;
        }
        if (node.size === row.size && (node.mtimeMs === row.mtimeMs || node.pendingMtime === true)) {
          if (node.pendingMtime === true) {
            node.mtimeMs = row.mtimeMs;
            delete node.pendingMtime;
            this._adoptedMtimes += 1;
            if (node.factsAt !== undefined) {
              node.factsAt = { ...node.factsAt, mtimeMs: row.mtimeMs };
              /* Bytes modified after the writer measured them are not the
               * bytes it measured: a same-size rewrite since. */
              if (row.mtimeMs > node.factsAt.observedAt) {
                this._dropFacts(node);
              }
            }
          }
          if (!this._trustworthyMtime) {
            this._dropFacts(node);
            continue;
          }
          if (
            node.factsAt?.mtimeMs !== undefined &&
            node.factsAt.observedAt - row.mtimeMs <= timestampGranularityMilliseconds
          ) {
            racy.push(row.path);
          }
          continue;
        }
        node.size = row.size;
        node.mtimeMs = row.mtimeMs;
        delete node.facts;
        delete node.factsAt;
        delete node.pendingMtime;
        delete node.pending;
        this._generation += 1;
        node.generation = this._generation;
        mismatched.push(row.path);
        continue;
      }
      this._generation += 1;
      this._place(
        row.path,
        row.kind === 'dir'
          ? directoryNode(this._generation, row.mtimeMs)
          : { kind: 'file', size: row.size, mtimeMs: row.mtimeMs, generation: this._generation },
        false,
      );
      mismatched.push(row.path);
    }
    /* The listing answered every unknown path under the prefix, except one a
     * mutation or an external fact made unknown after the listing began. */
    for (const stale of this._stale) {
      if (isUnder(stale, prefix) && !touchedSince(stale)) {
        this._unstale(stale, start);
      }
    }
    if (prefix === '') {
      this._complete = true;
    }
    return { checked: rows.length, mismatched, racy: racy.filter((path) => !mismatched.includes(path)) };
  }

  /**
   * Whether a stamp after `start` names `path` or an ancestor; with `under`, or a descendant of it.
   *
   * @param path - Root-relative path.
   * @param start - The stamp an observation began at.
   * @param under - Whether a stamped descendant counts too (gone detection).
   * @returns Whether the observation keeps its own view of the path.
   */
  private _touchedSince(path: string, start: number, under = false): boolean {
    for (const [touched, stamp] of this._touched) {
      if (stamp > start && (isUnder(path, touched) || (under && isUnder(touched, path)))) {
        return true;
      }
    }
    return false;
  }

  /**
   * Stamp `path` at `stamp` (the later of two), while an observation is in flight.
   *
   * @param path - Root-relative path.
   * @param stamp - Its stamp: now, or the stamp the merging observation began at.
   */
  private _touch(path: string, stamp = ++this._clock): void {
    if (this._observing.size > 0) {
      this._touched.set(path, Math.max(stamp, this._touched.get(path) ?? 0));
    }
  }

  /**
   * End one observation, and drop every stamp no observation still in flight began before.
   *
   * @param start - The stamp the observation began at.
   */
  private _endObservation(start: number): void {
    this._observing.delete(start);
    const least = Math.min(...this._observing);
    for (const stamps of [this._touched, this._invalidated]) {
      for (const [path, stamp] of stamps) {
        if (stamp <= least) {
          stamps.delete(path);
        }
      }
    }
  }

  /**
   * Clear a path's unknown mark, unless an external fact named it after the observation `start` began.
   *
   * @param path - A stale path.
   * @param start - The stamp the observation began at.
   */
  private _unstale(path: string, start: number): void {
    if (!((this._invalidated.get(path) ?? 0) > start)) {
      this._stale.delete(path);
    }
  }

  private _isStale(path: string): boolean {
    for (const stale of this._stale) {
      if (isUnder(path, stale)) {
        return true;
      }
    }
    return false;
  }

  private _validFacts(entry: NodeFacts): ContentFacts | undefined {
    const { facts, factsAt } = entry;
    if (facts === undefined || factsAt === undefined || factsAt.size !== entry.size) {
      return undefined;
    }
    if (factsAt.mtimeMs !== undefined && factsAt.mtimeMs !== entry.mtimeMs) {
      return undefined;
    }
    return facts;
  }

  /* One file's stat row; a pending entry as its object when asked, whose facts are unknown until its bytes land (I7). */
  private _fileRow(entry: NodeFacts, at: Readonly<{ path: string; name: string }>, asObjects: boolean): FileStatEntry {
    const row = { path: at.path, name: at.name, type: 'file', mtimeMs: entry.mtimeMs } as const;
    return asObjects && entry.pending !== undefined
      ? { ...row, size: entry.pending.size, pending: true }
      : { ...row, size: entry.size, ...statFields(this._validFacts(entry)) };
  }

  /* A node a write recorded before the provider reported its mtime takes the provider's; its facts are re-measured. */
  private _adoptMtime(node: Node, mtimeMs: number): void {
    if (node.pendingMtime !== true) {
      return;
    }
    node.mtimeMs = mtimeMs;
    delete node.pendingMtime;
    this._dropFacts(node);
  }

  private _entryOf(path: string, node: Node): IndexEntry {
    return {
      path,
      kind: node.kind,
      size: node.size,
      mtimeMs: node.mtimeMs,
      generation: node.generation,
      ...(node.facts === undefined ? {} : { facts: node.facts }),
      ...(node.factsAt === undefined ? {} : { factsAt: node.factsAt }),
      ...(node.pending === undefined ? {} : { pending: node.pending }),
    };
  }

  private _bump(path: string): number {
    this._touch(path);
    return ++this._generation;
  }

  private _resolve(segments: readonly string[]): Node | undefined {
    let current: Node | undefined = this._root;
    for (const segment of segments) {
      current = current.children?.get(segment);
      if (current === undefined) {
        return undefined;
      }
    }
    return current;
  }

  /** Forget the facts of a node and everything below it. */
  private _dropFacts(node: Node | undefined): void {
    if (node === undefined) {
      return;
    }
    delete node.facts;
    delete node.factsAt;
    for (const child of node.children?.values() ?? []) {
      this._dropFacts(child);
    }
  }

  private _detach(path: string): void {
    const segments = segmentsOf(path);
    this._resolve(segments.slice(0, -1))?.children?.delete(segments.at(-1)!);
  }

  /**
   * Put a node at a path, creating missing ancestors. A file standing where an
   * ancestor directory belongs is replaced: one kind per path.
   */
  private _place(path: string, node: Node, mutation: boolean): void {
    const segments = segmentsOf(path);
    if (segments.length === 0) {
      return;
    }
    let current = this._root;
    for (const [at, segment] of segments.slice(0, -1).entries()) {
      let child = current.children!.get(segment);
      if (child?.children === undefined) {
        const generation = mutation ? this._generation : node.generation;
        if (child !== undefined) {
          /* A file where a directory now stands: that file is gone. */
          this._removedAt(segments.slice(0, at + 1).join('/'), 'file', generation);
        }
        child = directoryNode(generation, child === undefined ? 0 : Date.now());
        current.children!.set(segment, child);
      }
      current = child;
    }
    const name = segments.at(-1)!;
    const existing = current.children!.get(name);
    if (node.kind === 'dir' && existing?.kind === 'dir' && node.children?.size === 0) {
      existing.generation = node.generation;
      return;
    }
    /* What stood here and is not kept under the new node is gone: another kind, or a directory's other children. */
    if (existing !== undefined && existing !== node && (existing.kind !== node.kind || existing.kind === 'dir')) {
      this._removedAt(path, existing.kind, node.generation);
    }
    current.children!.set(name, node);
  }

  /* Remember one removal, newest last, dropping the oldest past the limit (S10). */
  private _removedAt(path: string, kind: IndexEntryKind, generation: number): void {
    this._removed.delete(path);
    this._removed.set(path, { kind, generation });
    while (this._removed.size > indexRemovalLimit) {
      const [oldest, record] = this._removed.entries().next().value!;
      this._removed.delete(oldest);
      this._removedFloor = Math.max(this._removedFloor, record.generation);
    }
  }
}
