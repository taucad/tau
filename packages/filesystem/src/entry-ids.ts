/**
 * The changeset key a tree write's entry ids ride under (E1b): by changeset path, the raw ids of what each entry
 * writes (ruling 3), so the record can put them in the path's row without reading the file back.
 *
 * ponytail: a `Symbol.for` name, like the tree write's own keys (`tree-write.ts`), so `@taucad/revisions` sets it with
 * no export from this package. The public `Changeset` is unchanged.
 *
 * @module
 */
import type { RowIds } from '#backend/trust-table.js';

/**
 * The changeset key the entry ids ride under. A symbol-keyed property does not survive structured clone, so a changeset
 * that carries it must stay in the realm that made it: one posted to a worker or another tab arrives without its ids,
 * and its rows mean "measure".
 *
 * @internal
 */
export const entryIdsKey: unique symbol = Symbol.for('tau.fs.entry.ids');

/** A changeset that may carry its entries' ids, by changeset path. @internal */
export type EntryIdsCarrier = {
  readonly [entryIdsKey]?: Readonly<Record<string, RowIds>>;
};
