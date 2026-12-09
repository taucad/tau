// oxlint-disable-next-line import/no-unassigned-import -- Side-effect import to polyfill IndexedDB for the trust table.
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sha256Bytes } from '@taucad/utils/hash';
import { MemoryProvider } from '#backend/memory-provider.js';
import { resetEpoch } from '#backend/canary.js';
import { exactPathKey } from '#backend/trust-table.js';
import type { RowIds, TrustTable } from '#backend/trust-table.js';
import { entryIdsKey } from '#entry-ids.js';
import { ProjectIndexes } from '#project-index/project-indexes.js';
import { tauPathPolicy } from '#path-registry.js';
import { bindSeeded, gitBlobOid, newSeededTable, projRootId, trustStorageRootKey } from '#testing/trust-rows.js';
import { withWriteScope } from '#write-seam.js';

/* A root whose mtimes are trustworthy, with every content read counted (the index's own snapshot aside). */
const durableRoot = async (): Promise<{ provider: MemoryProvider; reads: () => number }> => {
  const provider = new MemoryProvider();
  Object.defineProperty(provider, 'capabilities', { value: { ...provider.capabilities, trustworthyMtime: true } });
  await provider.mkdir('project', { recursive: true });
  const readFile = vi.spyOn(provider, 'readFile');
  return {
    provider,
    reads: () => readFile.mock.calls.filter(([path]) => !String(path).includes('.tau/index')).length,
  };
};

const indexesOver = (provider: MemoryProvider): ProjectIndexes =>
  new ProjectIndexes({
    resolve: () => ({ provider, path: 'project', persist: { lockName: 'tau-index:test:project' } }),
    policy: tauPathPolicy,
    tab: () => ({ tabId: 'tab-a', seq: 0 }),
    persistDelayMilliseconds: 60_000,
  });

const recordOf = (at: number, entries: ReadonlyArray<Readonly<{ path: string; size: number; oid: string }>>): string =>
  JSON.stringify({
    version: 1,
    operationId: 'req_import',
    pin: { kind: 'zip', name: 'x', size: 1, entries: entries.length },
    at,
    entries: entries.map(({ path, size, oid }) => ({
      path,
      size,
      mtimeMs: 1_000_000,
      facts: { contentKind: 'text', blobOid: oid, sha256: 'e'.repeat(64) },
    })),
  });

describe('facts the index already holds (D12: a first revision from recorded oids)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('should answer only recorded facts, reading no file, when asked not to measure', async () => {
    const { provider, reads } = await durableRoot();
    vi.useFakeTimers({ now: 1_000_000, toFake: ['Date'] });
    await provider.writeFile('project/kept.txt', 'kept');
    await provider.writeFile('project/unrecorded.txt', 'none');
    vi.setSystemTime(1_010_000);
    await provider.writeFile(
      'project/.tau/import.json',
      recordOf(1_010_000, [{ path: 'kept.txt', size: 4, oid: 'a'.repeat(40) }]),
    );
    vi.setSystemTime(1_020_000);
    const indexes = indexesOver(provider);
    await indexes.ready('/project');
    const before = reads();

    const facts = await indexes.facts('/project', ['kept.txt', 'unrecorded.txt'], {
      digests: ['blobOid'],
      measure: false,
    });

    expect(facts.get('kept.txt')?.blobOid).toBe('a'.repeat(40));
    expect(facts.has('unrecorded.txt')).toBe(false);
    /* The record alone. */
    expect(reads() - before).toBe(1);
  });

  it('should answer an import record only while a stat finds the file at its size and mtime', async () => {
    const { provider } = await durableRoot();
    vi.useFakeTimers({ now: 1_000_000, toFake: ['Date'] });
    await provider.writeFile('project/kept.txt', 'kept');
    await provider.writeFile('project/changed.txt', 'abcd');
    await provider.writeFile('project/measured.txt', 'self');
    vi.setSystemTime(1_010_000);
    await provider.writeFile(
      'project/.tau/import.json',
      recordOf(1_010_000, [
        { path: 'kept.txt', size: 4, oid: 'a'.repeat(40) },
        { path: 'changed.txt', size: 4, oid: 'b'.repeat(40) },
      ]),
    );
    vi.setSystemTime(1_020_000);
    const indexes = indexesOver(provider);
    await indexes.ready('/project');
    /* The index measures this one itself: not a fact the import recorded. */
    await indexes.facts('/project', ['measured.txt'], { digests: ['blobOid'] });
    /* The same size, rewritten after the record and not yet observed by the index. */
    vi.setSystemTime(1_030_000);
    await provider.writeFile('project/changed.txt', 'wxyz');

    const facts = await indexes.facts('/project', ['kept.txt', 'changed.txt', 'measured.txt'], {
      digests: ['blobOid'],
      measure: false,
      recorded: 'import',
    });

    expect(facts.get('kept.txt')?.blobOid).toBe('a'.repeat(40));
    expect(facts.has('changed.txt')).toBe(false);
    expect(facts.has('measured.txt')).toBe(false);
  });

  it('should answer an import record once per path, then neither trust nor stat it again', async () => {
    const { provider } = await durableRoot();
    vi.useFakeTimers({ now: 1_000_000, toFake: ['Date'] });
    await provider.writeFile('project/kept.txt', 'kept');
    vi.setSystemTime(1_010_000);
    await provider.writeFile(
      'project/.tau/import.json',
      recordOf(1_010_000, [{ path: 'kept.txt', size: 4, oid: 'a'.repeat(40) }]),
    );
    vi.setSystemTime(1_020_000);
    const indexes = indexesOver(provider);
    await indexes.ready('/project');
    const asked = { digests: ['blobOid'], measure: false, recorded: 'import' } as const;
    const first = await indexes.facts('/project', ['kept.txt'], asked);
    expect(first.get('kept.txt')?.blobOid).toBe('a'.repeat(40));
    const stats = vi.spyOn(provider, 'stat');

    const second = await indexes.facts('/project', ['kept.txt'], asked);

    expect(second.has('kept.txt')).toBe(false);
    expect(stats).not.toHaveBeenCalled();
  });

  it('should measure what it does not hold when measuring is allowed', async () => {
    const { provider } = await durableRoot();
    vi.useFakeTimers({ now: 1_000_000, toFake: ['Date'] });
    await provider.writeFile('project/unrecorded.txt', 'none');
    vi.setSystemTime(1_020_000);

    const facts = await indexesOver(provider).facts('/project', ['unrecorded.txt'], { digests: ['blobOid'] });

    expect(facts.get('unrecorded.txt')?.blobOid).toMatch(/^[0-9a-f]{40}$/u);
  });
});

/*
 * STO-25 D3: a root bound to the trust table keeps the racy guard. Rows carry the ids a write handed the seam, and
 * nothing reads them: racy facts are read again, and a compare reports the path racy.
 */
describe('ProjectIndexes on a root bound to the trust table', () => {
  let storage: MemoryProvider;
  let table: TrustTable;
  const indexes: ProjectIndexes[] = [];

  const indexesOn = (): ProjectIndexes => {
    const made = new ProjectIndexes({
      resolve: () => ({ provider: storage, path: 'proj', persist: { lockName: 'tau-index:trust:proj' } }),
      policy: tauPathPolicy,
      persistDelayMilliseconds: 60_000,
    });
    indexes.push(made);
    return made;
  };

  const idsOf = async (content: Uint8Array<ArrayBuffer>): Promise<Required<RowIds>> => ({
    blobOid: await gitBlobOid(content),
    sha256: await sha256Bytes(content),
  });

  /** Write a file through a scope that hands the seam `ids` for it, as a tree write or a placement does. */
  const write = async (path: string, content: string, ids: RowIds): Promise<void> =>
    withWriteScope(storage, { paths: [path], [entryIdsKey]: { [path]: ids } }, async () =>
      storage.writeFile(path, content),
    );

  /** Reads of `proj/a.ts`'s bytes. */
  const reads = (): (() => number) => {
    const spy = vi.spyOn(storage, 'readFile');
    return () => spy.mock.calls.filter(([path]) => path === 'proj/a.ts').length;
  };

  beforeEach(async () => {
    storage = new MemoryProvider();
    Object.defineProperty(storage, 'capabilities', {
      value: { ...storage.capabilities, persistent: true, trustworthyMtime: true },
    });
    ({ table } = await newSeededTable());
    await resetEpoch({ table, store: storage });
    bindSeeded(storage, {
      table,
      realm: 'realm-live',
      key: exactPathKey,
      layout: 'project-directories',
      policy: tauPathPolicy,
      storageRootKey: trustStorageRootKey,
    });
  });

  afterEach(() => {
    for (const made of indexes.splice(0)) {
      made.dispose();
    }
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('should read racy facts again and report the path racy, whatever ids its row carries', async () => {
    /* Date stands still, so every measure falls inside the racy window of the write however slow the runner. */
    vi.useFakeTimers({ now: 1_000_000, toFake: ['Date'] });
    await write('proj/a.ts', 'abc', await idsOf(new TextEncoder().encode('abc')));
    const projectIndexes = indexesOn();
    /* The first request measures, within the racy window of the write. */
    await projectIndexes.facts('/proj', ['a.ts'], { digests: ['blobOid'] });
    const read = reads();

    const facts = await projectIndexes.facts('/proj', ['a.ts'], { digests: ['blobOid'] });
    const compared = await projectIndexes.compare('/proj');

    const expected = await idsOf(new TextEncoder().encode('abc'));
    /* The row holds the ids the write handed the seam. */
    const row = await table.row(await projRootId(storage), 'proj/a.ts');
    expect(row?.ids).toEqual(expected);
    expect(facts.get('a.ts')?.blobOid).toBe(expected.blobOid);
    expect(projectIndexes.get('/proj')?.trusted('a.ts')).toBe(false);
    expect(read()).toBe(1);
    expect(compared.racy).toEqual(['a.ts']);
  });
});
