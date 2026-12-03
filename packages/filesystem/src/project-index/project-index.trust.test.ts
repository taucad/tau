// oxlint-disable-next-line import/no-unassigned-import -- Side-effect import to polyfill IndexedDB for the trust table.
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetEpoch } from '#backend/canary.js';
import type { TrustMode } from '#backend/trust-switch.js';
import type { RowIds, TrustTable } from '#backend/trust-table.js';
import { entryIdsKey } from '#entry-ids.js';
import { tauPathPolicy } from '#path-registry.js';
import { ProjectIndex, timestampGranularityMilliseconds } from '#project-index/project-index.js';
import type { VouchingRow } from '#project-index/project-index.js';
import { ProjectIndexes } from '#project-index/project-indexes.js';
import { importFactsPath } from '#importer/facts.js';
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
  const row = (ids: VouchingRow['ids'], at: Readonly<{ size?: number; mtimeMs?: number }> = {}) => ({
    size: at.size ?? 3,
    mtimeMs: at.mtimeMs ?? 1000,
    ids,
  });

  it('should trust racy facts a row vouches for, at their exact stat and ids', () => {
    const index = indexAt(1000 + timestampGranularityMilliseconds);

    expect(index.trusted('a.ts')).toBe(false);
    expect(index.trusted('a.ts', { row: row({ blobOid }), digests: ['blobOid'] })).toBe(true);
    expect(index.trusted('a.ts', { row: row({ blobOid, sha256 }), digests: ['blobOid', 'sha256'] })).toBe(true);
  });

  it('should trust nothing from a row that disagrees, lacks a digest asked, or is at another stat', () => {
    const index = indexAt(1000 + timestampGranularityMilliseconds);

    expect(index.trusted('a.ts', { row: row({ blobOid: 'c'.repeat(40) }), digests: ['blobOid'] })).toBe(false);
    expect(index.trusted('a.ts', { row: row({ blobOid, sha256: 'c'.repeat(64) }), digests: ['blobOid'] })).toBe(false);
    expect(index.trusted('a.ts', { row: row({ blobOid }), digests: ['sha256'] })).toBe(false);
    expect(index.trusted('a.ts', { row: row({ blobOid }), digests: ['blobOid', 'sha256'] })).toBe(false);
    expect(index.trusted('a.ts', { row: row({}), digests: ['blobOid'] })).toBe(false);
    expect(index.trusted('a.ts', { row: row({ blobOid }), digests: [] })).toBe(false);
    expect(index.trusted('a.ts', { row: row({ blobOid }, { mtimeMs: 1001 }), digests: ['blobOid'] })).toBe(false);
    expect(index.trusted('a.ts', { row: row({ blobOid }, { size: 4 }), digests: ['blobOid'] })).toBe(false);
  });

  it('should let the row decide over the clock', () => {
    const index = indexAt(10_000);

    expect(index.trusted('a.ts')).toBe(true);
    expect(index.trusted('a.ts', { row: row({ blobOid: 'c'.repeat(40) }), digests: ['blobOid'] })).toBe(false);
  });

  it('should never vouch for a digest the row lacks, even beside one it holds', () => {
    /* Facts merged from two reads at one stat: a row holding the blob id says nothing of the SHA-256. */
    const index = new ProjectIndex({ trustworthyMtime: true });
    const start = index.beginObservation();
    index.completeObservation(start, '', [{ path: 'a.ts', kind: 'file', size: 3, mtimeMs: 1000 }]);
    index.recordFacts('a.ts', { contentKind: 'text', sha256 }, { size: 3, mtimeMs: 1000, observedAt: 10_000 });
    index.recordFacts('a.ts', { contentKind: 'text', blobOid }, { size: 3, mtimeMs: 1000, observedAt: 11_000 });

    expect(index.factsFor('a.ts')).toMatchObject({ blobOid, sha256 });
    expect(index.trusted('a.ts', { row: row({ blobOid }), digests: ['sha256'] })).toBe(false);
    expect(index.trusted('a.ts', { row: row({ blobOid }), digests: ['blobOid'] })).toBe(true);
  });
});

describe('ProjectIndex.recordFacts', () => {
  const observed = (): ProjectIndex => {
    const index = new ProjectIndex({ trustworthyMtime: true });
    const start = index.beginObservation();
    index.completeObservation(start, '', [{ path: 'a.ts', kind: 'file', size: 3, mtimeMs: 1000 }]);
    return index;
  };

  it('should replace, never merge, facts read within the racy window of their bytes', () => {
    const index = observed();
    index.recordFacts('a.ts', { contentKind: 'text', sha256 }, { size: 3, mtimeMs: 1000, observedAt: 1000 });
    index.recordFacts('a.ts', { contentKind: 'text', blobOid }, { size: 3, mtimeMs: 1000, observedAt: 1500 });

    expect(index.factsFor('a.ts')).toEqual({ contentKind: 'text', blobOid });
  });

  it('should replace, never merge, facts with an older read', () => {
    const index = observed();
    index.recordFacts('a.ts', { contentKind: 'text', sha256 }, { size: 3, mtimeMs: 1000, observedAt: 20_000 });
    index.recordFacts('a.ts', { contentKind: 'text', blobOid }, { size: 3, mtimeMs: 1000, observedAt: 10_000 });

    expect(index.factsFor('a.ts')).toEqual({ contentKind: 'text', blobOid });
  });

  it('should replace, never merge, facts of a path an external fact left unknown', () => {
    const index = observed();
    index.recordFacts('a.ts', { contentKind: 'text', sha256 }, { size: 3, mtimeMs: 1000, observedAt: 10_000 });
    index.invalidate('a.ts');
    index.recordFacts('a.ts', { contentKind: 'text', blobOid }, { size: 3, mtimeMs: 1000, observedAt: 11_000 });

    expect(index.factsFor('a.ts')).toEqual({ contentKind: 'text', blobOid });
  });

  it('should replace, never merge, facts a write recorded before its mtime was known', () => {
    /* A write records sha256(A) with no mtime yet; B lands at the same size before the index sees it; a blob id read
     * of B must not sit beside A's SHA-256, which the clock would later offer. */
    const index = observed();
    index.recordFile('a.ts', { size: 3, facts: { contentKind: 'text', sha256 }, observedAt: 500 });
    index.recordFacts('a.ts', { contentKind: 'text', blobOid }, { size: 3, mtimeMs: 1000, observedAt: 10_000 });

    expect(index.factsFor('a.ts')).toEqual({ contentKind: 'text', blobOid });
    expect(index.trusted('a.ts')).toBe(true);
  });

  it('should merge facts read outside the racy window, as before', () => {
    const index = observed();
    index.recordFacts('a.ts', { contentKind: 'text', sha256 }, { size: 3, mtimeMs: 1000, observedAt: 10_000 });
    index.recordFacts('a.ts', { contentKind: 'text', blobOid }, { size: 3, mtimeMs: 1000, observedAt: 11_000 });

    expect(index.factsFor('a.ts')).toEqual({ contentKind: 'text', blobOid, sha256 });
  });
});

describe('ProjectIndexes on a root bound to the trust table', () => {
  let storage: MemoryProvider;
  let live: MemoryProvider;
  let table: TrustTable;
  let restore: () => void;
  const indexes: ProjectIndexes[] = [];

  const indexesWith = (
    trust: TrustMode,
    options: Readonly<{ path?: string; remove?: (absolutePath: string) => Promise<void> }> = {},
  ): ProjectIndexes => {
    const path = options.path ?? 'proj';
    const made = new ProjectIndexes({
      resolve: () => ({ provider: live, path, persist: { lockName: `tau-index:trust:${path}` } }),
      policy: tauPathPolicy,
      trust,
      persistDelayMilliseconds: 60_000,
      ...(options.remove === undefined ? {} : { remove: options.remove }),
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
      const snapshot = vi.spyOn(table, 'snapshot');

      const facts = await projectIndexes.facts('/proj', ['a.ts'], { digests: ['blobOid'] });
      const answeredFacts = snapshot.mock.calls.length;
      const compared = await projectIndexes.compare('/proj');

      const expected = await idsOf(new TextEncoder().encode('abc'));
      expect(facts.get('a.ts')?.blobOid).toBe(expected.blobOid);
      expect(projectIndexes.get('/proj')?.trusted('a.ts')).toBe(false);
      if (trust === 'on') {
        expect(read()).toBe(0);
        expect(compared.racy).toEqual([]);
        /* One trust answer per call, at most (F5). */
        expect(answeredFacts).toBe(1);
        expect(snapshot).toHaveBeenCalledTimes(2);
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

  it('should keep a path racy, and measure it, when its row disagrees with the held facts', async () => {
    /* A row whose ids are not those of the bytes the index read: it vouches for nothing. */
    await write('proj/a.ts', 'abc', await idsOf(new TextEncoder().encode('xyz')));
    const projectIndexes = indexesWith('on');
    await projectIndexes.facts('/proj', ['a.ts'], { digests: ['blobOid'] });
    const read = reads();

    const facts = await projectIndexes.facts('/proj', ['a.ts'], { digests: ['blobOid'] });
    const compared = await projectIndexes.compare('/proj');

    const expected = await idsOf(new TextEncoder().encode('abc'));
    expect(facts.get('a.ts')?.blobOid).toBe(expected.blobOid);
    expect(read()).toBe(1);
    expect(compared.racy).toEqual(['a.ts']);
  });

  it('should never answer a digest from facts mixed across a same-size, same-mtime rewrite', async () => {
    /* The clock stands still, so the rewrite keeps the file's size and mtime. */
    vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    const encoder = new TextEncoder();
    await write('proj/a.ts', 'abc');
    const projectIndexes = indexesWith('on');
    await projectIndexes.facts('/proj', ['a.ts'], { digests: ['sha256'] });
    const before = await live.stat('proj/a.ts');
    /* A tree write's row carries the blob id only. */
    const { blobOid: rewritten } = await idsOf(encoder.encode('xyz'));
    await write('proj/a.ts', 'xyz', { blobOid: rewritten });
    const after = await live.stat('proj/a.ts');
    await projectIndexes.facts('/proj', ['a.ts'], { digests: ['blobOid'] });

    const facts = await projectIndexes.facts('/proj', ['a.ts'], { digests: ['sha256'] });

    expect(after.mtimeMs).toBe(before.mtimeMs);
    const expected = await idsOf(encoder.encode('xyz'));
    expect(facts.get('a.ts')?.sha256).toBe(expected.sha256);
  });

  it('should retire the import facts record of a project root through the authority, unread', async () => {
    await write('proj/a.ts', 'abc');
    await live.writeFile(`proj/${importFactsPath}`, '{}');
    const read = vi.spyOn(storage, 'readFile');
    const remove = vi.fn(async (_path: string): Promise<void> => undefined);

    await indexesWith('on', { remove }).ready('/proj');

    await vi.waitFor(() => {
      expect(remove).toHaveBeenCalledWith(`/proj/${importFactsPath}`);
    });
    expect(read.mock.calls.filter(([path]) => path === `proj/${importFactsPath}`)).toEqual([]);
  });

  it('should leave a .tau/import.json in a subfolder alone: only a project root holds a record', async () => {
    await write('proj/sub/a.ts', 'abc');
    await live.writeFile(`proj/sub/${importFactsPath}`, '{}');
    const remove = vi.fn(async (_path: string): Promise<void> => undefined);
    const unlink = vi.spyOn(storage, 'unlink');

    await indexesWith('on', { path: 'proj/sub', remove }).ready('/proj/sub');
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });

    expect(remove).not.toHaveBeenCalled();
    expect(unlink).not.toHaveBeenCalled();
    expect(await storage.exists(`proj/sub/${importFactsPath}`)).toBe(true);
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
