import type { ProjectDiscoveryEntry, ProjectDiscoveryResult } from '@taucad/filesystem';

/**
 * A copy of a shared project id that no route binds. The authority no longer reports it: no discovery status depends on
 * another directory (project identity blueprint I1, W2), so every copy reaches the library as `valid`. Since W7 a pass
 * registers every copy as a row of its own, so only a start with no library database derives this status (R7): with
 * no row store there is no row to name each copy by. The conflict card that reads it goes with W8.
 */
export type UnboundCopyEntry = Omit<Extract<ProjectDiscoveryEntry, { status: 'valid' }>, 'status'> & {
  readonly status: 'duplicate-id';
};

/** A discovery entry as the library classifies it against its route rows. */
export type LibraryDiscoveryEntry = ProjectDiscoveryEntry | UnboundCopyEntry;

/** A discovery pass as the library classifies it: the authority's roots, and its entries against the route rows. */
export type LibraryDiscoveryResult = Omit<ProjectDiscoveryResult, 'entries'> & {
  readonly entries: readonly LibraryDiscoveryEntry[];
};
