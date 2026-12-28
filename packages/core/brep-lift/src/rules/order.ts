/* oxlint-disable no-bitwise -- Sets of numbers are bits of one integer, joined in one operation. */
/**
 * What the guards kept so far already say about the order of numbers of the program: `a < b` and `b < c` keep
 * `a < c`, so a guard for that would refuse nothing they do not.
 */
import type { Term } from '#tape.js';

/** Numbers and those known to be under them, for every slot value the guards admit. */
export type Order = Readonly<{
  /** Whether one number is under another by at least one guard's margin. */
  isUnder: (low: Term, high: Term) => boolean;
  /** Note that a number is under another: by a guard's margin when `strict`, else at most equal to it. */
  note: (low: Term, high: Term, strict: boolean) => void;
}>;

/** A number: its bit, and the bits of those under it, by a margin or not. */
type Entry = { readonly bit: bigint; under: bigint; strictly: bigint };

/**
 * An order of numbers that knows nothing yet.
 * @returns The order.
 */
export function createOrder(): Order {
  const entries = new Map<number, Entry>();
  const entryOf = ({ r }: Term): Entry => {
    let entry = entries.get(r);
    if (!entry) {
      entry = { bit: 1n << BigInt(entries.size), under: 0n, strictly: 0n };
      entries.set(r, entry);
    }
    return entry;
  };
  return {
    isUnder: (low, high) => (entryOf(high).strictly & entryOf(low).bit) !== 0n,
    note(low, high, strict) {
      const [from, to] = [entryOf(low), entryOf(high)];
      const known = strict ? to.strictly : to.under;
      if (from === to || (known & from.bit) !== 0n) {
        return;
      }
      const added = from.under | from.bit;
      const { strictly } = from;
      for (const entry of entries.values()) {
        if (entry === to || (entry.under & to.bit) !== 0n) {
          entry.under |= added;
          entry.strictly |= strict || (entry.strictly & to.bit) !== 0n ? added : strictly;
        }
      }
    },
  };
}
