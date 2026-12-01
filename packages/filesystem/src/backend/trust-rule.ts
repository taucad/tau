/**
 * The trust rule's answer types (E1b; Tau Brain `research/filesystem-speed-unified-design.md`, "Trust rule"). Types
 * only: E1b-2 builds the rule.
 *
 * @module
 */
import type { RowFlag, RowIds } from '#backend/trust-table.js';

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
