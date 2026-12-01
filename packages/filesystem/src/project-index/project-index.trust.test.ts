// oxlint-disable-next-line import/no-unassigned-import -- Side-effect import to polyfill IndexedDB for the trust table.
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetEpoch } from '#backend/canary.js';
import type { TrustMode } from '#backend/trust-switch.js';
import type { RowIds, TrustTable } from '#backend/trust-table.js';
import { entryIdsKey } from '#entry-ids.js';
import { tauPathPolicy } from '#path-registry.js';
import { ProjectIndex, timestampGranularityMilliseconds } from '#project-index/project-index.js';
import { ProjectIndexes } from '#project-index/project-indexes.js';
import { bindRealm, idsOf, newSeededTable, seedTrustReader } from '#testing/trust-rows.js';
import { MemoryProvider } from '#backend/memory-provider.js';
import { withWriteScope } from '#write-seam.js';

/*
 * STO-25 E1b-5: the Project Index's racy guards (T1, ruling 5). On a root whose trust switch is on, a trusted row
 * decides whether held ids are offered, with no clock; anywhere else the racy guard stays as it is.
 */

const blobOid = 'a'.repeat(40);
const sha256 = 'b'.repeat(64);

describe('ProjectIndex.trusted with a trusted row', () => {
  const indexAt = (observedAt: number): ProjectIndex => {
    const index = new ProjectIndex({ trustworthyMtime: true });
    const start = index.beginObservation();
    index.completeObservation(start, '', [{ path: 'a.ts', kind: 'file', size: 3, mtimeMs: 1000 }]);
    index.recordFacts('a.ts', { contentKind: 'text', blobOid, sha256 }, { size: 3, mtimeMs: 1000, observedAt });
    return index;
  };

  it('should trust racy facts a row vouches for, at their exact stat and ids', () => {
    const index = indexAt(1000 + timestampGranularityMilliseconds);

    expect(index.trusted('a.ts')).toBe(false);
    expect(index.trusted('a.ts', { size: 3, mtimeMs: 1000, ids: { blobOid } })).toBe(true);
    expect(index.trusted('a.ts', { size: 3, mtimeMs: 1000, ids: { blobOid, sha256 } })).toBe(true);
  });

  it('should trust nothing from a row that disagrees, holds no shared id, or is at another stat', () => {
    const index = indexAt(1000 + timestampGranularityMilliseconds);

    expect(index.trusted('a.ts', { size: 3, mtimeMs: 1000, ids: { blobOid: 'c'.repeat(40) } })).toBe(false);
    expect(index.trusted('a.ts', { size: 3, mtimeMs: 1000, ids: { blobOid, sha256: 'c'.repeat(64) } })).toBe(false);
    expect(index.trusted('a.ts', { size: 3, mtimeMs: 1000, ids: {} })).toBe(false);
    expect(index.trusted('a.ts', { size: 3, mtimeMs: 1001, ids: { blobOid } })).toBe(false);
    expect(index.trusted('a.ts', { size: 4, mtimeMs: 1000, ids: { blobOid } })).toBe(false);
  });

  it('should let the row decide over the clock', () => {
    const index = indexAt(10_000);

    expect(index.trusted('a.ts')).toBe(true);
    expect(index.trusted('a.ts', { size: 3, mtimeMs: 1000, ids: { blobOid: 'c'.repeat(40) } })).toBe(false);
  });
});

describe('ProjectIndexes on a root bound to the trust table', () => {
  let storage: MemoryProvider;
  let live: MemoryProvider;
  let table: TrustTable;
  let restore: () => void;
  const indexes: ProjectIndexes[] = [];

  const indexesWith = (trust: TrustMode): ProjectIndexes => {
    const made = new ProjectIndexes({
      resolve: () => ({ provider: live, path: 'proj', persist: { lockName: 'tau-index:trust:proj' } }),
      policy: tauPathPolicy,
      trust,
      persistDelayMilliseconds: 60_000,
    });
    indexes.push(made);
    return made;
  };

  /** Write a file through a scope that hands the seam `ids` for it, as a tree write or a placement does. */
  const write = async (path: string, content: string, ids?: RowIds): Promise<void> =>
    withWriteScope(
      live,
      { paths: [path], ...(ids === undefined ? {} : { [entryIdsKey]: { [path]: ids } }) },
      async () => live.writeFile(path, content),
    );

  /** Reads of `proj/a.ts`'s bytes. */
  const reads = (): (() => number) => {
    const spy = vi.spyOn(storage, 'readFile');
    return () => spy.mock.calls.filter(([path]) => path === 'proj/a.ts').length;
  };

  beforeEach(async () => {
    restore = seedTrustReader();
    storage = new MemoryProvider();
    Object.defineProperty(storage, 'capabilities', {
      value: { ...storage.capabilities, persistent: true, trustworthyMtime: true },
    });
    ({ table } = await newSeededTable());
    await resetEpoch({ table, store: storage });
    live = bindRealm({ storage, policy: tauPathPolicy }, 'realm-live', { table });
  });

  afterEach(() => {
    for (const made of indexes.splice(0)) {
      made.dispose();
    }
    restore();
    vi.restoreAllMocks();
  });

  it.each(['on', 'off'] as const)(
    'should answer racy ids from a vouching row only while trust is on (trust %s)',
    async (trust) => {
      await write('proj/a.ts', 'abc', await idsOf(new TextEncoder().encode('abc')));
      const projectIndexes = indexesWith(trust);
      /* The first request measures, within the racy window of the write. */
      await projectIndexes.facts('/proj', ['a.ts'], { digests: ['blobOid'] });
      const read = reads();

      const facts = await projectIndexes.facts('/proj', ['a.ts'], { digests: ['blobOid'] });
      const compared = await projectIndexes.compare('/proj');

      const expected = await idsOf(new TextEncoder().encode('abc'));
      expect(facts.get('a.ts')?.blobOid).toBe(expected.blobOid);
      expect(projectIndexes.get('/proj')?.trusted('a.ts')).toBe(false);
      if (trust === 'on') {
        expect(read()).toBe(0);
        expect(compared.racy).toEqual([]);
      } else {
        expect(read()).toBe(1);
        expect(compared.racy).toEqual(['a.ts']);
      }
    },
  );

  it('should measure racy facts whose row carries no ids, with trust on', async () => {
    await write('proj/a.ts', 'abc');
    const projectIndexes = indexesWith('on');
    await projectIndexes.facts('/proj', ['a.ts'], { digests: ['blobOid'] });
    const read = reads();

    await projectIndexes.facts('/proj', ['a.ts'], { digests: ['blobOid'] });

    const compared = await projectIndexes.compare('/proj');

    expect(read()).toBe(1);
    expect(compared.racy).toEqual(['a.ts']);
  });

  it('should never ask the rule while trust is off', async () => {
    await write('proj/a.ts', 'abc', await idsOf(new TextEncoder().encode('abc')));
    const snapshot = vi.spyOn(table, 'snapshot');
    const marks = vi.spyOn(table, 'marks');
    const row = vi.spyOn(table, 'row');
    const projectIndexes = indexesWith('off');

    await projectIndexes.facts('/proj', ['a.ts'], { digests: ['blobOid'] });
    await projectIndexes.facts('/proj', ['a.ts'], { digests: ['blobOid'] });
    await projectIndexes.compare('/proj');

    expect(snapshot).not.toHaveBeenCalled();
    expect(marks).not.toHaveBeenCalled();
    expect(row).not.toHaveBeenCalled();
  });
});
