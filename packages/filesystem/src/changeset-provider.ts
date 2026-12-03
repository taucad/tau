/**
 * A changeset applied straight to one provider, with no authority above it (D2).
 *
 * The authority's pipeline is where a changeset normally lands: it holds the
 * locks, keeps the derivatives and publishes the change. A surface that *is* a
 * bare provider — the native host's provider client, a test's in-memory
 * provider — has none of that to keep, but its callers speak the same
 * changeset, so they get the same admission, the same phases and the same
 * truthful receipts here.
 *
 * @module
 */

import type {
  BatchEntry,
  BatchReceipt,
  Changeset,
  ChangesetEntry,
  ChangesetEntryReceipt,
  ChangesetReceipt,
} from '#changeset.js';
import {
  changesetReceipt,
  isBoundedChangeset,
  isLargeObjectSource,
  maximumChangesetBytes,
  maximumChangesetEntries,
} from '#changeset.js';
import { PhaseAdmission } from '#changeset-admission.js';
import type { Occupancy } from '#changeset-admission.js';
import { applyBatchWithPrimitives, noteUnsettledEntries } from '#backend/batch.js';
import type { BatchPrimitives } from '#backend/batch.js';
import type { FileSystemProvider } from '#types.js';
import { batchWriteScope, unsettledWrite, withWriteScope } from '#write-seam.js';
import { changedFileError, firstChangedFile, soleWrites, treeWriteExpected, treeWriteOrigin } from '#tree-write.js';
import { entryIdsKey } from '#entry-ids.js';
import type { EntryIdsCarrier } from '#entry-ids.js';

/** A provider path as the seam keys it: no leading or trailing slash. */
const trimmed = (path: string): string => path.replaceAll(/^\/+|\/+$/gu, '');

const encoder = new TextEncoder();

const errnoError = (code: string, message: string): Error => Object.assign(new Error(`${code}: ${message}`), { code });

/**
 * Whether write data is a stream that must be staged before any lock.
 *
 * @param data - Write data.
 * @returns `true` for a `ReadableStream`.
 * @internal
 */
export const isStreamData = (data: unknown): data is ReadableStream<Uint8Array<ArrayBuffer>> =>
  typeof ReadableStream !== 'undefined' && data instanceof ReadableStream;

/**
 * The provider batch entry one changeset entry becomes.
 *
 * @param entry - The changeset entry, its write data in hand or staged.
 * @param path - Its path (a move's `from`) in provider space.
 * @param to - A move's `to` in provider space.
 * @returns The batch entry.
 * @internal
 */
export const toBatchEntry = (entry: ChangesetEntry, path: string, to?: string): BatchEntry => {
  switch (entry.op) {
    case 'write': {
      const { data } = entry;
      if (isStreamData(data)) {
        throw new TypeError('A streamed write must be staged before it is batched.');
      }
      return {
        op: 'write',
        path,
        data: typeof data === 'string' ? encoder.encode(data) : data,
        ...(entry.mode === undefined ? {} : { mode: entry.mode }),
        ...(entry.create === undefined ? {} : { create: entry.create }),
      };
    }
    case 'append': {
      return {
        op: 'append',
        path,
        data: typeof entry.data === 'string' ? encoder.encode(entry.data) : entry.data,
      };
    }
    case 'delete': {
      return {
        op: 'delete',
        path,
        ...(entry.kind === undefined ? {} : { kind: entry.kind }),
        ...(entry.recursive === undefined ? {} : { recursive: entry.recursive }),
      };
    }
    case 'move': {
      if (to === undefined) {
        throw new TypeError(`Move to '${entry.to}' has no resolved target.`);
      }
      return { op: 'move', from: path, to, ...(entry.replace === undefined ? {} : { replace: entry.replace }) };
    }
    case 'mkdir': {
      return { op: 'mkdir', path, ...(entry.recursive === undefined ? {} : { recursive: entry.recursive }) };
    }
  }
};

/**
 * The footprint one batch entry leaves on its paths, in one storage space.
 *
 * @param batch - The batch entry.
 * @param space - The source's storage space.
 * @param targetSpace - A move target's storage space, when it differs.
 * @returns Its occupancies.
 * @internal
 */
export const occupancyOf = (batch: BatchEntry, space: string, targetSpace = space): Occupancy[] => {
  switch (batch.op) {
    case 'write': {
      return [{ space, path: batch.path, kind: 'write' }];
    }
    case 'append': {
      return [{ space, path: batch.path, kind: 'append' }];
    }
    case 'mkdir': {
      return [{ space, path: batch.path, kind: batch.recursive === true ? 'mkdir' : 'write' }];
    }
    case 'delete': {
      return [{ space, path: batch.path, kind: 'destructive' }];
    }
    case 'move': {
      return [
        { space, path: batch.from, kind: 'destructive' },
        { space: targetSpace, path: batch.to, kind: 'destructive' },
      ];
    }
  }
};

/**
 * Refuse a changeset that exceeds one lock hold (D2).
 *
 * @param entries - The changeset's entries.
 * @internal
 */
export const assertBoundedChangeset = (entries: readonly ChangesetEntry[]): void => {
  if (!isBoundedChangeset(entries)) {
    throw errnoError(
      'EINVAL',
      `a changeset holds at most ${String(maximumChangesetEntries)} entries and ${String(maximumChangesetBytes)} bytes; split it with splitChangeset`,
    );
  }
};

/**
 * Apply one changeset directly to a provider: admitted before the first I/O,
 * streams staged first, phases in order (a later phase only once every entry
 * of the earlier one applied), every entry's outcome reported. No locks, no
 * derivatives, no change event — a provider with an authority above it takes
 * the authority's `apply` instead. A fenced append (D23) is refused here.
 *
 * @param provider - The provider, its paths the changeset's paths.
 * @param changeset - The entries and an abort signal; `lifecycle` has nothing to fence here.
 * @returns Every entry's outcome.
 * @public
 */
export const applyChangesetToProvider = async (
  provider: BatchPrimitives & Partial<Pick<FileSystemProvider, 'applyBatch'>>,
  changeset: Changeset,
): Promise<ChangesetReceipt> => {
  const { signal } = changeset;
  assertBoundedChangeset(changeset.entries);
  signal?.throwIfAborted();
  const entries = await Promise.all(
    changeset.entries.map(
      async (entry): Promise<ChangesetEntry> =>
        entry.op === 'write' && isStreamData(entry.data)
          ? { ...entry, data: await new Response(entry.data).blob() }
          : entry,
    ),
  );
  const phases = new Map<number, PhaseAdmission>();
  const batches = entries.map((entry) => {
    if (entry.op === 'append' && entry.fence !== undefined) {
      /* A fence is checked under the authority's lock set; a bare provider has none to hold it true. */
      throw errnoError('EINVAL', `a fenced append to '${entry.path}' needs an authority's apply`);
    }
    const batch = toBatchEntry(
      entry,
      entry.op === 'move' ? entry.from : entry.path,
      entry.op === 'move' ? entry.to : undefined,
    );
    if (
      batch.op === 'write' &&
      isLargeObjectSource(batch.data) &&
      (provider as Partial<Pick<FileSystemProvider, 'capabilities'>>).capabilities?.largeObjectSources !== true
    ) {
      throw errnoError('EINVAL', `'${batch.path}' cannot be written from a large-object store here`);
    }
    const phase = entry.phase ?? 0;
    let admission = phases.get(phase);
    if (admission === undefined) {
      admission = new PhaseAdmission();
      phases.set(phase, admission);
    }
    const occupancy = occupancyOf(batch, '');
    const conflict = admission.conflict(occupancy);
    if (conflict !== undefined) {
      throw errnoError('EINVAL', `changeset entries of one phase overlap at '${conflict}'`);
    }
    admission.admit(occupancy);
    return batch;
  });
  const receipts = Array.from<ChangesetEntryReceipt>({ length: entries.length });
  /*
   * A tree write's precondition, before anything is written. No lock is held on this route, so the read and the
   * write are not one step against another writer; an authority's `apply` takes the path tokens around both.
   */
  const expected = entries.flatMap((entry, index) => {
    const file = treeWriteExpected(entry);
    return file === undefined || entry.op === 'move' ? [] : [{ index, provider, path: entry.path, expected: file }];
  });
  const changed = expected.length === 0 ? -1 : await firstChangedFile(expected);
  if (changed !== -1) {
    const { index, path } = expected[changed]!;
    return changesetReceipt(
      entries.map(
        (_, position): ChangesetEntryReceipt =>
          position === index
            ? { index, outcome: 'failed', error: changedFileError(path) }
            : { index: position, outcome: 'skipped' },
      ),
    );
  }
  const options = signal === undefined ? undefined : { signal };
  const origin = treeWriteOrigin(changeset);
  /* The ids the entries write, already keyed by provider path, trimmed as the seam looks them up (E1b-1 review, F2),
   * and only for a path whose only entry is a write: no id outlives the bytes it names (re-review). */
  const given = (changeset as EntryIdsCarrier)[entryIdsKey];
  const sole = given === undefined ? new Set<string>() : soleWrites(batches);
  const ids: EntryIdsCarrier & Readonly<{ idsHeld?: true }> =
    given === undefined
      ? {}
      : {
          [entryIdsKey]: Object.fromEntries(
            Object.entries(given).flatMap(([path, value]) => (sole.has(trimmed(path)) ? [[trimmed(path), value]] : [])),
          ),
          /* Held until the writer reads its bytes back (E1b-VI). This route has no view, so nothing confirms them and
           * its rows measure; production tree writes go through the rooted view's `apply`. */
          idsHeld: true,
        };
  /* An edit's phases are a scope each; a tree write's are one scope, so its origin is checked once (E1a). */
  const inScope = async (phaseEntries: readonly BatchEntry[], write: () => Promise<BatchReceipt[]>) =>
    origin === undefined ? withWriteScope(provider, { ...batchWriteScope(phaseEntries), ...ids }, write) : write();
  const runPhases = async (): Promise<void> => {
    let halted = false;
    for (const phase of [...phases.keys()].sort((left, right) => left - right)) {
      const indexes = entries.flatMap((entry, index) => ((entry.phase ?? 0) === phase ? [index] : []));
      if (halted || signal?.aborted === true) {
        for (const index of indexes) {
          receipts[index] = {
            index,
            outcome: 'skipped',
            ...(signal?.aborted === true ? { error: signal.reason } : {}),
          };
        }
        /* Never run, so known not applied: a tree write's one scope records none of their paths (E1b-1 review). An edit's
         * phases open a scope each, so a skipped one has none, and another writer's scope must not be told (T2). */
        for (const batch of origin === undefined ? [] : indexes.map((index) => batches[index]!)) {
          unsettledWrite(provider, batch.op === 'move' ? [batch.from, batch.to] : [batch.path], { outcome: 'skipped' });
        }
        continue;
      }
      const phaseEntries = indexes.map((index) => batches[index]!);
      let results: BatchReceipt[];
      try {
        // oxlint-disable-next-line no-await-in-loop -- a later phase starts only once the earlier one applied.
        results = await inScope(
          phaseEntries,
          /* Inside the scope, so an entry that did not apply is left out of the record it closes with. */
          async () =>
            noteUnsettledEntries(
              provider,
              phaseEntries,
              await (provider.applyBatch?.(phaseEntries, options) ??
                applyBatchWithPrimitives(provider, phaseEntries, options)),
            ),
        );
      } catch (error) {
        /* A batch that throws left its entries unknown. A tree write's one scope is still open around this phase and
         * would record them from a stat: they stay out of its record, as unresolved debt. */
        results = noteUnsettledEntries(
          provider,
          phaseEntries,
          phaseEntries.map(() => ({ outcome: 'uncertain', error })),
        );
      }
      for (const [position, index] of indexes.entries()) {
        const result = results[position] ?? {
          outcome: 'uncertain',
          error: new Error('Provider batch lost a receipt.'),
        };
        receipts[index] = {
          index,
          outcome: result.outcome,
          ...(result.error === undefined ? {} : { error: result.error }),
          ...(result.kind === undefined ? {} : { kind: result.kind }),
          ...(result.largeObject === undefined ? {} : { largeObject: result.largeObject }),
        };
      }
      halted = indexes.some((index) => receipts[index]!.outcome !== 'applied');
    }
  };
  if (origin === undefined) {
    await runPhases();
    return changesetReceipt(receipts);
  }
  try {
    await withWriteScope(provider, { ...batchWriteScope(batches), origin, ...ids }, runPhases);
  } catch (error) {
    /* The scope throws only from its mark, before any phase ran: a tree write the realm does not own, refused. */
    return changesetReceipt(entries.map((_, index): ChangesetEntryReceipt => ({ index, outcome: 'failed', error })));
  }
  return changesetReceipt(receipts);
};
