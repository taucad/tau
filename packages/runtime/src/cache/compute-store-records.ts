/**
 * Record validation and naming shared by every compute store engine.
 *
 * The authority recomputes canonical identity before it trusts a record:
 * verifying only the payload hash would sign a falsely labelled action, so a
 * planted record can never reach a hit (U20). Every engine validates through
 * this one function, so memory, SQLite and IndexedDB cannot drift apart on what
 * they will admit.
 */

import {
  actionDigestSchema,
  canonicalizeCacheValue,
  contentDigestSchema,
  digestAction,
  digestContent,
} from '@taucad/cache-core';
import type { ActionDigest, ComputeAction, ContentDigest } from '@taucad/cache-core';
import { admitCapacityWrite } from '@taucad/filesystem';
import type { CapacityMeasurement } from '@taucad/filesystem';
import type {
  ComputeDiscoveryContext,
  ComputeGetInput,
  ComputePutInput,
  ComputeStoreEntry,
} from '#types/runtime-compute.types.js';

const maximumDiscoveryKeyLength = 64 * 1024;
const maximumGetDigests = 4096;

/** Maximum indexed discovery candidates examined by one bounded fetch. @internal */
export const maximumDiscoveryCandidates = maximumGetDigests;

/**
 * Canonical index key for authorized peer discovery.
 * @param context - Scope identity and optional hint.
 * @returns A stable index key.
 * @internal
 */
export const computeDiscoveryKey = (context: ComputeDiscoveryContext): string => {
  const key = canonicalizeCacheValue({ value: context });
  if (key.length > maximumDiscoveryKeyLength) {
    throw new TypeError('Compute discovery context exceeds 64 KiB.');
  }
  return key;
};

/**
 * The action digests of stored discovery rows, each parsed on its own. A row whose digest does not parse is skipped: no
 * build indexes one (a put indexes discovery under the action digest it recomputed), and it names no action a fetch
 * could serve or list as omitted.
 *
 * @param values - The stored digests, as the engine read them.
 * @returns The digests that parse, in order.
 * @internal
 */
export const storedActionDigests = (values: readonly unknown[]): ActionDigest[] =>
  values.flatMap((value) => {
    const parsed = actionDigestSchema.safeParse(value);
    return parsed.success ? [parsed.data] : [];
  });

/**
 * The content digests one stored record names: its output and its required closure, each parsed. `undefined` when any
 * does not parse, which the engine reports as a missing record and leaves in place. No build writes such a digest (a
 * put stores the digests it recomputed or received already parsed), so only a damaged store holds one.
 *
 * @param input - The record's stored output digest and required-content digests.
 * @returns The parsed digests, or `undefined`.
 * @internal
 */
export const storedRecordDigests = (input: {
  readonly contentDigest: unknown;
  readonly requiredContent: readonly unknown[];
}): { readonly contentDigest: ContentDigest; readonly requiredContent: ContentDigest[] } | undefined => {
  const contentDigest = contentDigestSchema.safeParse(input.contentDigest);
  const requiredContent: ContentDigest[] = [];
  for (const value of input.requiredContent) {
    const parsed = contentDigestSchema.safeParse(value);
    if (!parsed.success) {
      return undefined;
    }
    requiredContent.push(parsed.data);
  }
  return contentDigest.success ? { contentDigest: contentDigest.data, requiredContent } : undefined;
};

/** Validate public fetch bounds before an engine performs storage work. @internal */
export const validateComputeGetInput = (input: ComputeGetInput): void => {
  if (!Number.isSafeInteger(input.maxEntries) || input.maxEntries <= 0) {
    throw new TypeError('maxEntries must be a positive safe integer.');
  }
  if (!Number.isSafeInteger(input.maxBytes) || input.maxBytes <= 0) {
    throw new TypeError('maxBytes must be a positive safe integer.');
  }
  if (input.digests.length > maximumGetDigests || (input.resident?.length ?? 0) > maximumGetDigests) {
    throw new TypeError('Compute fetch identity lists may contain at most 4096 entries.');
  }
};

/** Validate public publication bounds before hashing or storage work. @internal */
export const validateComputePutInput = (input: ComputePutInput): void => {
  if (input.entries.length > maximumGetDigests) {
    throw new TypeError('Compute publication batches may contain at most 4096 entries.');
  }
  if (input.discovery) {
    computeDiscoveryKey(input.discovery);
  }
};

/**
 * A validated entry and the payload references its storage closure requires.
 *
 * D28/I21: only `requiredContent` explicitly declares mandatory storage
 * closure. Producer assets, content inputs, and semantic action ancestry remain
 * identity metadata, so a self-contained result stays a hit without them.
 * @internal
 */
export type ValidatedComputeEntry = {
  readonly entry: ComputeStoreEntry;
  readonly dependencies: readonly ContentDigest[];
};

/**
 * Recompute an entry's canonical identity and collect its required closure.
 *
 * @param entry - The candidate record as its producer labelled it.
 * @returns The validated entry, or `undefined` when a label does not match the
 *   bytes it claims to name.
 * @internal
 */
export const validateComputeEntry = async (entry: ComputeStoreEntry): Promise<ValidatedComputeEntry | undefined> => {
  try {
    if ((await digestAction({ action: entry.action })) !== entry.actionDigest) {
      return undefined;
    }
  } catch {
    // A structurally invalid action cannot be canonicalized, so it is not a record.
    return undefined;
  }
  if ((await digestContent({ bytes: entry.bytes })) !== entry.contentDigest) {
    return undefined;
  }
  return {
    entry,
    dependencies: [...new Set(entry.requiredContent ?? [])],
  };
};

/** Collapse byte-for-byte equivalent storage records after dependency normalization. @internal */
export const normalizeValidatedComputeEntries = (
  entries: readonly ValidatedComputeEntry[],
): readonly ValidatedComputeEntry[] => {
  const seen = new Set<string>();
  return entries.filter(({ entry, dependencies }) => {
    const identity = JSON.stringify([
      entry.actionDigest,
      entry.contentDigest,
      entry.mediaType,
      entry.determinism,
      [...dependencies].sort(),
    ]);
    if (seen.has(identity)) {
      return false;
    }
    seen.add(identity);
    return true;
  });
};

/** Action identities carrying more than one normalized record in one batch. @internal */
export const divergentComputeActions = (entries: readonly ValidatedComputeEntry[]): ReadonlySet<ActionDigest> => {
  const first = new Map<string, ValidatedComputeEntry>();
  const divergent = new Set<ActionDigest>();
  for (const candidate of entries) {
    const prior = first.get(candidate.entry.actionDigest);
    if (prior === undefined) {
      first.set(candidate.entry.actionDigest, candidate);
    } else {
      divergent.add(candidate.entry.actionDigest);
    }
  }
  return divergent;
};

/**
 * Map a workspace key to an opaque storage name.
 *
 * The host's workspace key may contain a project path; a database file or name
 * derived from it must not (I3, D9), so it is reduced to a digest with no
 * algorithm prefix and no separator that a filesystem would reject.
 *
 * @param workspace - The host's workspace key.
 * @returns 32 lowercase hex characters.
 * @internal
 */
export const opaqueWorkspaceName = async (workspace: string): Promise<string> => {
  const digest = await digestContent({
    bytes: new TextEncoder().encode(workspace),
  });
  return (digest.split(':').at(-1) ?? digest).slice(0, 32);
};

/** Namespace of the runtime's opaque content leaves: a record that exists only to serve its dependents. */
const contentLeafNamespace = 'tau.compute.content';

/**
 * Retention class of a stored record: under pressure a store evicts the lowest
 * class first, so the cheapest result to rebuild goes before the dearest.
 *
 * Derived from the record's own action, so a record written before the order
 * existed is classed the same way: an export is re-encoded from its build (0),
 * a mesh is re-rendered from its build (1), and a build or any other kernel
 * work reruns the model (2). A content leaf nothing requires serves no
 * dependent, so it goes first (0).
 * @param action - The record's canonical action.
 * @returns 0 (export or unrequired leaf), 1 (mesh) or 2 (build or other work).
 * @internal
 */
export const computeRetentionClass = (action: Pick<ComputeAction, 'namespace' | 'operation'>): number =>
  action.namespace === contentLeafNamespace || action.operation === 'export'
    ? 0
    : action.operation === 'render'
      ? 1
      : 2;

/** One stored record as eviction planning sees it. @internal */
export type ComputeEvictionRecord<Digest extends string = string> = {
  readonly actionDigest: Digest;
  readonly contentDigest: string;
  readonly requiredContent: readonly string[];
  /** {@link computeRetentionClass}; an engine may pass a lower value for dead records. */
  readonly retention: number;
  readonly bytes: number;
  /** Rooted by required retention: never reclaimed (D26). */
  readonly leased?: boolean;
};

/**
 * Order the records a store evicts to reclaim `target` bytes.
 *
 * A record another record requires is never a candidate while that dependent
 * survives, so a hit is never missing a leaf. The candidates go lowest
 * retention class first and, within a class, in the given order (least
 * recently used or oldest first). A record goes with the required records it
 * leaves without a dependent, so eviction never strands a leaf. Only when every
 * candidate is required (a content cycle) is a required record taken, with
 * every dependent its loss makes incomplete.
 * @param records - The store's records, least recently used or oldest first.
 * @param target - Bytes to reclaim.
 * @returns Action digests to delete, in order.
 * @internal
 */
export const planComputeEviction = <Digest extends string>(
  records: ReadonlyArray<ComputeEvictionRecord<Digest>>,
  target: number,
): Digest[] => {
  type Candidate = ComputeEvictionRecord<Digest>;
  const producers = new Map<string, Candidate[]>();
  const requirers = new Map<string, Candidate[]>();
  const index = (map: Map<string, Candidate[]>, key: string, record: Candidate): void => {
    const list = map.get(key);
    if (list) {
      list.push(record);
    } else {
      map.set(key, [record]);
    }
  };
  for (const record of records) {
    index(producers, record.contentDigest, record);
    for (const content of new Set(record.requiredContent)) {
      index(requirers, content, record);
    }
  }
  const evicted = new Set<Candidate>();
  const alive = (list: readonly Candidate[] | undefined, except?: Candidate): Candidate[] =>
    (list ?? []).filter((record) => record !== except && !evicted.has(record));
  const plan: Digest[] = [];
  const evict = (victim: Candidate): number => {
    let bytes = 0;
    const pending = [victim];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      if (evicted.has(next) || next.leased) {
        continue;
      }
      evicted.add(next);
      plan.push(next.actionDigest);
      bytes += next.bytes;
      // A dependent whose required content lost its last producer is incomplete.
      if (alive(producers.get(next.contentDigest)).length === 0) {
        pending.push(...alive(requirers.get(next.contentDigest)));
      }
      // A required record left without a dependent goes with the record it served.
      for (const content of next.requiredContent) {
        if (alive(requirers.get(content)).length === 0) {
          pending.push(...alive(producers.get(content)));
        }
      }
    }
    return bytes;
  };
  const ranked = records
    .map((record, position) => ({ record, position }))
    .sort((left, right) => left.record.retention - right.record.retention || left.position - right.position)
    .map(({ record }) => record);
  for (let reclaimed = 0; reclaimed < target; ) {
    const open = ranked.filter((record) => !evicted.has(record) && !record.leased);
    const victim = open.find((record) => alive(requirers.get(record.contentDigest), record).length === 0) ?? open[0];
    if (victim === undefined) {
      break;
    }
    reclaimed += evict(victim);
  }
  return plan;
};

/**
 * A durable engine's operation queue: each call runs after every earlier one settles, and a failure does not stop the
 * next. The SQLite and IndexedDB engines serialize every database operation through one.
 * @returns The function that appends work to the queue.
 * @internal
 */
export const createComputeQueue = (): (<T>(work: () => Promise<T> | T) => Promise<T>) => {
  let queue: Promise<unknown> = Promise.resolve();
  return async <T>(work: () => Promise<T> | T): Promise<T> => {
    // The chain is the queue: `await` here would serialize this call against the
    // previous one only, not append to a shared tail, so `then` is the operation.
    // oxlint-disable-next-line promise/prefer-await-to-then -- explicit chaining builds the queue tail.
    const run = queue.then(work, work);
    // oxlint-disable-next-line promise/prefer-await-to-then -- the tail must not reject.
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
};

/** Bytes written between capacity measurements before the domain is re-measured (lane 17: "at bind and on pressure"). */
const measurementPressureBytes = 64 * 1024 * 1024;

/**
 * Whether a durable store may write `bytes` (D25), from its capacity domain's measurement. The measurement is taken at
 * bind and refreshed on pressure rather than on every put, and the bytes written since then are subtracted so the
 * decision stays conservative between measurements.
 * @param store - The open store's measurement and the bytes written since it.
 * @param bytes - The bytes the write adds.
 * @param domain - How to measure the store's capacity domain (the origin, or the directory's volume), and the
 * engine's reserve when it sets one.
 * @returns `admit`, a refusal for an unmeasured domain, or the bytes to evict first.
 * @internal
 */
export const admitComputeWrite = async (
  store: { measurement: CapacityMeasurement | undefined; writtenSinceMeasure: number },
  bytes: number,
  domain: { readonly measure: () => Promise<CapacityMeasurement>; readonly reserveBytes: number | undefined },
): Promise<'admit' | 'refuse-unmeasured' | { readonly evict: number }> => {
  if (store.measurement === undefined || store.writtenSinceMeasure >= measurementPressureBytes) {
    store.measurement = await domain.measure();
    store.writtenSinceMeasure = 0;
  }
  const measurement: CapacityMeasurement =
    store.measurement.outcome === 'measured'
      ? {
          outcome: 'measured',
          freeBytes: Math.max(store.measurement.freeBytes - store.writtenSinceMeasure, 0),
          totalBytes: store.measurement.totalBytes,
        }
      : store.measurement;
  const decision = admitCapacityWrite({
    measurement,
    request: { bytes, kind: 'cache' },
    ...(domain.reserveBytes === undefined ? {} : { reserveBytes: domain.reserveBytes }),
  });
  if (decision.decision === 'admit') {
    return 'admit';
  }
  return decision.code === 'capacity-unmeasured' ? 'refuse-unmeasured' : { evict: decision.shortfallBytes };
};

/**
 * A durable put's batch, validated in its order (U20) and normalized, with the actions it writes two ways and those of
 * them claimed `byte-exact`, whose actions the put poisons.
 * @param entries - The put's entries.
 * @param signal - The put's signal, checked once the batch is validated.
 * @returns The validated batch, its divergent actions and the poisoned ones.
 * @internal
 */
export const validateComputePutBatch = async (
  entries: readonly ComputeStoreEntry[],
  signal: AbortSignal | undefined,
): Promise<{
  readonly validated: readonly ValidatedComputeEntry[];
  readonly divergent: ReadonlySet<ActionDigest>;
  readonly poisonedBatchActions: ReadonlySet<ActionDigest>;
}> => {
  const records: ValidatedComputeEntry[] = [];
  for (const entry of entries) {
    // oxlint-disable-next-line no-await-in-loop -- validation order is the batch's order.
    const valid = await validateComputeEntry(entry);
    if (valid) {
      records.push(valid);
    }
  }
  signal?.throwIfAborted();
  const validated = normalizeValidatedComputeEntries(records);
  const divergent = divergentComputeActions(validated);
  const poisonedBatchActions = new Set<ActionDigest>();
  for (const digest of divergent) {
    if (validated.some(({ entry }) => entry.actionDigest === digest && entry.determinism === 'byte-exact')) {
      poisonedBatchActions.add(digest);
    }
  }
  return { validated, divergent, poisonedBatchActions };
};
