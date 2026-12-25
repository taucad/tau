/**
 * Hardware bench kit (W20): the run itself under what stopped it on 2026-12-22, on SwiftShader's WebGPU. A lost
 * device, a hung submission, a run cut off in a row and resumed, stages run apart, and a spent budget each end in one file with every
 * row once; a frame in bands is the frame; and the shipped programs draw the mesh's faces.
 * `pnpm nx run viewer:bench:brep-gh:recovery`.
 */
// oxlint-disable no-await-in-loop -- Runs and frames follow one another on one device.
// oxlint-disable no-bitwise -- Ids are bit fields.

import { describe, expect, it } from 'vitest';
import {
  benchFixtures,
  benchResultsSchema,
  errorLines,
  pixelAgreement,
  resultsFileName,
  runBrepGhBench,
  runProblems,
} from '#bench/brep-gh/brep-gh-run.browser.test.js';
import type { BenchOptions, BenchResults, BenchStore, FrameRow } from '#bench/brep-gh/brep-gh-run.browser.test.js';
import { dryBounds, hardwareBounds } from '#bench/brep-gh/brep-gh-rows.browser.test.js';
import type { WorkBounds } from '#bench/brep-gh/brep-gh-rows.browser.test.js';
import { createBenchHost } from '#bench/brep-gh/brep-gh-host.browser.test.js';
import type { BenchHost, TableTechnique } from '#bench/brep-gh/brep-gh-host.browser.test.js';
import { leftOutRows, resultsVersion, stoppedByHand } from '#bench/brep-gh/brep-gh-resume.js';
import type { BenchMemory, RowState } from '#bench/brep-gh/brep-gh-resume.js';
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

/** The results files of a store, without the adapter's memory. */
const resultsIn = (store: { files: Map<string, string> }): string[] =>
  [...store.files.keys()].filter((name) => !name.startsWith('brep-gh-memory-'));

const memoryIn = (store: { files: Map<string, string> }): BenchMemory => {
  const name = [...store.files.keys()].find((file) => file.startsWith('brep-gh-memory-'));
  return JSON.parse(store.files.get(name!)!) as BenchMemory;
};

/** Leaves a store as Ctrl-C does. */
const stopByHand = (store: { files: Map<string, string> }): void => {
  for (const [name, text] of store.files) {
    store.files.set(name, stoppedByHand(text));
  }
};

const savedIn = (store: { files: Map<string, string> }): BenchResults => {
  expect(resultsIn(store)).toHaveLength(1);
  return benchResultsSchema.parse(JSON.parse(store.files.get(resultsIn(store)[0]!)!));
};

const rowIds = (results: BenchResults): string[] =>
  [...results.gate, ...results.h3].map((row) => `${row.fixture} ${row.run} ${row.view} ${row.technique} x${row.scale}`);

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
        1,
      );
      expect(results.a3).toEqual({ modulesAfterWarmup: 0, pipelinesAfterWarmup: 0 });
      expect(savedIn(store)).toEqual(results);

      const before = rowIds(results);
      const again = await run();
      // It is reported under the name of the file it went on in.
      expect(resultsFileName(again)).toBe(resultsIn(store)[0]);
      expect(rowIds(again)).toEqual(before);
      expect(again.sessions[1]!.rows).toBe(0);
    },
  );

  it('should treat a hung submission as a lost device and go on', { timeout: 240_000 }, async () => {
    const store = memoryStore();
    const results = await runBrepGhBench(
      optionsOf(store, {
        only: ['H3'],
        fixtures: ['bottle'],
        bounds: { ...dryBounds, hungMilliseconds: 20_000 },
        onRow: (row, host) => {
          if (row === 'H3 bottle proxy+grid8 x1') {
            host.hang();
          }
        },
      }),
    );

    expect(results.losses).toMatchObject([
      { row: 'H3 bottle proxy+grid8 x1', reason: 'hung', message: 'the GPU did not answer a submission in 20 s' },
    ]);
    expect(results.h3.map((row) => [row.technique, row.outcome])).toEqual([
      ['proxy+grid8', 'device-lost'],
      ['proxy+grid16', 'measured'],
      ['proxy+grid32', 'measured'],
    ]);
    expect(results.errors).toEqual([]);
    expect(savedIn(store)).toEqual(results);
  });

  it(
    'should draw a table that lost the device no more in either run, and leave it open',
    { timeout: 240_000 },
    async () => {
      const results = await runBrepGhBench(
        optionsOf(memoryStore(), {
          only: ['GH2'],
          fixtures: ['ibeam', 'hollow-box'],
          onRow: (row, host) => {
            if (row === 'GH2 run 1 ibeam shipped+grids x1') {
              host.loseDevice();
            }
          },
        }),
      );

      const shipped = (fixture: string): FrameRow[] =>
        results.gate.filter((row) => row.fixture === fixture && row.technique === 'shipped+grids');
      expect(shipped('ibeam').map((row) => row.outcome)).toEqual(['device-lost']);
      expect(shipped('hollow-box').map((row) => [row.run, row.view, row.scale])).toEqual(
        [1, 2].flatMap((run) => ['framed', 'half'].flatMap((view) => [1, 0.71].map((scale) => [run, view, scale]))),
      );
      expect(shipped('hollow-box').every((row) => (row.staticCost?.faces ?? 0) > 0)).toBe(true);
      expect(results.tables.find((table) => table.fixture === 'ibeam')?.standing).toBe('open');
      expect(results.a3).toEqual({ modulesAfterWarmup: 0, pipelinesAfterWarmup: 0 });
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

  it(
    'should leave out the row a run ended in, in every stage, and draw it last when asked',
    { timeout: 240_000 },
    async () => {
      const store = memoryStore();
      const cut = 'GH2 run 1 ibeam shipped+grids x1';
      const started: string[] = [];
      const run = async (isCut: boolean, overrides: Partial<BenchOptions> = {}): Promise<BenchResults> => {
        started.length = 0;
        return runBrepGhBench(
          optionsOf(store, {
            only: ['GH2', 'H7'],
            fixtures: ['ibeam', 'hollow-box'],
            onRow: (row) => {
              started.push(row);
              if (isCut && row === cut) {
                throw new Error('killed');
              }
            },
            ...overrides,
          }),
        );
      };

      await expect(run(true)).rejects.toThrow('killed');
      const afterCut = savedIn(store);
      expect(afterCut.rows[cut]).toMatchObject({ state: 'drawing', from: 'new' });
      expect(rowIds(afterCut).filter((id) => id.startsWith('ibeam'))).toEqual([]);

      // The run would throw again if it drew the row, first or at all.
      const results = await run(true);
      expect(started.some((row) => row.includes('ibeam') && !/curve tests|mesh/u.test(row))).toBe(false);
      expect(started).toContain('H7 hollow-box v2');
      expect(results.gate.filter((row) => row.outcome === 'cut-off')).toMatchObject([
        { fixture: 'ibeam', technique: 'shipped+grids', scale: 1, run: 1 },
      ]);
      expect(results.rows[cut]?.state).toBe('crashed');
      const behind = leftOutRows(results.rows).filter((row) => row.by === cut);
      expect(behind.every((row) => row.state === 'blocked')).toBe(true);
      expect(behind.map((row) => row.id)).toEqual([
        'GH2 run 1 ibeam half shipped+grids x1',
        'H7 ibeam v1',
        'H7 ibeam v2',
        'GH2 run 2 ibeam shipped+grids x1',
        'GH2 run 2 ibeam half shipped+grids x1',
      ]);
      expect(results.lines.declaredAt).toBe(afterCut.lines.declaredAt);

      await run(false);
      expect(started).toEqual([]);
      // Asked for, with a stage not run yet: that stage first. The row takes the run down again.
      await expect(run(true, { only: ['GH2', 'H7', 'H6'], fixtures: ['ibeam'], retry: true })).rejects.toThrow(
        'killed',
      );
      expect(started).toEqual(['H6 ibeam drags', cut]);
      await run(true, { fixtures: ['ibeam'] });
      expect(started).toEqual([]);

      const again = await run(false, { retry: true });
      expect(started[0]).toBe(cut);
      expect(leftOutRows(again.rows)).toEqual([]);
      const shipped = again.gate.filter((row) => row.fixture === 'ibeam' && row.technique === 'shipped+grids');
      expect(shipped).toHaveLength(8);
      expect(shipped.every((row) => row.outcome === 'measured')).toBe(true);
      expect(again.h7.rows.filter((row) => row.fixture === 'ibeam')).toHaveLength(2);
      expect(savedIn(store)).toEqual(again);
    },
  );

  it('should retire a technique that loses the device when drawn again', { timeout: 240_000 }, async () => {
    const store = memoryStore();
    const cut = 'GH2 run 1 ibeam shipped+grids x1';
    const started: string[] = [];
    const run = async (onCut: (host: BenchHost) => void, retry = false): Promise<BenchResults> => {
      started.length = 0;
      return runBrepGhBench(
        optionsOf(store, {
          only: ['GH2', 'H7'],
          fixtures: ['ibeam'],
          retry,
          onRow: (row, host) => {
            started.push(row);
            if (row === cut) {
              onCut(host);
            }
          },
        }),
      );
    };
    const crash = (): void => {
      throw new Error('killed');
    };

    await expect(run(crash)).rejects.toThrow('killed');
    await run(crash);
    const again = await run((host) => {
      host.loseDevice();
    }, true);

    // The other rows the crash left out are not drawn after the loss, though they were asked for.
    expect(started).toEqual([cut]);
    expect(again.gate.filter((row) => row.technique === 'shipped+grids').map((row) => row.outcome)).toEqual([
      'device-lost',
    ]);
    expect(again.h7.rows).toEqual([]);
    const leftOut = leftOutRows(again.rows);
    expect(leftOut).toHaveLength(6);
    expect(leftOut.map((row) => row.state).toSorted()).toEqual([
      ...Array.from({ length: 5 }, () => 'blocked'),
      'device-lost',
    ]);
    expect(leftOut.some((row) => row.isRetried)).toBe(false);
    await run(crash, true);
    expect(started).toEqual([]);
  });

  it(
    'should leave out a row that crashes in the retry pass after another one passed',
    { timeout: 240_000 },
    async () => {
      const store = memoryStore();
      const [first, second] = ['GH2 run 1 ibeam shipped+grids x1', 'GH2 run 1 ibeam half shipped+grids x1'];
      const started: string[] = [];
      const run = async (crashing: string | undefined, retry = false): Promise<BenchResults> => {
        started.length = 0;
        return runBrepGhBench(
          optionsOf(store, {
            only: ['GH2', 'H7', 'H2'],
            fixtures: ['ibeam'],
            retry,
            onRow: (row) => {
              started.push(row);
              if (row === crashing) {
                throw new Error('killed');
              }
            },
          }),
        );
      };

      await expect(run(first)).rejects.toThrow('killed');
      await run(undefined);
      await expect(run(second, true)).rejects.toThrow('killed');
      expect(started.at(-1)).toBe(second);
      expect(savedIn(store).rows[second]).toMatchObject({ state: 'drawing', from: 'blocked' });

      // The ordinary run draws nothing of that technique: not the row, not what the first crash left out.
      const plain = await run(undefined);
      expect(started).toEqual([]);
      expect(plain.rows[first]?.state).toBe('done');
      expect(plain.rows[second]?.state).toBe('crashed');
      expect(plain.gate.filter((row) => row.outcome !== 'measured')).toMatchObject([
        { technique: 'shipped+grids', view: 'half', run: 1, scale: 1, outcome: 'cut-off' },
      ]);
      const settled = await run(undefined, true);
      expect(started[0]).toBe(second);
      expect(leftOutRows(settled.rows)).toEqual([]);
      expect(settled.gate.every((row) => row.outcome === 'measured')).toBe(true);
    },
  );

  it(
    'should draw a row the operator stopped once more, and leave it out after the second',
    { timeout: 240_000 },
    async () => {
      const store = memoryStore();
      const cut = 'GH2 run 1 ibeam shipped+grids x1';
      const started: string[] = [];
      const run = async (isStopped: boolean): Promise<BenchResults> => {
        started.length = 0;
        return runBrepGhBench(
          optionsOf(store, {
            only: ['GH2'],
            fixtures: ['ibeam'],
            onRow: (row) => {
              started.push(row);
              if (isStopped && row === cut) {
                stopByHand(store);
                throw new Error('stopped');
              }
            },
          }),
        );
      };

      await expect(run(true)).rejects.toThrow('stopped');
      await expect(run(true)).rejects.toThrow('stopped');
      expect(started).toEqual([cut]);
      expect(savedIn(store).rows[cut]?.state).toBe('stopped-twice');
      const results = await run(false);
      expect(started).not.toContain(cut);
      expect(results.rows[cut]?.reason).toBe('stopped by hand twice in this row');
      expect(results.gate.find((row) => row.technique === 'shipped+grids')?.outcome).toBe('cut-off');
    },
  );

  type Cut = {
    /** What happens to the row. */
    end: 'nothing' | 'loss' | 'error' | 'limit';
    /** The wait the run ends in, and how. */
    wait: 'work' | 'loss' | 'opening';
    how: 'Ctrl-C' | 'a crash';
    state: RowState;
  };
  const cuts = (['Ctrl-C', 'a crash'] as const).flatMap((how): Cut[] => [
    { end: 'loss', wait: 'loss', how, state: 'device-lost' },
    { end: 'loss', wait: 'opening', how, state: 'device-lost' },
    { end: 'error', wait: 'work', how, state: 'gpu-error' },
    { end: 'limit', wait: 'work', how, state: 'over-time' },
    // Only the rest after its work says that a row is done.
    { end: 'nothing', wait: 'work', how, state: how === 'Ctrl-C' ? 'stopped' : 'crashed' },
  ]);
  it.each(cuts)(
    'should know how a row ended ($end) when $how ends the run in the wait after it ($wait)',
    { timeout: 240_000 },
    async ({ end, wait, how, state }) => {
      const store = memoryStore();
      const cut = 'H3 bottle proxy+grid8 x1';
      let current = '';
      const base: Partial<BenchOptions> = {
        only: ['H3'],
        fixtures: ['bottle'],
        ...(end === 'limit' ? { bounds: { ...dryBounds, rowLimitMilliseconds: 0 } } : {}),
      };
      const run = runBrepGhBench(
        optionsOf(store, {
          ...base,
          onRow: (row, host) => {
            current = row;
            if (row === cut && end === 'loss') {
              host.loseDevice();
            } else if (row === cut && end === 'error') {
              host.raiseError();
            }
          },
          onWait: (after) => {
            if (current === cut && after === wait) {
              throw new Error('killed');
            }
          },
        }),
      );
      await expect(run).rejects.toThrow('killed');
      if (how === 'Ctrl-C') {
        stopByHand(store);
      }

      const started: string[] = [];
      const next = await runBrepGhBench(optionsOf(store, { ...base, onRow: (row) => started.push(row) }));
      const isDrawnAgain = state === 'stopped';
      expect(started.includes(cut)).toBe(isDrawnAgain);
      expect(next.rows[cut]?.state).toBe(isDrawnAgain ? 'done' : state);
      expect(next.losses).toHaveLength(end === 'loss' ? 1 : 0);
      expect(next.errors).toHaveLength(end === 'error' ? 1 : 0);
      const isKept = state === 'device-lost' || state === 'crashed';
      expect(Object.values(memoryIn(store).rows).map((row) => row.state)).toEqual(isKept ? [state] : []);
    },
  );

  it(
    'should leave out under another commit and browser what crashed or lost the device on this adapter',
    { timeout: 240_000 },
    async () => {
      const store = memoryStore();
      const [crashing, losing] = ['H3 bottle proxy+grid8 x1', 'H3 bottle proxy+grid16 x1'];
      const started: string[] = [];
      const run = async (overrides: Partial<BenchOptions> = {}): Promise<BenchResults> => {
        started.length = 0;
        return runBrepGhBench(
          optionsOf(store, { only: ['H3'], fixtures: ['bottle'], onRow: (row) => started.push(row), ...overrides }),
        );
      };
      const crash = run({
        onRow: (row) => {
          if (row === crashing) {
            throw new Error('killed');
          }
        },
      });
      await expect(crash).rejects.toThrow('killed');

      // The next run is another commit's: the file that says `drawing` is never opened again.
      const pulled = { commit: 'pulled', userAgent: 'Mozilla/5.0 Chrome/999.0.0.0' };
      const second = await run({
        ...pulled,
        onRow: (row, host) => {
          started.push(row);
          if (row === losing) {
            host.loseDevice();
          }
        },
      });
      expect(resultsIn(store)).toHaveLength(2);
      expect(started).toEqual(['H3 bottle workload', losing, 'H3 bottle proxy+grid32 x1']);
      expect(second.rows[crashing]).toMatchObject({ state: 'blocked', by: `${crashing} (commit test, recovery)` });
      expect(second.verdict.reasons.join('\n')).toContain(`${crashing} (commit test, recovery): left out: a run ended`);

      const third = await run({ commit: 'third', retry: true });
      expect(started).toEqual(['H3 bottle workload', 'H3 bottle proxy+grid32 x1', crashing]);
      expect(leftOutRows(third.rows).map(({ id, state, isRetried }) => [id, state, isRetried])).toEqual([
        [losing, 'blocked', false],
        [`${losing} (commit pulled, Chrome/999.0.0.0)`, 'device-lost', false],
      ]);
      // Drawn to its end, the crashed row is no longer kept back; the lost one is.
      expect(Object.values(memoryIn(store).rows)).toMatchObject([
        { fixture: 'bottle', techniques: ['proxy+grid16'], state: 'device-lost' },
      ]);
      await run({ commit: 'fourth' });
      expect(started).toEqual(['H3 bottle workload', crashing, 'H3 bottle proxy+grid32 x1']);
    },
  );

  it("should say plainly that a file is another version's, and leave it alone", { timeout: 240_000 }, async () => {
    const store = memoryStore();
    const run = async (): Promise<BenchResults> =>
      runBrepGhBench(optionsOf(store, { only: ['H7'], fixtures: ['hollow-box'], budgetMinutes: 1e-9 }));
    await run();
    for (const [name, text] of new Map(store.files)) {
      const version = resultsVersion - 1;
      const old = JSON.stringify({ ...(JSON.parse(text) as Record<string, unknown>), version });
      store.files.set(name, old);
      await expect(run()).rejects.toThrow(
        `The bench does not start: ${name} is from another version of the bench (file version ${version}`,
      );
      expect(store.files.get(name)).toBe(old);
      store.files.set(name, text);
    }
  });

  it('should draw a technique that lost the device on a fixture in no stage again', { timeout: 240_000 }, async () => {
    const drawn: string[] = [];
    let isLost = false;
    const results = await runBrepGhBench(
      optionsOf(memoryStore(), {
        only: ['GH2', 'H7', 'H4', 'H3'],
        fixtures: ['helical-gear', 'ibeam'],
        onRow: (row, host) => {
          if (row === 'GH2 run 1 helical-gear shipped+grids x1') {
            host.loseDevice();
            isLost = true;
          }
          drawn.push(`# ${row}`);
        },
        onDraw: (technique) => {
          if (isLost && drawn.findLast((entry) => entry.startsWith('#'))!.includes('helical-gear')) {
            drawn.push(technique);
          }
        },
      }),
    );

    expect(results.losses).toHaveLength(1);
    expect(drawn.filter((entry) => entry === 'shipped+grids')).toEqual([]);
    // What did not lose it is still drawn there.
    expect(drawn).toContain('mesh');
    expect(drawn).toContain('proxy+grid8');
    expect(leftOutRows(results.rows).map((row) => row.id)).toEqual([
      'GH2 run 1 helical-gear shipped+grids x1',
      'GH2 run 1 helical-gear half shipped+grids x1',
      'H7 helical-gear v1',
      'H7 helical-gear v2',
      'GH2 run 2 helical-gear shipped+grids x1',
      'GH2 run 2 helical-gear half shipped+grids x1',
      'H4 helical-gear (z = centre) cut',
      'H3 helical-gear workload',
    ]);
    expect(results.h7.rows.map((row) => row.fixture)).toEqual(['ibeam', 'ibeam']);
  });

  it('should hold an uncaptured error against its row, and go on and resume', { timeout: 240_000 }, async () => {
    const store = memoryStore();
    const run = async (overrides: Partial<BenchOptions> = {}): Promise<BenchResults> =>
      runBrepGhBench(optionsOf(store, { only: ['GH2', 'H7'], fixtures: ['ibeam'], ...overrides }));
    const failing = ['GH2 run 1 ibeam shipped+grids x1', 'H7 ibeam v1'];

    const results = await run({
      onRow: (row, host) => {
        if (failing.includes(row)) {
          host.raiseError();
        }
      },
    });
    expect(results.errors.map(({ row }) => row)).toEqual(failing);
    expect(results.gate.filter((row) => row.outcome !== 'measured')).toMatchObject([
      { run: 1, view: 'framed', scale: 1, technique: 'shipped+grids', outcome: 'gpu-error' },
    ]);
    expect(results.h7.rows.map((row) => row.view)).toEqual(['v2']);
    expect(runProblems(results)).toEqual([]);

    const resumed = await run();
    expect(resumed.sessions[1]!.rows).toBe(0);
    expect(errorLines(resumed, resumed.sessions[1]!.startedAt)).toEqual([]);
    // An error in the retry pass leaves its row out again, and the rows before it stand.
    const still = await run({
      retry: true,
      onRow: (row, host) => {
        if (row === failing[1]) {
          host.raiseError();
        }
      },
    });
    expect(leftOutRows(still.rows)).toMatchObject([{ id: failing[1], state: 'gpu-error', isRetried: true }]);
    expect(still.h7.rows.map((row) => row.view)).toEqual(['v2']);
    const again = await run({ retry: true });
    expect(again.gate.every((row) => row.outcome === 'measured')).toBe(true);
    expect(again.h7.rows).toHaveLength(2);
    expect(again.gate).toHaveLength(results.gate.length);
  });

  it('should bound the time of every row, of the correctness frames too', { timeout: 240_000 }, async () => {
    const run = async (
      bounds: Partial<WorkBounds>,
      store = memoryStore(),
      overrides: Partial<BenchOptions> = {},
    ): Promise<BenchResults> =>
      runBrepGhBench(
        optionsOf(store, {
          only: ['GH2', 'H7', 'H4', 'H6', 'H2'],
          fixtures: ['drinking-glass'],
          bounds: { ...dryBounds, ...bounds },
          ...overrides,
        }),
      );

    // No frame may be expected to take a hundredth of a millisecond: nothing is drawn at its full size.
    const predicted = await run({ frameMilliseconds: 0.01, unsplitMilliseconds: 0.01 });
    expect([predicted.h7.rows, predicted.h6, predicted.h4, predicted.workload, predicted.tiles]).toEqual([
      [],
      [],
      [],
      [],
      [],
    ]);
    expect(predicted.rows['H7 drinking-glass v1']?.reason).toMatch(/^a frame of about \d+ ms is expected/u);
    // A row already over its time starts no further frame, and the run goes on to its end.
    const store = memoryStore();
    const late = await run({ rowLimitMilliseconds: 0 }, store);
    expect(late.h7.rows).toEqual([]);
    expect(late.gate.every((row) => row.outcome === 'stopped-row-time' && row.frames === 0)).toBe(true);
    expect(late.sessions[0]!.stopped).toBeUndefined();
    // Every row over its time is drawn again when asked, and only then.
    const started: string[] = [];
    const onRow = (row: string): void => {
      started.push(row);
    };
    await run({ rowLimitMilliseconds: 0 }, store, { onRow });
    expect(started).toEqual([]);
    await run({ rowLimitMilliseconds: 0 }, store, { onRow, retry: true });
    expect(started).toContain('H7 drinking-glass v1');
    expect(leftOutRows(late.rows).filter(({ isRetried }) => !isRetried)).toEqual([]);
  });

  it('should draw the hierarchy trace only when asked', { timeout: 240_000 }, async () => {
    const drawnBy = async (hierarchy: boolean): Promise<Set<string>> => {
      const drawn = new Set<string>();
      const results = await runBrepGhBench(
        optionsOf(memoryStore(), {
          fixtures: ['hollow-box'],
          hierarchy,
          onDraw: (technique) => {
            drawn.add(technique);
          },
        }),
      );
      expect(results.tiles).toMatchObject([{ fixture: 'hollow-box', idPixelsDiffer: 0 }]);
      return drawn;
    };

    expect([...(await drawnBy(false))].toSorted()).toEqual(['mesh', 'proxy+grid16', 'shipped+grids', 'tiles+grid16']);
    expect(await drawnBy(true)).toContain('hierarchy+grid16');
  });

  it('should read stages run apart as one run', { timeout: 240_000 }, async () => {
    const apart = memoryStore();
    for (const only of ['H7', 'GH2', 'H6']) {
      await runBrepGhBench(optionsOf(apart, { only: [only], fixtures: ['hollow-box'] }));
    }
    const together = memoryStore();
    await runBrepGhBench(optionsOf(together, { only: ['GH2', 'H6', 'H7'], fixtures: ['hollow-box'] }));

    const [pieces, whole] = [savedIn(apart), savedIn(together)];
    expect(resultsIn(apart)).toEqual(resultsIn(together));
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
      runBrepGhBench(optionsOf(store, { only: ['GH2'], fixtures: ['ibeam'], budgetMinutes }));

    const spent = await run(1e-9);
    expect(spent.sessions[0]!.stopped).toContain('time budget');
    expect(spent.gate).toEqual([]);
    expect(spent.rows).toEqual({});
    const resumed = await run(10);
    expect(resumed.pending).not.toContain('GH2 run 1 ibeam');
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
    // Bounds as shares of this machine's own time: how fast it is, and what else runs on it, do not matter.
    const whole = await run(dryBounds);
    const milliseconds = whole.get('proxy+newton')!.milliseconds.median!;
    expect(whole.get('proxy+newton')!.method).toBe('whole-frame');
    const submissionMilliseconds = milliseconds / 3;
    const banded = await run({ submissionMilliseconds, frameMilliseconds: 1e6, unsplitMilliseconds: 1e6 });
    const newton = banded.get('proxy+newton')!;
    expect(newton.method).toBe('bands');
    expect(newton.submissionsPerFrame).toBeGreaterThan(1);
    expect(newton.p95LowerBound).toBeGreaterThan(0);

    const most = milliseconds / 2;
    const tight = await run({ submissionMilliseconds, frameMilliseconds: most, unsplitMilliseconds: most });
    expect(tight.get('proxy+newton')).toMatchObject({
      outcome: 'predicted-too-long',
      method: 'not-timed',
      frames: 0,
      milliseconds: { count: 0 },
    });
    expect(tight.get('proxy+newton')!.predictedMilliseconds).toBeGreaterThan(most);
  });

  it('should draw the same pixels in bands as in one submission', { timeout: 240_000 }, async () => {
    // Here and below, the dry run's limit: a software adapter on a busy machine is slow, not hung.
    const host = await createBenchHost({ measureCached: false, hungMilliseconds: dryBounds.hungMilliseconds });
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
      for (const technique of [techniques[0]!, techniques[2]!]) {
        await host.frame('table', view, { technique, caps: true });
        const whole = await host.readback(view);
        await host.frame('table', view, { technique, caps: true, bands: 5 });
        expect(await host.readback(view)).toEqual(whole);
      }
      expect(host.errors()).toEqual([]);
    } finally {
      host.destroy();
    }
  });

  it('should cap a cut as the mesh does, in a check frame too', { timeout: 240_000 }, async () => {
    const host = await createBenchHost({ measureCached: false, hungMilliseconds: dryBounds.hungMilliseconds });
    try {
      const { packed } = await host.loadTable(await committedFixtures.table('six-axis-arm'));
      await host.loadShipped(await committedFixtures.table('six-axis-arm'));
      await host.loadMesh(meshBaselineOf(await committedFixtures.glb('six-axis-arm')));
      const { bounds } = packed.info;
      const view = { azimuth: 35, elevation: 28, width: 640, height: 480, bounds };
      host.setSection([{ first: [0, 0, 1, (bounds[2]! + bounds[5]!) / 2] }]);
      const capsOf = async (which: 'table' | 'mesh', check: boolean): Promise<boolean[]> => {
        const technique: TableTechnique = { analytic: 'shipped', freeform: 'grid' };
        await host.frame(which, view, { technique, caps: true, check });
        const { id } = await host.readback(view);
        return Array.from(id, (value) => (value & 0x80_00_00_00) !== 0);
      };
      const mesh = await capsOf('mesh', false);
      const pixels = mesh.filter(Boolean).length;

      expect(pixels).toBeGreaterThan(1000);
      for (const check of [false, true]) {
        const table = await capsOf('table', check);
        expect(table.filter((isCap, index) => isCap !== mesh[index]).length).toBeLessThan(pixels / 50);
      }
      expect(host.errors()).toEqual([]);
    } finally {
      host.destroy();
    }
  });

  it("should draw the mesh's faces with the shipped programs on every fixture", { timeout: 600_000 }, async () => {
    const host = await createBenchHost({ measureCached: false, hungMilliseconds: dryBounds.hungMilliseconds });
    try {
      const interior: Record<string, number> = {};
      for (const fixture of benchFixtures.gate) {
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
