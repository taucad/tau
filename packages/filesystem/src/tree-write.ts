/**
 * What a tree write carries on the changesets it hands to an authority's `apply` or to
 * `applyChangesetToProvider` (STO-25 E1a sub-lane 4; Tau Brain `research/filesystem-speed-unified-design.md`, revision
 * 8: "Where a write's origin comes from", and the writer protocol's step 3, the precondition).
 *
 * Both ride on the objects as they are, under symbol keys, so the public `Changeset` and `ChangesetEntry` types and both
 * signatures stay as they were:
 * - the changeset's origin, `{ treeWrite, generation }`. A changeset without it is an edit. The seam admits it only
 *   when, in the mark's transaction, the generation is the `treeWrite` row's current one and the calling realm is the
 *   row's owner realm.
 * - each entry's expectation: the file a replaced or removed path held at the capture, or none at a path the tree
 *   write creates. Under the path's token and before anything of the changeset is written, the path must still be
 *   so; otherwise nothing of the changeset is written and the entry fails `ECHANGED`. This is what stops a tree write
 *   overwriting a save that landed after its capture (P1, P2), or a file another origin created at a path the tree
 *   write owes and has not landed (P5).
 *
 * ponytail: the keys are `Symbol.for` names, so `@taucad/revisions` reads them with no export from this package. A
 * forged origin is refused by the row check; a forged expectation only adds a check.
 *
 * @module
 */
import type { BatchEntry, ChangesetEntry } from '#changeset.js';
import type { FileMode, FileSystemProvider } from '#types.js';
import type { WriteOrigin } from '#backend/trust-table.js';
import { isNotFoundError } from '#workspace-errors.js';
import { mapConcurrent, statConcurrency } from '#concurrency.js';

/**
 * The provider paths a changeset's ids may describe (E1b-2 re-review, F2): those whose only entry is a `write`. An
 * entry's ids name the bytes it writes, so a path another entry also touches, as a path (an append, a second write, a
 * delete) or under a prefix (a removal or either end of a move), gets none: its row means "measure", never ids of bytes
 * a later entry changed.
 *
 * @internal
 * @param batches - The changeset's entries, in provider paths.
 * @returns The trimmed provider paths that may take their entry's ids.
 */
export const soleWrites = (batches: readonly BatchEntry[]): ReadonlySet<string> => {
  const trim = (path: string): string => path.replaceAll(/^\/+|\/+$/gu, '');
  const named = new Map<string, number>();
  const prefixes: string[] = [];
  for (const batch of batches) {
    if (batch.op === 'move') {
      prefixes.push(trim(batch.from), trim(batch.to));
    } else if (batch.op === 'delete' && batch.kind !== 'file') {
      prefixes.push(trim(batch.path));
    } else {
      named.set(trim(batch.path), (named.get(trim(batch.path)) ?? 0) + 1);
    }
  }
  const sole = new Set<string>();
  for (const batch of batches) {
    const path = batch.op === 'write' ? trim(batch.path) : undefined;
    if (
      path !== undefined &&
      named.get(path) === 1 &&
      !prefixes.some((prefix) => prefix === '' || path === prefix || path.startsWith(`${prefix}/`))
    ) {
      sole.add(path);
    }
  }
  return sole;
};

/** The changeset key a tree write's origin rides under. @internal */
export const treeWriteOriginKey: unique symbol = Symbol.for('tau.fs.treeWrite.origin');

/** The entry key a tree write's expected file rides under. @internal */
export const treeWriteExpectedKey: unique symbol = Symbol.for('tau.fs.treeWrite.expected');

/** A file's bytes and mode, as a tree write captured or writes them. @internal */
export type TreeWriteFile = Readonly<{ content: Uint8Array<ArrayBuffer>; mode: FileMode }>;

/**
 * What a tree write expects at a path: at one it replaces or removes, the file it captured there; at one it creates,
 * no file. A create may name the file it writes: a resumed tree write then finds its own earlier landing there and
 * passes, and only that file passes besides none.
 *
 * @internal
 */
export type TreeWriteExpected = TreeWriteFile | Readonly<{ absent: true; creating?: TreeWriteFile }>;

/** A tree write's origin: its id and the generation it holds. @internal */
export type TreeWriteOrigin = Exclude<WriteOrigin, string>;

/**
 * A changeset's tree-write origin, or `undefined` for an edit.
 *
 * @internal
 * @param changeset - A changeset as its caller handed it.
 * @returns Its origin.
 */
export const treeWriteOrigin = (changeset: unknown): TreeWriteOrigin | undefined =>
  (changeset as { [treeWriteOriginKey]?: TreeWriteOrigin })[treeWriteOriginKey];

/**
 * An entry's expected file, or `undefined` when it carries no precondition.
 *
 * @internal
 * @param entry - A changeset entry.
 * @returns What the tree write expects at its path.
 */
export const treeWriteExpected = (entry: ChangesetEntry): TreeWriteExpected | undefined =>
  (entry as { [treeWriteExpectedKey]?: TreeWriteExpected })[treeWriteExpectedKey];

const sameBytes = (left: Uint8Array<ArrayBuffer>, right: Uint8Array<ArrayBuffer>): boolean =>
  left.byteLength === right.byteLength && left.every((byte, index) => byte === right[index]);

/** One expected file to measure: where it is, through what, and what it must be. @internal */
export type ExpectedFileCheck = Readonly<{
  provider: Pick<FileSystemProvider, 'readFile' | 'stat' | 'writeFile'> &
    Partial<Pick<FileSystemProvider, 'getFileMode'>>;
  path: string;
  expected: TreeWriteExpected;
}>;

/**
 * A precondition's answers from trusted rows (E1b), on the authority route only: `answer` says, per check, whether a
 * trusted row shows the path holds the file expected, or `undefined` where none answers; `holds` reads rules 1 and 2
 * again, under the token, after the precondition and before the write.
 *
 * @internal
 */
export type RowAnswers = Readonly<{
  answer: (checks: readonly ExpectedFileCheck[]) => Promise<ReadonlyArray<boolean | undefined>>;
  holds: () => Promise<boolean>;
}>;

/**
 * Measure each expected path, under the caller's tokens, and name the first that is not what its tree write expects.
 * A path a trusted row answers for is not read (E1b, `rows`, the authority route's only); every other path is
 * measured, {@link statConcurrency} at a time. Once every path is answered, rules 1 and 2 are read again: if they no
 * longer hold, the paths the rows answered are measured too, so no write lands on a row's stale word. A caller that
 * passes no `rows` (the bare-provider route, ruling 7) measures every path.
 *
 * - A path expected to hold a file is read: one that holds no file (absent, a directory, or under a file) is not it.
 *   A provider that keeps no mode has none to compare: its capture reads a mode the checkout cannot hold as the tree's,
 *   so only the bytes are compared there.
 * - A path expected absent must hold nothing, and no parent path may be a file: some providers answer a path under a
 *   file as absent, so each missing path's parents are stated up to the first one that exists, once per changeset. A
 *   create that names its file also passes when the path holds exactly it (a resumed tree write's own landing), so
 *   only such a path is read; any other is stated.
 *
 * @internal
 * @param checks - Each path and what it must hold.
 * @param rows - Answers from trusted rows, on the authority route while trust is on.
 * @returns The position of the first changed path, or `-1` when every path is as expected.
 */
export const firstChangedFile = async (checks: readonly ExpectedFileCheck[], rows?: RowAnswers): Promise<number> => {
  /* Whether a parent path is a file, by provider and path: each parent stated once per changeset. */
  const parents = new Map<unknown, Map<string, Promise<boolean>>>();
  const isFile = async (provider: ExpectedFileCheck['provider'], parent: string): Promise<boolean> => {
    try {
      const stat = await provider.stat(parent);
      return stat.type === 'file';
    } catch (error) {
      if (!isNotFoundError(error)) {
        throw error;
      }
      return (error as { code?: unknown }).code === 'ENOTDIR' || underFile(provider, parent);
    }
  };
  const underFile = async (provider: ExpectedFileCheck['provider'], path: string): Promise<boolean> => {
    const separator = path.lastIndexOf('/');
    if (separator <= 0) {
      return false;
    }
    const parent = path.slice(0, separator);
    let known = parents.get(provider);
    if (known === undefined) {
      known = new Map();
      parents.set(provider, known);
    }
    let answer = known.get(parent);
    if (answer === undefined) {
      answer = isFile(provider, parent);
      known.set(parent, answer);
    }
    return answer;
  };
  const measure = async ({ provider, path, expected }: ExpectedFileCheck): Promise<boolean> => {
    const file = 'absent' in expected ? expected.creating : expected;
    try {
      if (file === undefined) {
        await provider.stat(path);
        return false;
      }
      const content = await provider.readFile(path);
      const mode = provider.getFileMode === undefined ? file.mode : await provider.getFileMode(path);
      return mode === file.mode && sameBytes(content, file.content);
    } catch (error) {
      const { code } = error as { code?: unknown };
      if (isNotFoundError(error) || code === 'EISDIR') {
        return 'absent' in expected && code !== 'ENOTDIR' && code !== 'EISDIR' && !(await underFile(provider, path));
      }
      throw error;
    }
  };
  const answered = rows === undefined ? [] : await rows.answer(checks);
  const unchanged = await mapConcurrent(
    [...checks.keys()],
    statConcurrency,
    async (index) => answered[index] ?? measure(checks[index]!),
  );
  /* Rule 2 under the token, after the precondition and before the write: once it fails, no row's word stands. */
  if (answered.some((answer) => answer !== undefined) && !(await rows!.holds())) {
    const again = await mapConcurrent([...checks.keys()], statConcurrency, async (index) =>
      answered[index] === undefined ? unchanged[index]! : measure(checks[index]!),
    );
    return again.indexOf(false);
  }
  return unchanged.indexOf(false);
};

/**
 * The refusal of an entry whose path changed since its tree write's capture.
 *
 * @internal
 * @param path - The entry's path, as its caller named it.
 * @returns An errno-style `ECHANGED` error.
 */
export const changedFileError = (path: string): Error =>
  Object.assign(new Error(`ECHANGED: '${path}' changed since the tree write captured it`), { code: 'ECHANGED' });
