// oxlint-disable-next-line import/no-unassigned-import -- Side-effect import to polyfill IndexedDB for the trust table.
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MemoryProvider } from '#backend/memory-provider.js';
import { tauPathPolicy } from '#path-registry.js';
import { encoder } from '#testing/workspace-service-harness.js';
import { withWriteScope } from '#write-seam.js';
import { treeWriteExpectedKey } from '#tree-write.js';
import { bindRealm, newTrustWorld, ruleAnswer, seedTrustReader, trustService } from '#testing/trust-rows.js';
import { releaseUnmarkedHolds, resetEpoch, unmarkedLockName } from '#backend/canary.js';

/*
 * STO-25 E1b-2, from the independent review: a reset that lands while the rule or the precondition reads. Each pins a
 * read the rule needs: an unmarked same-size rewrite removes the canary, and a reset that lands mid-read plants a new
 * one, so only a read of rule 2 at the epoch the rows are judged at keeps the stale row untrusted.
 */

const save = async (provider: MemoryProvider, path: string, content: string): Promise<void> =>
  withWriteScope(provider, { paths: [path] }, async () => provider.writeFile(path, content));

const unmarkedHeld = async (): Promise<boolean> => {
  const { held = [] } = await navigator.locks.query();
  return held.some(({ name }) => name === unmarkedLockName);
};

const at = (content: string) => ({
  [treeWriteExpectedKey]: { content: encoder.encode(content), mode: '100644' },
});

describe('a reset that lands mid-rule', () => {
  let restore: () => void = () => undefined;
  beforeEach(() => {
    restore = seedTrustReader();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
  });
  afterEach(async () => {
    restore();
    vi.restoreAllMocks();
    releaseUnmarkedHolds();
    await vi.waitFor(async () => {
      expect(await unmarkedHeld()).toBe(false);
    });
  });

  /** A row for `aaaa`, then an unmarked realm rewrites `bbbb` at the same size and mtime, and ends. */
  const staleRow = async () => {
    const world = await newTrustWorld({ policy: tauPathPolicy });
    await save(world.live, 'proj/a.ts', 'aaaa');
    await save(bindRealm(world, 'realm-unmarked'), 'proj/a.ts', 'bbbb');
    releaseUnmarkedHolds();
    await vi.waitFor(async () => {
      expect(await unmarkedHeld()).toBe(false);
    });
    return world;
  };

  it('trustAnswer: a reset after the epoch re-read does not let the final rule-2 read alone trust the stale row', async () => {
    const world = await staleRow();
    const origin = world.table.origin.bind(world.table);
    const snapshot = world.table.snapshot.bind(world.table);
    let originsAfter = -1;
    /* The snapshot holds the epoch it read, so the reset lands at the first origin read after it: rule 2's own. */
    vi.spyOn(world.table, 'snapshot').mockImplementationOnce(async (root) => {
      const read = await snapshot(root);
      originsAfter = 1;
      return read;
    });
    vi.spyOn(world.table, 'origin').mockImplementation(async () => {
      if (originsAfter >= 0) {
        originsAfter += 1;
        if (originsAfter === 2) {
          /* Between the epoch re-read and the final rule-2 read: a reset plants and commits the next canary. */
          await resetEpoch({ table: world.table, store: world.storage });
        }
      }
      return origin();
    });

    const answer = await ruleAnswer(world, ['a.ts']);
    expect(await world.storage.readFile('proj/a.ts', 'utf8')).toBe('bbbb');
    expect(answer.trusted).toEqual([]);
  });

  it('precondition: a reset between its epoch read and its rule-2 read does not answer from the stale row', async () => {
    const world = await staleRow();
    const origin = world.table.origin.bind(world.table);
    let calls = 0;
    vi.spyOn(world.table, 'origin').mockImplementation(async () => {
      calls += 1;
      const read = await origin();
      if (calls === 1) {
        /* The precondition read the epoch; a reset lands before it reads rule 2. */
        await resetEpoch({ table: world.table, store: world.storage });
      }
      return read;
    });
    const service = trustService(world);
    try {
      const receipt = await service.createRootedFileSystem('/proj').apply!({
        entries: [{ op: 'write', path: 'a.ts', data: 'cccc', ...at('aaaa') }],
      });
      expect(receipt.entries[0]).toMatchObject({ outcome: 'failed', error: { code: 'ECHANGED' } });
      await expect(world.storage.readFile('proj/a.ts', 'utf8')).resolves.toBe('bbbb');
    } finally {
      service.dispose();
    }
  });

  it('precondition: a reset between its epoch re-read and the rule-2 read under the token does not answer from the stale row', async () => {
    const world = await staleRow();
    const origin = world.table.origin.bind(world.table);
    const marks = world.table.marks.bind(world.table);
    let originsAfterMarks = -1;
    vi.spyOn(world.table, 'marks').mockImplementation(async (root) => {
      if (originsAfterMarks < 0) {
        originsAfterMarks = 0;
      }
      return marks(root);
    });
    vi.spyOn(world.table, 'origin').mockImplementation(async () => {
      if (originsAfterMarks >= 0) {
        originsAfterMarks += 1;
        if (originsAfterMarks === 2) {
          /* After the precondition's epoch re-read, before rule 2 is read under the token. */
          await resetEpoch({ table: world.table, store: world.storage });
        }
      }
      return origin();
    });
    const service = trustService(world);
    try {
      const receipt = await service.createRootedFileSystem('/proj').apply!({
        entries: [{ op: 'write', path: 'a.ts', data: 'cccc', ...at('aaaa') }],
      });
      expect(receipt.entries[0]).toMatchObject({ outcome: 'failed', error: { code: 'ECHANGED' } });
      await expect(world.storage.readFile('proj/a.ts', 'utf8')).resolves.toBe('bbbb');
    } finally {
      service.dispose();
    }
  });

  it('rule 4: a row whose size matches but whose mtime does not is not trusted', async () => {
    const world = await newTrustWorld({ policy: tauPathPolicy });
    await save(world.live, 'proj/a.ts', 'aaaa');
    const answer = await ruleAnswer(world, ['a.ts']);
    expect(answer.trusted.map(({ path }) => path)).toEqual(['a.ts']);
    /* The listing reports another mtime at the same size, as a write by a tool outside Tau would leave it. */
    const stat = world.storage.stat.bind(world.storage);
    vi.spyOn(world.storage, 'stat').mockImplementation(async (path) => {
      const found = await stat(path);
      return path === 'proj/a.ts' ? { ...found, mtimeMs: found.mtimeMs + 1000 } : found;
    });
    const again = await ruleAnswer(world, ['a.ts']);
    expect(again.untrusted).toEqual([{ path: 'a.ts', reason: 'stat' }]);
  });
});
