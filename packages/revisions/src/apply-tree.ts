/**
 * Writing one tree over a checkout, and recovering the checkout when that fails.
 *
 * Moved out of `createRevisionActors` unchanged (W10.2) as a factory over the
 * seams the group actually reads: the checkout fence and the caller's capture
 * are *passed*, never re-created here, because holding one fence across the
 * capture and the apply is what closes the window `materializeTree` used to
 * refuse (W8c).
 */
import type { ChangesetEntry, ChangesetEntryReceipt, FileMode, PathPolicy, RowIds } from '@taucad/filesystem';
import {
  applyChangesetToProvider,
  inHandBytes,
  mapConcurrent,
  maximumChangesetBytes,
  maximumChangesetEntries,
  splitChangeset,
  workerTimings,
} from '@taucad/filesystem';
import { walk } from '@taucad/filesystem/content-ops';
import { ImmutableRevisionTree } from '#algorithms/index.js';
import type { RevisionId, RevisionTreeEntry, RevisionTreeInput } from '#algorithms/index.js';
import { revisionTreeFiles } from '#algorithms/revision-tree.js';
import { lfsPointerFor, maximumPointerBytes, readLfsPointer } from '#lfs.js';
import type { LfsPointer } from '#lfs.js';
import { equalBytes } from '#object-hash.js';
import type { ObjectFormat } from '#object-hash.js';
import { createBlobHashing } from '#tree-id-memo.js';
import { declaredPlaceholders, UnstoredLargeObjectsError } from '#large-object-fill.js';
import { isAttributesPath } from '#workspace-config.js';
import type { AttributesReading } from '#workspace-config.js';
import { entryClosurePaths } from '#open/entry-closure.js';
import { assertMaterializableRevisionTree } from '#portable-tree.js';
import { RevisionPortError } from '#revision-port.js';
import type { Checkout, RevisionPort } from '#revision-port.js';
import { parseTemporarySibling } from '#revision-temporary-sibling.js';
import type {
  ApplyingTreeOutcome,
  ApplyingTreePurpose,
  RevisionActorsOptions,
  RevisionFileSystem,
  UseCheckoutFileSystem,
} from '#revision-effects.types.js';

/*
 * How a disk that folds case and Unicode form may name a path. ponytail: `toLowerCase` is not full Unicode case
 * folding, so this is only a fast pre-filter for the exact listing check below. It is conservative: a pair it misses
 * keeps the one stat or read it costs anyway, and a pair it matches only costs a listing.
 */
const foldedName = (path: string): string => path.normalize('NFC').toLowerCase();

/**
 * Whether `path`'s own spelling is in its parent's listing, as a capture would list it.
 *
 * @param live - The checkout's tree.
 * @param path - A checkout path.
 * @returns Whether the parent lists exactly that name.
 */
const listedExactly = async (live: RevisionFileSystem, path: string): Promise<boolean> => {
  const separator = path.lastIndexOf('/');
  try {
    const names = await live.readdir(separator === -1 ? '' : path.slice(0, separator));
    return names.includes(path.slice(separator + 1));
  } catch (error) {
    const code = typeof error === 'object' && error !== null ? (error as NodeJS.ErrnoException).code : undefined;
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return false;
    }
    throw error;
  }
};

/* The reads a write's read-back keeps in flight: as many as a capture's mode reads (`revision-effects.ts`). */
const captureModeConcurrency = 16;

/* A failed write's bracket release, held for the caller that learns whether the write left the checkout torn. */
type HeldRelease = { release?: ((outcome?: ApplyingTreeOutcome) => void) | undefined };

/** One file a write lands: its bytes when held, its size alone while deferred (read as it lands). */
type TargetFile = Readonly<{
  path: string;
  mode: FileMode;
  size: number;
  content?: Uint8Array<ArrayBuffer>;
  /** A deferred file's blob id, which is how the write knows its bytes once it has dropped them. */
  oid?: string;
}>;

/*
 * The key a tree write's expectation rides under on an entry (`@taucad/filesystem`, `tree-write.ts`; STO-25 E1a):
 * the authority reads it under the path's token, and writes nothing of the changeset unless the path is still as
 * expected — the file this write captured there, or, where it creates, none.
 */
const treeWriteExpectedKey = Symbol.for('tau.fs.treeWrite.expected');

/*
 * The key a tree write's entry ids ride under on a changeset (`@taucad/filesystem`, `entry-ids.ts`; STO-25 E1b): by
 * changeset path, the raw ids of what each entry writes, so the record puts them in the path's row and no cut reads
 * the file back to learn them. A symbol-keyed property does not survive structured clone: a changeset that carries
 * one is handed to the checkout surface in this realm, and one posted across a realm arrives without its ids, its
 * rows then meaning "measure". A consumer uses an entry's ids only when that entry's receipt says `applied`: an entry
 * that failed, was skipped or is uncertain wrote other bytes or none, and its path measures. An applied entry's ids
 * hold until the write's read-back; a path it cannot verify is told to `unverified` before any rollback.
 */
const entryIdsKey = Symbol.for('tau.fs.entry.ids');
/* The version a changeset's record stamped on its rows, on its receipt (`@taucad/filesystem`, `entry-ids.ts`). */
const recordedVersionKey = Symbol.for('tau.fs.receipt.recordedVersion');
/** What one path's own record held: the ids its changeset carried, and the row version the record stamped. */
type HeldIds = Readonly<{ ids: RowIds; version: number }>;

type ExpectedFile = Readonly<{ content: Uint8Array<ArrayBuffer>; mode: FileMode }>;
type Expectation = ExpectedFile | Readonly<{ absent: true; creating?: ExpectedFile }>;

/**
 * An entry conditional on what this write expects at its path.
 *
 * @param entry - The write or delete.
 * @param expected - The file the checkout held at the path when this write captured it, or none where it creates.
 * @returns The entry, conditional on that.
 */
const expecting = (entry: ChangesetEntry, expected: Expectation | undefined): ChangesetEntry => {
  if (expected === undefined) {
    return entry;
  }
  const precondition = {
    [treeWriteExpectedKey]: 'absent' in expected ? expected : { content: expected.content, mode: expected.mode },
  };
  return { ...entry, ...precondition };
};

/**
 * The file a create's expectation names as its own landing, if any.
 *
 * @param entry - A changeset entry.
 * @returns The file the create writes, when it carries one.
 */
const creatingOf = (entry: ChangesetEntry): ExpectedFile | undefined => {
  const expected = (entry as { [treeWriteExpectedKey]?: Expectation })[treeWriteExpectedKey];
  return expected !== undefined && 'absent' in expected ? expected.creating : undefined;
};

/**
 * Recover a checkout an apply died in: put back every backup sibling whose
 * original is missing, and remove every other staged or backup sibling.
 *
 * An apply on a checkout other programs write moves a replaced file aside
 * before it publishes its staged bytes, so between the two the path is absent
 * and the backup is its only copy; this leaves every path holding its old
 * bytes or its new ones (I1). (A checkout only Tau writes takes a precondition
 * instead and writes no sibling, STO-25 E1a.) Exported at
 * `@taucad/revisions/apply-tree` beside the apply so the filesystem scenario
 * harness recovers a killed apply exactly as an open does.
 *
 * @param live - The checkout's tree.
 * @param admits - Whether the walk descends into a path (the checkout's versioned paths).
 * @public
 */
export const sweepTemporarySiblings = async (
  live: RevisionFileSystem,
  admits: (path: string) => boolean,
): Promise<void> => {
  try {
    for await (const entry of walk(live, '', { admits })) {
      const temporary = entry.kind === 'file' ? parseTemporarySibling(entry.relativePath) : undefined;
      if (temporary !== undefined) {
        // oxlint-disable-next-line no-await-in-loop -- each sibling is recovered as the walk reaches it.
        const originalPresent = await live.exists(temporary.originalPath);
        try {
          // oxlint-disable-next-line no-await-in-loop -- a backup is the only copy when its original is absent.
          await (temporary.role === 'backup' && !originalPresent
            ? live.rename(entry.relativePath, temporary.originalPath)
            : live.unlink(entry.relativePath));
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
            throw error;
          }
        }
      }
    }
  } catch (error) {
    /* A listing is a snapshot: an entry can be gone before the sweep reaches
     * it. Litter nobody removed is swept at the next open, so a vanished
     * directory is not a project that cannot be opened. */
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && (error as { name?: unknown }).name !== 'NotFoundError') {
      throw error;
    }
  }
};

/** Cancellation, the caller's own capture, and the brackets around one write. */
type MaterializeTreeOptions<Result> = Readonly<{
  signal?: AbortSignal;
  /**
   * The checkout's tree as the caller captured it, under the checkout fence
   * the caller is holding for this call.
   *
   * A caller that computes `target` *from* the live tree hands over the
   * capture it computed it from rather than paying a second walk for the
   * same bytes (CI4) — and, holding the fence across both, closes the window
   * a `validate` would otherwise have to refuse.
   */
  before?: ImmutableRevisionTree;
  validate?: (before: ImmutableRevisionTree) => Promise<void>;
  publish?: () => Promise<Result>;
  /** What the host's `onApplyingTree` bracket is told this write is; `apply` unless the caller says otherwise. */
  purpose?: ApplyingTreePurpose;
  /**
   * Paths whose target entry is a pointer to land as its stored object
   * (W11.3): each is written as a large-object source, `{ largeObject, size }`,
   * which a checkout that declares `largeObjectSources` materialises from its
   * own store, and verified by its receipt (the provider hashes the object
   * before it renames it into place) rather than by comparing bytes. One the
   * store no longer holds fails the write with `UnstoredLargeObjectsError`,
   * before anything is moved aside. A checkout without the capability refuses the write.
   */
  largeObjects?: ReadonlyMap<string, LfsPointer>;
}>;

/**
 * The tree a write must leave, or how to build it from the checkout as
 * captured under the fence, once `validate` has passed: what lets a write of
 * another revision read only the paths an oid diff says changed (D10).
 *
 * @public
 */
export type MaterializeTarget =
  | ImmutableRevisionTree
  | ((before: ImmutableRevisionTree) => Promise<ImmutableRevisionTree | DeferredRevisionTree>);

/**
 * A tree a write can begin from its structure alone (STO-25): what a whole
 * read of a revision costs before its first file can land.
 *
 * `held` carries the bytes a write must know before its bracket opens — the
 * manifest and the files it names, every attributes file and every file small
 * enough to be a large object's pointer — and `deferred` every other file by
 * its mode, the size its bytes have and its blob id. The write reads a
 * deferred file's bytes from `read` as it lands it, a bounded changeset at a
 * time after the entry closure, and knows a deferred file in the checkout by
 * its blob id, never by asking the store again.
 *
 * @public
 */
export type DeferredRevisionTree = Readonly<{
  held: ImmutableRevisionTree;
  deferred: ReadonlyMap<string, Readonly<{ mode: FileMode; size: number; oid: string }>>;
  /** The bytes of `paths` (deferred ones), by path, stopped only by the signal given; a path it lacks fails the write. */
  read: (paths: readonly string[], signal?: AbortSignal) => Promise<ReadonlyMap<string, Uint8Array<ArrayBuffer>>>;
}>;

/**
 * The paths whose bytes are the blob each names (by the format its id is
 * written in), one file at a time and never holding the thread: the
 * file-manager worker that runs a write also answers reads (STO-25). One
 * paced hashing covers the whole batch, so many small files cost their
 * hashing and a turn every few milliseconds, not a turn each. Each id is
 * memoised on the bytes, so a later cut of the same capture hashes nothing.
 *
 * @param candidates - Each path, the bytes it holds and the blob id it should be.
 * @returns The paths that are.
 */
const blobsAmong = async (
  candidates: Iterable<readonly [path: string, content: Uint8Array<ArrayBuffer>, oid: string]>,
): Promise<Set<string>> => {
  const matching = new Set<string>();
  const hashing = createBlobHashing();
  for (const [path, content, oid] of candidates) {
    // oxlint-disable-next-line no-await-in-loop -- one file's digest at a time bounds what is in flight.
    if ((await hashing.blobOid(content, oid.length === 64 ? 'sha256' : 'sha1')) === oid) {
      matching.add(path);
    }
  }
  return matching;
};

/**
 * Whether a target is known by its structure, its bytes read as it lands.
 *
 * @param target - A write's target.
 * @returns Whether it is a {@link DeferredRevisionTree}.
 * @public
 */
export const isDeferredRevisionTree = (
  target: ImmutableRevisionTree | DeferredRevisionTree,
): target is DeferredRevisionTree => !(target instanceof ImmutableRevisionTree) && 'deferred' in target;

/* Bytes, never a copy, of the files a store's tree read answered. */
const bytesOfTree = (tree: ImmutableRevisionTree): Map<string, Uint8Array<ArrayBuffer>> =>
  new Map([...revisionTreeFiles(tree)].map(([path, { content }]) => [path, content]));

/**
 * One revision's tree as a write can begin from it before its bytes are read
 * (STO-25): the store's listing gives every path, mode and size; the
 * manifest, the files it names, the attributes and every pointer-sized file
 * are read now, everything else as the write lands it.
 *
 * @param port - The store: its listing and its path-scoped reads.
 * @param revision - The revision whose tree is wanted.
 * @param options - Cancellation for every read, now and as the write lands.
 * @returns The deferred tree, or `undefined` when the store cannot list the
 *   tree with every file's size, or the tree holds an entry that is no file
 *   (a symbolic link or a submodule): the caller reads it whole.
 * @public
 */
export const readDeferredRevisionTree = async (
  port: Pick<RevisionPort, 'diff' | 'listTree' | 'readTree'>,
  revision: RevisionId,
  options: Readonly<{ signal?: AbortSignal }> = {},
): Promise<DeferredRevisionTree | undefined> => {
  const listing = await port.listTree?.(revision);
  if (listing === undefined || listing.some(({ size }) => size === undefined)) {
    return undefined;
  }
  /*
   * A listing names regular and executable files only. A tree that also holds
   * a symbolic link or a submodule is read whole, which refuses it as before,
   * rather than written without them for the next cut to record as deleted.
   */
  const every = await port.diff({ from: undefined, to: revision });
  if (every.length !== listing.length) {
    return undefined;
  }
  const listed = new Map(listing.map((file) => [file.path, file]));
  /* From this store alone, as a whole read is: a large object not here stays its pointer, for the fill. */
  const read = async (
    paths: readonly string[],
    signal: AbortSignal | undefined,
  ): Promise<Map<string, Uint8Array<ArrayBuffer>>> => {
    if (paths.length === 0) {
      return new Map();
    }
    const tree = await port.readTree(revision, {
      largeObjects: 'local',
      paths,
      ...(signal === undefined ? {} : { signal }),
    });
    if (tree === undefined) {
      throw new RevisionPortError('UNKNOWN_REVISION', `The store holds no tree for ${revision}.`);
    }
    return bytesOfTree(tree);
  };
  const { signal } = options;
  /* Pointers are no larger than `maximumPointerBytes`, so a larger file is never a placeholder. */
  const held = await read(
    listing
      .filter(({ path, size }) => path === 'tau.json' || isAttributesPath(path) || size! <= maximumPointerBytes)
      .map(({ path }) => path),
    signal,
  );
  const named = entryClosurePaths(held.get('tau.json')).filter((path) => listed.has(path) && !held.has(path));
  for (const [path, content] of await read(named, signal)) {
    held.set(path, content);
  }
  const rest = listing.filter(({ path }) => !held.has(path));
  return Object.freeze({
    held: new ImmutableRevisionTree(
      [...held].map(([path, content]): RevisionTreeInput => [path, content, listed.get(path)!.mode]),
    ),
    deferred: new Map(rest.map(({ path, mode, size, oid }) => [path, Object.freeze({ mode, size: size!, oid })])),
    /* Only the signal a caller passes: a rollback's read never inherits the open's cancellation. */
    read: async (paths: readonly string[], readSignal?: AbortSignal) => read(paths, readSignal),
  });
};

/**
 * A deferred file's bytes, checked against what the tree said they are.
 *
 * @param target - The deferred tree.
 * @param paths - Deferred paths to read.
 * @param signal - Stops the read.
 * @returns Their bytes by path.
 * @throws RevisionPortError when the store answers a path short, long or not at all.
 */
const readDeferred = async (
  target: DeferredRevisionTree,
  paths: readonly string[],
  signal: AbortSignal | undefined,
): Promise<ReadonlyMap<string, Uint8Array<ArrayBuffer>>> => {
  if (paths.length === 0) {
    return new Map();
  }
  const contents = await target.read(paths, signal);
  for (const path of paths) {
    const content = contents.get(path);
    if (content?.byteLength !== target.deferred.get(path)?.size) {
      throw new RevisionPortError('ENGINE_FAILED', `The store could not read ${path} as its tree lists it.`);
    }
  }
  return contents;
};

/**
 * A deferred tree whose files the checkout already holds, as their blob ids
 * say, held with the checkout's own bytes: nothing is read from the store, and
 * a write never rewrites or takes back a file it would leave as it is. A file
 * the checkout holds otherwise stays deferred, and is changed.
 *
 * @param target - The deferred tree.
 * @param before - The checkout as captured under the fence.
 * @returns The tree with those files held.
 */
const resolveDeferred = async (
  target: DeferredRevisionTree,
  before: ImmutableRevisionTree,
): Promise<DeferredRevisionTree> => {
  const beforeFiles = revisionTreeFiles(before);
  const same = await blobsAmong(
    [...target.deferred].flatMap(([path, { size, oid }]) => {
      const current = beforeFiles.get(path)?.content;
      return current?.byteLength === size ? [[path, current, oid] as const] : [];
    }),
  );
  const kept = [...target.deferred].filter(([path]) => same.has(path));
  if (kept.length === 0) {
    return target;
  }
  const beforeHeld = new Set(kept.map(([path]) => path));
  return Object.freeze({
    ...target,
    held: new ImmutableRevisionTree([
      ...target.held.entries().map(({ path, content, mode }): RevisionTreeInput => [path, content, mode]),
      ...kept.map(([path, { mode }]): RevisionTreeInput => [path, beforeFiles.get(path)!.content, mode]),
    ]),
    deferred: new Map([...target.deferred].filter(([path]) => !beforeHeld.has(path))),
  });
};

/* A tree with the target's paths and modes and none of its bytes: what a path check and a capture's modes read. */
const shapeOf = (target: DeferredRevisionTree): ImmutableRevisionTree => {
  const empty = new Uint8Array();
  return new ImmutableRevisionTree([
    ...[...revisionTreeFiles(target.held)].map(([path, { mode }]): RevisionTreeInput => [path, empty, mode]),
    ...[...target.deferred].map(([path, { mode }]): RevisionTreeInput => [path, empty, mode]),
  ]);
};

/**
 * What a write knows of its target before any byte lands: every held file's
 * bytes, and a deferred file's mode and size until it lands (STO-25).
 *
 * @param target - The write's target.
 * @returns The deferred tree if it is one, the held files, the target's paths
 *   and modes as a tree (the held tree itself when nothing is deferred), and
 *   each file by path.
 */
const targetOf = (
  target: ImmutableRevisionTree | DeferredRevisionTree,
): Readonly<{
  deferred: DeferredRevisionTree | undefined;
  held: ImmutableRevisionTree;
  shape: ImmutableRevisionTree;
  targetFiles: Map<string, TargetFile>;
}> => {
  if (!isDeferredRevisionTree(target)) {
    return {
      deferred: undefined,
      held: target,
      shape: target,
      targetFiles: new Map(
        target
          .entries()
          .map((entry): [string, TargetFile] => [entry.path, { ...entry, size: entry.content.byteLength }]),
      ),
    };
  }
  return {
    deferred: target,
    held: target.held,
    shape: shapeOf(target),
    targetFiles: new Map([
      ...target.held
        .entries()
        .map((entry): [string, TargetFile] => [entry.path, { ...entry, size: entry.content.byteLength }]),
      ...[...target.deferred].map(([path, { mode, size, oid }]): [string, TargetFile] => [
        path,
        { path, mode, size, oid },
      ]),
    ]),
  };
};

/**
 * The sourced paths of one write, checked against the tree and the checkout.
 *
 * A path is sourced only where the target holds that object's pointer, so a
 * stale map can never land an object over different content. A checkout that
 * does not declare `largeObjectSources` cannot take one at all.
 *
 * @param live - The checkout's tree.
 * @param targetFiles - The target's entries by path.
 * @param objects - The caller's side map, if any.
 * @returns The objects to land by path.
 */
const sourcedLargeObjects = (
  live: RevisionFileSystem,
  targetFiles: ReadonlyMap<string, Readonly<{ content?: Uint8Array<ArrayBuffer> }>>,
  objects: ReadonlyMap<string, LfsPointer> | undefined,
): ReadonlyMap<string, LfsPointer> => {
  if (objects === undefined || objects.size === 0) {
    return new Map();
  }
  if (live.capabilities.largeObjectSources !== true) {
    throw new RevisionPortError('ENGINE_FAILED', 'This checkout cannot land a large object from its store.');
  }
  return new Map(
    [...objects].filter(([path, object]) => {
      const pointer = readLfsPointer(targetFiles.get(path)?.content ?? new Uint8Array());
      return pointer?.oid === object.oid && pointer.size === object.size;
    }),
  );
};

/**
 * Whether a checkout file already holds one object's bytes: its size first,
 * so only a file of the right length is hashed.
 *
 * @param content - The file's bytes.
 * @param object - The object it should hold.
 * @returns Whether the file is that object.
 */
/** One path as a write's verification reads it back: its bytes only where they are compared. */
type VerifiedEntry = Readonly<{ size: number; mode: FileMode; content?: Uint8Array<ArrayBuffer> }>;

const holdsObject = (content: Uint8Array<ArrayBuffer>, object: LfsPointer): boolean =>
  content.byteLength === object.size &&
  readLfsPointer(content) === undefined &&
  lfsPointerFor(content).pointer.oid === object.oid;

/**
 * Build the apply/recover/materialize trio over one project's checkout seams.
 *
 * Exported at `@taucad/revisions/apply-tree` so the filesystem scenario
 * harness (charter W0, S3/S16/S17) drives this exact apply protocol on real
 * OPFS rather than a copy of it; `createRevisionActors` is its production caller.
 *
 * @public
 * @param dependencies - Every value the group reads from the actor closure:
 *   how to open a checkout, how to capture one, the fence, the checkout's
 *   tree-id reader, and the temporary-sibling pair an apply stages through.
 * @returns `materializeTree`, and the entry primitives the evidence
 *   reconciliation reads through as well.
 */
export const createApplyTreeEffects = (
  dependencies: Readonly<{
    useFileSystem: UseCheckoutFileSystem;
    capture: (place: Checkout, modeBasis?: ImmutableRevisionTree) => Promise<ImmutableRevisionTree>;
    onApplyingTree: RevisionActorsOptions['onApplyingTree'];
    /** Prepare the verified target before exposing bytes, and recheck its identity before publication. */
    prepareTarget?: (
      place: Checkout,
      target: ImmutableRevisionTree,
      signal: AbortSignal | undefined,
    ) => Promise<Readonly<{ tree: ImmutableRevisionTree; verify?: () => Promise<void> }>>;
    policy: PathPolicy;
    withCheckoutFence: <Result>(checkoutId: string, operation: () => Promise<Result>) => Promise<Result>;
    /** The tree id a capture of this checkout records as, through its warm memo (E3). */
    checkoutTreeId: (checkoutId: string, tree: ImmutableRevisionTree) => Promise<string>;
    temporarySibling: (path: string, role: 'staged' | 'backup') => string;
    unlinkIfPresent: (live: RevisionFileSystem, path: string) => Promise<void>;
    /** How the repository reads its attributes (`core.ignoreCase`), as the declaration and the fill read them. */
    attributesReading?: () => Promise<AttributesReading>;
    /**
     * The store's object format, which a written file's blob id is in (E1b). Without it the format is the one a
     * deferred file's id is written in, and a write with none carries no blob id for its bytes: their rows measure.
     */
    objectFormat?: () => Promise<ObjectFormat>;
    /**
     * Told, before any rollback, every path a failed write could not verify and every path whose carried id no byte
     * proved: the ids a changeset carried for them may name bytes the disk does not hold, so the trust table voids
     * them (E1b). Nothing by default.
     */
    unverified?: (paths: readonly string[]) => void | Promise<void>;
    /**
     * Told what a write that verified left at the paths it wrote, as read back (a cloned object's bytes are not read,
     * so it is `undefined`), and the paths it removed: the host's newest observation of the checkout, which a cut
     * that names its changed paths starts from, learns them as the capture that closed every write once told it.
     */
    landed?: (
      place: Checkout,
      landing: Readonly<{
        written: ReadonlyMap<string, Readonly<{ content: Uint8Array<ArrayBuffer>; mode: FileMode }> | undefined>;
        removed: readonly string[];
      }>,
    ) => void;
  }>,
): Readonly<{
  equalEntry: (
    left: Readonly<{ content: Uint8Array<ArrayBuffer>; mode: FileMode }> | undefined,
    right: Readonly<{ content: Uint8Array<ArrayBuffer>; mode: FileMode }> | undefined,
  ) => boolean;
  entryOf: (
    live: RevisionFileSystem,
    path: string,
    modeless?: FileMode,
  ) => Promise<Readonly<{ content: Uint8Array<ArrayBuffer>; mode: FileMode }> | undefined>;
  materializeTree: <Result = void>(
    place: Checkout,
    target: MaterializeTarget,
    materialization?: MaterializeTreeOptions<Result>,
  ) => Promise<Readonly<{ paths: readonly string[]; result: Result | undefined }>>;
  /**
   * Put back what a failed write left torn when its own rollback failed too:
   * the same rollback, run again against the checkout as it is now.
   *
   * @returns Whether the checkout was torn and is whole again.
   */
  repairTornCheckout: (place: Checkout) => Promise<boolean>;
}> => {
  const {
    useFileSystem,
    capture,
    onApplyingTree,
    policy,
    withCheckoutFence,
    checkoutTreeId,
    temporarySibling,
    unlinkIfPresent,
  } = dependencies;
  const attributesReading = dependencies.attributesReading ?? (async (): Promise<AttributesReading> => ({}));

  const equalEntry = (
    left: Readonly<{ content: Uint8Array<ArrayBuffer>; mode: FileMode }> | undefined,
    right: Readonly<{ content: Uint8Array<ArrayBuffer>; mode: FileMode }> | undefined,
  ): boolean =>
    left === undefined ? right === undefined : right?.mode === left.mode && equalBytes(left.content, right.content);

  /** `modeless` is the mode read where the checkout keeps none (OPFS, IndexedDB, a picked folder): the expected one. */
  const entryOf = async (
    live: RevisionFileSystem,
    path: string,
    modeless: FileMode = '100644',
  ): Promise<Readonly<{ content: Uint8Array<ArrayBuffer>; mode: FileMode }> | undefined> => {
    try {
      const content = await live.readFile(path);
      const mode = (await live.getFileMode?.(path)) ?? modeless;
      return { content, mode };
    } catch (error) {
      const code = typeof error === 'object' && error !== null ? (error as NodeJS.ErrnoException).code : undefined;
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        return undefined;
      }
      throw error;
    }
  };

  /**
   * What a write wrote and removed, read back path by path (#2010; STO-25 E1b): the paths it wrote and removed are all
   * it verifies, so an edit to any other path meanwhile is not its business, and walking the whole checkout to read
   * them was most of a write. A cloned object is checked by its size, never read; any other written path by its
   * bytes; a removed path by whether a file is still there. A mode the checkout cannot hold is the target's, as a
   * capture over that target reads it.
   *
   * @param live - The checkout's tree.
   * @param written - The paths the write wrote, the paths it removed, the tree it wrote by path, and the paths it
   *   cloned from the store by the object they name.
   * @returns What each path holds now; a path that is gone, or is a directory, is absent.
   */
  const writtenEntries = async (
    live: RevisionFileSystem,
    written: Readonly<{
      paths: readonly string[];
      removed?: readonly string[];
      targetFiles: ReadonlyMap<string, Readonly<{ mode: FileMode }>>;
      sourced: ReadonlyMap<string, LfsPointer>;
    }>,
  ): Promise<Map<string, VerifiedEntry>> => {
    const { paths, removed = [], targetFiles, sourced } = written;
    const absent = (error: unknown): boolean => {
      const code = typeof error === 'object' && error !== null ? (error as NodeJS.ErrnoException).code : undefined;
      return code === 'ENOENT' || code === 'ENOTDIR' || code === 'EISDIR';
    };
    /*
     * On a disk that folds case or Unicode form, a removed path's stat answers for a written path that differs from it
     * only so (`readme.md` removed, `README.md` written), and the written path's read answers from the removed one.
     * Only there is either name looked up in its parent's listing, exactly, as a capture would have listed it: every
     * other path costs its one read or stat.
     */
    const writtenFolded = new Set(paths.map((path) => foldedName(path)));
    const removedFolded = new Set(removed.map((path) => foldedName(path)));
    const read = async (path: string): Promise<readonly [string, VerifiedEntry] | undefined> => {
      if (removedFolded.has(foldedName(path)) && !(await listedExactly(live, path))) {
        return undefined;
      }
      const content = sourced.has(path) ? undefined : await live.readFile(path);
      const stat = content === undefined ? await live.stat(path) : undefined;
      if (stat?.type === 'dir') {
        return undefined;
      }
      const size = content?.byteLength ?? stat?.size ?? 0;
      const mode = (await live.getFileMode?.(path)) ?? targetFiles.get(path)?.mode ?? '100644';
      return [path, { size, mode, ...(content === undefined ? {} : { content }) }];
    };
    /* A removed path is verified by what stands there: a directory is the tree's own folder or someone else's. */
    const standing = async (path: string): Promise<readonly [string, VerifiedEntry] | undefined> => {
      const stat = await live.stat(path);
      if (stat.type === 'dir' || (writtenFolded.has(foldedName(path)) && !(await listedExactly(live, path)))) {
        return undefined;
      }
      return [path, { size: stat.size, mode: '100644' }];
    };
    /* As many at once as a capture reads modes (`captureModeConcurrency`), never one per path at once. */
    const entries = await mapConcurrent(
      [...paths.map((path) => ({ path, check: read })), ...removed.map((path) => ({ path, check: standing }))],
      captureModeConcurrency,
      async ({ path, check }) => {
        try {
          return await check(path);
        } catch (error) {
          if (absent(error)) {
            return undefined;
          }
          throw error;
        }
      },
    );
    return new Map(entries.filter((entry) => entry !== undefined));
  };

  /**
   * A resumed tree write's own earlier landing, told as landed: a create whose path it found taken, and whose path
   * holds exactly the file it writes. Its precondition passed on that file under the path's token, so nothing else of
   * the changeset was refused for it; it is read again here, after the refusal, and only that file passes. Anything
   * else there stays refused (P5), and nothing is written over it either way.
   *
   * @param live - The checkout's tree.
   * @param entries - One changeset's entries.
   * @param receipts - Their receipts, in order.
   * @returns The receipts, each such create's as applied.
   */
  const ownLandings = async (
    live: RevisionFileSystem,
    entries: readonly ChangesetEntry[],
    receipts: readonly ChangesetEntryReceipt[],
  ): Promise<readonly ChangesetEntryReceipt[]> =>
    Promise.all(
      receipts.map(async (receipt, index): Promise<ChangesetEntryReceipt> => {
        const entry = entries[index]!;
        const creating = creatingOf(entry);
        if (creating === undefined || (receipt.error as { code?: unknown } | undefined)?.code !== 'EEXIST') {
          return receipt;
        }
        const { path } = entry as Readonly<{ path: string }>;
        /* By its exact name: on a disk that folds case, the file there may be another spelling with the same bytes. */
        return equalEntry(await entryOf(live, path, creating.mode), creating) && (await listedExactly(live, path))
          ? { index: receipt.index, outcome: 'applied', kind: 'file' }
          : receipt;
      }),
    );

  /**
   * Apply entries as bounded changesets through the checkout surface's own
   * `apply` (one lock set, one change event and one cross-tab notice each), or
   * straight to a bare provider that has no authority above it.
   *
   * @param live - The checkout's tree.
   * @param changesets - Each changeset's entries, every one within the bound.
   * @param options - `signal`: abort stops later changesets and later phases. `recovering`: a put-back or clean-up
   *   runs every changeset; any other write stops at the first changeset with an entry that did not apply, and skips
   *   the rest. `written`: where the paths this write wrote itself are kept, all a rollback may undo. `identify.ids`:
   *   the ids of what one changeset's entries write, by path, which the changeset carries under `entryIdsKey`.
   * @returns Every entry's receipt, in the order given.
   */
  const applyChangesets = async (
    live: RevisionFileSystem,
    changesets: ReadonlyArray<readonly ChangesetEntry[]>,
    options: Readonly<{
      signal?: AbortSignal | undefined;
      recovering?: boolean;
      written?: Set<string>;
      identify?:
        | Readonly<{
            ids: (entries: readonly ChangesetEntry[]) => Promise<Readonly<Record<string, RowIds>>>;
            /* Each path whose entry applied, with the ids it carried and the version its record stamped (E1b-VI). */
            held: Map<string, HeldIds>;
          }>
        | undefined;
    }> = {},
  ): Promise<ChangesetEntryReceipt[]> => {
    const { signal, recovering = false, written, identify } = options;
    /* An own landing was not written now, so it is never a path a rollback undoes (fix 3). */
    const noteWritten = (entries: readonly ChangesetEntry[], landed: (index: number) => boolean): void => {
      for (const [index, entry] of entries.entries()) {
        if (landed(index)) {
          for (const path of 'path' in entry ? [entry.path] : [entry.from, entry.to]) {
            written?.add(path);
          }
        }
      }
    };
    const receipts: ChangesetEntryReceipt[] = [];
    let refused = false;
    for (const entries of changesets) {
      if (entries.length === 0) {
        continue;
      }
      if (refused) {
        receipts.push(...entries.map((_, index): ChangesetEntryReceipt => ({ index, outcome: 'skipped' })));
        continue;
      }
      /* An abort between changesets skips the rest rather than throwing, so a
       * caller still holds a receipt per entry and can undo what landed. */
      if (signal?.aborted === true) {
        receipts.push(
          ...entries.map((_, index): ChangesetEntryReceipt => ({ index, outcome: 'skipped', error: signal.reason })),
        );
        continue;
      }
      /* No origin key yet: until STO-25 E4c opens the checkout's `treeWrite` row, this tree write's changesets are
       * edits. E4c sets `Symbol.for('tau.fs.treeWrite.origin')` here, `{ treeWrite, generation }` from that row, and
       * the seam then marks them only for the row's owner at its generation (`@taucad/filesystem`, `tree-write.ts`). */
      // oxlint-disable-next-line no-await-in-loop -- each changeset's ids are of the bytes it is about to write.
      const ids = await identify?.ids(entries);
      const changeset = {
        entries,
        ...(signal === undefined ? {} : { signal }),
        ...(ids === undefined || Object.keys(ids).length === 0 ? {} : { [entryIdsKey]: ids }),
      };
      let receipt: Awaited<ReturnType<typeof applyChangesetToProvider>>;
      try {
        // oxlint-disable-next-line no-await-in-loop -- bounded changesets land in order so a save can interleave (D2).
        receipt = await (live.apply === undefined ? applyChangesetToProvider(live, changeset) : live.apply(changeset));
      } catch (error) {
        /* Any of it may have landed: the rollback still reverts only a path that holds the target's file. */
        noteWritten(entries, () => true);
        throw error;
      }
      noteWritten(entries, (index) => ['applied', 'uncertain'].includes(receipt.entries[index]?.outcome ?? ''));
      /* Only an entry this changeset's own record wrote: an own landing found later was not recorded now (E1b-VI). */
      const version: unknown = Reflect.get(receipt, recordedVersionKey);
      for (const [index, entry] of entries.entries()) {
        const carried = entry.op === 'write' ? ids?.[entry.path] : undefined;
        if (typeof version === 'number' && carried !== undefined && receipt.entries[index]?.outcome === 'applied') {
          identify?.held.set((entry as Readonly<{ path: string }>).path, { ids: carried, version });
        }
      }
      // oxlint-disable-next-line no-await-in-loop -- read only for a create refused, before the next changeset.
      const landed = await ownLandings(live, entries, receipt.entries);
      receipts.push(...landed);
      refused = !recovering && landed.some(({ outcome }) => outcome !== 'applied');
    }
    return receipts;
  };

  /**
   * Raise the first entry that did not apply: a create that found its path
   * taken, or a replacement or removal whose file changed since the capture,
   * is a checkout conflict; anything else the provider's own error.
   *
   * @param receipts - Receipts, in the order of `paths`.
   * @param paths - The checkout path each receipt is for.
   * @param creating - The receipts are of creates: a path no longer absent was created since the capture.
   */
  const raiseRefusal = (
    receipts: readonly ChangesetEntryReceipt[],
    paths: readonly string[],
    creating = false,
  ): void => {
    /* The entry that refused or broke, before one its changeset then skipped. */
    const failed = receipts.findIndex(({ outcome }) => outcome === 'failed' || outcome === 'uncertain');
    const index = failed === -1 ? receipts.findIndex(({ outcome }) => outcome !== 'applied') : failed;
    if (index === -1) {
      return;
    }
    const { error } = receipts[index]!;
    const others = paths.filter(
      (_, position) =>
        position !== index && receipts[position]?.outcome !== undefined && receipts[position].outcome !== 'applied',
    );
    const also =
      others.length === 0
        ? ''
        : ` ${String(others.length)} more ${others.length === 1 ? 'file was' : 'files were'} refused: ${others.join(', ')}.`;
    const code = (error as { code?: unknown } | undefined)?.code;
    if (code === 'EEXIST' || (creating && code === 'ECHANGED')) {
      throw new RevisionPortError(
        'CHECKOUT_CONFLICT',
        `${paths[index]!} was created while these files were being updated.${also}`,
      );
    }
    if (code === 'ECHANGED') {
      throw new RevisionPortError(
        'CHECKOUT_CONFLICT',
        `${paths[index]!} changed while these files were being updated.`,
      );
    }
    /* The provider's error is thrown unchanged: a DOMException's message cannot
     * be assigned, so the other refusals are logged instead of appended. */
    if (also !== '') {
      console.warn(`[revisions] ${paths[index]!} could not be published.${also}`);
    }
    throw error instanceof Error ? error : new Error(`Writing ${paths[index]!} did not apply.`, { cause: error });
  };

  /**
   * Move each path aside to its backup and prove the bytes moved are the ones
   * this apply expected to replace. On a mismatch or a refusal every backup
   * goes back where nothing took its path since, and the apply stops.
   *
   * The write on a checkout other programs also write (`externallyEdited`: a
   * folder on disk). There a read before the write cannot hold the file still,
   * since no lock of ours stops another program; a move is one step, so the
   * bytes it moved are the bytes it proves (STO-25 E1a keeps it there).
   *
   * @param live - The checkout's tree.
   * @param moves - Each live path, its expected entry and its backup sibling.
   * @param writing - Abort stops later changesets; the paths moved are kept as the write's own.
   */
  const moveAsideVerified = async (
    live: RevisionFileSystem,
    moves: ReadonlyArray<Readonly<{ path: string; backup: string; expected: RevisionTreeEntry | undefined }>>,
    writing: Readonly<{ signal: AbortSignal | undefined; written: Set<string> }>,
  ): Promise<void> => {
    const receipts = await applyChangesets(
      live,
      splitChangeset(moves.map(({ path, backup }): ChangesetEntry => ({ op: 'move', from: path, to: backup }))),
      writing,
    );
    const moved = moves.filter((_, index) => receipts[index]?.outcome === 'applied');
    const verified = await Promise.all(
      moved.map(async (move) => equalEntry(await entryOf(live, move.backup, move.expected?.mode), move.expected)),
    );
    const changed = moved.find((_, index) => !verified[index]);
    if (changed === undefined && moved.length === moves.length) {
      return;
    }
    const free = await Promise.all(moved.map(async ({ path }) => !(await live.exists(path))));
    await applyChangesets(
      live,
      splitChangeset(
        moved.flatMap(({ path, backup }, index): ChangesetEntry[] =>
          free[index] === true ? [{ op: 'move', from: backup, to: path }] : [],
        ),
      ),
      { recovering: true, written: writing.written },
    );
    if (changed !== undefined) {
      throw new RevisionPortError('CHECKOUT_CONFLICT', `${changed.path} changed while these files were being updated.`);
    }
    raiseRefusal(
      receipts,
      moves.map(({ path }) => path),
    );
  };

  /**
   * Remove the directories that removing `removedPaths` left empty, as Git does.
   *
   * Without this a directory the tree dropped stays behind empty, and a revision
   * that turns `foo/bar` into a file `foo` finds `foo` already taken. Deepest
   * first, so a parent is tried after its children; the checkout root and every
   * directory the target still writes into are never tried. A directory that
   * still holds anything — an unversioned or ignored file, or a person's own
   * empty folder — refuses a non-recursive `rmdir` and stays, as does a path
   * something else already made a file again.
   *
   * @param live - The checkout's tree.
   * @param removedPaths - The files this apply removed.
   * @param targetPaths - Every file the target tree holds.
   */
  const pruneEmptiedDirectories = async (
    live: RevisionFileSystem,
    removedPaths: readonly string[],
    targetPaths: Iterable<string>,
  ): Promise<void> => {
    const parentsOf = (path: string): string[] =>
      path
        .split('/')
        .slice(0, -1)
        .map((_, index, segments) => segments.slice(0, index + 1).join('/'));
    const kept = new Set([...targetPaths].flatMap((path) => parentsOf(path)));
    const emptied = [...new Set(removedPaths.flatMap((path) => parentsOf(path)))]
      .filter((directory) => !kept.has(directory))
      .sort((left, right) => right.length - left.length || right.localeCompare(left));
    for (const directory of emptied) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- a child must go before its parent can be empty.
        await live.rmdir(directory);
      } catch (error) {
        const code = typeof error === 'object' && error !== null ? (error as NodeJS.ErrnoException).code : undefined;
        if (code !== 'ENOTEMPTY' && code !== 'ENOENT' && code !== 'ENOTDIR') {
          throw error;
        }
      }
    }
  };

  /**
   * Write one tree over a checkout and verify exactly what it applied.
   *
   * The same primitive a settlement runs and a restore runs — applying a stored
   * revision *is* writing its tree — and it verifies only the paths it wrote,
   * because the preview pipeline writes its own outputs into the same root
   * unfenced and a whole-tree comparison failed on bytes this never touched.
   *
   * @param place - The checkout being written.
   * @param target - The tree it must carry.
   * @param applyOptions - Its already captured tree and optional cancellation signal.
   * @returns The paths this call wrote or removed, sorted.
   */
  const applyTree = async (
    place: Checkout,
    target: ImmutableRevisionTree | DeferredRevisionTree,
    applyOptions: Readonly<{
      from: ImmutableRevisionTree;
      signal?: AbortSignal;
      purpose?: ApplyingTreePurpose;
      /* Where a failed write leaves its bracket's release, for the caller to tell once it knows the checkout's state. */
      held?: HeldRelease;
      largeObjects?: ReadonlyMap<string, LfsPointer>;
      /* Where the paths this write wrote itself are kept, for the rollback that undoes only those. */
      written?: Set<string>;
    }>,
  ): Promise<readonly string[]> =>
    useFileSystem(place, async (live) => {
      const { from, signal, purpose = 'apply', written = new Set<string>() } = applyOptions;
      signal?.throwIfAborted();
      const { deferred, held, shape, targetFiles } = targetOf(target);
      /* Every path a changeset carried an id for, until the read-back proves it; and what the read-back found unverified. */
      const owed = new Set<string>();
      let unverified: readonly string[] = [];
      assertMaterializableRevisionTree(shape, policy);
      const liveFiles = new Map(from.entries().map((entry) => [entry.path, entry]));
      /* Other programs write this checkout (a folder on disk): no lock of ours holds a file between a read and a
       * write, so its replacements and removals move aside and verify, as before E1a. A checkout only Tau writes
       * takes the precondition, checked under the path's lock. */
      const outsideWriters = live.capabilities.externallyEdited === true;
      const sourced = sourcedLargeObjects(live, targetFiles, applyOptions.largeObjects);
      const removedPaths = [...liveFiles.keys()]
        .filter((path) => !targetFiles.has(path))
        .sort((left, right) => right.length - left.length || right.localeCompare(left));
      const changedFiles = [...targetFiles].filter(([path, entry]) => {
        const current = liveFiles.get(path);
        const object = sourced.get(path);
        if (object !== undefined) {
          return current === undefined || current.mode !== entry.mode || !holdsObject(current.content, object);
        }
        /* A deferred file the checkout holds at its size was read before the write began (`resolveDeferred`). */
        return (
          current === undefined ||
          entry.content === undefined ||
          !equalBytes(current.content, entry.content) ||
          current.mode !== entry.mode
        );
      });
      /* What each write carries: a sourced path its object by id, any other its bytes. */
      const dataOf = (
        path: string,
        content: Uint8Array<ArrayBuffer>,
      ): Extract<ChangesetEntry, { op: 'write' }>['data'] => {
        const object = sourced.get(path);
        return object === undefined ? content : { largeObject: object.oid, size: object.size };
      };
      /*
       * E1b: the ids of what each changeset writes at a target path, from the target tree: a sourced object's SHA-256
       * (its pointer's id), any other file's blob id, hashed from the bytes the entry carries in the store's format
       * (memoised on them, paced so reads are still served). A checkout other programs write stages through siblings
       * and carries none: no row of it is trusted. A format nobody can say leaves a file's ids out: its row measures.
       */
      let format: Promise<ObjectFormat | undefined> | undefined;
      const formatOf = async (): Promise<ObjectFormat | undefined> => {
        const known = deferred?.deferred.values().next().value?.oid;
        return (
          dependencies.objectFormat?.() ?? (known === undefined ? undefined : known.length === 64 ? 'sha256' : 'sha1')
        );
      };
      /* Asked once per write; a format that could not be read is asked again, never kept as a failure. */
      const objectFormat = async (): Promise<ObjectFormat | undefined> => {
        format ??= formatOf();
        try {
          return await format;
        } catch {
          format = undefined;
          return undefined;
        }
      };
      const hashing = createBlobHashing();
      const identify = async (entries: readonly ChangesetEntry[]): Promise<Readonly<Record<string, RowIds>>> => {
        const ids: Record<string, RowIds> = {};
        /* Owed until the read-back proves it, whatever the id is: a write that fails first tells every one. */
        const owing = (): Readonly<Record<string, RowIds>> => {
          for (const path of Object.keys(ids)) {
            owed.add(path);
          }
          return ids;
        };
        for (const entry of entries) {
          if (entry.op !== 'write' || !targetFiles.has(entry.path)) {
            continue;
          }
          const { data, path } = entry;
          if (data instanceof Uint8Array) {
            /* A deferred file's blob id is the one its tree lists, in the store's format: proven only by the read-back. */
            const listed = targetFiles.get(path)?.oid;
            if (listed !== undefined) {
              ids[path] = { blobOid: listed };
              continue;
            }
            /*
             * Only the blob id hashed from these bytes, which the read-back compares whole. A fill's pointer names a
             * SHA-256 nothing here hashed, so it is not carried: a measure fills it in (E1b-VI; verifying a fetched
             * object is ruling 27, fact 3).
             */
            // oxlint-disable-next-line no-await-in-loop -- one format, asked once.
            const known = await objectFormat();
            if (known !== undefined) {
              // oxlint-disable-next-line no-await-in-loop -- one file's digest at a time bounds what is in flight.
              ids[path] = { blobOid: await hashing.blobOid(data, known) };
            }
          } else if (typeof data === 'object' && 'largeObject' in data && sourced.get(path)?.oid === data.largeObject) {
            ids[path] = { sha256: data.largeObject };
          }
        }
        return owing();
      };
      const identified = { ids: identify, held: new Map<string, HeldIds>() };
      /**
       * Write `files` as bounded changesets. A held tree's go out as
       * `splitChangeset` bounds them. A deferred file counts at its size, and
       * each changeset's deferred bytes are read from the store as it is
       * reached — the next one's while it lands — and dropped once it has
       * landed: while landing, at most two changesets' deferred bytes are in
       * hand. The closing read-back, path by path as every write's is,
       * verifies them by their blob ids.
       *
       * @param files - The files, in landing order.
       * @param entryFor - The changeset entry that writes one file's bytes.
       * @returns Every file's receipt, in order.
       */
      const landInChunks = async (
        files: readonly TargetFile[],
        entryFor: (file: TargetFile, content: Uint8Array<ArrayBuffer>) => ChangesetEntry,
      ): Promise<ChangesetEntryReceipt[]> => {
        if (deferred === undefined) {
          return applyChangesets(live, splitChangeset(files.map((file) => entryFor(file, file.content!))), {
            signal,
            written,
            identify: outsideWriters ? undefined : identified,
          });
        }
        const chunks: TargetFile[][] = [];
        let current: TargetFile[] = [];
        let bytes = 0;
        for (const file of files) {
          const size = file.content === undefined ? file.size : inHandBytes(entryFor(file, file.content));
          /* The entry closure is a changeset of its own: the first view waits on it alone. */
          const closureEnds = current.length > 0 && first.has(current.at(-1)!.path) && !first.has(file.path);
          if (
            current.length > 0 &&
            (closureEnds || current.length >= maximumChangesetEntries || bytes + size > maximumChangesetBytes)
          ) {
            chunks.push(current);
            current = [];
            bytes = 0;
          }
          current.push(file);
          bytes += size;
        }
        if (current.length > 0) {
          chunks.push(current);
        }
        /* Read while the last changeset lands, so it settles as a value: a failure is raised when its changeset is reached, never unhandled. */
        type ChunkRead = Readonly<{ contents: ReadonlyMap<string, Uint8Array<ArrayBuffer>> } | { failure: unknown }>;
        const readChunk = async (chunk: readonly TargetFile[]): Promise<ChunkRead> => {
          try {
            return {
              contents:
                signal?.aborted === true
                  ? new Map()
                  : await readDeferred(
                      deferred,
                      chunk.filter(({ content }) => content === undefined).map(({ path }) => path),
                      signal,
                    ),
            };
          } catch (error) {
            return { failure: error };
          }
        };
        const receipts: ChangesetEntryReceipt[] = [];
        let next = chunks.length === 0 ? undefined : readChunk(chunks[0]!);
        try {
          for (const [index, chunk] of chunks.entries()) {
            // oxlint-disable-next-line no-await-in-loop -- one changeset's bytes at a time, the next one's read meanwhile.
            const read = await next!;
            if ('failure' in read) {
              throw read.failure;
            }
            const { contents } = read;
            next = index + 1 < chunks.length ? readChunk(chunks[index + 1]!) : undefined;
            // oxlint-disable-next-line no-await-in-loop -- changesets land in order, the entry closure first (D10).
            const landed = await applyChangesets(
              live,
              [chunk.map((file) => entryFor(file, file.content ?? contents.get(file.path) ?? new Uint8Array()))],
              { signal, written, identify: outsideWriters ? undefined : identified },
            );
            receipts.push(...landed);
            /* A changeset that did not land whole stops the write: the later ones are skipped, never read. */
            if (landed.some(({ outcome }) => outcome !== 'applied')) {
              for (const rest of chunks.slice(index + 1)) {
                receipts.push(
                  ...rest.map((_, position): ChangesetEntryReceipt => ({ index: position, outcome: 'skipped' })),
                );
              }
              break;
            }
          }
        } finally {
          /* A changeset that failed leaves the next one's read unawaited; it settles as a value, never needed. */
          next = undefined;
        }
        return receipts;
      };
      /* A sourced write the store could not serve (ENOENT: the object is gone from it) is the fill's to bring as bytes. */
      const raiseUnstored = (receipts: readonly ChangesetEntryReceipt[], paths: readonly string[]): void => {
        const lacking = receipts.flatMap((receipt, index) => {
          const object = sourced.get(paths[index] ?? '');
          return object !== undefined &&
            receipt.outcome === 'failed' &&
            (receipt.error as { code?: unknown } | undefined)?.code === 'ENOENT'
            ? [object.oid]
            : [];
        });
        if (lacking.length > 0) {
          throw new UnstoredLargeObjectsError([...new Set(lacking)]);
        }
      };
      /* Sourced paths whose receipt names the object they were written from, hashed by the provider before its rename. */
      const landedObjects = new Set<string>();
      const noteLanded = (receipts: readonly ChangesetEntryReceipt[], paths: readonly string[]): void => {
        for (const [index, receipt] of receipts.entries()) {
          const path = paths[index];
          const object = path === undefined ? undefined : sourced.get(path);
          if (
            object !== undefined &&
            receipt.outcome === 'applied' &&
            receipt.largeObject?.largeObject === object.oid
          ) {
            landedObjects.add(path!);
          }
        }
      };
      /*
       * D10: a write that holds the tree lands the entry closure first, and the
       * checkout's index knows every entry of the tree before any lands, each
       * placeholder with its object: `entryReady` is read from it.
       */
      const closure = purpose === 'fill' ? undefined : entryClosurePaths(targetFiles.get('tau.json')?.content);
      const first = new Set(closure);
      /* Then the files whose bytes are in hand, then those read as they land (STO-25). */
      changedFiles.sort(
        ([left, leftFile], [right, rightFile]) =>
          Number(first.has(right)) - Number(first.has(left)) ||
          Number(rightFile.content !== undefined) - Number(leftFile.content !== undefined),
      );
      const writtenPaths = changedFiles.map(([path]) => path);
      let release: ReturnType<NonNullable<typeof onApplyingTree>> | undefined;
      let failed = true;
      const heldAt = workerTimings.now();
      try {
        const manifest = closure === undefined ? undefined : targetFiles.get('tau.json')?.content;
        release = onApplyingTree?.(place, [...removedPaths, ...writtenPaths].sort(), {
          purpose,
          ...(closure === undefined ? {} : { closure }),
          ...(manifest === undefined ? {} : { manifest }),
        });
        if (closure !== undefined) {
          const arriving = new Set(writtenPaths);
          /* Every pointer and attributes file is held: a deferred file is larger than any pointer. */
          const placeholders = declaredPlaceholders(held, { except: sourced, reading: await attributesReading() });
          try {
            await live.expectEntries?.(
              [...targetFiles.values()]
                .toSorted((left, right) => (left.path < right.path ? -1 : 1))
                .map(({ path, size }) => {
                  const pending = placeholders.get(path)?.object;
                  return {
                    path,
                    size: sourced.get(path)?.size ?? size,
                    ...(pending === undefined ? {} : { pending }),
                    arriving: arriving.has(path),
                  };
                }),
              /* A read of a file this write removes waits until it is gone, never answering the old tree's bytes. */
              { removing: removedPaths },
            );
          } catch (error) {
            /* An index that cannot open leaves the reading at treeReady until the write ends: late, never wrong. */
            console.warn('[revisions] the checkout index could not learn this tree write', error);
          }
        }
        /* Where this write's announcement left the root: a declaration a newer tree write has overtaken says nothing. */
        const basis = live.declarationBasis?.();
        /* Removals, a changeset per bound, not a lock set per file. Each file
         * goes under the precondition that it is still the file this apply
         * captured; on a checkout other programs write, it moves aside, its
         * moved bytes prove it, and the backups go (`moveAsideVerified`). */
        signal?.throwIfAborted();
        if (outsideWriters) {
          const removals = removedPaths.map((path) => ({
            path,
            backup: temporarySibling(path, 'backup'),
            expected: liveFiles.get(path),
          }));
          await moveAsideVerified(live, removals, { signal, written });
          raiseRefusal(
            await applyChangesets(
              live,
              splitChangeset(
                removals.map(({ backup }): ChangesetEntry => ({ op: 'delete', path: backup, kind: 'file' })),
              ),
              { recovering: true, written },
            ),
            removals.map(({ backup }) => backup),
          );
        } else {
          raiseRefusal(
            await applyChangesets(
              live,
              splitChangeset(
                removedPaths.map(
                  (path): ChangesetEntry => expecting({ op: 'delete', path, kind: 'file' }, liveFiles.get(path)),
                ),
              ),
              { signal, written },
            ),
            removedPaths,
          );
        }
        await pruneEmptiedDirectories(live, removedPaths, targetFiles.keys());
        signal?.throwIfAborted();

        /*
         * D10: the entry closure lands first, created and replaced alike, then
         * the rest. When every closure file it changes is created, sorted
         * first it already does within one pass, created files landing before
         * any replacement: a cold open keeps its one changeset per bound (I8).
         * A replaced closure file is its own pass, published before the rest.
         * A deferred tree's closure is a changeset of its own, the files whose
         * bytes are in hand next, then the deferred files as they are read
         * (STO-25).
         */
        const land = async (files: typeof changedFiles): Promise<void> => {
          /* A path the checkout did not hold has nothing to move aside or verify:
           * it is one `create` write with its mode at its final path, refused if
           * anything took it since the capture — no sibling, no rename (C8). The
           * provider records each create's size until the changeset settles, and
           * the next open removes a file a killed apply left short, so the path
           * reads absent and is written again (I1). */
          const created = files.filter(([path]) => !liveFiles.has(path));
          /* On a checkout only Tau writes, each create also goes under the precondition that its path is still
           * absent, checked with the rest of its changeset before any of it is written: a file another origin created
           * there since the capture stops the changeset whole (P5). Only the file the create writes passes besides
           * none: a resumed tree write's own earlier landing. A create from the store names no bytes to compare. */
          const createdReceipts = await landInChunks(
            created.map(([, file]) => file),
            (file, content): ChangesetEntry => {
              const create: ChangesetEntry = {
                op: 'write',
                path: file.path,
                data: dataOf(file.path, content),
                mode: file.mode,
                create: true,
              };
              return outsideWriters
                ? create
                : expecting(create, {
                    absent: true,
                    ...(sourced.has(file.path) ? {} : { creating: { content, mode: file.mode } }),
                  });
            },
          );
          noteLanded(
            createdReceipts,
            created.map(([path]) => path),
          );
          raiseUnstored(
            createdReceipts,
            created.map(([path]) => path),
          );
          raiseRefusal(
            createdReceipts,
            created.map(([path]) => path),
            true,
          );

          if (outsideWriters) {
            /* A replacement stages its bytes beside the file, moves the file aside
             * and verifies it, then publishes the staged sibling with one native
             * move and drops the backup a phase later — so the checkout holds the
             * old bytes or the new ones at every instant (I1). */
            const replaced = files
              .filter(([path]) => liveFiles.has(path))
              .map(([path, file]) => ({
                path,
                file,
                staged: temporarySibling(path, 'staged'),
                backup: temporarySibling(path, 'backup'),
                expected: liveFiles.get(path),
              }));
            const staged = new Set<string>();
            const published = new Set<string>();
            try {
              const stagedAt = new Map(replaced.map(({ path, staged: stagedPath }) => [path, stagedPath]));
              const stagedReceipts = await landInChunks(
                replaced.map(({ file }) => file),
                (file, content): ChangesetEntry => ({
                  op: 'write',
                  path: stagedAt.get(file.path)!,
                  data: dataOf(file.path, content),
                  mode: file.mode,
                  create: true,
                }),
              );
              noteLanded(
                stagedReceipts,
                replaced.map(({ path }) => path),
              );
              for (const [index, { staged: stagedPath }] of replaced.entries()) {
                if (stagedReceipts[index]?.outcome !== 'failed') {
                  staged.add(stagedPath);
                }
              }
              /* Before anything is moved aside: every replaced file is still the one the checkout held. */
              raiseUnstored(
                stagedReceipts,
                replaced.map(({ path }) => path),
              );
              raiseRefusal(
                stagedReceipts,
                replaced.map(({ staged: stagedPath }) => stagedPath),
              );
              await moveAsideVerified(live, replaced, { signal, written });
              /* Each replacement is one publish and, a phase later, one backup removal. */
              const pairs = Math.floor(maximumChangesetEntries / 2);
              const chunks: Array<typeof replaced> = [];
              for (let start = 0; start < replaced.length; start += pairs) {
                chunks.push(replaced.slice(start, start + pairs));
              }
              const publishReceipts = await applyChangesets(
                live,
                chunks.map((chunk) => [
                  ...chunk.map(({ staged: from, path }): ChangesetEntry => ({ op: 'move', from, to: path })),
                  ...chunk.map(
                    ({ backup }): ChangesetEntry => ({ op: 'delete', path: backup, kind: 'file', phase: 1 }),
                  ),
                ]),
                { written },
              );
              const publications: ChangesetEntryReceipt[] = [];
              const backupsDropped = new Set<string>();
              let offset = 0;
              for (const chunk of chunks) {
                publications.push(...publishReceipts.slice(offset, offset + chunk.length));
                for (const [position, { backup }] of chunk.entries()) {
                  if (publishReceipts[offset + chunk.length + position]?.outcome === 'applied') {
                    backupsDropped.add(backup);
                  }
                }
                offset += chunk.length * 2;
              }
              for (const [index, { staged: from }] of replaced.entries()) {
                if (publications[index]?.outcome === 'applied') {
                  published.add(from);
                }
              }
              /* A replacement whose publish did not land puts its backup back; one
               * that did drops a backup its removal phase skipped. */
              await applyChangesets(
                live,
                splitChangeset(
                  replaced
                    .filter(({ staged: from }) => !published.has(from))
                    .map(({ backup, path }): ChangesetEntry => ({ op: 'move', from: backup, to: path })),
                ),
                { recovering: true, written },
              );
              await Promise.all(
                replaced
                  .filter(({ staged: from, backup }) => published.has(from) && !backupsDropped.has(backup))
                  .map(async ({ backup }) => unlinkIfPresent(live, backup)),
              );
              raiseRefusal(
                publications,
                replaced.map(({ path }) => path),
              );
            } finally {
              /* Bytes staged and never published are this call's litter, swept
               * before the verification re-reads the tree they would appear in. */
              await Promise.all(
                [...staged].filter((path) => !published.has(path)).map(async (path) => unlinkIfPresent(live, path)),
              );
            }
            return;
          }

          /* Elsewhere, a replacement is one write over the file, under the precondition
           * that the file is still the one this apply captured: a save that
           * landed since stops the changeset before any of it is written, so a
           * tree write never overwrites it (E1a). The provider's write replaces
           * the file whole, so the checkout holds the old bytes or the new ones
           * at every instant (I1). */
          const replaced = files.filter(([path]) => liveFiles.has(path)).map(([, file]) => file);
          const replacedReceipts = await landInChunks(
            replaced,
            (file, content): ChangesetEntry =>
              expecting(
                { op: 'write', path: file.path, data: dataOf(file.path, content), mode: file.mode },
                liveFiles.get(file.path),
              ),
          );
          const replacedPaths = replaced.map(({ path }) => path);
          noteLanded(replacedReceipts, replacedPaths);
          raiseUnstored(replacedReceipts, replacedPaths);
          raiseRefusal(replacedReceipts, replacedPaths);
        };
        if (
          changedFiles.some(([path]) => first.has(path) && liveFiles.has(path)) &&
          changedFiles.some(([path]) => !first.has(path))
        ) {
          await land(changedFiles.filter(([path]) => first.has(path)));
          await land(changedFiles.filter(([path]) => !first.has(path)));
        } else {
          await land(changedFiles);
        }
        signal?.throwIfAborted();
        /*
         * Every write is verified path by path, never by capturing the checkout (E1b): what it wrote must hold the
         * target's file, and what it removed must hold none. An edit to any other path meanwhile, even one a capture
         * would refuse, neither fails the write nor is read. With trust off, the cut after it reads these files again.
         */
        const verified = await writtenEntries(live, {
          paths: writtenPaths,
          removed: removedPaths,
          targetFiles,
          sourced,
        });
        /* A deferred file's bytes are no longer in hand: the read-back's must be its blob, by the id the tree names. */
        const deferredBlobs = await blobsAmong(
          writtenPaths.flatMap((path) => {
            const applied = verified.get(path);
            const wanted = targetFiles.get(path);
            return wanted?.oid !== undefined && applied?.content !== undefined && applied.size === wanted.size
              ? [[path, applied.content, wanted.oid] as const]
              : [];
          }),
        );
        unverified = [
          ...removedPaths.filter((path) => verified.has(path)),
          ...writtenPaths.filter((path) => {
            const applied = verified.get(path);
            const wanted = targetFiles.get(path);
            const object = sourced.get(path);
            if (object !== undefined) {
              /* Receipt, size and mode, never a second hash: the provider hashed the
               * object before its rename, and hashing every landed part again here
               * is the cost the clone exists to avoid (W11.3 review). */
              return (
                applied === undefined ||
                wanted === undefined ||
                !landedObjects.has(path) ||
                applied.size !== object.size ||
                applied.mode !== wanted.mode
              );
            }
            if (wanted?.oid !== undefined) {
              return !deferredBlobs.has(path) || applied?.mode !== wanted.mode;
            }
            if (wanted?.content === undefined) {
              return true;
            }
            return (
              applied?.content === undefined ||
              !equalBytes(applied.content, wanted.content) ||
              applied.mode !== wanted.mode
            );
          }),
        ].sort();
        /* What the read-back proved is owed no more; what it could not prove stays owed and is told. */
        const unproven = new Set(unverified);
        const proven = writtenPaths.filter((path) => owed.has(path) && !unproven.has(path));
        for (const path of writtenPaths) {
          if (!unproven.has(path)) {
            owed.delete(path);
          }
        }
        if (unverified.length > 0) {
          throw new RevisionPortError(
            'ENGINE_FAILED',
            `The files you have open did not keep the paths this change wrote: ${unverified.join(', ')}`,
          );
        }
        /*
         * Ids reach a row only for bytes the write verified (ruling 22): the record held the ids it carried, and only
         * now, every path read back, do they become the rows' own (E1b-VI), each only while its row is still this
         * write's own record (its ids, at its record's version). A path this write did not record now (an own landing)
         * is not confirmed. A large object's SHA-256 is the one the provider hashed before its rename. A write that
         * fails or dies first leaves its rows measuring, in every realm; a confirm that fails or misses the table's
         * deadline leaves them so too: a measure, never a wrong id.
         */
        const confirming = proven.flatMap((path) => {
          const own = identified.held.get(path);
          return own === undefined ? [] : [{ path, ...own }];
        });
        if (confirming.length > 0) {
          try {
            await live.confirmIds?.(confirming);
          } catch (error) {
            console.warn('[revisions] verified ids not confirmed', error);
          }
        }
        /* A fill flush that removes nothing never told the host's observation before either: its next cut walks. */
        if (purpose !== 'fill' || removedPaths.length > 0) {
          dependencies.landed?.(place, {
            written: new Map(
              writtenPaths.map((path) => {
                const { content, mode } = verified.get(path) ?? {};
                return [path, content === undefined || mode === undefined ? undefined : { content, mode }];
              }),
            ),
            removed: removedPaths,
          });
        }
        /*
         * D9: the placeholders' only writer says which they are once its write has landed, as the capture that used
         * to close the write did: from the target, whole, on the basis this write announced, so the expectation ends
         * and a path no longer tracked stops being pending. A fill writes a part of the tree, and its own declaration
         * follows it.
         */
        if (closure !== undefined) {
          try {
            await live.declarePending?.(
              declaredPlaceholders(held, { except: sourced, reading: await attributesReading() }),
              undefined,
              basis === undefined ? undefined : { basis },
            );
          } catch (error) {
            console.warn('[revisions] the checkout index could not learn this tree write’s placeholders', error);
          }
        }
        failed = false;
        return [...removedPaths, ...writtenPaths].sort();
      } finally {
        workerTimings.record('apply.hold', heldAt);
        /* Before any rollback: the ids carried for these paths may name bytes the disk does not hold. */
        const voided = failed ? [...new Set([...unverified, ...[...owed].filter((path) => written.has(path))])] : [];
        if (voided.length > 0) {
          voided.sort();
          /* Durably, in the trust table (rulings 27 and 28): held ids are never confirmed, and any the rows hold go. */
          try {
            await live.voidIds?.(voided);
          } catch (error) {
            console.warn('[revisions] unverified ids not voided', error);
          }
          try {
            await dependencies.unverified?.(voided);
          } catch (error) {
            console.warn('[revisions] the paths a failed write could not verify were not told', error);
          }
        }
        if (closure !== undefined) {
          live.endExpectation?.({ failed });
        }
        if (failed && applyOptions.held !== undefined && typeof release === 'function') {
          applyOptions.held.release = release;
        } else {
          release?.({ failed });
        }
      }
    });

  /**
   * The deferred files a write landed: those the checkout holds at their size
   * and mode whose bytes are the blob the tree names. Nothing is read from the
   * store, so a rollback never depends on the read that may have failed the
   * write; a file anyone else wrote there since is never the write's, and is
   * kept.
   *
   * @param target - The deferred tree.
   * @param current - The checkout as it is now.
   * @returns The deferred paths whose file is the target's.
   */
  const landedDeferred = async (target: DeferredRevisionTree, current: ImmutableRevisionTree): Promise<Set<string>> => {
    const currentFiles = revisionTreeFiles(current);
    return blobsAmong(
      [...target.deferred].flatMap(([path, { mode, size, oid }]) => {
        const held = currentFiles.get(path);
        return held?.mode === mode && held.content.byteLength === size ? [[path, held.content, oid] as const] : [];
      }),
    );
  };

  /* A rollback undoes only the paths its write wrote itself: a file another origin made, or a resumed write's own
   * earlier landing, is left as it is, even with the target's bytes (fix 3; E4c attributes earlier landings). */
  // oxlint-disable-next-line max-params -- the paths the write wrote beside the three trees.
  const recoveryTree = async (
    before: ImmutableRevisionTree,
    target: ImmutableRevisionTree | DeferredRevisionTree,
    current: ImmutableRevisionTree,
    written: ReadonlySet<string>,
  ): Promise<ImmutableRevisionTree> => {
    const deferred = isDeferredRevisionTree(target) ? target : undefined;
    const beforeFiles = new Map(before.entries().map((entry) => [entry.path, entry]));
    const targetFiles = new Map(
      (deferred?.held ?? (target as ImmutableRevisionTree)).entries().map((entry) => [entry.path, entry]),
    );
    const currentFiles = new Map(current.entries().map((entry) => [entry.path, entry]));
    const landed = deferred === undefined ? new Set<string>() : await landedDeferred(deferred, current);
    const affected = [...beforeFiles.keys(), ...targetFiles.keys(), ...(deferred?.deferred.keys() ?? [])].filter(
      (path) => written.has(path),
    );
    for (const path of affected) {
      const beforeEntry = beforeFiles.get(path);
      const targetEntry = targetFiles.get(path);
      /* A deferred file is never the bytes `before` held there: one it held was held up front (`resolveDeferred`). */
      if (
        deferred?.deferred.has(path) === true
          ? !landed.has(path)
          : equalEntry(beforeEntry, targetEntry) || !equalEntry(currentFiles.get(path), targetEntry)
      ) {
        continue;
      }
      if (beforeEntry === undefined) {
        currentFiles.delete(path);
      } else {
        currentFiles.set(path, beforeEntry);
      }
    }
    return new ImmutableRevisionTree(
      [...currentFiles.values()].map((entry) => [entry.path, entry.content, entry.mode] as RevisionTreeInput),
    );
  };

  /**
   * Apply bytes and their graph update as one checkout-owned recoverable operation.
   *
   * @param place - The checkout being written.
   * @param wanted - The tree it must carry, or how to build it from the capture.
   * @param materialization - Cancellation, the caller's own capture, and the
   *   validation and graph update that bracket the write.
   * @returns The paths written and whatever `publish` answered.
   */
  /* A checkout a failed write left torn, with what it held before and what the write meant to land (L5). */
  const torn = new Map<
    string,
    Readonly<{
      before: ImmutableRevisionTree;
      target: ImmutableRevisionTree | DeferredRevisionTree;
      written: ReadonlySet<string>;
    }>
  >();

  /**
   * The host's preparation of a target, before any byte lands. A deferred
   * tree's manifest is held, so preparing it is preparing its held files;
   * then each deferred file the checkout already holds, by its blob id, is held.
   *
   * @param place - The checkout being written.
   * @param target - The tree it must carry.
   * @param context - The checkout as captured under the fence, and cancellation.
   * @returns The tree to write, and the identity recheck before publication.
   */
  const prepare = async (
    place: Checkout,
    target: ImmutableRevisionTree | DeferredRevisionTree,
    context: Readonly<{ before: ImmutableRevisionTree; signal: AbortSignal | undefined }>,
  ): Promise<Readonly<{ tree: ImmutableRevisionTree | DeferredRevisionTree; verify?: () => Promise<void> }>> => {
    const { before, signal } = context;
    const deferred = isDeferredRevisionTree(target) ? target : undefined;
    const preparing = deferred?.held ?? (target as ImmutableRevisionTree);
    const prepared = (await dependencies.prepareTarget?.(place, preparing, signal)) ?? { tree: preparing };
    signal?.throwIfAborted();
    return deferred === undefined
      ? prepared
      : { ...prepared, tree: await resolveDeferred({ ...deferred, held: prepared.tree }, before) };
  };

  const materializeTree = async <Result = void>(
    place: Checkout,
    wanted: MaterializeTarget,
    materialization: MaterializeTreeOptions<Result> = {},
  ): Promise<Readonly<{ paths: readonly string[]; result: Result | undefined }>> => {
    const materialize = async (
      before: ImmutableRevisionTree,
    ): Promise<Readonly<{ paths: readonly string[]; result: Result | undefined }>> => {
      await materialization.validate?.(before);
      const target =
        typeof wanted === 'function' ? await workerTimings.span('apply.build', async () => wanted(before)) : wanted;
      materialization.signal?.throwIfAborted();
      const prepared = await workerTimings.span('apply.prepare', async () =>
        prepare(place, target, { before, signal: materialization.signal }),
      );
      materialization.signal?.throwIfAborted();
      const recoveryTarget = prepared.tree;
      const held: HeldRelease = {};
      const written = new Set<string>();
      try {
        /* `applyTree` verifies the paths it wrote and removed by re-reading
         * them (C3, E1b), never the whole checkout, so nothing here captures
         * the tree again to compare it a second time. */
        const paths = await applyTree(place, prepared.tree, {
          from: before,
          ...(materialization.signal === undefined ? {} : { signal: materialization.signal }),
          ...(materialization.purpose === undefined ? {} : { purpose: materialization.purpose }),
          ...(materialization.largeObjects === undefined ? {} : { largeObjects: materialization.largeObjects }),
          held,
          written,
        });
        materialization.signal?.throwIfAborted();
        await prepared.verify?.();
        materialization.signal?.throwIfAborted();
        torn.delete(place.id);
        return { paths, result: await materialization.publish?.() };
      } catch (error) {
        /* A failed write is told as failed only when it left the checkout torn: one that changed nothing, or undid
         * itself, left it whole (D10, I7). */
        const tell = (failed: boolean): void => {
          const { release } = held;
          held.release = undefined;
          release?.({ failed });
        };
        try {
          const current = await capture(place, before);
          const recovery = await recoveryTree(before, recoveryTarget, current, written);
          if ((await checkoutTreeId(place.id, current)) !== (await checkoutTreeId(place.id, recovery))) {
            await applyTree(place, recovery, {
              from: current,
              ...(materialization.purpose === undefined ? {} : { purpose: materialization.purpose }),
            });
          }
          /*
           * Whole again: what the failed write still owed refused until now, and may answer as the disk (I7). A
           * rollback that held the tree ended it already; one that did not, or none, ends it here.
           */
          await useFileSystem(place, async (live) => {
            live.endExpectation?.();
          });
          /* Told after the rollback, not before: a rollback that landed left the checkout whole (L5). */
          tell(false);
        } catch (recoveryError) {
          torn.set(place.id, { before, target: recoveryTarget, written });
          tell(true);
          const reason = error instanceof Error ? error.message : String(error);
          throw new AggregateError(
            [error, recoveryError],
            `${reason} The prior files could not be restored completely.`,
          );
        }
        throw error;
      }
    };
    return materialization.before === undefined
      ? withCheckoutFence(place.id, async () =>
          materialize(await workerTimings.span('apply.capture', async () => capture(place))),
        )
      : materialize(materialization.before);
  };

  const repairTornCheckout = async (place: Checkout): Promise<boolean> => {
    const left = torn.get(place.id);
    if (left === undefined) {
      return false;
    }
    await withCheckoutFence(place.id, async () => {
      const current = await capture(place);
      /* A tree write since then replaced what the failed one left: nothing of it is here to put back. */
      if (torn.get(place.id) !== left) {
        return;
      }
      await applyTree(place, await recoveryTree(left.before, left.target, current, left.written), {
        from: current,
        purpose: 'tree',
      });
      torn.delete(place.id);
    });
    return true;
  };

  return { equalEntry, entryOf, materializeTree, repairTornCheckout };
};
