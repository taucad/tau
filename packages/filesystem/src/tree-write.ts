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
 * - each replaced or removed entry's expected file. Under the path's token and before anything of the changeset is
 *   written, the file there must still be it; otherwise nothing of the changeset is written and the entry fails
 *   `ECHANGED`. This is what stops a tree write overwriting a save that landed after its capture.
 *
 * ponytail: the keys are `Symbol.for` names, so `@taucad/revisions` reads them with no export from this package. A
 * forged origin is refused by the row check; a forged expectation only adds a check.
 *
 * @module
 */
import type { ChangesetEntry } from '#changeset.js';
import type { FileMode, FileSystemProvider } from '#types.js';
import type { WriteOrigin } from '#backend/trust-table.js';
import { isNotFoundError } from '#workspace-errors.js';
import { mapConcurrent, statConcurrency } from '#concurrency.js';

/** The changeset key a tree write's origin rides under. @internal */
export const treeWriteOriginKey: unique symbol = Symbol.for('tau.fs.treeWrite.origin');

/** The entry key a tree write's expected file rides under. @internal */
export const treeWriteExpectedKey: unique symbol = Symbol.for('tau.fs.treeWrite.expected');

/** The file a tree write expects at a path it replaces or removes: the bytes and mode it captured there. @internal */
export type TreeWriteExpected = Readonly<{ content: Uint8Array<ArrayBuffer>; mode: FileMode }>;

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
  provider: Pick<FileSystemProvider, 'readFile'> & Partial<Pick<FileSystemProvider, 'getFileMode'>>;
  path: string;
  expected: TreeWriteExpected;
}>;

/**
 * Measure each expected file, under the caller's tokens, and name the first that is not what its tree write captured.
 * No trusted row answers yet (E1b), so every path is read, {@link statConcurrency} at a time. A path that holds no
 * file (absent, a directory, or under a file) is not the expected one. A provider that keeps no mode has none to
 * compare: its capture reads a mode the checkout cannot hold as the tree's, so only the bytes are compared there.
 *
 * @internal
 * @param checks - Each path and what it must hold.
 * @returns The position of the first changed path, or `-1` when every path is as expected.
 */
export const firstChangedFile = async (checks: readonly ExpectedFileCheck[]): Promise<number> => {
  const unchanged = await mapConcurrent(checks, statConcurrency, async ({ provider, path, expected }) => {
    try {
      const content = await provider.readFile(path);
      const mode = provider.getFileMode === undefined ? expected.mode : await provider.getFileMode(path);
      return mode === expected.mode && sameBytes(content, expected.content);
    } catch (error) {
      if (isNotFoundError(error) || (error as { code?: unknown }).code === 'EISDIR') {
        return false;
      }
      throw error;
    }
  });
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
