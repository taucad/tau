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
 * throws is not recorded, and a record that fails is not retried: either leaves its mark open, as the realm's debt.
 * Nothing is trusted from the rows yet (E1b).
 *
 * A scope lives in memory on the provider instance only while its write runs, so a test can tell which writes reached
 * a versioned path that no open mark names.
 *
 * @module
 */
import type { BatchEntry } from '#changeset.js';
import type { FileSystemProvider, PathPolicy } from '#types.js';
import { isNotFoundError } from '#workspace-errors.js';
import { workerTimings } from '#worker-timings.js';
import {
  keyedPath,
  readRootId,
  TreeWriteRefusedError,
  TrustDeadlineError,
  withinTrustDeadline,
} from '#backend/trust-table.js';
import type { MarkRequest, PathKey, RowChange, TrustMark, TrustTable, WriteOrigin } from '#backend/trust-table.js';
import { enterUnmarked, leaveUnmarked, tableAnswered } from '#backend/canary.js';
import type { CanaryStore } from '#backend/canary.js';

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
}>;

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
  /** Set once the scope writes unmarked, under its realm's shared hold of the unmarked lock. */
  unmarked?: boolean;
};

type ScopeSlot = { [openScopes]?: Set<OpenWriteScope>; [trustSlot]?: Bound };

/** How a bound provider's paths fall into roots: a root that is one project, or a root of project directories. */
type TrustLayout = 'project' | 'project-directories';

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

/** A bound provider: its paths start at the storage root, so the staging directories and their canaries are in it. */
type BoundProvider = Pick<FileSystemProvider, 'readFile' | 'stat'> & CanaryStore;

type Bound = TrustBinding & { provider: BoundProvider };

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
 */
const rootOf = (layout: TrustLayout, path: string): string | undefined => {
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
  (provider as ScopeSlot)[trustSlot] = { ...binding, provider };
};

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

/** A mark that missed its deadline and still commits is the realm's debt: counted once, when it lands. */
const countLateMark = async (marking: Promise<unknown>): Promise<void> => {
  try {
    await marking;
    workerTimings.count('trust.debt');
  } catch {
    // Refused after all: no mark, no debt.
  }
};

/** A mark that landed after its tree write was refused: removed with no row, or, if that fails, left as debt. */
const removeLateMark = async (marking: Promise<TrustMark[]>, table: TrustTable): Promise<void> => {
  let marks: TrustMark[];
  try {
    marks = await marking;
  } catch {
    return;
  }
  try {
    await table.record({ own: marks, rows: [], prefixes: [] });
  } catch {
    workerTimings.count('trust.debt');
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
        requests.push({
          root: id,
          paths: entry.paths.map((path) => keyedPath(bound.key, path)),
          prefixes: entry.prefixes.map((prefix) => keyedPath(bound.key, prefix)),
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
      void (treeWrite === undefined ? countLateMark(marking) : removeLateMark(marking, table));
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
const countUnlessCommitted = async (recording: Promise<void>): Promise<void> => {
  try {
    await recording;
  } catch (error) {
    workerTimings.count('trust.debt');
    console.warn('[filesystem] A write was not recorded: its mark stays open until its paths are measured.', error);
  }
};

/**
 * Run one record transaction under the table's deadline. A failure throws; a deadline that passes first returns at
 * once, and the record is counted as debt only if it then fails to commit.
 *
 * @returns Whether it committed before the deadline.
 */
const recordWithinDeadline = async (record: (signal: AbortSignal) => Promise<void>): Promise<boolean> => {
  let recording: Promise<void> | undefined;
  try {
    await withinTrustDeadline(async (signal) => {
      recording = record(signal);
      await recording;
    });
    return true;
  } catch (error) {
    if (error instanceof TrustDeadlineError && recording !== undefined) {
      void countUnlessCommitted(recording);
      return false;
    }
    throw error;
  }
};

/**
 * Record a scope's rows once its write succeeded: stat each path it named and write its row, or remove the row of a
 * path that holds no file; remove the rows under each prefix, so they are measured again; remove the scope's marks. A
 * whole root's removal drops the root's rows and marks. The table's deadline cancels a record not yet committed, so
 * nothing lands after the caller's locks are released. Never throws: a record that fails leaves the marks open, as
 * debt.
 *
 * ponytail: a debt stays open until a reader recovers it. Clearing it within the realm (measure the path under its
 * token at the next successful transaction) is sub-lane 5's.
 */
const recordScope = async (open: OpenWriteScope, table: TrustTable, bound: Bound): Promise<void> => {
  const marked = open.marked!;
  try {
    if (open.scope.origin === 'remove-root') {
      for (const { id } of marked.named.values()) {
        if (id !== undefined) {
          // oxlint-disable-next-line no-await-in-loop -- one root at a time; a removal names one.
          await recordWithinDeadline(async (signal) => table.dropRoot(id, signal));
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
      for (const prefix of named) {
        prefixes.push({ root: id, prefix: keyedPath(bound.key, prefix) });
      }
      // oxlint-disable-next-line no-await-in-loop -- one root's stats together, then the next.
      const stats = await Promise.all(
        paths.map(async (path) => {
          try {
            const stat = await bound.provider.stat(path);
            return stat.type === 'file' ? { size: stat.size, mtimeMs: stat.mtimeMs } : undefined;
          } catch (error) {
            if (isNotFoundError(error)) {
              return undefined;
            }
            throw error;
          }
        }),
      );
      for (const [index, path] of paths.entries()) {
        const stat = stats[index];
        rows.push({ root: id, path: keyedPath(bound.key, path), ...(stat === undefined ? {} : { stat }) });
      }
    }
    if (await recordWithinDeadline(async (signal) => table.record({ own: marked.marks, rows, prefixes, signal }))) {
      tableAnswered(bound.realm, bound.provider, table);
    }
  } catch (error) {
    workerTimings.count('trust.debt');
    console.warn('[filesystem] A write was not recorded: its mark stays open until its paths are measured.', error);
  }
};

/**
 * Settle a scope's marks once its write settled. A write that succeeded is recorded. A write that threw is not: what
 * it left on disk is unknown, so its own marks stay open as debt (counted once) and no other realm's mark is touched.
 * That only removes trust; recovery (sub-lane 5) measures the paths. A write that never ran (a sibling scope was
 * refused) wrote nothing, so its marks are removed with no row; one whose removal fails is debt.
 *
 * @param open - The scope.
 * @param succeeded - Whether the write resolved.
 * @param ran - Whether the write was started at all.
 */
const settleScope = async (open: OpenWriteScope, succeeded: boolean, ran: boolean): Promise<void> => {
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
  try {
    if (
      !ran &&
      (await recordWithinDeadline(async (signal) => table.record({ own: marks, rows: [], prefixes: [], signal })))
    ) {
      return;
    }
  } catch (error) {
    console.warn('[filesystem] The marks of a write that never ran stay open.', error);
  }
  workerTimings.count('trust.debt');
};

/**
 * Run `write` with each scope open on its provider until the write settles, whether it resolves or rejects.
 *
 * Each scope opens inside the `try` and leaves its closer as it opens, so a scope that fails to open closes those
 * before it. On a bound provider each scope's marks open before `write` runs; after the scopes close, still under the
 * caller's lock set, a write that resolved is recorded and one that rejected leaves its marks open as debt. Sub-lane 5
 * (recovery) moves the record inside, before the close.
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
    const result = await write(opened);
    succeeded = true;
    return result;
  } finally {
    for (const close of closers) {
      close();
    }
    await Promise.all(opened.map(async (handle) => settleScope(handle, succeeded, ran)));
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
  for (const entry of entries) {
    if (entry.op === 'move') {
      prefixes.push(entry.from, entry.to);
    } else if (entry.op === 'delete' && entry.kind !== 'file') {
      prefixes.push(entry.path);
    } else {
      paths.push(entry.path);
    }
  }
  return { paths, prefixes };
};
