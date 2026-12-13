import { randomUUID } from 'node:crypto';
import { mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { z } from 'zod';
import { canonicalizeComputeAction } from '@taucad/cache-core';
import type { ActionDigest, ContentDigest } from '@taucad/cache-core';
import type { KernelComputeCapability, ComputeScopeReceipt, ResidentCacheBinding } from '@taucad/runtime/kernel';
import { storedNativeAllowance } from '#compute-stored-envelope.js';
import {
  checkComputeRecord,
  createCanonicalFragments,
  parseComputeManifest,
  readComputeResult,
} from '#picogk-compute-contract.js';
import type { ComputeLimits, ComputeMemoryBudget, ComputeMemoryState } from '#picogk-compute-budget.js';
import { createPicogkComputeReuse } from '#picogk-compute-reuse.js';
import type { picogkWorkerMetricsSchema } from '#picogk.protocol.js';
import type { ComputeAdapterOptions } from '#picogk-compute-reuse.js';

/**
 * What a compute job reports when it closes: the store scope's receipt, any omission, and the budget's sizing.
 * @internal
 */
export type ComputeTransportReceipt = ComputeScopeReceipt & {
  readonly omission: { readonly boundary: string; readonly reason: string } | undefined;
  /** The memory budget's sizing after the build, when the limits are sized from the host's memory. */
  readonly memory: ComputeMemoryState | undefined;
};
/** The worker's working set after a build, as its metrics report it: none from a browser worker. */
type WorkingSet = z.output<typeof picogkWorkerMetricsSchema>['processWorkingSetBytes'];
type ComputeWorkerJob = {
  readonly signal: AbortSignal;
  readonly request: ComputeAdapterOptions & {
    readonly generation: number;
    readonly producerCanonical: string;
    readonly environmentCanonical: string;
    readonly preloadManifest: string;
    readonly resultManifest: string;
  };
  readonly delivered: (path: string | undefined, workingSetBytes?: WorkingSet) => Promise<ComputeTransportReceipt>;
  readonly failed: () => Promise<ComputeTransportReceipt>;
};
type ComputeWorkerTransport = {
  readonly resident: ResidentCacheBinding;
  readonly dispose: () => void;
  /**
   * The worker process was replaced: it holds no records, so the next preload names no session and sends every record
   * as a file. The resident records stay, so a recycle loses no hits. The memory budget does not answer the old
   * process's working set, so the limit holds.
   */
  readonly recycled: () => void;
  readonly open: (input: {
    readonly compute: KernelComputeCapability;
    readonly sessionRoot: string;
    readonly signal: AbortSignal;
  }) => Promise<ComputeWorkerJob | undefined>;
};
/**
 * The records a worker holds after a build: every preload record it resolved or read, and every result it wrote. A
 * worker that reports another session (it restarted) holds none of the records that were sent by reference.
 * @param input - The preload as sent and the result as read.
 * @returns The worker's held records, or undefined when it reported no session.
 */
const heldAfter = (input: {
  readonly generation: number;
  readonly limits: ComputeLimits;
  readonly sent: {
    readonly session: string | undefined;
    readonly records: ReadonlyArray<{ readonly actionDigest: ActionDigest; readonly contentDigest: ContentDigest }>;
  };
  readonly referenced: ReadonlySet<ActionDigest>;
  readonly result: Awaited<ReturnType<typeof readComputeResult>>;
}) => {
  const { session, unresolved } = input.result;
  if (session === undefined) {
    return undefined;
  }
  const missing = new Set<string>(unresolved);
  const records = new Map<ActionDigest, ContentDigest>();
  for (const record of input.sent.records) {
    if (
      !missing.has(record.actionDigest) &&
      (session === input.sent.session || !input.referenced.has(record.actionDigest))
    ) {
      records.set(record.actionDigest, record.contentDigest);
    }
  }
  for (const record of input.result.records) {
    records.set(record.actionDigest, record.contentDigest);
  }
  return { session, generation: input.generation, limits: input.limits, records };
};
/**
 * The native bytes the worker held in a build: each preload record it resolved, and each result it wrote.
 * @param sent - The preload records as sent.
 * @param result - The result as read.
 * @returns The native bytes carried.
 */
const carriedNative = (
  sent: ReadonlyArray<{ readonly actionDigest: ActionDigest; readonly nativeBytes: number }>,
  result: Awaited<ReturnType<typeof readComputeResult>>,
): number => {
  const missing = new Set<string>(result.unresolved);
  const charges = new Map<ActionDigest, number>();
  for (const record of sent) {
    if (!missing.has(record.actionDigest)) {
      charges.set(record.actionDigest, record.nativeBytes);
    }
  }
  for (const record of result.records) {
    charges.set(record.actionDigest, record.nativeBytes);
  }
  let total = 0;
  for (const bytes of charges.values()) {
    total += bytes;
  }
  return total;
};
/**
 * Private process bridge; its caller owns successful scene delivery and the session root.
 * @param options - Private codec or lifecycle input. With a `memory` budget, each build's encoded and native limits are
 * sized from the host's memory, and the fixed limits are only the starting point; without one they stay fixed.
 * @returns The validated result or owned lifecycle receipt.
 * @internal
 */
export const createComputeWorkerTransport = (
  options: ComputeAdapterOptions & { readonly memory?: ComputeMemoryBudget },
): ComputeWorkerTransport => {
  const { memory, ...adapterOptions } = options;
  const adapter = createPicogkComputeReuse(adapterOptions);
  /* What the worker process held after the last delivered build: its session, the generation, and the content of each
   * record it validated or wrote. A preload names the session and omits the files of these records; the worker reports
   * any it no longer holds, and a build without a result forgets them, so the next preload sends their files. */
  let held:
    | {
        readonly session: string;
        readonly generation: number;
        readonly limits: ComputeLimits;
        readonly records: ReadonlyMap<ActionDigest, ContentDigest>;
      }
    | undefined;
  return {
    resident: adapter.resident,
    dispose: adapter.dispose,
    recycled: () => {
      held = undefined;
      memory?.recycled();
    },
    open: async (input: {
      readonly compute: KernelComputeCapability;
      readonly sessionRoot: string;
      readonly signal: AbortSignal;
    }): Promise<ComputeWorkerJob | undefined> => {
      if (memory) {
        // A smaller limit evicts the resident records that save the least native time per byte before the preload is chosen.
        adapter.resize(memory.limits());
      }
      const job = await adapter.openJob(input);
      if (!job) {
        // A build without compute reuse makes the worker drop the records it held.
        held = undefined;
        return undefined;
      }
      let directory: string | undefined;
      try {
        const sessionRoot = await realpath(input.sessionRoot);
        job.signal.throwIfAborted();
        // A unique request directory remains inside the existing session artifact owner.
        directory = join(sessionRoot, `compute-${randomUUID()}`);
        await mkdir(directory);
        const fragments = createCanonicalFragments(options);
        const records = [];
        const written = new Set<string>();
        // Records sent by reference, so a worker that restarted is known to hold none of them.
        const referenced = new Set<ActionDigest>();
        const { limits } = job;
        /* The worker reuses a held record only under the limits it validated it with, so after the limits change every
         * record is sent as a file again rather than named and reported unresolved. */
        const reference =
          held?.generation === job.generation &&
          held.limits.maxEncodedBytes === limits.maxEncodedBytes &&
          held.limits.maxNativeBytes === limits.maxNativeBytes
            ? held
            : undefined;
        let preloadNative = 0;
        for (const entry of job.preload()) {
          job.signal.throwIfAborted();
          let family;
          try {
            family = checkComputeRecord(entry, options);
          } catch {
            // A resident entry the self-check below would refuse is evicted, so it cannot bypass every later preload.
            job.evict(entry.actionDigest);
            continue;
          }
          // The resident budget is charged actual native bytes where the worker reported them; a store import
          // carries only its decode allowance. The worker still checks each decode against the allowance.
          const nativeAllowance = storedNativeAllowance(entry.bytes);
          const nativeBytes = Math.min(entry.nativeBytes ?? nativeAllowance, nativeAllowance);
          if (nativeBytes > limits.maxNativeBytes - preloadNative) {
            continue;
          }
          preloadNative += nativeBytes;
          const filename = `${entry.contentDigest.slice(7)}.${family}`;
          if (reference?.records.get(entry.actionDigest) === entry.contentDigest) {
            referenced.add(entry.actionDigest);
          } else if (!written.has(filename)) {
            // oxlint-disable-next-line no-await-in-loop -- Write preloads sequentially with bounded ownership and cancellation.
            await writeFile(join(directory, filename), entry.bytes, {
              flag: 'wx',
              signal: job.signal,
            });
            written.add(filename);
          }
          // The wire record is exactly the manifest record: store-side metadata such as a durable
          // engine's `requiredContent` is storage closure, not worker input, and both strict readers refuse it.
          records.push({
            action: entry.action,
            canonicalAction: canonicalizeComputeAction(entry.action),
            actionDigest: entry.actionDigest,
            contentDigest: entry.contentDigest,
            filename,
            size: entry.bytes.byteLength,
            nativeBytes,
            computeDuration: 0,
            mediaType: entry.mediaType,
            determinism: entry.determinism,
          });
        }
        const preloadManifest = join(directory, 'preload.json');
        await writeFile(
          preloadManifest,
          JSON.stringify({
            version: 1,
            generation: job.generation,
            producer: options.producer,
            environment: options.environment,
            ...fragments,
            records,
            ...(reference ? { session: reference.session } : {}),
          }),
          { flag: 'wx', signal: job.signal },
        );
        job.signal.throwIfAborted();
        const context = {
          sessionRoot: directory,
          generation: job.generation,
          producer: options.producer,
          environment: options.environment,
          maxEncodedBytes: limits.maxEncodedBytes,
          maxNativeBytes: limits.maxNativeBytes,
          signal: job.signal,
        };
        // Prove the exact request manifest through the same confined parser used for results. Its record bytes are the
        // adapter's validated resident copies, so they are not read back.
        await parseComputeManifest({ context, path: preloadManifest });
        const sent = { session: reference?.session, records };
        const ownedDirectory = directory;
        const finish = async (outcome: Parameters<typeof job.finish>[0]): Promise<ComputeTransportReceipt> => {
          const receipt = { ...job.finish(outcome), memory: memory?.state() };
          try {
            await rm(ownedDirectory, { recursive: true, force: true });
            return { ...receipt, omission: undefined };
          } catch (error) {
            return {
              ...receipt,
              omission: {
                boundary: 'cleanup',
                reason: error instanceof Error ? error.message : String(error),
              },
            };
          }
        };
        return {
          signal: job.signal,
          request: {
            generation: job.generation,
            producer: options.producer,
            environment: options.environment,
            ...fragments,
            preloadManifest,
            resultManifest: join(ownedDirectory, 'result.json'),
            maxEncodedBytes: limits.maxEncodedBytes,
            maxNativeBytes: limits.maxNativeBytes,
            maxEntries: options.maxEntries,
          },
          /**
           * Called after the ordinary scene artifact has passed validation and delivery.
           * @internal
           * @param path - Private codec or lifecycle input.
           * @param workingSetBytes - The worker's working set after the build, when it reports one.
           * @returns The validated result or owned lifecycle receipt.
           */
          delivered: async (
            path: string | undefined,
            workingSetBytes?: WorkingSet,
          ): Promise<ComputeTransportReceipt> => {
            try {
              job.signal.throwIfAborted();
              if (path === undefined) {
                held = undefined;
                return await finish('delivered');
              }
              if (path !== join(ownedDirectory, 'result.json')) {
                throw new TypeError('Foreign compute result manifest.');
              }
              const result = await readComputeResult({ context, path });
              await job.acceptDelivered(result.records);
              job.signal.throwIfAborted();
              held = heldAfter({ generation: job.generation, limits, sent, referenced, result });
              memory?.observe({
                session: result.session,
                nativeBytes: carriedNative(sent.records, result),
                workingSetBytes: workingSetBytes ?? undefined,
              });
              return await finish('delivered');
            } catch (error) {
              held = undefined;
              const receipt = await finish(job.signal.aborted ? 'cancelled' : 'failed');
              if (job.signal.aborted) {
                throw error;
              }
              return {
                ...receipt,
                omission: {
                  boundary: 'result',
                  reason: error instanceof Error ? error.message : String(error),
                },
              };
            }
          },
          failed: async () => {
            held = undefined;
            return finish(job.signal.aborted ? 'cancelled' : 'failed');
          },
        };
      } catch (error) {
        // The build then runs without compute reuse, and the worker drops the records it held.
        held = undefined;
        job.finish(job.signal.aborted ? 'cancelled' : 'failed');
        if (directory) {
          await rm(directory, { recursive: true, force: true }).catch(() => undefined);
        }
        throw error;
      }
    },
  };
};
