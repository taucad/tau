/**
 * What the live operation tier keeps, and for how long: entries by key with the build that last used each, the entries
 * they were made from, the decay of unused ones, eviction under pressure, and holds.
 *
 * A build's answers are the entries its operations read or made. Whoever may ask for that build's trace later (its
 * scene, its delivered handles) holds them: a held entry does not decay, so the build can be replayed without running
 * the kernel. Pressure still takes held entries, least recently used first, and a replay then finds the entry gone: an
 * entry made again under the same key is another object and is never taken for the build's own (`isOwn`).
 *
 * The table reads no shape and calls no library, so `specs/lean/EntryTable.lean` models it whole: a held build's
 * answers stay until pressure, a replay reads only the build's own, and what nobody holds still decays.
 *
 * @internal
 */

/** One kept answer. The object is its identity. @internal */
export type Entry<Retained> = {
  readonly retained: Retained;
  /** Estimated resident bytes. */
  readonly bytes: number;
  /** The build that last used it. */
  generation: number;
  /** The entries it was made from. */
  readonly parents: ReadonlySet<string>;
  /** How many holders keep it from decaying. */
  holds: number;
};

/** The answers of one build by key. @internal */
export type Answers<Retained> = ReadonlyMap<string, Entry<Retained>>;

/** A byte budget the tiers of one kernel share: its limit and the estimated bytes their entries hold. @internal */
export type ByteBudget = { readonly limit: number; used: number };

/** Bounds of a table, and what frees an entry. @internal */
export type EntryTableOptions<Retained> = {
  /** Delivered builds an entry nobody holds survives unused. */
  readonly decayGenerations: number;
  /** Entries kept at most. */
  readonly entryCap: number;
  readonly byteBudget: ByteBudget;
  /** Frees what an entry owns, once, after the entry left the table. */
  readonly release: (entry: Entry<Retained>) => void;
};

/** The entries of one tier. @internal */
export type EntryTable<Retained> = {
  readonly size: number;
  readonly bytes: number;
  get(key: string): Entry<Retained> | undefined;
  /** Marks an entry as used by the build in progress. */
  use(key: string, entry: Entry<Retained>): void;
  /** Keeps a new answer, then evicts down to the bounds. */
  admit(key: string, answer: Pick<Entry<Retained>, 'retained' | 'bytes'>, parents: ReadonlySet<string>): void;
  /** The entries that answer these keys now. */
  answersOf(keys: Iterable<string>): Answers<Retained>;
  /** Keeps a build's answers from decaying until `drop`. */
  hold(answers: Answers<Retained>): void;
  drop(answers: Answers<Retained>): void;
  /** Ends a delivered build: entries nobody holds that no build used for `decayGenerations` go. */
  decay(): void;
  /** Evicts least recently used entries without live dependents until the table is within its bounds. */
  relieve(): void;
  /**
   * Evicts, least recently used first, entries that only their holders keep, while the budget has more than `bytes`
   * in use. What the last builds used stays.
   */
  yieldSpare(bytes: number): void;
  /** Evicts everything, held or not. */
  clear(): void;
};

/**
 * Whether the entry a key has now is the one a build read or made.
 * @param answers - The build's answers.
 * @param key - The key.
 * @param entry - The entry the table has now.
 * @returns False when it was evicted, also when a later build made it again.
 * @internal
 */
export const isOwn = <Retained>(
  answers: Answers<Retained>,
  key: string,
  entry: Entry<Retained> | undefined,
): entry is Entry<Retained> => entry !== undefined && answers.get(key) === entry;

/**
 * Lineages to keep when the table of interned lineages is full: those a held build's keys name, so that a replay of it
 * reads the same keys. A key is a lineage's token, `@` and its occurrence from the second on.
 * @param lineages - Token by recipe; the others are removed from it.
 * @param held - The key streams of the held builds.
 * @internal
 */
export const sweepLineages = (lineages: Map<string, string>, held: Iterable<readonly string[]>): void => {
  const named = new Set<string>();
  for (const keys of held) {
    for (const key of keys) {
      named.add(key.split('@', 1)[0]!);
    }
  }
  for (const [recipe, token] of lineages) {
    if (!named.has(token)) {
      lineages.delete(recipe);
    }
  }
};

/**
 * Create the entry table of one tier.
 * @param options - The bounds and what frees an entry.
 * @returns The table.
 * @internal
 */
export const createEntryTable = <Retained>(options: EntryTableOptions<Retained>): EntryTable<Retained> => {
  const { decayGenerations, entryCap, byteBudget, release } = options;
  /** Least recently used first. */
  const entries = new Map<string, Entry<Retained>>();
  /** Live entries made from each entry. */
  const dependents = new Map<string, Set<string>>();
  let bytes = 0;
  let generation = 0;

  /**
   * Results share native sub-shapes with the results they were made from, so an entry with live dependents stays:
   * evicting it alone would let a recomputed parent meet kept dependents that share nothing with it, which reuse off
   * never does.
   */
  const evictable = (key: string): boolean => (dependents.get(key)?.size ?? 0) === 0;
  /** Removes an entry from the table before freeing what it owns, so nothing is freed twice. */
  const evict = (key: string, entry: Entry<Retained>): void => {
    entries.delete(key);
    bytes -= entry.bytes;
    byteBudget.used -= entry.bytes;
    dependents.delete(key);
    for (const parent of entry.parents) {
      dependents.get(parent)?.delete(key);
    }
    release(entry);
  };
  /** Evicts least recently used entries that may go and have no live dependents, while `over` says so. */
  const shed = (over: () => boolean, mayGo: (entry: Entry<Retained>) => boolean): void => {
    for (let progress = true; progress && over(); ) {
      progress = false;
      for (const [key, entry] of entries) {
        if (!over()) {
          return;
        }
        if (mayGo(entry) && evictable(key)) {
          evict(key, entry);
          progress = true;
          // Evicting a dependent can free an older parent: rescan from the least recently used.
          if (entry.parents.size > 0) {
            break;
          }
        }
      }
    }
  };
  const relieve = (): void => {
    shed(
      () => entries.size > entryCap || byteBudget.used > byteBudget.limit,
      () => true,
    );
  };

  return {
    get size() {
      return entries.size;
    },
    get bytes() {
      return bytes;
    },
    get: (key) => entries.get(key),
    use(key, entry) {
      entries.delete(key);
      entries.set(key, entry);
      entry.generation = generation;
    },
    admit(key, { retained, bytes: cost }, parents) {
      const kept = new Set([...parents].filter((parent) => entries.has(parent) && parent !== key));
      entries.set(key, { retained, bytes: cost, generation, parents: kept, holds: 0 });
      bytes += cost;
      byteBudget.used += cost;
      for (const parent of kept) {
        let children = dependents.get(parent);
        if (!children) {
          children = new Set();
          dependents.set(parent, children);
        }
        children.add(key);
      }
      relieve();
    },
    answersOf(keys) {
      const answers = new Map<string, Entry<Retained>>();
      for (const key of keys) {
        const entry = entries.get(key);
        if (entry) {
          answers.set(key, entry);
        }
      }
      return answers;
    },
    hold(answers) {
      for (const entry of answers.values()) {
        entry.holds += 1;
      }
    },
    drop(answers) {
      for (const entry of answers.values()) {
        entry.holds -= 1;
      }
    },
    decay() {
      generation += 1;
      const oldest = generation - decayGenerations;
      // Entries are in least-recently-used order, so the unused ones are at the front. Dependents go before the
      // entries they were made from; one still used by a kept dependent stays.
      const unused: string[] = [];
      for (const [key, entry] of entries) {
        if (entry.generation >= oldest) {
          break;
        }
        if (entry.holds === 0) {
          unused.push(key);
        }
      }
      for (let progress = true; progress; ) {
        progress = false;
        for (const key of unused.toReversed()) {
          const entry = entries.get(key);
          if (entry && evictable(key)) {
            evict(key, entry);
            progress = true;
          }
        }
      }
    },
    relieve,
    yieldSpare(target) {
      const oldest = generation - decayGenerations;
      shed(
        () => byteBudget.used > target,
        (entry) => entry.generation < oldest,
      );
    },
    clear() {
      for (const [key, entry] of entries) {
        evict(key, entry);
      }
      dependents.clear();
    },
  };
};
