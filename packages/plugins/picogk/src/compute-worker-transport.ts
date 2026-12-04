import { randomUUID } from 'node:crypto';
import { mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { canonicalizeComputeAction } from '@taucad/cache-core';
import type { ActionDigest, ContentDigest } from '@taucad/cache-core';
import type { KernelComputeCapability, ComputeScopeReceipt, ResidentCacheBinding } from '@taucad/runtime/kernel';
import {
  checkComputeRecord,
  createCanonicalFragments,
  parseComputeManifest,
  readComputeResult,
} from '#picogk-compute-contract.js';
import { createPicogkComputeReuse } from '#picogk-compute-reuse.js';
import type { ComputeAdapterOptions } from '#picogk-compute-reuse.js';

type ComputeTransportReceipt = ComputeScopeReceipt & {
  readonly omission: { readonly boundary: string; readonly reason: string } | undefined;
};
type ComputeWorkerJob = {
  readonly signal: AbortSignal;
  readonly request: ComputeAdapterOptions & {
    readonly generation: number;
    readonly producerCanonical: string;
    readonly environmentCanonical: string;
    readonly preloadManifest: string;
    readonly resultManifest: string;
  };
  readonly delivered: (path: string | undefined) => Promise<ComputeTransportReceipt>;
  readonly failed: () => Promise<ComputeTransportReceipt>;
};
type ComputeWorkerTransport = {
  readonly resident: ResidentCacheBinding;
  readonly dispose: () => void;
  readonly open: (input: {
    readonly compute: KernelComputeCapability;
    readonly sessionRoot: string;
    readonly signal: AbortSignal;
  }) => Promise<ComputeWorkerJob | undefined>;
};
/**
 * The decode allowance in a stored envelope's header. Resident bytes were checked whole when they became resident, so the
 * preload reads the field instead of re-hashing the envelope on every build.
 * @param bytes - A resident entry's validated envelope.
 * @returns Its native decode allowance.
 */
const headerAllowance = (bytes: Uint8Array<ArrayBuffer>): number =>
  Number(new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getBigUint64(24, true));
/**
 * The records a worker holds after a build: every preload record it resolved or read, and every result it wrote. A
 * worker that reports another session (it restarted) holds none of the records that were sent by reference.
 * @param input - The preload as sent and the result as read.
 * @returns The worker's held records, or undefined when it reported no session.
 */
const heldAfter = (input: {
  readonly generation: number;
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
  return { session, generation: input.generation, records };
};
/**
 * Private process bridge; its caller owns successful scene delivery and the session root.
 * @param options - Private codec or lifecycle input.
 * @returns The validated result or owned lifecycle receipt.
 * @internal
 */
export const createComputeWorkerTransport = (options: ComputeAdapterOptions): ComputeWorkerTransport => {
  const adapter = createPicogkComputeReuse(options);
  /* What the worker process held after the last delivered build: its session, the generation, and the content of each
   * record it validated or wrote. A preload names the session and omits the files of these records; the worker reports
   * any it no longer holds, and a build without a result forgets them, so the next preload sends their files. */
  let held:
    | {
        readonly session: string;
        readonly generation: number;
        readonly records: ReadonlyMap<ActionDigest, ContentDigest>;
      }
    | undefined;
  return {
    resident: adapter.resident,
    dispose: adapter.dispose,
    open: async (input: {
      readonly compute: KernelComputeCapability;
      readonly sessionRoot: string;
      readonly signal: AbortSignal;
    }): Promise<ComputeWorkerJob | undefined> => {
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
        const reference = held?.generation === job.generation ? held : undefined;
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
          const nativeAllowance = headerAllowance(entry.bytes);
          const nativeBytes = Math.min(entry.nativeBytes ?? nativeAllowance, nativeAllowance);
          if (nativeBytes > options.maxNativeBytes - preloadNative) {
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
          maxEncodedBytes: options.maxEncodedBytes,
          maxNativeBytes: options.maxNativeBytes,
          signal: job.signal,
        };
        // Prove the exact request manifest through the same confined parser used for results. Its record bytes are the
        // adapter's validated resident copies, so they are not read back.
        await parseComputeManifest({ context, path: preloadManifest });
        const sent = { session: reference?.session, records };
        const ownedDirectory = directory;
        const finish = async (outcome: Parameters<typeof job.finish>[0]): Promise<ComputeTransportReceipt> => {
          const receipt = job.finish(outcome);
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
            maxEncodedBytes: options.maxEncodedBytes,
            maxNativeBytes: options.maxNativeBytes,
            maxEntries: options.maxEntries,
          },
          /**
           * Called after the ordinary scene artifact has passed validation and delivery.
           * @internal
           * @param path - Private codec or lifecycle input.
           * @returns The validated result or owned lifecycle receipt.
           */
          delivered: async (path: string | undefined): Promise<ComputeTransportReceipt> => {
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
              held = heldAfter({ generation: job.generation, sent, referenced, result });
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
