/**
 * The rules of composition that are only decisions: which opinion is stronger, and what a list op makes of a list.
 * `specs/lean/Usd.lean` has the same rules, and what is proved of them.
 */

import type { ListOp } from '#usda-layer.js';

/** The arcs that bring opinions, strongest first: local, inherits, variants, references, payloads. */
export const arcOrder = ['root', 'inherits', 'variant', 'references', 'payload'] as const;
/** How a prim came to have an opinion. */
export type ArcKind = (typeof arcOrder)[number];

/** Where an opinion stands among those that one prim index node brings. */
export type ArcPlace = Readonly<{
  arc: ArcKind;
  /** How deep in the stage the prim is at which the arc was written; a nearer one is stronger. */
  depth: number;
  /** The place in its list; the first is the strongest. */
  order: number;
}>;

/**
 * Which of two arcs is stronger.
 *
 * @param left - One arc.
 * @param right - The other.
 * @returns Negative when the left is stronger, and 0 only for equal places.
 */
export const compareArcs = (left: ArcPlace, right: ArcPlace): number =>
  arcOrder.indexOf(left.arc) - arcOrder.indexOf(right.arc) || right.depth - left.depth || left.order - right.order;

/**
 * What one layer's list op makes of the list from the weaker layers.
 *
 * @param weaker - The list so far.
 * @param edits - The op.
 * @param key - What makes two items the same.
 * @returns The new list, without repeats when the weaker list has none.
 */
export const applyListOp = <Item>(
  weaker: readonly Item[],
  edits: ListOp<Item>,
  key: (item: Item) => string,
): Item[] => {
  const unique = (items: readonly Item[]): Item[] => {
    const seen = new Set<string>();
    return items.filter((item) => !seen.has(key(item)) && seen.add(key(item)));
  };
  if (edits.explicit) {
    return unique(edits.explicit);
  }
  const without = (items: readonly Item[], gone: readonly Item[]): Item[] => {
    const keys = new Set(gone.map((item) => key(item)));
    return items.filter((item) => !keys.has(key(item)));
  };
  let items = without(weaker, edits.delete ?? []);
  items = [...items, ...without(unique(edits.add ?? []), items)];
  const first = unique(edits.prepend ?? []);
  items = [...first, ...without(items, first)];
  const last = unique(edits.append ?? []);
  items = [...without(items, last), ...last];
  const wanted = unique(edits.reorder ?? []);
  if (wanted.length === 0) {
    return items;
  }
  const missing = without(wanted, items);
  return [...without(wanted, missing), ...without(items, wanted)];
};
