import { digestAction, digestContent, canonicalizeComputeAction } from '@taucad/cache-core';
import type { ActionDigest, CacheValue, ComputeAction } from '@taucad/cache-core';
import type {
  ComputeGeneration,
  ComputeScopeReceipt,
  ComputeReuseScope,
  ComputeStoreEntry,
  KernelComputeCapability,
  ResidentCacheBinding,
  ResidentExportEntry,
} from '@taucad/runtime/kernel';
import { decodeStoredEnvelope, storedNativeAllowance } from '#compute-stored-envelope.js';
import type { ComputeLimits } from '#picogk-compute-budget.js';
import {
  checkComputeRecord,
  computeNamespace,
  isVerifiedComputeRecord,
  operationCodecs,
} from '#picogk-compute-contract.js';

type RecordEntry = ComputeStoreEntry & {
  readonly nativeBytes: number;
  readonly computeDuration: number;
};
/** A resident entry with its native charge when the worker reported one; otherwise its decode allowance applies. */
type PreloadEntry = ComputeStoreEntry & { readonly nativeBytes?: number };
/** The worker's capture floor and the runtime's admission floor, in milliseconds of native time replaced. */
const minimumResidentDuration = 1;
/** Private adapter limits. Native residency is separately enforced by the current Library bridge. @internal */
export type ComputeAdapterOptions = {
  readonly producer: ComputeAction['producer'];
  readonly environment: CacheValue;
  readonly maxEncodedBytes: number;
  readonly maxNativeBytes: number;
  readonly maxEntries: number;
};

type ComputeJob = {
  /** The limits this job was opened under; its request carries them to the worker. */
  readonly limits: ComputeLimits;
  readonly scope: ComputeReuseScope;
  readonly generation: ComputeGeneration;
  readonly signal: AbortSignal;
  readonly preload: () => readonly PreloadEntry[];
  readonly evict: (digest: ActionDigest) => void;
  readonly acceptDelivered: (records: readonly RecordEntry[]) => Promise<readonly ActionDigest[]>;
  readonly finish: (outcome: 'delivered' | 'failed' | 'cancelled') => ComputeScopeReceipt;
};
type ComputeReuseAdapter = {
  readonly resident: ResidentCacheBinding;
  readonly openJob: (input: {
    readonly compute: KernelComputeCapability;
    readonly signal: AbortSignal;
  }) => Promise<ComputeJob | undefined>;
  readonly resize: (limits: ComputeLimits) => void;
  readonly dispose: () => void;
};
const checkLimits = (values: readonly number[]): void => {
  for (const limit of values) {
    if (!Number.isSafeInteger(limit) || limit < 0) {
      throw new TypeError('Invalid PicoGK compute limits.');
    }
  }
};
/**
 * Bounded encoded residency over the existing store scope; never stores native handles.
 * @param options - Private codec or lifecycle input.
 * @returns The validated result or owned lifecycle receipt.
 * @internal
 */
export const createPicogkComputeReuse = (options: ComputeAdapterOptions): ComputeReuseAdapter => {
  checkLimits([options.maxEncodedBytes, options.maxNativeBytes, options.maxEntries]);
  // The encoded and native limits change with the host's memory (resize); the entry limit does not.
  let limits: ComputeLimits = { maxEncodedBytes: options.maxEncodedBytes, maxNativeBytes: options.maxNativeBytes };
  const entries = new Map<ActionDigest, ComputeStoreEntry>();
  // Actual native bytes the worker reported for a delivered record; store imports carry only their allowance.
  const charges = new Map<ActionDigest, number>();
  // Native time each delivered record replaces, in milliseconds; a store import carries none.
  const durations = new Map<ActionDigest, number>();
  let encodedBytes = 0,
    metadataBytes = 0,
    evictions = 0,
    omissions = 0;
  let currentGeneration: ComputeGeneration | undefined;
  const jobs = new Map<AbortController, ComputeReuseScope>();
  let disposed = false,
    pendingSettlements = 0;
  const releaseDisposed = (): void => {
    if (disposed && jobs.size === 0 && pendingSettlements === 0) {
      entries.clear();
      charges.clear();
      durations.clear();
      encodedBytes = 0;
      metadataBytes = 0;
    }
  };
  const identity = (action: ComputeAction): string =>
    canonicalizeComputeAction({
      ...action,
      operation: 'identity',
      inputs: [],
      arguments: {},
      codec: { id: 'identity', version: '1' },
    });
  const expected = identity({
    schemaVersion: 1,
    namespace: computeNamespace,
    producer: options.producer,
    environment: options.environment,
    operation: 'identity',
    arguments: {},
    inputs: [],
    codec: { id: 'identity', version: '1' },
  });
  const valid = async (entry: ComputeStoreEntry): Promise<boolean> => {
    try {
      // The action, identity and labels a preload's self-check requires of every record.
      checkComputeRecord(entry, options);
      decodeStoredEnvelope({
        bytes: entry.bytes,
        family: operationCodecs[entry.action.operation as keyof typeof operationCodecs],
        maximumEncoded: limits.maxEncodedBytes,
        maximumNative: limits.maxNativeBytes,
      });
      if (
        entry.action.namespace !== computeNamespace ||
        identity(entry.action) !== expected ||
        entry.bytes.byteLength > limits.maxEncodedBytes
      ) {
        return false;
      }
      return (
        (await digestAction({ action: entry.action })) === entry.actionDigest &&
        (await digestContent({ bytes: entry.bytes })) === entry.contentDigest
      );
    } catch {
      return false;
    }
  };
  const identical = (entry: ComputeStoreEntry): boolean => {
    const resident = entries.get(entry.actionDigest);
    return (
      resident !== undefined &&
      resident.contentDigest === entry.contentDigest &&
      resident.mediaType === entry.mediaType &&
      resident.determinism === entry.determinism &&
      canonicalizeComputeAction(resident.action) === canonicalizeComputeAction(entry.action) &&
      Buffer.from(resident.bytes.buffer, resident.bytes.byteOffset, resident.bytes.byteLength).equals(entry.bytes)
    );
  };
  const metadataCharge = (entry: ComputeStoreEntry): number =>
    4096 + 8 * new TextEncoder().encode(canonicalizeComputeAction(entry.action)).byteLength;
  const remove = (digest: ActionDigest): void => {
    const entry = entries.get(digest);
    if (!entry) {
      return;
    }
    encodedBytes -= entry.bytes.byteLength;
    metadataBytes -= metadataCharge(entry);
    entries.delete(digest);
    charges.delete(digest);
    durations.delete(digest);
  };
  const store = (entry: ComputeStoreEntry, charge?: number, duration?: number): boolean => {
    const old = entries.get(entry.actionDigest);
    if (old) {
      if (old.contentDigest !== entry.contentDigest) {
        omissions++;
        return false;
      }
      if (charge !== undefined) {
        charges.set(entry.actionDigest, charge);
      }
      if (duration !== undefined) {
        durations.set(entry.actionDigest, duration);
      }
      return true;
    }
    const metadata = metadataCharge(entry);
    if (options.maxEntries === 0 || entry.bytes.byteLength + metadata > limits.maxEncodedBytes) {
      omissions++;
      return false;
    }
    while (
      entries.size >= options.maxEntries ||
      encodedBytes + metadataBytes + entry.bytes.byteLength + metadata > limits.maxEncodedBytes
    ) {
      const first = entries.keys().next().value;
      if (first === undefined) {
        return false;
      }
      remove(first);
      evictions++;
    }
    // One adapter-owned immutable copy; no native object escapes a Go.
    entries.set(entry.actionDigest, {
      ...entry,
      action: JSON.parse(canonicalizeComputeAction(entry.action)) as ComputeAction,
      bytes: new Uint8Array(entry.bytes),
    });
    encodedBytes += entry.bytes.byteLength;
    metadataBytes += metadata;
    if (charge !== undefined) {
      charges.set(entry.actionDigest, charge);
    }
    if (duration !== undefined) {
      durations.set(entry.actionDigest, duration);
    }
    return true;
  };
  const resident: ResidentCacheBinding = {
    contains: ({ digest }) => entries.has(digest),
    importEntries: async ({ entries: incoming, signal }) => {
      const observed = currentGeneration;
      const imported: ActionDigest[] = [],
        omitted: ActionDigest[] = [];
      for (const entry of incoming) {
        signal.throwIfAborted();

        // An entry identical to a resident one was validated when it became resident: compare instead of re-hashing.
        const accepted =
          identical(entry) ||
          // oxlint-disable-next-line no-await-in-loop -- Validate/admit one record before retaining another bounded buffer.
          (await valid(entry));
        signal.throwIfAborted();
        if (currentGeneration !== observed) {
          return {
            imported: [],
            omitted: incoming.map((record) => record.actionDigest),
          };
        }
        if (accepted && store(entry)) {
          imported.push(entry.actionDigest);
        } else {
          omitted.push(entry.actionDigest);
          omissions++;
        }
      }
      return { imported, omitted };
    },
    exportEntries: async ({ digests, signal }) => {
      signal.throwIfAborted();
      const exported: ResidentExportEntry[] = [],
        omitted: ActionDigest[] = [];
      for (const digest of digests) {
        const entry = entries.get(digest);
        if (entry) {
          exported.push({
            action: entry.action,
            bytes: entry.bytes,
            mediaType: entry.mediaType,
            determinism: entry.determinism,
          });
        } else {
          omitted.push(digest);
        }
      }
      return { entries: exported, omitted };
    },
    stats: () => ({
      entries: entries.size,
      logicalBytes: encodedBytes + metadataBytes,
      encodedBytes: { status: 'known', bytes: encodedBytes },
      evictions,
      omissions,
    }),
    clear: ({ generation }) => {
      currentGeneration = generation;
      for (const [job, scope] of jobs) {
        if (scope.generation !== generation) {
          job.abort(new Error('PicoGK compute generation changed.'));
        }
      }
      entries.clear();
      charges.clear();
      durations.clear();
      encodedBytes = 0;
      metadataBytes = 0;
    },
  };

  const openJob = async (input: {
    readonly compute: KernelComputeCapability;
    readonly signal: AbortSignal;
  }): Promise<ComputeJob | undefined> => {
    if (disposed) {
      throw new Error('PicoGK compute adapter disposed.');
    }
    if (input.compute.status === 'off') {
      return undefined;
    }
    const scope = input.compute.openScope({
      namespace: computeNamespace,
      producer: options.producer,
      environment: options.environment,
      resident,
    });
    const control = new AbortController();
    jobs.set(control, scope);
    const jobLimits = limits;
    const signal = AbortSignal.any([input.signal, control.signal]);
    try {
      await scope.warm({
        digests: [],
        maxEntries: options.maxEntries,
        maxBytes: jobLimits.maxEncodedBytes,
        signal,
      });
      signal.throwIfAborted();
      // Scope.warm captured and rechecked the real store generation. No parallel epoch.
      currentGeneration ??= scope.generation;
      const { generation } = scope;
      if (currentGeneration !== generation) {
        throw new Error('Stale PicoGK compute scope.');
      }
      let finished = false;
      const added = new Set<ActionDigest>();
      const live = (): void => {
        signal.throwIfAborted();
        if (finished || currentGeneration !== generation) {
          throw new Error('Closed/stale PicoGK compute job.');
        }
      };
      const finish = (outcome: 'delivered' | 'failed' | 'cancelled'): ComputeScopeReceipt => {
        if (finished) {
          throw new Error('PicoGK compute job already closed.');
        }
        finished = true;
        jobs.delete(control);
        if (outcome !== 'delivered') {
          for (const digest of added) {
            remove(digest);
          }
        }
        const receipt = scope.close({ outcome });
        // The existing binding supplies encoded bytes to late exportEntries; native handles are never retained.
        pendingSettlements++;
        const settle = async (): Promise<Awaited<ComputeScopeReceipt['settled']>> => {
          try {
            return await receipt.settled;
          } finally {
            pendingSettlements--;
            releaseDisposed();
          }
        };
        return { ...receipt, settled: settle() };
      };
      return {
        limits: jobLimits,
        scope,
        generation,
        signal,
        /**
         * Immutable bounded encoded snapshot, each entry with its reported native charge when known; transport
         * writes it within its session artifact owner.
         * @internal
         * @returns The validated result or owned lifecycle receipt.
         */
        preload: (): readonly PreloadEntry[] => {
          live();
          return [...entries.values()].map((entry) => {
            const nativeBytes = charges.get(entry.actionDigest);
            return nativeBytes === undefined ? entry : { ...entry, nativeBytes };
          });
        },
        /**
         * Drops a resident entry the preload cannot carry, so it is not offered to later builds either.
         * @internal
         * @param digest - The entry's action digest.
         */
        evict: (digest: ActionDigest): void => {
          live();
          remove(digest);
          evictions++;
        },
        /**
         * Called only after stable native serialization and successful scene artifact delivery. Keeps each record
         * resident regardless of publication and returns the digests the store also admitted for publication.
         * @internal
         * @param records - Private codec or lifecycle input.
         * @returns The validated result or owned lifecycle receipt.
         */
        acceptDelivered: async (records: readonly RecordEntry[]) => {
          live();
          let nativeBytes = 0,
            publicationBytes = 0;
          const seen = new Set<ActionDigest>();
          // Validate every record before modifying resident state; a corrupt candidate never removes geometry.
          for (const record of records) {
            live();
            if (
              seen.has(record.actionDigest) ||
              !Number.isSafeInteger(record.nativeBytes) ||
              record.nativeBytes < 0 ||
              !Number.isFinite(record.computeDuration) ||
              record.computeDuration < 0 ||
              // The confined reader has already checked a record it returned; any other record is checked here.
              (!isVerifiedComputeRecord(record) &&
                // oxlint-disable-next-line no-await-in-loop -- Check ordered candidates before any resident state is committed.
                !(await valid(record)))
            ) {
              throw new TypeError('Invalid delivered compute record.');
            }
            seen.add(record.actionDigest);
            nativeBytes += record.nativeBytes;
            publicationBytes += record.bytes.byteLength;
            if (
              !Number.isSafeInteger(nativeBytes) ||
              !Number.isSafeInteger(publicationBytes) ||
              nativeBytes > jobLimits.maxNativeBytes ||
              publicationBytes > jobLimits.maxEncodedBytes
            ) {
              throw new TypeError('Delivered compute budget exceeded.');
            }
          }
          live();
          const admitted: ActionDigest[] = [];
          for (const record of records) {
            const existed = entries.has(record.actionDigest);
            const result = scope.announce({
              entries: [
                {
                  kind: 'action',
                  action: record.action,
                  digest: record.actionDigest,
                  computeDuration: record.computeDuration,
                  estimatedBytes: record.bytes.byteLength + record.nativeBytes,
                },
              ],
            });
            // A delivered record stays resident whatever the store's publication outcome: the next Go reuses it
            // through the preload even when the runtime's pending budget declined to publish it.
            if (
              record.computeDuration >= minimumResidentDuration &&
              store(record, record.nativeBytes, record.computeDuration)
            ) {
              if (!existed) {
                added.add(record.actionDigest);
              }
              if (result.admitted.includes(record.actionDigest)) {
                admitted.push(record.actionDigest);
              }
            }
          }
          return admitted;
        },
        finish,
      };
    } catch (error) {
      jobs.delete(control);
      scope.close({ outcome: signal.aborted ? 'cancelled' : 'failed' });
      releaseDisposed();
      throw error;
    }
  };
  /**
   * Sets the limits the next job opens under. A smaller limit evicts every entry the worker would now refuse to decode
   * (its envelope or decode allowance above the limit), then the entries that save the least native time per resident
   * byte until the encoded bytes and the native charge (actual bytes where the worker reported them, else the decode
   * allowance) fit; a larger one evicts nothing. A store import carries no native time, so it goes first; equal values go
   * oldest first.
   * @param next - The new limits.
   */
  const resize = (next: ComputeLimits): void => {
    checkLimits([next.maxEncodedBytes, next.maxNativeBytes]);
    if (next.maxEncodedBytes < limits.maxEncodedBytes || next.maxNativeBytes < limits.maxNativeBytes) {
      for (const [digest, entry] of entries) {
        if (entry.bytes.byteLength > next.maxEncodedBytes || storedNativeAllowance(entry.bytes) > next.maxNativeBytes) {
          remove(digest);
          evictions++;
        }
      }
      const native = (digest: ActionDigest, entry: ComputeStoreEntry): number =>
        charges.get(digest) ?? storedNativeAllowance(entry.bytes);
      let nativeBytes = 0;
      const ranked = [...entries].map(([digest, entry]) => {
        const bytes = native(digest, entry);
        nativeBytes += bytes;
        return {
          digest,
          bytes,
          value: (durations.get(digest) ?? 0) / (bytes + entry.bytes.byteLength + metadataCharge(entry)),
        };
      });
      // Least native time saved per byte first; Array.sort is stable, so equal values keep their age order.
      ranked.sort((left, right) => left.value - right.value);
      for (const { digest, bytes } of ranked) {
        if (encodedBytes + metadataBytes <= next.maxEncodedBytes && nativeBytes <= next.maxNativeBytes) {
          break;
        }
        nativeBytes -= bytes;
        remove(digest);
        evictions++;
      }
    }
    limits = next;
  };
  return {
    resident,
    openJob,
    resize,
    dispose: () => {
      disposed = true;
      for (const control of jobs.keys()) {
        control.abort(new Error('PicoGK compute adapter disposed.'));
      }
      releaseDisposed();
    },
  };
};
