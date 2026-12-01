/**
 * A provider batch built from a provider's own primitives (charter D2, D23).
 *
 * Every provider answers {@link FileSystemProvider.applyBatch}; one without a
 * native batch runs this. Entries of one batch name no path twice except an
 * append, and no entry lies inside another's subtree (the pipeline admitted
 * that), so they run in a rolling window; appends to one path keep their entry
 * order. Each entry's receipt is truthful: a provider refusal raised before
 * anything moved is `failed`, anything else after the entry began `uncertain`.
 *
 * @module
 */

import { joinRelativePath } from '@taucad/utils/path';
import type { BatchEntry, BatchOptions, BatchReceipt, LargeObjectWriteSource } from '#changeset.js';
import { isLargeObjectSource, isRefusal } from '#changeset.js';

import type { FileMode, FileSystemProvider } from '#types.js';
import { readDirectoryEntries } from '#backend/directory-entries.js';
import { unsettledWrite } from '#write-seam.js';

/** What a batch write may carry. */
type BatchWriteData = Uint8Array<ArrayBuffer> | Blob | LargeObjectWriteSource;

/** A batch entry whose write, if it is one, carries bytes or a staged blob. @internal */
export type BytesBatchEntry =
  | Exclude<BatchEntry, { op: 'write' }>
  | Readonly<{ op: 'write'; path: string; data: Uint8Array<ArrayBuffer> | Blob; mode?: FileMode; create?: boolean }>;

/** Writes one batch keeps in flight: enough to hide per-file latency, few enough to bound open handles. */
export const batchConcurrency = 8;

/** The primitives a batch built from them needs. */
export type BatchPrimitives = Pick<
  FileSystemProvider,
  'writeFile' | 'appendFile' | 'readFile' | 'stat' | 'exists' | 'mkdir' | 'unlink' | 'rmdir' | 'rename' | 'readdir'
> &
  Partial<Pick<FileSystemProvider, 'readdirEntries' | 'setFileMode'>>;

const errnoError = (code: string, description: string, path: string): Error =>
  Object.assign(new Error(`${code}: ${description} '${path}'`), { code });

const failedOrUncertain = (error: unknown, began: boolean): BatchReceipt =>
  !began || isRefusal(error) ? { outcome: 'failed', error } : { outcome: 'uncertain', error };

/**
 * Run `task` over `items` with at most `limit` in flight, results in input order.
 *
 * @param items - Inputs.
 * @param limit - Rolling window size.
 * @param task - Per-item work; must not reject.
 * @returns One result per input.
 */
export const mapRolling = async <Item, Result>(
  items: readonly Item[],
  limit: number,
  task: (item: Item, index: number) => Promise<Result>,
): Promise<Result[]> => {
  const results = Array.from<Result>({ length: items.length });
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const index = next;
      next += 1;
      // oxlint-disable-next-line no-await-in-loop -- one worker of a rolling window runs its items in turn.
      results[index] = await task(items[index]!, index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
};

/**
 * Refuse a large-object write source on a provider that cannot resolve one
 * (EQ13): an `EINVAL` refusal, raised before anything is written.
 *
 * @param data - A batch write's data.
 * @returns The data, when it is bytes or a staged blob.
 */
export const bytesOrBlob = (data: BatchWriteData): Uint8Array<ArrayBuffer> | Blob => {
  if (isLargeObjectSource(data)) {
    throw errnoError('EINVAL', 'this provider cannot write a large object from a store', data.largeObject);
  }
  return data;
};

/**
 * Bytes of a batch write, read out of a staged `Blob` when need be.
 *
 * @param data - In-hand bytes or a staged blob; a large-object source is refused.
 * @returns The bytes.
 */
export const batchBytes = async (data: BatchWriteData): Promise<Uint8Array<ArrayBuffer>> => {
  const held = bytesOrBlob(data);
  if (held instanceof Uint8Array) {
    return held;
  }
  const buffer = await held.arrayBuffer();
  return new Uint8Array(buffer);
};

/**
 * Split a batch around its large-object writes, for a provider that cannot
 * resolve them: each is refused `EINVAL` and the rest run through `apply`.
 *
 * @param entries - The batch.
 * @param apply - The provider's own batch over entries that carry bytes.
 * @returns One receipt per entry, in entry order.
 */
export const refuseLargeObjectSources = async (
  entries: readonly BatchEntry[],
  apply: (entries: readonly BytesBatchEntry[]) => Promise<BatchReceipt[]>,
): Promise<BatchReceipt[]> => {
  const kept: BytesBatchEntry[] = [];
  const positions: number[] = [];
  const receipts = Array.from<BatchReceipt>({ length: entries.length });
  for (const [index, entry] of entries.entries()) {
    if (entry.op === 'write' && isLargeObjectSource(entry.data)) {
      receipts[index] = {
        outcome: 'failed',
        error: errnoError('EINVAL', 'this provider cannot write a large object from a store', entry.path),
      };
    } else {
      kept.push(entry as BytesBatchEntry);
      positions.push(index);
    }
  }
  if (kept.length > 0) {
    const answered = await apply(kept);
    for (const [position, receipt] of answered.entries()) {
      receipts[positions[position]!] = receipt;
    }
  }
  return receipts;
};

/**
 * Group a batch into tasks: each entry alone, except appends to one path, which
 * share one task that runs them in entry order.
 *
 * @param entries - The batch.
 * @returns Entry indexes per task, in first-entry order.
 */
export const batchTasks = (entries: readonly BatchEntry[]): number[][] => {
  const tasks: number[][] = [];
  const appendTask = new Map<string, number[]>();
  for (const [index, entry] of entries.entries()) {
    if (entry.op !== 'append') {
      tasks.push([index]);
      continue;
    }
    const existing = appendTask.get(entry.path);
    if (existing === undefined) {
      const task = [index];
      appendTask.set(entry.path, task);
      tasks.push(task);
    } else {
      existing.push(index);
    }
  }
  return tasks;
};

/**
 * Run a batch through `run`, one task per entry (appends to one path in order),
 * `limit` tasks in flight, stopping new entries once `signal` aborts.
 *
 * @param entries - The batch.
 * @param run - One entry's work, returning its receipt; must not reject.
 * @param options - Its abort signal and rolling window size (default {@link batchConcurrency}).
 * @returns One receipt per entry, in entry order.
 */
export const runBatch = async <Entry extends BatchEntry = BatchEntry>(
  entries: readonly Entry[],
  run: (entry: Entry) => Promise<BatchReceipt>,
  options?: BatchOptions & Readonly<{ limit?: number }>,
): Promise<BatchReceipt[]> => {
  const limit = options?.limit ?? batchConcurrency;
  const receipts = Array.from<BatchReceipt>({ length: entries.length });
  await mapRolling(batchTasks(entries), limit, async (task) => {
    for (const index of task) {
      if (options?.signal?.aborted === true) {
        receipts[index] = { outcome: 'failed', error: options.signal.reason };
        continue;
      }
      // oxlint-disable-next-line no-await-in-loop -- appends to one path keep their entry order (D23).
      receipts[index] = await run(entries[index]!);
    }
  });
  return receipts;
};

/**
 * Remove a directory and everything below it through the primitives.
 *
 * @param provider - The provider.
 * @param path - Provider path of the directory.
 */
export const removeTree = async (provider: BatchPrimitives, path: string): Promise<void> => {
  const children = await readDirectoryEntries(provider, path);
  for (const child of children) {
    const childPath = joinRelativePath(path, child.name);
    // oxlint-disable-next-line no-await-in-loop -- a recursive removal walks its subtree in order.
    await (child.kind === 'dir' ? removeTree(provider, childPath) : provider.unlink(childPath));
  }
  await provider.rmdir(path);
};

/**
 * The kind at `path`, or `undefined` when nothing is there.
 *
 * @param provider - The provider.
 * @param path - Provider path.
 * @returns `'file'`, `'dir'` or `undefined`.
 */
const kindAt = async (provider: BatchPrimitives, path: string): Promise<'file' | 'dir' | undefined> => {
  try {
    const stat = await provider.stat(path);
    return stat.type;
  } catch (error) {
    const { code } = error as { code?: unknown };
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return undefined;
    }
    throw error;
  }
};

/**
 * Apply one batch entry through the provider's primitives.
 *
 * @param provider - The provider.
 * @param entry - One entry, in provider paths.
 * @returns Its receipt; never rejects.
 */
export const applyEntryWithPrimitives = async (provider: BatchPrimitives, entry: BatchEntry): Promise<BatchReceipt> => {
  let began = false;
  try {
    switch (entry.op) {
      case 'write': {
        const existing = entry.create === true ? await kindAt(provider, entry.path) : undefined;
        if (existing !== undefined) {
          return { outcome: 'failed', error: errnoError('EEXIST', 'file already exists', entry.path) };
        }
        const bytes = await batchBytes(entry.data);
        began = true;
        await provider.writeFile(entry.path, bytes);
        if (entry.mode !== undefined) {
          try {
            await provider.setFileMode?.(entry.path, entry.mode);
          } catch (error) {
            /* The bytes landed; only their mode did not. */
            return { outcome: 'uncertain', error };
          }
        }
        return { outcome: 'applied', kind: 'file', ...(entry.create === true ? { created: true } : {}) };
      }
      case 'append': {
        began = true;
        if (provider.appendFile === undefined) {
          let existing: Uint8Array<ArrayBuffer>;
          try {
            existing = await provider.readFile(entry.path);
          } catch (error) {
            if ((error as { code?: unknown }).code !== 'ENOENT') {
              throw error;
            }
            existing = new Uint8Array();
          }
          const combined = new Uint8Array(existing.byteLength + entry.data.byteLength);
          combined.set(existing);
          combined.set(entry.data, existing.byteLength);
          await provider.writeFile(entry.path, combined);
        } else {
          await provider.appendFile(entry.path, entry.data);
        }
        return { outcome: 'applied', kind: 'file' };
      }
      case 'mkdir': {
        if (entry.recursive === true && (await kindAt(provider, entry.path)) === 'dir') {
          return { outcome: 'applied', kind: 'dir', created: false };
        }
        began = true;
        await provider.mkdir(entry.path, entry.recursive === true ? { recursive: true } : undefined);
        return { outcome: 'applied', kind: 'dir', created: true };
      }
      case 'delete': {
        const kind = await kindAt(provider, entry.path);
        if (kind === undefined) {
          return { outcome: 'failed', error: errnoError('ENOENT', 'no such file or directory', entry.path) };
        }
        if (entry.kind !== undefined && entry.kind !== kind) {
          return {
            outcome: 'failed',
            error:
              kind === 'dir'
                ? errnoError('EISDIR', 'is a directory', entry.path)
                : errnoError('ENOTDIR', 'not a directory', entry.path),
          };
        }
        began = true;
        if (kind === 'file') {
          await provider.unlink(entry.path);
        } else if (entry.recursive === true) {
          try {
            await removeTree(provider, entry.path);
          } catch (error) {
            /* Children may already be gone, so even a refusal here changed the tree. */
            return { outcome: 'uncertain', error };
          }
        } else {
          await provider.rmdir(entry.path);
        }
        return { outcome: 'applied', kind };
      }
      case 'move': {
        const kind = await kindAt(provider, entry.from);
        if (kind === undefined) {
          return { outcome: 'failed', error: errnoError('ENOENT', 'no such file or directory', entry.from) };
        }
        const targetKind = await kindAt(provider, entry.to);
        if (targetKind !== undefined && (entry.replace !== true || kind !== 'file' || targetKind !== 'file')) {
          return { outcome: 'failed', error: errnoError('EEXIST', 'target already exists', entry.to) };
        }
        began = true;
        if (targetKind !== undefined) {
          /* No atomic replace through the primitives: the target goes first, so
           * any failure after it is uncertain, refusal or not. */
          await provider.unlink(entry.to);
          try {
            await provider.rename(entry.from, entry.to);
          } catch (error) {
            return { outcome: 'uncertain', error };
          }
          return { outcome: 'applied', kind };
        }
        await provider.rename(entry.from, entry.to);
        return { outcome: 'applied', kind };
      }
    }
  } catch (error) {
    return failedOrUncertain(error, began);
  }
};

/**
 * Tell the write seam of every entry of a batch whose receipt is not `applied`, whatever route produced it (the
 * provider's own batch, its native writes, or the primitives): a batch never rejects for an entry, so the scope's write
 * resolves, and the seam must not record what such an entry left. Each caller that applies a batch inside a write
 * scope passes its receipts through here.
 *
 * @param provider - Where the batch was applied: the provider or a registry view of it.
 * @param entries - The batch, in provider paths.
 * @param receipts - One receipt per entry, in entry order.
 * @returns The receipts, unchanged.
 */
export const noteUnsettledEntries = (
  provider: Parameters<typeof unsettledWrite>[0],
  entries: readonly BatchEntry[],
  receipts: readonly BatchReceipt[],
): BatchReceipt[] => {
  for (const [index, entry] of entries.entries()) {
    if (receipts[index]?.outcome !== 'applied') {
      unsettledWrite(
        provider,
        entry.op === 'move' ? [entry.from, entry.to] : [entry.path],
        receipts[index]?.outcome === 'failed',
      );
    }
  }
  return [...receipts];
};

/**
 * Apply a batch through the provider's primitives.
 *
 * @param provider - The provider.
 * @param entries - The batch, in provider paths.
 * @param options - Its abort signal.
 * @returns One receipt per entry, in entry order.
 */
export const applyBatchWithPrimitives = async (
  provider: BatchPrimitives,
  entries: readonly BatchEntry[],
  options?: BatchOptions,
): Promise<BatchReceipt[]> => runBatch(entries, async (entry) => applyEntryWithPrimitives(provider, entry), options);
