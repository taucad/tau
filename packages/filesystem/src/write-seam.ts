/**
 * The one seam every write to a versioned path crosses on its way to a provider (STO-25 E1a; Tau Brain
 * `research/filesystem-speed-unified-design.md`, End state A: the writer protocol and the writer table).
 *
 * A writer opens a scope naming what its lock set is about to write on a provider, writes through that provider, and
 * the scope closes when the write settles. A path names a file or a directory created by name; a prefix names a
 * directory operation's whole subtree (a recursive removal, a move or copy that may be a directory). A write that came
 * with no caller scope opens one over its own paths and says so (`unscoped`): correct, and counted.
 *
 * On a provider bound to the trust table ({@link bindTrust}), the seam also runs the writer protocol's mark and record
 * (sub-lane 2): before the write it opens one mark per root naming the scope's versioned paths and prefixes, and after
 * the scope closes it stats each path and records its row, which removes the mark. A mark the table refuses, or does
 * not answer before its deadline, leaves the write unmarked: it is written all the same and counted, under the
 * unmarked lock held shared and with every canary removed (sub-lane 3), so trust is void until the realm's next
 * successful table transaction lets the lock go and a reset raises the epoch. A write that
 * throws is not recorded, and a record that fails is not retried: either leaves its mark open, as the realm's debt,
 * which its next successful record recovers. A writer notes on its mark what a replace stages, or that it writes in
 * place ({@link noteWrite}), and a dead owner's marks are recovered from those notes before its staging is removed
 * ({@link recoverOwner}; sub-lane 5). Nothing is trusted from the rows yet (E1b).
 *
 * A scope lives in memory on the provider instance only while its write runs, so a test can tell which writes reached
 * a versioned path that no open mark names.
 *
 * @module
 */
import { sha256Bytes } from '@taucad/utils/hash';
import type { BatchEntry } from '#changeset.js';
import type { FileSystemProvider, PathPolicy } from '#types.js';
import { isNotFoundError } from '#workspace-errors.js';
import { workerTimings } from '#worker-timings.js';
import {
  hasId,
  isTombstone,
  keyedPath,
  readRootId,
  TreeWriteRefusedError,
  TrustDeadlineError,
  withinTrustDeadline,
} from '#backend/trust-table.js';
import type {
  MarkNote,
  MarkOperation,
  MarkRequest,
  PathKey,
  RowChange,
  RowFlag,
  RowIds,
  TrustMark,
  TrustRow,
  TrustTable,
  WriteOrigin,
} from '#backend/trust-table.js';
import { entryIdsKey } from '#entry-ids.js';
import type { EntryIdsCarrier } from '#entry-ids.js';
import { enterUnmarked, leaveUnmarked, tableAnswered } from '#backend/canary.js';
import type { CanaryStore } from '#backend/canary.js';
import { withCrossTabLocks, withCrossTabLocksIfAvailable } from '#cross-tab-coordinator.js';

/**
 * What one lock set is about to write on one provider, in that provider's paths.
 *
 * @internal
 */
export type WriteScope = Readonly<{
  /** Files, and directories made by name, the write names. */
  paths: readonly string[];
  /** Directories whose whole subtree the write may change. */
  prefixes?: readonly string[];
  /** Opened for a write that came with no scope of its own (the writer table counts these). */
  unscoped?: boolean;
  /** Where the write came from; an edit when absent. A tree write's is read from its changeset (`tree-write.ts`). */
  origin?: WriteOrigin;
  /**
   * By provider path, what the write does to it, written with its mark (E1b): recovery records a dead realm's finished
   * delete as a removal. A path with none is recovered conservatively.
   */
  operations?: Readonly<Record<string, MarkOperation>>;
  /**
   * A checked write's destination (E1b): its result's `sha256`, of the bytes that are on the path once it applied or
   * found them unchanged, goes into the path's row.
   */
  digestOf?: string;
  /**
   * The entry ids came with a changeset (a tree write's), whose writer verifies the bytes only after the write: they
   * go into each row as its `heldIds`, which no reader takes until the writer confirms them (E1b-VI, ruling 22).
   */
  idsHeld?: true;
}> &
  /** By provider path, the raw ids of what the write leaves on each path (a tree write's entries, a placement). */
  EntryIdsCarrier;

/**
 * The slot a provider carries its open scopes in. A registry hands out views that proxy the instance, so a scope
 * opened through any view is read at the instance a write reaches.
 */
const openScopes = Symbol('tau.fs.openWriteScopes');

/** The slot a provider bound to the trust table carries its binding in. */
const trustSlot = Symbol('tau.fs.trust');

/** A provider, a view of one, or the primitives a bare changeset is driven through: anything a write reaches. */
type WriteTarget = Pick<FileSystemProvider, 'writeFile'>;

/**
 * What one scope's marks are, once the seam asked the table: the marks it opened, and every root whose versioned
 * paths it covers, marked or holding no id (so no row can name them).
 *
 * @internal
 */
export type ScopeMarks = Readonly<{
  marks: readonly TrustMark[];
  covered: ReadonlySet<string>;
  /** Per root, the provider paths and prefixes its mark names, as written. */
  named: ReadonlyMap<string, Readonly<{ id?: string; paths: readonly string[]; prefixes: readonly string[] }>>;
}>;

/**
 * One scope while it is open: what a writer is handed, so the protocol's later steps (its precondition, its record)
 * can be asked of the scope the write runs under. `marked` is set once the table opened the scope's marks.
 *
 * @internal
 */
export type OpenWriteScope = Readonly<{ provider: WriteTarget; scope: WriteScope }> & {
  marked?: ScopeMarks;
  /** Paths whose batch entry did not apply: the write resolved, but these are neither recorded nor resolved. */
  unsettled?: Set<string>;
  /** Of those, the paths whose entry was refused (`failed`): known not applied, unlike an `uncertain` one. */
  refused?: Set<string>;
  /** Whether an entry's error says its provider kept a staged copy: the scope's debt is settled once its tokens free. */
  kept?: boolean;
  /** Set once the scope writes unmarked, under its realm's shared hold of the unmarked lock. */
  unmarked?: boolean;
  /** By provider path, the ids the write's result names (a checked write's `sha256`). */
  written?: Readonly<Record<string, RowIds>>;
  /** By root id, the version the scope's record committed, once it committed before its deadline (E1b's notice). */
  committed?: ReadonlyMap<string, number>;
};

type ScopeSlot = { [openScopes]?: Set<OpenWriteScope>; [trustSlot]?: Bound };

/**
 * How a bound provider's paths fall into roots: a root that is one project, or a root of project directories.
 *
 * @internal
 */
export type TrustLayout = 'project' | 'project-directories';

/**
 * What binds a provider to the trust table.
 *
 * @internal
 */
export type TrustBinding = Readonly<{
  /**
   * The table; absent for a realm that cannot use it (it could not register, or its key is untrusted): such a realm
   * marks and records nothing, and each of its writes to a versioned path is counted unmarked.
   */
  table?: TrustTable;
  /** This realm's owner id. */
  realm: string;
  /** The row key registration chose. */
  key: PathKey;
  layout: TrustLayout;
  policy: PathPolicy;
  /** Names the root's `tau-fs-root-id:` lock. */
  storageRootKey: string;
}>;

/** What a provider answers when asked to complete a dead writer's replace from its staged sibling (OPFS). */
type SiblingOutcome = 'completed' | 'absent' | 'mismatch' | 'target-written' | 'parent-gone' | 'unsupported';

/**
 * A bound provider: its paths start at the storage root, so the staging directories and their canaries are in it. It
 * is the canary store as well (rule 2 reads and resets the canary through it).
 *
 * @internal
 */
export type BoundProvider = Pick<FileSystemProvider, 'readFile' | 'stat'> &
  CanaryStore & {
    completeReplaceFromSibling?: (
      replace: Readonly<{ owner: string; stagedName: string; path: string; size: number; sha256: string }>,
    ) => Promise<SiblingOutcome>;
    truncateUnfinishedAppend?: (
      append: Readonly<{ owner: string; path: string; prior: number; size: number }>,
    ) => Promise<void>;
    removeOwnStaged?: (names: readonly string[]) => Promise<void>;
  };

/** A binding, and the marks this realm left open as its debt, cleared at its next successful record. */
type Bound = TrustBinding & {
  provider: BoundProvider;
  debts: Set<TrustMark>;
  /** The debts whose write resolved, by {@link markKey}: only their record failed, so what they wrote is whole. */
  resolved: Set<string>;
  /** By {@link markKey}, a debt's keyed paths whose batch entry was refused: known not applied. */
  refused: Map<string, ReadonlySet<string>>;
};

/** One mark's identity across reads of the table. */
const markKey = ({ root, realm, sequence }: TrustMark): string => `${root}\u0000${realm}\u0000${String(sequence)}`;

const trimmed = (path: string): string => path.replaceAll(/^\/+|\/+$/gu, '');

/** A linked checkout's tree, `.tau/checkouts/<projectId>/<id>/<rest>` on its project's storage root. */
const checkoutPath = /^(?<root>\.tau\/checkouts\/[^/]+\/[^/]+)(?:\/(?<rest>.*))?$/u;

/** Whether a path is a root-level staging directory's or the old origin staging's, outside by path rule. */
const isStaging = (relative: string): boolean => relative === '.tau-staging' || relative.startsWith('.tau-staging/');

/**
 * Top-level directories of a root of project directories that hold derived content, never a project: outside by path
 * rule, so they get no marks, no rows and no `root-id`. `tau-node-modules` is where the web app's file-manager worker
 * mounts `/node_modules` (its `providerBasePath`), the bundled type declarations it installs.
 */
const derivedDirectories: ReadonlySet<string> = new Set(['tau-node-modules']);

/**
 * Whether a path of a root that is one project is versioned: the policy's answer for it, or, inside a linked
 * checkout's tree, for the path in that tree; the origin's old staging directory and the project directory itself are
 * outside by path rule.
 *
 * @internal
 * @param policy - The path policy composition passes (`tauPathPolicy`).
 * @param path - A provider path of a root that is one project.
 * @returns Whether a write to it must be marked.
 */
export const isVersionedPath = (policy: PathPolicy, path: string): boolean => {
  const relative = trimmed(path);
  const checkout = checkoutPath.exec(relative);
  if (checkout !== null) {
    const rest = checkout.groups?.['rest'] ?? '';
    return rest !== '' && policy.classify(rest).versioned;
  }
  if (relative === '' || isStaging(relative)) {
    return false;
  }
  return policy.classify(relative).versioned;
};

/**
 * Whether a path of a root of project directories is versioned: a linked checkout's tree as in
 * {@link isVersionedPath}; the root's own `.tau-staging` and `.tau` outside; otherwise the policy's answer for what
 * follows the project directory, the directory itself outside.
 *
 * @internal
 * @param policy - The path policy composition passes (`tauPathPolicy`).
 * @param path - A provider path of a root that holds project directories.
 * @returns Whether a write to it must be marked.
 */
export const isVersionedRootPath = (policy: PathPolicy, path: string): boolean => {
  const relative = trimmed(path);
  if (checkoutPath.test(relative)) {
    return isVersionedPath(policy, relative);
  }
  if (isStaging(relative) || relative === '.tau' || relative.startsWith('.tau/')) {
    return false;
  }
  const slash = relative.indexOf('/');
  return (
    slash !== -1 &&
    !derivedDirectories.has(relative.slice(0, slash)) &&
    isVersionedPath(policy, relative.slice(slash + 1))
  );
};

/**
 * The root a provider path is in: a linked checkout's tree, else the provider itself for a root that is one project,
 * or the project directory for a root of project directories.
 *
 * @internal
 * @param layout - How the bound provider's paths fall into roots.
 * @param path - A provider path.
 * @returns The root's provider path, or `undefined` for a path in no root.
 */
export const rootOf = (layout: TrustLayout, path: string): string | undefined => {
  const relative = trimmed(path);
  const checkout = checkoutPath.exec(relative)?.groups?.['root'];
  if (checkout !== undefined) {
    return checkout;
  }
  if (layout === 'project') {
    return '';
  }
  const head = relative.split('/', 1)[0]!;
  return head === '' || head === '.tau' || head === '.tau-staging' || derivedDirectories.has(head) ? undefined : head;
};

/**
 * Note that a write the open scopes on `provider` cover did not apply (a batch entry whose receipt is `failed` or
 * `uncertain`): its batch never rejects, so the scope's write still resolves, but these paths are not recorded. Their
 * marks stay open as unresolved debt, which recovery measures, cuts back or flags.
 *
 * @internal
 * @param provider - Where the entry was applied: the provider or a registry view of it.
 * @param paths - The entry's provider paths.
 * @param receipt - The entry's receipt. One refused (`failed`) is known not applied, so recovery measures what it
 *   left rather than flagging it; one whose error says a staged copy was kept has its debt settled once its tokens are
 *   free, as a write that threw so.
 */
export const unsettledWrite = (
  provider: WriteTarget,
  paths: readonly string[],
  receipt?: Readonly<{ outcome: string; error?: unknown }>,
): void => {
  /* `failed` is refused before it changed anything; `skipped` never ran (an earlier phase halted): neither applied. */
  const refused = receipt?.outcome === 'failed' || receipt?.outcome === 'skipped';
  const kept = keptStagedCopy(receipt?.error);
  for (const open of (provider as ScopeSlot)[openScopes] ?? []) {
    for (const path of paths.map((candidate) => trimmed(candidate))) {
      if (scopeCovers(open.scope, path)) {
        open.unsettled ??= new Set();
        open.unsettled.add(path);
        if (refused) {
          open.refused ??= new Set();
          open.refused.add(path);
        }
        if (kept) {
          open.kept = true;
        }
      }
    }
  }
};

/**
 * Whether a scope names a path: by the path, or by a prefix it is in. A `''` prefix covers the whole provider.
 *
 * @internal
 * @param scope - The scope.
 * @param path - A provider path, trimmed.
 * @returns Whether the scope names it.
 */
export const scopeCovers = (scope: WriteScope, path: string): boolean =>
  scope.paths.some((named) => trimmed(named) === path) ||
  (scope.prefixes ?? []).some((prefix) => {
    const root = trimmed(prefix);
    return root === '' || path === root || path.startsWith(`${root}/`);
  });

/**
 * Bind a provider to the trust table: from now on the seam marks and records every write to it. Composition binds a
 * provider on a root only Tau writes (OPFS); a test binds any provider.
 *
 * @internal
 * @param provider - The provider instance.
 * @param binding - The table, the realm, its key, and how the provider's paths fall into roots.
 */
export const bindTrust = (provider: BoundProvider, binding: TrustBinding): void => {
  (provider as ScopeSlot)[trustSlot] = {
    ...binding,
    provider,
    debts: new Set(),
    resolved: new Set(),
    refused: new Map(),
  };
};

/**
 * The binding a provider is bound to the trust table with, and the provider it binds (E1b's trust rule reads its
 * table, key and layout), or `undefined` for a provider not bound.
 *
 * @internal
 * @param provider - Where writes land: the provider or a registry view of it.
 * @returns The binding.
 */
export const trustBindingOf = (
  provider: WriteTarget,
): (TrustBinding & Readonly<{ provider: BoundProvider }>) | undefined => (provider as ScopeSlot)[trustSlot];

/**
 * Whether a provider is bound to the trust table, and if so whether an open scope's mark names a path now.
 *
 * @internal
 * @param provider - Where writes land: the provider or a registry view of it.
 * @param path - A provider path, trimmed.
 * @returns `undefined` for a provider not bound; otherwise whether a mark names the path, or its root has no id.
 */
export const marksCover = (provider: WriteTarget, path: string): boolean | undefined => {
  const slot = provider as ScopeSlot;
  const bound = slot[trustSlot];
  if (bound === undefined) {
    return undefined;
  }
  const root = rootOf(bound.layout, path);
  return [...(slot[openScopes] ?? [])].some(
    (open) => root !== undefined && open.marked?.covered.has(root) === true && scopeCovers(open.scope, path),
  );
};

const originName = (origin: WriteOrigin | undefined): string =>
  origin === undefined ? 'edit' : typeof origin === 'string' ? origin : origin.treeWrite;

/**
 * A write to a versioned path that no mark names: counted, and written all the same, under the unmarked lock held
 * shared and with every canary removed, so the writer voids trust where the table cannot see it. A realm that cannot
 * use the table (it could not register, or its key is untrusted) and a mark the table refused or did not answer in
 * time both end here. A canary that cannot be removed refuses the write, typed, naming its first versioned path.
 *
 * @param open - The scope.
 * @param bound - Its provider's binding.
 * @param named - Per root, the versioned paths and prefixes the scope names.
 */
const writeUnmarked = async (
  open: OpenWriteScope,
  bound: Bound,
  named: ReadonlyMap<string, Readonly<{ paths: readonly string[]; prefixes: readonly string[] }>>,
): Promise<void> => {
  workerTimings.count('trust.unmarked');
  const [path] = [...named.values()].flatMap(({ paths, prefixes }) => [...paths, ...prefixes]);
  await enterUnmarked(bound.realm, bound.provider, path!);
  open.unmarked = true;
};

/**
 * Leave marks open as this realm's debt: counted, and cleared at the realm's next successful record. A tree write's
 * mark is counted but not kept: whoever resumes that tree write settles it, so the realm never clears it itself.
 * `resolved` says the write itself resolved and only its record failed, so a write in place it noted is whole.
 */
const owe = (bound: Bound, marks: readonly TrustMark[], resolved = false): void => {
  workerTimings.count('trust.debt');
  for (const mark of marks) {
    if (mark.origin === 'edit' || mark.origin === 'remove-root') {
      bound.debts.add(mark);
      if (resolved) {
        bound.resolved.add(markKey(mark));
      }
    }
  }
};

/** A mark that missed its deadline and still commits is the realm's debt: counted once, when it lands. */
const countLateMark = async (marking: Promise<TrustMark[]>, bound: Bound): Promise<void> => {
  try {
    owe(bound, await marking);
  } catch {
    // Refused after all: no mark, no debt.
  }
};

/** A mark that landed after its tree write was refused: removed with no row, or, if that fails, left as debt. */
const removeLateMark = async (marking: Promise<TrustMark[]>, table: TrustTable, bound: Bound): Promise<void> => {
  let marks: TrustMark[];
  try {
    marks = await marking;
  } catch {
    return;
  }
  try {
    await table.record({ own: marks, rows: [], prefixes: [] });
  } catch {
    owe(bound, marks);
  }
};

/** Whether another scope open on the provider removes `root` as a whole, so a scope nested in it never makes its id. */
const insideRemoval = (slot: ScopeSlot, root: string): boolean =>
  [...(slot[openScopes] ?? [])].some(
    ({ scope }) => scope.origin === 'remove-root' && (scope.prefixes ?? []).some((prefix) => trimmed(prefix) === root),
  );

/**
 * Open a scope's marks: one per root its versioned paths and prefixes fall in. Each root's id is read afresh for the
 * scope, never cached across scopes, so a root another realm removed and made again is marked under its new id. A
 * root with no id has no row to guard, so it is covered without a mark; a scope that removes a whole root, or runs
 * inside such a removal, never makes it one. A write the table does not mark is written unmarked; it throws only when
 * that write must be refused, because a canary could not be removed.
 *
 * A tree write is never written unmarked: its mark is what proves, in one transaction, that this realm owns the
 * `treeWrite` row at the generation the changeset names. Anything short of that mark (no table, no root to check, a
 * refusal, a deadline) refuses it with {@link TreeWriteRefusedError} before it writes. A provider bound to no table
 * speaks no protocol (not a root only Tau writes), so there is no row to check there.
 */
const markScope = async (open: OpenWriteScope): Promise<void> => {
  const slot = open.provider as ScopeSlot;
  const bound = slot[trustSlot];
  if (bound === undefined) {
    return;
  }
  const { origin } = open.scope;
  const treeWrite = typeof origin === 'object' ? origin : undefined;
  const versioned = bound.layout === 'project' ? isVersionedPath : isVersionedRootPath;
  const named = new Map<string, { paths: string[]; prefixes: string[] }>();
  const into = (root: string): { paths: string[]; prefixes: string[] } => {
    const entry = named.get(root) ?? { paths: [], prefixes: [] };
    named.set(root, entry);
    return entry;
  };
  for (const path of open.scope.paths.map((named) => trimmed(named))) {
    const root = rootOf(bound.layout, path);
    if (root !== undefined && versioned(bound.policy, path)) {
      into(root).paths.push(path);
    }
  }
  for (const prefix of (open.scope.prefixes ?? []).map((named) => trimmed(named))) {
    const root = rootOf(bound.layout, prefix);
    if (root !== undefined && (prefix === root || versioned(bound.policy, prefix))) {
      into(root).prefixes.push(prefix);
    }
  }
  const { table } = bound;
  if (treeWrite !== undefined && (table === undefined || named.size === 0)) {
    throw new TreeWriteRefusedError(treeWrite.treeWrite);
  }
  if (named.size === 0) {
    return;
  }
  if (table === undefined) {
    await writeUnmarked(open, bound, named);
    return;
  }
  let marking: Promise<TrustMark[]> | undefined;
  try {
    const roots = [...named.keys()];
    const ids = await withinTrustDeadline(async (signal) =>
      Promise.all(
        roots.map(async (root) =>
          readRootId({
            provider: bound.provider,
            lockName: `tau-fs-root-id:${bound.storageRootKey}/${root}`,
            root,
            create: !named.get(root)!.prefixes.includes(root) && !insideRemoval(slot, root),
            signal,
          }),
        ),
      ),
    );
    const requests: MarkRequest[] = [];
    const withIds = new Map<string, { id?: string; paths: string[]; prefixes: string[] }>();
    for (const [index, root] of roots.entries()) {
      const id = ids[index];
      const entry = named.get(root)!;
      withIds.set(root, { ...entry, ...(id === undefined ? {} : { id }) });
      if (id !== undefined) {
        /* What each path's write does, written with the mark (E1b), so recovery can tell a finished delete. Merged by
         * keyed path: spellings a folded key makes one path keep an operation only while they all name the same. */
        const operations = new Map<string, MarkOperation | undefined>();
        for (const path of entry.paths) {
          const keyed = keyedPath(bound.key, path);
          const operation = open.scope.operations?.[path];
          operations.set(keyed, operations.has(keyed) && operations.get(keyed) !== operation ? undefined : operation);
        }
        const known = [...operations].filter((pair): pair is [string, MarkOperation] => pair[1] !== undefined);
        requests.push({
          root: id,
          paths: entry.paths.map((path) => keyedPath(bound.key, path)),
          prefixes: entry.prefixes.map((prefix) => keyedPath(bound.key, prefix)),
          ...(known.length === 0 ? {} : { operations: Object.fromEntries(known) }),
        });
      }
    }
    if (treeWrite !== undefined && requests.length < roots.length) {
      throw new TreeWriteRefusedError(treeWrite.treeWrite);
    }
    if (requests.length > 0) {
      marking = table.mark({
        realm: bound.realm,
        requests,
        origin: originName(origin),
        ...(treeWrite === undefined ? {} : { treeWrite }),
      });
    }
    const marks = marking === undefined ? [] : await withinTrustDeadline(async () => marking!);
    open.marked = { marks, covered: new Set(roots), named: withIds };
  } catch (error) {
    if (error instanceof TrustDeadlineError && marking !== undefined) {
      /* A refused tree write writes nothing, so a mark that lands late names nothing to measure: it is removed. */
      void (treeWrite === undefined ? countLateMark(marking, bound) : removeLateMark(marking, table, bound));
    }
    if (treeWrite !== undefined) {
      throw error instanceof TreeWriteRefusedError ? error : new TreeWriteRefusedError(treeWrite.treeWrite);
    }
    console.warn('[filesystem] A write is unmarked: the trust table did not open its mark.', error);
    await writeUnmarked(open, bound, named);
    return;
  }
  if (marking !== undefined) {
    tableAnswered(bound.realm, bound.provider, table);
  }
};

/** A record that missed its deadline is debt only if it did not commit after all: counted once, when it settles. */
const countUnlessCommitted = async (recording: Promise<unknown>, owed: () => void): Promise<void> => {
  try {
    await recording;
  } catch (error) {
    owed();
    console.warn('[filesystem] A write was not recorded: its mark stays open until its paths are measured.', error);
  }
};

/**
 * Run one record transaction under the table's deadline. A failure throws; a deadline that passes first returns at
 * once, and the record is left as debt (`owed`) only if it then fails to commit.
 *
 * @returns Whether it committed before the deadline.
 */
const recordWithinDeadline = async (
  record: (signal: AbortSignal) => Promise<unknown>,
  owed: () => void,
): Promise<boolean> => {
  let recording: Promise<unknown> | undefined;
  try {
    await withinTrustDeadline(async (signal) => {
      recording = record(signal);
      await recording;
    });
    return true;
  } catch (error) {
    if (error instanceof TrustDeadlineError && recording !== undefined) {
      void countUnlessCommitted(recording, owed);
      return false;
    }
    throw error;
  }
};

/**
 * What a path holds: a file's size and mtime, `'dir'` for a directory, or `undefined` when it holds nothing.
 *
 * @param provider - The bound provider.
 * @param path - A provider path.
 * @returns Its entry.
 */
const entryAt = async (
  provider: BoundProvider,
  path: string,
): Promise<Readonly<{ size: number; mtimeMs: number }> | 'dir' | undefined> => {
  try {
    const stat = await provider.stat(path);
    return stat.type === 'file' ? { size: stat.size, mtimeMs: stat.mtimeMs } : 'dir';
  } catch (error) {
    if (isNotFoundError(error)) {
      return undefined;
    }
    throw error;
  }
};

/** A path's file, as a row records it: its size and mtime, or `undefined` when it holds no file. */
const fileStat = async (
  provider: BoundProvider,
  path: string,
): Promise<Readonly<{ size: number; mtimeMs: number }> | undefined> => {
  const entry = await entryAt(provider, path);
  return entry === 'dir' ? undefined : entry;
};

/**
 * Whether a path holds a directory now: a mark that names it as a file is then not recovered (E1b-1 review F4), since
 * recording it as no file would read as its subtree's removal.
 *
 * @param provider - The bound provider.
 * @param path - A provider path.
 * @returns Whether it is a directory.
 */
const directoryAt = async (provider: BoundProvider, path: string): Promise<boolean> =>
  (await entryAt(provider, path)) === 'dir';

/**
 * A path's lock set on a storage root, as the mutation pipeline claims it: the path exclusive, each ancestor shared.
 *
 * @param storageRootKey - The storage root.
 * @param path - A provider path, trimmed.
 * @returns Its claims.
 */
const pathClaims = (storageRootKey: string, path: string): Array<{ token: string; shared?: boolean }> => {
  const claims: Array<{ token: string; shared?: boolean }> = [{ token: `${storageRootKey}:${path}` }];
  for (let current = path; current !== ''; ) {
    current = current.includes('/') ? current.slice(0, current.lastIndexOf('/')) : '';
    claims.push({ token: `${storageRootKey}:${current}`, shared: true });
  }
  return claims;
};

/** Whether a path still holds the version its row recorded: no file and no row, or a file of the row's stat. */
const unchanged = (row: TrustRow | undefined, stat: Readonly<{ size: number; mtimeMs: number }> | undefined): boolean =>
  row === undefined ? stat === undefined : stat !== undefined && stat.size === row.size && stat.mtimeMs === row.mtimeMs;

/**
 * The binding a recovery reads and writes through, with its table, and whether the owner's staging holds a file no
 * note of its marks names: a sibling an unmarked or unnoted write left, which may be the only whole copy.
 */
type Reader = Readonly<{
  bound: Bound;
  table: TrustTable;
  unnamed: boolean;
  kept: ReadonlySet<string>;
  /** Marks, by {@link markKey}, whose write is known to have resolved: this realm's own debts whose record failed. */
  resolved?: ReadonlySet<string>;
  /** Set when the marks are this live realm's own debts: their settled staged files are removed under the tokens. */
  own?: true;
}>;

/**
 * A path's row, and whether a later write or removal overtook a mark: its row, or a tombstone a directory removal left
 * on one of its ancestors, is newer than the mark.
 *
 * @param table - The table.
 * @param mark - The mark's root and version.
 * @param path - A keyed path in that root.
 * @returns The path's row, and whether anything newer than the mark recorded it.
 */
const rowSince = async (
  table: TrustTable,
  mark: Readonly<{ root: string; version: number }>,
  path: string,
): Promise<Readonly<{ row?: TrustRow; newer: boolean }>> => {
  const paths = [path];
  for (let current = path; current.includes('/'); ) {
    current = current.slice(0, current.lastIndexOf('/'));
    paths.push(current);
  }
  const rows = await withinTrustDeadline(async () =>
    Promise.all(paths.map(async (named) => table.row(mark.root, named))),
  );
  const [row] = rows;
  /* Any newer row on an ancestor stands for a removal of the subtree: a prefix's tombstone, or a file there (so nothing
   * was under it), or that file's tombstone. No row is ever written at a directory (E1b-1 review N1). */
  return { ...(row === undefined ? {} : { row }), newer: rows.some((named) => (named?.version ?? 0) > mark.version) };
};

/** One path of a recovered mark: its row change, whether it is decided, and whether a staged sibling is kept for it. */
type PathRecovery = Readonly<{ row?: RowChange; decided: boolean; keep: boolean }>;

/**
 * Whether a note was written at the table's epoch now: a reset since then means a writer the table could not see may
 * have written the path after the noted write, so recovery must not act on the note (cut, or complete from a sibling).
 */
const noteIsCurrent = async (table: TrustTable, note: MarkNote): Promise<boolean> =>
  note.epoch !== undefined && note.epoch === (await withinTrustDeadline(async () => table.epoch()));

/**
 * Whether another realm's open mark, or a later one of this realm, names `path`: it may name a write made after the
 * mark's, acknowledged and not recorded, so what the file holds may be that write's.
 *
 * @param table - The table.
 * @param mark - The mark being recovered.
 * @param path - One of its keyed paths.
 * @returns Whether an open mark overtook it on the path.
 */
const overtakenBy = async (table: TrustTable, mark: TrustMark, path: string): Promise<boolean> => {
  const marks = await withinTrustDeadline(async () => table.marks(mark.root));
  return marks.some(
    (other) =>
      (other.realm !== mark.realm || other.sequence > mark.sequence) &&
      (other.paths.includes(path) ||
        other.prefixes.some((prefix) => prefix === '' || path === prefix || path.startsWith(`${prefix}/`))),
  );
};

/**
 * Recover one path of a dead writer's append (P28), under its token: a row or tombstone newer than the mark leaves it
 * as it is. An append that left the file shorter than its noted length did not finish, and is cut back to its prior
 * length; one at least that long finished, whatever its writer acknowledged, and is left as it is. A file the provider
 * cannot cut back, or one already shorter than its prior length, holds neither version: it is flagged, never recorded
 * silently.
 */
const recoverAppend = async ({ bound, table }: Reader, mark: TrustMark, path: string): Promise<PathRecovery> => {
  const note = mark.notes![path]!;
  const { prior, size } = note;
  const since = await rowSince(table, mark, path);
  if (since.newer) {
    return { decided: true, keep: false };
  }
  if (await directoryAt(bound.provider, path)) {
    return { decided: false, keep: true };
  }
  /* Another realm's open mark, or a later one of this realm, may name a write made after this append, acknowledged and
   * not recorded, and so may a writer the table could not see once the epoch has moved since the note: what the file
   * holds may be that write's, so it is neither cut back nor recorded as whole. */
  const overtaken = await overtakenBy(table, mark, path);
  let stat = await fileStat(bound.provider, path);
  if (overtaken || !(await noteIsCurrent(table, note))) {
    workerTimings.count('trust.flagged');
    return {
      row: { root: mark.root, path, ...(stat === undefined ? {} : { stat }), flag: { reason: 'possibly-incomplete' } },
      decided: true,
      keep: false,
    };
  }
  if (prior !== undefined && stat !== undefined && stat.size < size && stat.size >= prior) {
    await bound.provider.truncateUnfinishedAppend?.({ owner: mark.realm, path, prior, size });
    stat = await fileStat(bound.provider, path);
  }
  const whole = stat === undefined || stat.size >= size || stat.size === prior;
  if (!whole) {
    workerTimings.count('trust.flagged');
  }
  return {
    row: {
      root: mark.root,
      path,
      ...(stat === undefined ? {} : { stat }),
      ...(whole ? {} : { flag: { reason: 'possibly-incomplete' } }),
    },
    decided: true,
    keep: false,
  };
};

/**
 * Complete a dead writer's noted replace from its staged sibling, unless the epoch moved since the note: after a reset
 * a writer the table could not see may have removed or emptied the path since, so the sibling is kept, not moved.
 *
 * @returns The provider's outcome; `undefined` when it was not asked, or cannot complete a replace.
 */
const completeFromSibling = async (
  bound: Bound,
  table: TrustTable,
  { mark, path, note }: Readonly<{ mark: TrustMark; path: string; note: MarkNote }>,
): Promise<SiblingOutcome | undefined> =>
  (await noteIsCurrent(table, note))
    ? bound.provider.completeReplaceFromSibling?.({
        owner: mark.realm,
        stagedName: note.staged!,
        path,
        size: note.size,
        sha256: note.sha256!,
      })
    : undefined;

/**
 * Recover one path of a dead writer's mark, under its token (End state A, recovery of an open mark): a row or
 * tombstone newer than the mark leaves the path as it is; a noted staged replace over an empty or absent target is
 * completed from its sibling, or else recorded only as the whole old version its row records, and otherwise flagged
 * with its sibling kept (a note is staged only over a file that existed, so no row there is a file never recorded,
 * never "no file"); a noted write in place is always flagged, since stat cannot prove it whole; anything else is
 * measured. A target that holds bytes after a noted replace is kept and its sibling dropped only when the move never
 * began (the target is as its row records it) or landed (it holds the noted length and digest).
 *
 * A path recovery cannot decide stays in the mark, so it is never trusted, and its owner's staging is kept, counted,
 * until a later write records the path: a target that holds bytes that are neither, or one left empty or absent with
 * no note while the owner's staging holds a file no note names (the note naming its sibling was never written).
 */
const recoverPath = async (
  { bound, table, unnamed, resolved }: Reader,
  mark: TrustMark,
  path: string,
): Promise<PathRecovery> => {
  const note = mark.notes?.[path];
  const since = await rowSince(table, mark, path);
  if (since.newer) {
    return { decided: true, keep: false };
  }
  /* A path a mark names as a file that is now a directory stays undecided: never recorded as no file. */
  if (await directoryAt(bound.provider, path)) {
    return { decided: false, keep: true };
  }
  /* A tombstone records a removal: no file, as no row does. */
  const row = since.row !== undefined && isTombstone(since.row) ? undefined : since.row;
  let stat = await fileStat(bound.provider, path);
  const emptied = stat === undefined || stat.size === 0;
  const measured = (flag?: RowFlag): RowChange => ({
    root: mark.root,
    path,
    ...(stat === undefined ? {} : { stat }),
    ...(flag === undefined ? {} : { flag }),
  });
  if (note?.staged !== undefined && note.sha256 !== undefined && emptied) {
    /* A later write that emptied or removed the path, acknowledged and not recorded, is never undone by moving this
     * older copy over it: the path is flagged and the copy kept. */
    const outcome = (await overtakenBy(table, mark, path))
      ? undefined
      : await completeFromSibling(bound, table, { mark, path, note });
    stat = await fileStat(bound.provider, path);
    /* A note is staged only over a file that existed, so no row and no file here is a file never recorded, not no
     * file: only a whole old version its row records is recorded as it is, and never while its sibling failed its
     * check or was not checked. An empty target with no sibling left is whole when the noted new content is empty:
     * the move landed it. Bytes written since recovery found the target empty are recorded only when they are the
     * noted new ones: rows keep no digest of the old version, and its size and mtime alone do not prove its bytes. */
    const whole =
      outcome === 'completed' ||
      outcome === 'parent-gone' ||
      (outcome === 'absent' &&
        ((row !== undefined && unchanged(row, stat)) || (note.size === 0 && stat?.size === 0))) ||
      (outcome === 'target-written' &&
        stat?.size === note.size &&
        (await sha256Bytes(await bound.provider.readFile(path))) === note.sha256);
    if (whole) {
      return { row: measured(), decided: true, keep: false };
    }
    /* Anything else is flagged, and a sibling left (one that failed its check, was not checked, or was not moved over
     * bytes written since) is kept, named by the flag, until the flag is cleared: it may be the only whole copy. */
    const kept = outcome !== 'absent';
    workerTimings.count('trust.flagged');
    return {
      row: measured({
        reason: 'possibly-incomplete',
        ...(kept ? { owner: mark.realm, staged: note.staged } : {}),
      }),
      decided: true,
      keep: kept,
    };
  }
  if (note?.staged !== undefined && !emptied && !unchanged(row, stat)) {
    /* The target holds bytes its row does not record: the move landed only if they are the noted new bytes. */
    const landed = stat!.size === note.size && (await sha256Bytes(await bound.provider.readFile(path))) === note.sha256;
    if (!landed) {
      return { decided: false, keep: true };
    }
  }
  /* A write in place may leave neither version, and size and mtime cannot tell (a write that keeps the size, a
   * coarse mtime, a kill between the write and its truncate): it is flagged, never recorded as whole, unless this realm
   * saw the write itself resolve and only its record fail. */
  if (note?.inPlace === true && resolved?.has(markKey(mark)) !== true) {
    workerTimings.count('trust.flagged');
    return { row: measured({ reason: 'possibly-incomplete' }), decided: true, keep: false };
  }
  if (note === undefined && emptied && (row === undefined || row.size > 0 || stat === undefined)) {
    if (unnamed) {
      return { decided: false, keep: true };
    }
    /* A delete its mark names, whose path holds no file: it finished, so the path is recorded removed (E1b). Not while
     * another open mark names the path, whose write may be what emptied it: that path stays flagged below. */
    if (stat === undefined && mark.operations?.[path] === 'delete' && !(await overtakenBy(table, mark, path))) {
      return { row: measured(), decided: true, keep: false };
    }
    /* A write with nothing noted that left its path emptied may have lost the old version (a Firefox kill inside
     * createWritable empties its target) or kept a copy no note names: flagged, never recorded as whole. Not where
     * there was never a file, nor for this realm's own write it saw resolve or its batch entry refused, unapplied. */
    const key = markKey(mark);
    if (
      (row !== undefined || stat !== undefined) &&
      resolved?.has(key) !== true &&
      bound.refused.get(key)?.has(path) !== true
    ) {
      workerTimings.count('trust.flagged');
      return { row: measured({ reason: 'possibly-incomplete' }), decided: true, keep: false };
    }
  }
  return { row: measured(), decided: true, keep: false };
};

/**
 * What recovering one mark decided: whether it is settled, whether its owner's staged files must be kept, and the
 * staged files the notes of its decided paths name.
 */
type MarkRecovery = Readonly<{ settled: boolean; keep: boolean; staged: readonly string[] }>;

/**
 * Recover one open mark whose writer is gone, or this realm's own debt, as a reader would: under its paths' tokens,
 * taken only if free now (a held token skips the mark, its owner's staging kept for a later reader or sweep), read
 * again, each path recovered and its row written in the transaction that removes it from the mark. A tree write's
 * mark is left to whoever resumes that tree write (End state B): nothing is measured or recorded, and its owner's
 * staging is kept, since an unnoted batch sibling may hold its only whole copy.
 */
/** How recovery takes a mark's lock set: only if free now (the default), or once it is. */
type LockTaker = <T>(
  claims: ReadonlyArray<{ token: string; shared?: boolean }>,
  operation: () => Promise<T>,
) => Promise<T | undefined>;

const recoverMark = async (
  reader: Reader,
  mark: TrustMark,
  take: LockTaker = withCrossTabLocksIfAvailable,
): Promise<MarkRecovery> => {
  const { bound, table } = reader;
  if (mark.origin !== 'edit' && mark.origin !== 'remove-root') {
    return { settled: false, keep: true, staged: [] };
  }
  const claims = [...mark.paths, ...mark.prefixes].flatMap((path) => pathClaims(bound.storageRootKey, path));
  const recovered = await take(claims, async (): Promise<MarkRecovery> => {
    const marks = await withinTrustDeadline(async () => table.marks(mark.root));
    const current = marks.find(({ realm, sequence }) => realm === mark.realm && sequence === mark.sequence);
    if (current === undefined) {
      return { settled: true, keep: false, staged: [] };
    }
    const rows: RowChange[] = [];
    const settled: string[] = [];
    /* A prefix's tombstone stands for its whole subtree's removal (E1b-1 review P1): written only when the subtree is
     * gone from disk, or this realm saw the write itself resolve. A prefix whose removal or move may never have run
     * stays undecided in the mark, as a path that is now a directory does, and its owner's staging is kept. */
    const removed: string[] = [];
    let keep = false;
    /* This realm's own entries refused (`failed`) changed nothing: their prefixes settle with no tombstone (R1). */
    const refused = reader.own === true ? bound.refused.get(markKey(current)) : undefined;
    for (const prefix of current.prefixes) {
      if (refused?.has(prefix) === true) {
        settled.push(prefix);
      } else if (
        reader.resolved?.has(markKey(current)) === true ||
        // oxlint-disable-next-line no-await-in-loop -- one prefix at a time, under the tokens held.
        (await entryAt(bound.provider, prefix)) === undefined
      ) {
        removed.push(prefix);
      } else {
        /* Follow-up E1b-1F: measure the subtree under the prefix's tokens and write its rows. That settles a dead realm's
         * completed move (its `to` prefix holds files) and a dead realm's refused entry, which its mark cannot tell from
         * one that never ran; until then such a prefix stays undecided. It also replaces the decided prefix's blanket
         * removal (`table.recover`), which hides a dead mark opened under the prefix after it (review R3). */
        keep = true;
      }
    }
    settled.push(...removed);
    const undecided = new Set<string>();
    const kept = new Set(reader.kept);
    /* The mark's owner's flags are read again under the tokens: another pass (this realm's, or another tab's sweep of
     * the same dead owner) may have flagged a path and kept its copy since the reader was made, and that copy must not
     * be removed with the rest of the mark. */
    const flagged = await withinTrustDeadline(async () => table.keptBy(current.realm));
    for (const { flag } of flagged) {
      if (flag?.staged !== undefined) {
        kept.add(flag.staged);
      }
    }
    for (const path of current.paths) {
      // oxlint-disable-next-line no-await-in-loop -- one path at a time, each under the tokens held.
      const outcome = await (current.notes?.[path]?.prior === undefined ? recoverPath : recoverAppend)(
        reader,
        current,
        path,
      );
      keep ||= outcome.keep;
      if (outcome.row !== undefined) {
        rows.push(outcome.row);
      }
      const name = current.notes?.[path]?.staged;
      if (outcome.decided) {
        settled.push(path);
        if (outcome.keep && name !== undefined) {
          kept.add(name);
        }
      } else {
        undecided.add(path);
      }
    }
    /* Every noted sibling of a settled path, this time or by a later write that overtook it, may go, unless a flag
     * keeps it: then the mark stays, naming nothing, so a later sweep finds the name once the flag is cleared. */
    const named = Object.entries(current.notes ?? {}).flatMap(([path, { staged: name }]) =>
      name === undefined || undecided.has(path) ? [] : [name],
    );
    const staged = named.filter((name) => !kept.has(name));
    await withinTrustDeadline(async (signal) =>
      table.recover({
        mark: current,
        rows,
        prefixes: removed,
        settled,
        retain: staged.length < named.length,
        signal,
      }),
    );
    workerTimings.count('trust.recovered');
    /* A live realm's own staged copy a failed move kept is named nowhere once its mark goes: removed here, under the
     * tokens, or no later sweep could tell it from an unnoted sibling. One a flag keeps is never among these. */
    if (reader.own === true && staged.length > 0) {
      await bound.provider.removeOwnStaged?.(staged);
    }
    return { settled: settled.length === current.paths.length + current.prefixes.length, keep, staged };
  });
  return recovered ?? { settled: false, keep: true, staged: [] };
};

/**
 * Clear the realm's debts it can, now that a record committed: each open mark it left is recovered as a reader would,
 * under its paths' tokens taken only if free (a path the caller's lock set holds waits for a later record). A live
 * realm's own staged files are removed by the writes that made them, so none is unnamed, except a copy a failed move
 * kept: it is removed once its mark settles, unless a flag keeps it.
 */
const clearDebts = async (reader: Reader): Promise<void> => {
  /* Newest first, as recoverOwner settles a dead owner's: an older append's recovery then finds the later write's row,
   * not its open mark, so a whole file is not flagged as overtaken by this realm's own later debts. */
  for (const mark of [...reader.bound.debts].toSorted((left, right) => right.sequence - left.sequence)) {
    /* Another pass may have settled it since the snapshot. */
    if (!reader.bound.debts.has(mark)) {
      continue;
    }
    try {
      // oxlint-disable-next-line no-await-in-loop -- one debt at a time.
      const { settled } = await recoverMark(reader, mark);
      if (settled) {
        reader.bound.debts.delete(mark);
        reader.bound.resolved.delete(markKey(mark));
        reader.bound.refused.delete(markKey(mark));
      }
    } catch (error) {
      console.warn('[filesystem] A debt of this realm could not be cleared; it stays open.', error);
      return;
    }
  }
};

/**
 * Recover a dead owner's open marks before its staging is removed (End state A, the staging sweep). The caller judged
 * the owner dead by fact: its owner lock is free. The sweep removes a staged file only when this answers it: a file the
 * note of a settled path names, and no flag keeps. Every other file stays, so a sibling an unmarked or unnoted write
 * left, which may be the only whole copy, is never removed.
 *
 * @internal
 * @param provider - A bound provider.
 * @param owner - The dead owner realm.
 * @param files - The names of the files in the owner's staging directory.
 * @returns The staged files the sweep may remove, and whether the owner still has open marks (then its staging
 *   directory stays, even empty, so a later sweep lists the owner again and releases them); `undefined` when this realm
 *   cannot read the table, or the owner never registered in it, so nothing names its staged files.
 */
export const recoverOwner = async (
  provider: WriteTarget,
  owner: string,
  files: ReadonlySet<string>,
): Promise<Readonly<{ removable: readonly string[]; open: boolean }> | undefined> => {
  const bound = (provider as ScopeSlot)[trustSlot];
  const table = bound?.table;
  if (bound === undefined || table === undefined) {
    return undefined;
  }
  try {
    if (!(await withinTrustDeadline(async (signal) => table.registered([owner], signal)))) {
      return undefined;
    }
    const marks = await withinTrustDeadline(async () => table.realmMarks(owner));
    const noted = new Set(
      marks.flatMap(({ notes }) =>
        Object.values(notes ?? {}).flatMap(({ staged }) => (staged === undefined ? [] : [staged])),
      ),
    );
    const flagged = await withinTrustDeadline(async () => table.keptBy(owner));
    const reader: Reader = {
      bound,
      table,
      unnamed: [...files].some((name) => !noted.has(name)),
      kept: new Set(flagged.flatMap(({ flag }) => (flag?.staged === undefined ? [] : [flag.staged]))),
    };
    const removable: string[] = [];
    /* Newest first: a later write's mark is settled before an older append's, whose recovery then finds its row. */
    for (const mark of marks.toSorted((left, right) => right.sequence - left.sequence)) {
      // oxlint-disable-next-line no-await-in-loop -- one mark at a time, each under its own tokens.
      const recovered = await recoverMark(reader, mark);
      removable.push(...recovered.staged);
    }
    const left = await withinTrustDeadline(async () => table.realmMarks(owner));
    return { removable: removable.filter((name) => files.has(name)), open: left.length > 0 };
  } catch (error) {
    console.warn('[filesystem] A dead realm’s marks could not be recovered; its staged files are kept.', error);
    return { removable: [], open: true };
  }
};

/**
 * Note on the open mark that names `path` what its write is about to do (a staged replace's sibling, a write in
 * place), so recovery can tell what a writer that dies left. Only a write under a mark is noted.
 *
 * @internal
 * @param provider - Where the write lands.
 * @param path - Its provider path.
 * @param note - Builds the note; called only when a mark names the path.
 * @returns Whether a mark names the path and was noted; rejects when the table refused the note or missed its deadline.
 */
export const noteWrite = async (
  provider: WriteTarget,
  path: string,
  note: () => MarkNote | Promise<MarkNote>,
): Promise<boolean> => {
  const slot = provider as ScopeSlot;
  const bound = slot[trustSlot];
  const table = bound?.table;
  if (bound === undefined || table === undefined) {
    return false;
  }
  const trimmedPath = trimmed(path);
  const root = rootOf(bound.layout, trimmedPath);
  const keyed = keyedPath(bound.key, trimmedPath);
  const [mark] = [...(slot[openScopes] ?? [])].flatMap((open) => {
    const id = root === undefined ? undefined : open.marked?.named.get(root)?.id;
    return (open.marked?.marks ?? []).filter((named) => named.root === id && named.paths.includes(keyed));
  });
  if (mark === undefined) {
    return false;
  }
  const value = await note();
  await withinTrustDeadline(async (signal) => table.note({ mark, path: keyed, note: value, signal }));
  return true;
};

/**
 * Whether an open mark of `owner` notes `path`'s write as `matches` says, at the table's epoch now, and no row of the
 * path is newer than the mark: what a provider asks before it acts on a dead writer's note (a staged sibling moved, an append cut back).
 *
 * @internal
 * @param provider - A bound provider.
 * @param intended - The realm whose mark it must be, the provider path, and whether the mark's note for the path is
 *   the one meant.
 * @returns Whether such a mark is open; `false` on a provider bound to no table.
 */
export const intendedNote = async (
  provider: WriteTarget,
  { owner, path, matches }: Readonly<{ owner: string; path: string; matches: (note: MarkNote) => boolean }>,
): Promise<boolean> => {
  const bound = (provider as ScopeSlot)[trustSlot];
  const table = bound?.table;
  const trimmedPath = trimmed(path);
  const root = bound === undefined ? undefined : rootOf(bound.layout, trimmedPath);
  if (bound === undefined || table === undefined || root === undefined) {
    return false;
  }
  return withinTrustDeadline(async (signal) => {
    const id = await readRootId({
      provider: bound.provider,
      lockName: `tau-fs-root-id:${bound.storageRootKey}/${root}`,
      root,
      create: false,
      signal,
    });
    if (id === undefined) {
      return false;
    }
    const keyed = keyedPath(bound.key, trimmedPath);
    const marks = await table.marks(id);
    const epoch = await table.epoch();
    const mark = marks.find(({ realm, notes }) => {
      const note = notes?.[keyed];
      return realm === owner && note?.epoch === epoch && matches(note);
    });
    if (mark === undefined) {
      return false;
    }
    const { newer } = await rowSince(table, mark, keyed);
    return !newer;
  });
};

/**
 * Whether an open mark of `owner` says this staged file is what its replace of `path` was to write: its note names the
 * sibling, the length and the digest, and no row of the path is newer than the mark.
 *
 * @internal
 * @param provider - A bound provider.
 * @param replace - The owner realm, the staged name, the target's path, and the new length and SHA-256.
 * @returns Whether the mark says so; `false` on a provider bound to no table.
 */
export const intendedReplace = async (
  provider: WriteTarget,
  replace: Readonly<{ owner: string; stagedName: string; path: string; size: number; sha256: string }>,
): Promise<boolean> =>
  intendedNote(provider, {
    owner: replace.owner,
    path: replace.path,
    matches: (note) =>
      note.staged === replace.stagedName && note.size === replace.size && note.sha256 === replace.sha256,
  });

/**
 * The ids a writer handed the seam for what its write left on a path (E1b): its result's, or its scope's entry ids,
 * held when they came with a changeset (E1b-VI). Never neither id (ruling 20).
 *
 * @param open - The scope.
 * @param path - One of its paths, trimmed, that holds a file.
 * @returns The row's `ids` or `heldIds`, or nothing.
 */
const handedIds = (open: OpenWriteScope, path: string): Readonly<{ ids?: RowIds; heldIds?: RowIds }> => {
  const written = open.written?.[path];
  if (hasId(written)) {
    return { ids: written };
  }
  const ids = open.scope[entryIdsKey]?.[path];
  return hasId(ids) ? (open.scope.idsHeld === true ? { heldIds: ids } : { ids }) : {};
};

/**
 * Record a scope's rows once its write succeeded: stat each path it named and write its row, or a tombstone for a
 * path that holds no file; remove the rows under each prefix, so they are measured again; remove the scope's marks. A
 * whole root's removal drops the root's rows and marks. The table's deadline cancels a record not yet committed, so
 * nothing lands after the caller's locks are released. Never throws: a record that fails leaves the marks open, as
 * debt. A record that commits then clears the realm's earlier debts it can.
 */
const recordScope = async (open: OpenWriteScope, table: TrustTable, bound: Bound): Promise<void> => {
  const marked = open.marked!;
  /* A batch entry that did not apply (failed or uncertain) left its paths unknown: they are not recorded, and the
   * scope's marks stay open as unresolved debt, after the record of the paths that did apply removes those from them. */
  const unsettled = open.unsettled ?? new Set<string>();
  /* A refused entry (`failed`) stays out of the record too; its debt is cleared as the record commits, its paths measured
   * and its prefixes settled with no tombstone (E1b-1 review R1), so only an uncertain entry's stay open. */
  const whole = unsettled.size === 0;
  /* Only a scope whose write resolved is recorded: a record that fails leaves debt whose bytes are whole, unless an
   * entry of the scope did not apply. */
  const owed = (): void => {
    owe(bound, marked.marks, whole);
    const refused = [...(open.refused ?? [])].map((path) => keyedPath(bound.key, path));
    /* Only for a debt: a tree write's mark is left to its resumer, never cleared here, so it is never kept. */
    for (const mark of refused.length > 0 ? marked.marks.filter((debt) => bound.debts.has(debt)) : []) {
      bound.refused.set(markKey(mark), new Set(refused));
    }
  };
  try {
    if (!whole && open.scope.origin === 'remove-root') {
      owed();
      return;
    }
    if (open.scope.origin === 'remove-root') {
      for (const { id } of marked.named.values()) {
        if (id !== undefined) {
          // oxlint-disable-next-line no-await-in-loop -- one root at a time; a removal names one.
          await recordWithinDeadline(async (signal) => table.dropRoot(id, signal), owed);
        }
      }
      return;
    }
    const rows: RowChange[] = [];
    const prefixes: Array<{ root: string; prefix: string }> = [];
    for (const { id, paths, prefixes: named } of marked.named.values()) {
      if (id === undefined) {
        continue;
      }
      /* Only a prefix whose entry applied is recorded removed: one that did not stays in the mark (E1b-1 review P1). */
      for (const prefix of named) {
        if (![...unsettled].some((path) => scopeCovers({ paths: [], prefixes: [prefix] }, path))) {
          prefixes.push({ root: id, prefix: keyedPath(bound.key, prefix) });
        }
      }
      // oxlint-disable-next-line no-await-in-loop -- one root's stats together, then the next.
      const stats = await Promise.all(paths.map(async (path) => entryAt(bound.provider, path)));
      for (const [index, path] of paths.entries()) {
        const stat = stats[index];
        /* No row at a directory (a mkdir's, or a path a write left one at): a row there would read as its subtree's
         * removal, or, as no file, hide that removal (E1b-1 review N1). Only a file row it replaced is removed. */
        if (!unsettled.has(trimmed(path))) {
          rows.push({
            root: id,
            path: keyedPath(bound.key, path),
            ...(stat === 'dir' ? { directory: true } : stat === undefined ? {} : { stat, ...handedIds(open, path) }),
          });
        }
      }
    }
    /* With an unsettled path the scope's own marks are not removed: the record takes the recorded paths out of them,
     * as out of any other mark, and what is left stays as unresolved debt. */
    let committed: ReadonlyMap<string, number> | undefined;
    if (
      await recordWithinDeadline(async (signal) => {
        committed = await table.record({ own: whole ? marked.marks : [], rows, prefixes, signal });
      }, owed)
    ) {
      /* Only a record that committed within its deadline tells its version: one that lands later is not waited for. */
      if (committed !== undefined) {
        open.committed = committed;
      }
      if (!whole) {
        owed();
      }
      tableAnswered(bound.realm, bound.provider, table);
      const reader = await ownReader(bound, table);
      if (reader !== undefined) {
        await clearDebts(reader);
      }
    }
  } catch (error) {
    owed();
    console.warn('[filesystem] A write was not recorded: its mark stays open until its paths are measured.', error);
  }
  /* Whether or not the record committed: a kept copy's debt is settled once its tokens free. */
  if (open.kept === true) {
    await settleKeptCopy(bound, table, marked.marks);
  }
};

/**
 * How this realm recovers its own debts: its staged files a flag names are kept, as recoverOwner keeps a dead owner's,
 * so settling the rest of a mark never removes a copy a flag still names.
 *
 * @param bound - The binding.
 * @param table - Its table.
 * @returns The reader; `undefined` when the flags could not be read, so nothing is recovered now.
 */
const ownReader = async (bound: Bound, table: TrustTable): Promise<Reader | undefined> => {
  let flagged: TrustRow[] = [];
  try {
    flagged = bound.debts.size === 0 ? [] : await withinTrustDeadline(async () => table.keptBy(bound.realm));
  } catch (error) {
    console.warn('[filesystem] This realm’s flagged staged files could not be read; its debts stay open.', error);
    return undefined;
  }
  return {
    bound,
    table,
    unnamed: false,
    kept: new Set(flagged.flatMap(({ flag }) => (flag?.staged === undefined ? [] : [flag.staged]))),
    resolved: bound.resolved,
    own: true,
  };
};

/**
 * Whether a write's refusal says its provider kept a staged copy that a failed move may have left the only whole one.
 *
 * @param error - The refusal, or what wraps it.
 * @returns Whether it, or a cause of it, carries the marker.
 */
const keptStagedCopy = (error: unknown): boolean => {
  let current = error;
  for (let depth = 0; depth < 8 && typeof current === 'object' && current !== null; depth++) {
    if ((current as { stagedKept?: unknown }).stagedKept === true) {
      return true;
    }
    current = (current as { cause?: unknown }).cause;
  }
  return false;
};

/**
 * Settle a failed write's debt at once when its provider kept a staged copy, so its path does not read emptied until
 * the realm's next record: recovered as clearDebts would, under the tokens if they are free now, and otherwise once
 * they are (the writer's own lock set holds them until it releases). Never throws: what does not settle stays debt.
 *
 * @param bound - The binding.
 * @param table - Its table.
 * @param marks - The failed write's marks.
 */
const settleKeptCopy = async (bound: Bound, table: TrustTable, marks: readonly TrustMark[]): Promise<void> => {
  /* Read afresh for each pass: a copy the first pass flagged and kept is kept by the second. */
  const settle = async (take: LockTaker): Promise<boolean> => {
    const reader = await ownReader(bound, table);
    if (reader === undefined) {
      return false;
    }
    let all = true;
    for (const mark of marks.filter((owed) => bound.debts.has(owed))) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- one debt at a time, as clearDebts.
        const { settled } = await recoverMark(reader, mark, take);
        if (settled) {
          bound.debts.delete(mark);
          bound.resolved.delete(markKey(mark));
          bound.refused.delete(markKey(mark));
        }
        all &&= settled;
      } catch (error) {
        console.warn('[filesystem] A kept staged copy could not be settled; its debt stays open.', error);
        all = false;
      }
    }
    return all;
  };
  if (!(await settle(withCrossTabLocksIfAvailable))) {
    // async-iife: bootstrap -- waits for the writer's own lock set, which is released only after this returns.
    void settle(withCrossTabLocks);
  }
};

/**
 * Settle a scope's marks once its write settled. A write that succeeded is recorded. A write that threw is not: what
 * it left on disk is unknown, so its own marks stay open as debt (counted once) and no other realm's mark is touched.
 * That only removes trust until a later record of this realm recovers them as a reader would. A write that never ran
 * (a sibling scope was refused) wrote nothing, so its marks are removed with no row; one whose removal fails is debt.
 *
 * @param open - The scope.
 * @param outcome - Whether the write resolved (`succeeded`), was started at all (`ran`), and whether its refusal says a
 *   staged copy was kept (`kept`): that debt is settled at once.
 */
const settleScope = async (
  open: OpenWriteScope,
  { succeeded, ran, kept }: Readonly<{ succeeded: boolean; ran: boolean; kept: boolean }>,
): Promise<void> => {
  const bound = (open.provider as ScopeSlot)[trustSlot];
  if (open.unmarked === true) {
    leaveUnmarked(bound!.realm);
  }
  const table = bound?.table;
  if (bound === undefined || table === undefined || open.marked === undefined || open.marked.marks.length === 0) {
    return;
  }
  if (succeeded) {
    await recordScope(open, table, bound);
    return;
  }
  const { marks } = open.marked;
  const owed = (): void => {
    owe(bound, marks);
  };
  try {
    if (
      !ran &&
      (await recordWithinDeadline(async (signal) => table.record({ own: marks, rows: [], prefixes: [], signal }), owed))
    ) {
      return;
    }
  } catch (error) {
    console.warn('[filesystem] The marks of a write that never ran stay open.', error);
  }
  owed();
  /* Kept by the refusal it threw, or by a batch entry the write answered before it threw. */
  if (kept || open.kept === true) {
    await settleKeptCopy(bound, table, marks);
  }
};

/**
 * Run `write` with each scope open on its provider until the write settles, whether it resolves or rejects.
 *
 * Each scope opens inside the `try` and leaves its closer as it opens, so a scope that fails to open closes those
 * before it. On a bound provider each scope's marks open before `write` runs; once it settles, still under the
 * caller's lock set and before the scopes close, a write that resolved is recorded and one that rejected leaves its
 * marks open as debt: the writer protocol's record comes before its release.
 *
 * @internal
 * @param scopes - Each provider with what this lock set writes on it.
 * @param write - Makes the provider calls the scopes cover; handed the open scopes, in order.
 * @returns What `write` returns.
 */
export const withWriteScopes = async <Result>(
  scopes: Iterable<readonly [WriteTarget, WriteScope]>,
  write: (open: readonly OpenWriteScope[]) => Promise<Result>,
): Promise<Result> => {
  const closers: Array<() => void> = [];
  const opened: OpenWriteScope[] = [];
  let succeeded = false;
  let ran = false;
  let kept = false;
  try {
    for (const [provider, scope] of scopes) {
      const slot = provider as ScopeSlot;
      slot[openScopes] ??= new Set();
      const open = slot[openScopes];
      const handle: OpenWriteScope = { provider, scope };
      open.add(handle);
      closers.push(() => open.delete(handle));
      opened.push(handle);
    }
    /* Every scope settles its mark before any refusal is thrown, so no unmarked hold is entered after the finally. */
    const marking = await Promise.allSettled(opened.map(async (handle) => markScope(handle)));
    const refused = marking.find((outcome) => outcome.status === 'rejected');
    if (refused !== undefined) {
      throw refused.reason as Error;
    }
    ran = true;
    try {
      const result = await write(opened);
      succeeded = true;
      for (const handle of opened) {
        const { digestOf } = handle.scope;
        const checked = result as Readonly<{ status?: unknown; sha256?: unknown }> | undefined;
        /* A checked write's digest of what is on its destination now: it applied, or found it so (E1b). */
        if (
          digestOf !== undefined &&
          typeof checked?.sha256 === 'string' &&
          (checked.status === 'applied' || checked.status === 'unchanged')
        ) {
          handle.written = { [trimmed(digestOf)]: { sha256: checked.sha256 } };
        }
      }
      return result;
    } catch (error) {
      kept = keptStagedCopy(error);
      throw error;
    }
  } finally {
    try {
      await Promise.all(opened.map(async (handle) => settleScope(handle, { succeeded, ran, kept })));
    } finally {
      for (const close of closers) {
        close();
      }
    }
  }
};

/**
 * Run `write` with one scope open on `provider`.
 *
 * @internal
 * @param provider - Where the write lands: the provider or a registry view of it.
 * @param scope - The paths and subtrees those calls touch.
 * @param write - Makes the provider calls the scope covers; handed its open scope.
 * @returns What `write` returns.
 */
export const withWriteScope = async <Result>(
  provider: WriteTarget,
  scope: WriteScope,
  write: (open: OpenWriteScope) => Promise<Result>,
): Promise<Result> => withWriteScopes([[provider, scope]], async ([open]) => write(open!));

/**
 * The scopes open on a provider now.
 *
 * @internal
 * @param provider - Where writes land: the provider or a registry view of it.
 * @returns The open scopes.
 */
export const openWriteScopes = (provider: WriteTarget): readonly WriteScope[] =>
  [...((provider as ScopeSlot)[openScopes] ?? [])].map(({ scope }) => scope);

/**
 * The scope of a provider batch: a write, an append or a directory creation names its path; a removal that may be a
 * directory, and either end of a move, name a subtree.
 *
 * @internal
 * @param entries - The batch, in provider paths.
 * @returns Its scope.
 */
export const batchWriteScope = (entries: readonly BatchEntry[]): WriteScope => {
  const paths: string[] = [];
  const prefixes: string[] = [];
  /* What each path's entry does (E1b); a path two entries name differently has none, so recovery is conservative. */
  const operations = new Map<string, MarkOperation | undefined>();
  for (const entry of entries) {
    if (entry.op === 'move') {
      prefixes.push(entry.from, entry.to);
    } else if (entry.op === 'delete' && entry.kind !== 'file') {
      prefixes.push(entry.path);
    } else {
      paths.push(entry.path);
      const operation = entry.op === 'mkdir' ? undefined : entry.op;
      const path = trimmed(entry.path);
      operations.set(path, operations.has(path) && operations.get(path) !== operation ? undefined : operation);
    }
  }
  const named = [...operations].filter((pair): pair is [string, MarkOperation] => pair[1] !== undefined);
  return { paths, prefixes, ...(named.length === 0 ? {} : { operations: Object.fromEntries(named) }) };
};
