/**
 * The one seam every write to a versioned path crosses on its way to a provider (STO-25 E1a; Tau Brain
 * `research/filesystem-speed-unified-design.md`, End state A: the writer protocol and the writer table).
 *
 * A writer opens a scope naming what its lock set is about to write on a provider, writes through that provider, and
 * the scope closes when the write settles. A path names a file or a directory created by name; a prefix names a
 * directory operation's whole subtree (a recursive removal, a move or copy that may be a directory). A write that came
 * with no caller scope opens one over its own paths and says so (`unscoped`): correct, and counted.
 *
 * Nothing here changes what a write does or what is trusted. A scope lives in memory on the provider instance only
 * while its write runs, so a test can tell which writes reached a versioned path that no open scope names. The writer
 * protocol's later steps (the mark, a tree write's precondition, the stat and the record) land on this seam.
 *
 * @module
 */
import type { BatchEntry } from '#changeset.js';
import type { FileSystemProvider } from '#types.js';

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
}>;

/**
 * The slot a provider carries its open scopes in. A registry hands out views that proxy the instance, so a scope
 * opened through any view is read at the instance a write reaches.
 */
const openScopes = Symbol('tau.fs.openWriteScopes');

/** A provider, a view of one, or the primitives a bare changeset is driven through: anything a write reaches. */
type WriteTarget = Pick<FileSystemProvider, 'writeFile'>;

/**
 * One scope while it is open: what a writer is handed, so the protocol's later steps (its mark, its precondition, its
 * record) can be asked of the scope the write runs under.
 *
 * @internal
 */
export type OpenWriteScope = Readonly<{ provider: WriteTarget; scope: WriteScope }>;

type ScopeSlot = { [openScopes]?: Set<OpenWriteScope> };

/**
 * Run `write` with each scope open on its provider until the write settles, whether it resolves or rejects.
 *
 * Each scope opens inside the `try` and leaves its closer as it opens, so a scope that fails to open closes those
 * before it. Today the record a later sub-lane adds would run after the scope closes; sub-lane 5 (recovery) moves it
 * inside, before the close, so no reader sees the path unmarked and unrecorded.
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
    return await write(opened);
  } finally {
    for (const close of closers) {
      close();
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
