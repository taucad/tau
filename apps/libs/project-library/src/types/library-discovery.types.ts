import type { ProjectDiscoveryEntry, ProjectDiscoveryResult } from '@taucad/filesystem';

/**
 * A copy of a shared project id that no route binds. The authority no longer reports it: no discovery status depends on
 * another directory (project identity blueprint I1, W2), so every copy reaches the library as `valid`. Since W7 a pass
 * registers every copy as a row of its own, so only a start with no library database derives this status (R7): with
 * no row store there is no row to name each copy by, so the conflict card that reads it stays for that start alone.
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

/**
 * A pass entry as one route sees it: the entry for the directory the route's row names carries the route's key, the
 * working copy's own field, beside the project id the directory holds (project identity W8). No other entry carries it.
 */
export type RouteDiscoveryEntry = LibraryDiscoveryEntry & { readonly routeKey?: string };

/** A pass as one route sees it: its entries, with the route's own directory marked by its key. */
export type RouteDiscoveryResult = Omit<LibraryDiscoveryResult, 'entries'> & {
  readonly entries: readonly RouteDiscoveryEntry[];
};
