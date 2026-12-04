import type { ProjectDiscoveryEntry, ProjectDiscoveryResult } from '@taucad/filesystem';

/**
 * A copy of a shared project id that no route binds. The authority no longer reports it: no discovery status depends on
 * another directory (project identity blueprint I1, W2), so every copy reaches the library as `valid`. The library
 * still derives this status from its route rows, so the conflict card reads the same facts it read before, until the
 * working-copies store registers each copy as a row of its own (W7) and the card goes (W8).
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
