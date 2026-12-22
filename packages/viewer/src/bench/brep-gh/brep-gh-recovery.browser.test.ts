/**
 * Hardware bench kit (W20): the run itself under what stopped it on 2026-12-22, on SwiftShader's WebGPU. A lost
 * device, a run cut off in a row and resumed, stages run apart, and a spent budget each end in one file with every
 * row once; a frame in bands is the frame; and the shipped programs draw the mesh's faces.
 * `pnpm nx run viewer:bench:brep-gh:recovery`.
 */
// oxlint-disable no-await-in-loop -- Runs and frames follow one another on one device.

import { describe, expect, it } from 'vitest';
import {
  benchFixtures,
  benchResultsSchema,
  pixelAgreement,
  resultsFileName,
  runBrepGhBench,
} from '#bench/brep-gh/brep-gh-run.browser.test.js';
import type { BenchOptions, BenchResults, BenchStore, FrameRow } from '#bench/brep-gh/brep-gh-run.browser.test.js';
import { hardwareBounds } from '#bench/brep-gh/brep-gh-rows.browser.test.js';
import type { WorkBounds } from '#bench/brep-gh/brep-gh-rows.browser.test.js';
import { createBenchHost } from '#bench/brep-gh/brep-gh-host.browser.test.js';
import type { TableTechnique } from '#bench/brep-gh/brep-gh-host.browser.test.js';
import { meshBaselineOf } from '#bench/brep-gh/brep-gh-glb.browser.test.js';
import { committedFixtures } from '#bench/brep-gh/brep-gh-fixtures.browser.test.js';

/** A store that keeps each file whole, as the command's does on disk. */
const memoryStore = (): BenchStore & { files: Map<string, string> } => {
  const files = new Map<string, string>();
  return {
    files,
    load: async (name) => files.get(name),
    save: async (name, text) => {
      files.set(name, text);
      return [];
    },
  };
};

const small = { width: 128, height: 72 };

const optionsOf = (store: BenchStore, overrides: Partial<BenchOptions>): BenchOptions => ({
  profile: 'dry-run',
  deviceClass: 'HC5',
  size: small,
  displayIntervalMilliseconds: 16.7,
  source: committedFixtures,
  userAgent: 'recovery',
  commit: 'test',
  store,
  recoveryMilliseconds: 10,
  ...overrides,
});

const savedIn = (store: { files: Map<string, string> }): BenchResults => {
  expect(store.files.size).toBe(1);
  return benchResultsSchema.parse(JSON.parse([...store.files.values()][0]!));
};

const rowIds = (results: BenchResults): string[] =>
  [...results.h1, ...results.h3].map((row) => `${row.fixture} ${row.technique} x${row.scale}`);

describe('Bench recovery', () => {
  it(
    'should record a lost device, go on with a fresh one, and not try the row again',
    { timeout: 240_000 },
    async () => {
      const store = memoryStore();
      const run = async (onRow?: BenchOptions['onRow']): Promise<BenchResults> =>
        runBrepGhBench(optionsOf(store, { only: ['H3'], fixtures: ['bottle'], onRow }));

      const results = await run((row, host) => {
        if (row === 'H3 bottle proxy+grid8 x1') {
          host.loseDevice();
        }
      });

      expect(results.losses.map((loss) => loss.row)).toEqual(['H3 bottle proxy+grid8 x1']);
      expect(results.sessions[0]!.stopped).toBeUndefined();
      const lost = results.h3.filter((row) => row.outcome === 'device-lost');
      expect(lost.map((row) => `${row.technique} x${row.scale}`)).toEqual(['proxy+grid8 x1']);
      // The rows after it are measured on the fresh device, and none of its creations counts against A3.
      expect(results.h3.filter((row) => row.technique === 'proxy+grid32' && row.outcome === 'measured')).toHaveLength(
        2,
      );
      expect(results.a3).toEqual({ modulesAfterWarmup: 0, pipelinesAfterWarmup: 0, uncapturedErrors: [] });
      expect(savedIn(store)).toEqual(results);

      const before = rowIds(results);
      const again = await run();
      // It is reported under the name of the file it went on in.
      expect(resultsFileName(again)).toBe([...store.files.keys()][0]);
      expect(rowIds(again)).toEqual(before);
      expect(again.sessions[1]!.rows).toBe(0);
    },
  );

  it('should stop after three losses in one run with everything saved', { timeout: 240_000 }, async () => {
    const store = memoryStore();
    const results = await runBrepGhBench(
      optionsOf(store, {
        only: ['H3'],
        fixtures: ['bottle'],
        onRow: (row, host) => {
          if (row.includes('grid')) {
            host.loseDevice();
          }
        },
      }),
    );

    expect(results.losses).toHaveLength(3);
    expect(results.sessions[0]!.stopped).toContain('3 device losses');
    expect(results.pending).toContain('H3 bottle');
    expect(savedIn(store)).toEqual(results);
  });

  it('should resume a run cut off in a row, and leave out a row that never ends', { timeout: 240_000 }, async () => {
    const store = memoryStore();
    const cut = 'H1 ibeam shipped+grids x1';
    const started: string[] = [];
    const run = async (isCut: boolean): Promise<BenchResults> =>
      runBrepGhBench(
        optionsOf(store, {
          only: ['H1'],
          fixtures: ['ibeam'],
          onRow: (row) => {
            started.push(row);
            if (isCut && row === cut) {
              throw new Error('killed');
            }
          },
        }),
      );

    await expect(run(true)).rejects.toThrow('killed');
    const afterCut = savedIn(store);
    expect(afterCut.starts).toEqual({ [cut]: 1 });
    expect(rowIds(afterCut)).toEqual(['ibeam mesh x1']);

    started.length = 0;
    await expect(run(true)).rejects.toThrow('killed');
    // Only the row that was cut off: the finished ones are not measured again.
    expect(started).toEqual([cut]);

    const results = await run(false);
    expect(started).not.toContain('H1 ibeam mesh x1');
    expect(results.skipped.map((entry) => entry.measurement)).toContain(cut);
    expect(rowIds(results)).toEqual([
      'ibeam mesh x1',
      'ibeam shipped+grids x1',
      'ibeam proxy+newton x1',
      'ibeam proxy+newton x0.5',
    ]);
    expect(results.h1.find((row) => row.technique === 'shipped+grids')!.outcome).toBe('cut-off');
    expect(results.starts).toEqual({});
    expect(results.lines.declaredAt).toBe(afterCut.lines.declaredAt);
    expect(results.sessions).toHaveLength(3);
  });

  it('should read stages run apart as one run', { timeout: 240_000 }, async () => {
    const apart = memoryStore();
    for (const only of ['H7', 'H1', 'H6']) {
      await runBrepGhBench(optionsOf(apart, { only: [only], fixtures: ['hollow-box'] }));
    }
    const together = memoryStore();
    await runBrepGhBench(optionsOf(together, { only: ['H1', 'H6', 'H7'], fixtures: ['hollow-box'] }));

    const [pieces, whole] = [savedIn(apart), savedIn(together)];
    expect([...apart.files.keys()]).toEqual([...together.files.keys()]);
    expect(pieces.finished.toSorted()).toEqual(whole.finished.toSorted());
    expect(pieces.pending).toEqual(whole.pending);
    expect(pieces.pending).not.toContain('H7 hollow-box');
    expect(rowIds(pieces)).toEqual(rowIds(whole));
    expect(pieces.h6).toHaveLength(whole.h6.length);
    expect(pieces.h7).toEqual(whole.h7);
    expect(pieces.verdict).toEqual(whole.verdict);
    expect(pieces.skipped).toEqual(whole.skipped);
  });

  it('should stop at its budget before the next row and go on when run again', { timeout: 240_000 }, async () => {
    const store = memoryStore();
    const run = async (budgetMinutes: number): Promise<BenchResults> =>
      runBrepGhBench(optionsOf(store, { only: ['H1'], fixtures: ['ibeam'], budgetMinutes }));

    const spent = await run(1e-9);
    expect(spent.sessions[0]!.stopped).toContain('time budget');
    expect(spent.h1).toEqual([]);
    expect(spent.starts).toEqual({});
    const resumed = await run(10);
    expect(resumed.pending).not.toContain('H1 ibeam');
  });
});

describe('Bounded frames and the shipped programs', () => {
  it('should band, stop or leave out what a hardware session would, and say so', { timeout: 240_000 }, async () => {
    const run = async (bounds: Partial<WorkBounds>): Promise<Map<string, FrameRow>> => {
      const results = await runBrepGhBench(
        optionsOf(memoryStore(), {
          only: ['H3'],
          fixtures: ['bottle'],
          newton: true,
          bounds: { ...hardwareBounds, ...bounds },
        }),
      );
      return new Map(
        results.h3.filter((row) => row.scale === 1).map((row): [string, FrameRow] => [row.technique, row]),
      );
    };
    // On SwiftShader a Newton frame of this size takes some hundreds of milliseconds, whatever its pixels.
    const banded = await run({ submissionMilliseconds: 100, frameMilliseconds: 1e6, unsplitMilliseconds: 1e6 });
    const newton = banded.get('proxy+newton')!;
    expect(newton.method).toBe('bands');
    expect(newton.submissionsPerFrame).toBeGreaterThan(1);
    expect(newton.p95LowerBound).toBeGreaterThan(0);
    expect(banded.get('mesh')!.method).toBe('whole-frame');

    const tight = await run({ submissionMilliseconds: 100, frameMilliseconds: 150, unsplitMilliseconds: 150 });
    expect(tight.get('proxy+newton')).toMatchObject({
      outcome: 'predicted-too-long',
      method: 'not-timed',
      frames: 0,
      milliseconds: { count: 0 },
    });
    expect(tight.get('proxy+newton')!.predictedMilliseconds).toBeGreaterThan(150);
  });

  it('should draw the same pixels in bands as in one submission', { timeout: 240_000 }, async () => {
    const host = await createBenchHost({ measureCached: false });
    try {
      const { packed } = await host.loadTable(await committedFixtures.table('bottle'));
      await host.loadShipped(await committedFixtures.table('bottle'));
      const view = { azimuth: 35, elevation: 28, width: 200, height: 150, bounds: packed.info.bounds };
      const techniques: TableTechnique[] = [
        { analytic: 'proxy', freeform: 'grid', gridSize: 8 },
        { analytic: 'tiles', freeform: 'grid', gridSize: 8 },
        { analytic: 'shipped', freeform: 'grid' },
      ];
      for (const technique of techniques) {
        await host.frame('table', view, { technique });
        const whole = await host.readback(view);
        const timed = await host.frame('table', view, { technique, bands: 7 });
        const bands = await host.readback(view);

        expect(whole.id.some((id) => id !== 0)).toBe(true);
        expect(timed.submissions).toBe(7);
        expect(bands.id).toEqual(whole.id);
        expect(bands.distance).toEqual(whole.distance);
        expect(bands.rgba).toEqual(whole.rgba);
      }
      host.setSection([{ first: [1, 0, 0, 0] }]);
      const technique = techniques[0]!;
      await host.frame('table', view, { technique, caps: true });
      const whole = await host.readback(view);
      await host.frame('table', view, { technique, caps: true, bands: 5 });
      expect(await host.readback(view)).toEqual(whole);
      expect(host.errors()).toEqual([]);
    } finally {
      host.destroy();
    }
  });

  it("should draw the mesh's faces with the shipped programs on every fixture", { timeout: 600_000 }, async () => {
    const host = await createBenchHost({ measureCached: false });
    try {
      const interior: Record<string, number> = {};
      for (const fixture of new Set([...benchFixtures.h1, ...benchFixtures.h3])) {
        const { packed } = await host.loadTable(await committedFixtures.table(fixture));
        await host.loadShipped(await committedFixtures.table(fixture));
        await host.loadMesh(meshBaselineOf(await committedFixtures.glb(fixture)));
        const view = { azimuth: 35, elevation: 28, width: 320, height: 240, bounds: packed.info.bounds };
        await host.frame('table', view, { technique: { analytic: 'shipped', freeform: 'grid' } });
        const table = await host.readback(view);
        await host.frame('mesh', view);
        const agreement = pixelAgreement({ table, mesh: await host.readback(view) });
        const { tableOnly, meshOnly, otherFace } = agreement.interiorMismatch;
        interior[fixture] = tableOnly + meshOnly + otherFace;
        expect(agreement.coveredPixels).toBeGreaterThan(1000);
      }

      expect(host.errors()).toEqual([]);
      expect(Object.entries(interior).filter(([, pixels]) => pixels > 5)).toEqual([]);
    } finally {
      host.destroy();
    }
  });
});
