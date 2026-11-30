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

type ScopeSlot = { [openScopes]?: Set<{ readonly scope: WriteScope }> };

/**
 * Run `write` with each scope open on its provider until the write settles, whether it resolves or rejects.
 *
 * @param scopes - Each provider with what this lock set writes on it.
 * @param write - The writes, made through those providers.
 * @returns What `write` returns.
 * @internal
 */
export const withWriteScopes = async <Result>(
  scopes: Iterable<readonly [FileSystemProvider, WriteScope]>,
  write: () => Promise<Result>,
): Promise<Result> => {
  const closers = [...scopes].map(([provider, scope]) => {
    const slot = provider as FileSystemProvider & ScopeSlot;
    const open = (slot[openScopes] ??= new Set());
    const handle = { scope };
    open.add(handle);
    return () => open.delete(handle);
  });
  try {
    return await write();
  } finally {
    for (const close of closers) {
      close();
    }
  }
};

/**
 * Run `write` with one scope open on `provider`.
 *
 * @param provider - The provider written, or a view of it.
 * @param scope - What the write names.
 * @param write - The write.
 * @returns What `write` returns.
 * @internal
 */
export const withWriteScope = async <Result>(
  provider: FileSystemProvider,
  scope: WriteScope,
  write: () => Promise<Result>,
): Promise<Result> => withWriteScopes([[provider, scope]], write);

/**
 * The scopes open on a provider now.
 *
 * @param provider - The provider, or a view of it.
 * @returns The open scopes.
 * @internal
 */
export const openWriteScopes = (provider: FileSystemProvider): readonly WriteScope[] =>
  [...((provider as FileSystemProvider & ScopeSlot)[openScopes] ?? [])].map(({ scope }) => scope);

/**
 * The scope of a provider batch: a write, an append or a directory creation names its path; a removal that may be a
 * directory, and either end of a move, name a subtree.
 *
 * @param entries - The batch, in provider paths.
 * @returns Its scope.
 * @internal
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
