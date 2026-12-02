/**
 * The one bounded-concurrency shape this library's walks share.
 *
 * A flat read pool here is chunked rather than a rolling window: the awaits are
 * what bound the concurrency, and a chunk is all its call sites (a provider's
 * batched stats, the index build's recursion, the snapshot rows) ever needed.
 * A tree walk is the exception ({@link walkConcurrent}): its nodes are found as
 * it goes, and a level-by-level walk waits at every level for its slowest
 * directory.
 *
 * The constants yield to the I/O lanes (fast path FW4): a walk over a
 * background view issues its chunk at once and the lane admits at most
 * `backgroundIoConcurrency` of its provider calls (`io-scheduler.ts`), and
 * none while an interactive call is in flight unless it has aged, so over such
 * a view a constant here bounds only the calls queued. An interactive walk
 * keeps its constant as its bound.
 *
 * @module
 */

/** Concurrent `stat`-class reads one directory listing may have in flight. */
export const statConcurrency = 16;

/**
 * Directory listings one tree walk may have in flight.
 *
 * A listing is itself a pool of {@link statConcurrency} metadata reads, none of
 * which opens a file (I3), so the product bounds stat calls rather than open
 * descriptors. A checkout is many small directories, so the listings, not the
 * reads, are the wall: S5's warm open of 2,000 files in several hundred
 * directories measured 2.2 s at 4 and 0.9 s at 16, against its 2 s target.
 */
export const directoryConcurrency = 16;

/**
 * Map `items` with at most `limit` calls in flight, in input order.
 *
 * @param items - Inputs to map.
 * @param limit - Maximum number of concurrent calls.
 * @param map - Per-item work.
 * @returns One result per input, in input order.
 * @public
 */
export async function mapConcurrent<Item, Result>(
  items: readonly Item[],
  limit: number,
  map: (item: Item) => Promise<Result>,
): Promise<Result[]> {
  const results: Result[] = [];
  for (let offset = 0; offset < items.length; offset += limit) {
    // oxlint-disable-next-line no-await-in-loop -- Chunked awaits are what bound concurrency to `limit`.
    const chunk = await Promise.all(items.slice(offset, offset + limit).map(async (item) => map(item)));
    results.push(...chunk);
  }
  return results;
}

/**
 * Visit a tree from `start`, each visit answering the nodes it found under its own, with at most `limit` visits in
 * flight: a rolling pool, not level by level, so a slow directory holds up only what lies under it (STO-25 E1b-2P: the
 * trust rule's stat pass over 2,000 files in 1,340 directories took 307 ms level by level in Chromium, 194 ms so).
 * A node is visited only after the visit that found it, so a parent's visit always precedes its children's. The first
 * visit to fail rejects the walk once the visits in flight have settled; nothing more is started after it.
 *
 * @internal
 * @param start - The first node.
 * @param limit - Maximum number of visits in flight; one when it is below one or not a number.
 * @param visit - One node's visit: the nodes it found.
 */
export async function walkConcurrent<Node>(
  start: Node,
  limit: number,
  visit: (node: Node) => Promise<readonly Node[]>,
): Promise<void> {
  /* A limit that is not a number of at least one visits one node at a time, never none (a walk that starts none never
   * ends). */
  const slots = Number.isNaN(limit) || limit < 1 ? 1 : limit;
  const queue: Node[] = [start];
  /* Each visit in flight, by a key it removes itself under once it settles. */
  const inFlight = new Map<symbol, Promise<void>>();
  const walk: { failure?: Readonly<{ error: unknown }> } = {};
  const failed = (): Readonly<{ error: unknown }> | undefined => walk.failure;
  const begin = (node: Node): void => {
    const key = Symbol('visit');
    inFlight.set(
      key,
      (async () => {
        try {
          queue.push(...(await visit(node)));
        } catch (error) {
          walk.failure ??= { error };
        } finally {
          inFlight.delete(key);
        }
      })(),
    );
  };
  while (failed() === undefined && (queue.length > 0 || inFlight.size > 0)) {
    while (failed() === undefined && queue.length > 0 && inFlight.size < slots) {
      begin(queue.shift()!);
    }
    if (inFlight.size > 0) {
      // oxlint-disable-next-line no-await-in-loop -- the pool waits for any one visit to free a slot.
      await Promise.race(inFlight.values());
    }
  }
  await Promise.all(inFlight.values());
  const failure = failed();
  if (failure !== undefined) {
    throw failure.error;
  }
}
