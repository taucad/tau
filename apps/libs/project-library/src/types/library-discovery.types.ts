import type { ProjectDiscoveryEntry, ProjectDiscoveryResult } from '@taucad/filesystem';

/**
 * A discovery entry as the library reads it. No status depends on another directory (project identity blueprint I1,
 * W2): every copy of a shared id reaches the library `valid` and lists as a working copy of its own, the start with no
 * library database included (W8, audit rows 6 and 30).
 */
export type LibraryDiscoveryEntry = ProjectDiscoveryEntry;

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
