/* eslint-disable @typescript-eslint/naming-convention -- Environment variable names. */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { afterAll, describe, expect, it } from 'vitest';

import { reproduce, writeReport } from '#flake-repro-cli.js';
import type { RunContext } from '#flake-repro-cli.js';
import { judge, parseModes } from '#flake-repro.js';
import type { PlanOptions, Report, Row } from '#flake-repro.js';
import { seededDraw } from '#fixtures/flake-repro/seeded-draw.js';

/*
 * FQ-7's acceptance check, run for real: `repeat` on a seeded flaky fixture reports its rate within the binomial
 * interval, and `shuffle` finds a seeded polluter. The fixtures are `*.fixture.ts`, which no suite includes; the
 * Vitest configuration beside them selects them.
 */
const root = resolve(import.meta.dirname, '../..');
const fixtures = resolve(import.meta.dirname, 'fixtures/flake-repro');
const out = mkdtempSync(join(tmpdir(), 'flake-repro-'));

afterAll(() => {
  rmSync(out, { recursive: true, force: true });
});

/** The outer Vitest's own variables would make the inner one think it is a worker. */
const cleanEnv = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith('VITEST') && key !== 'NODE_OPTIONS' && key !== 'TEST'),
);

const context = (file: string, test: string, env: Record<string, string> = {}): RunContext => ({
  root,
  identity: { project: 'fixture', target: 'test', file: resolve(fixtures, file), test },
  launcher: { cwd: fixtures, args: ['--config', 'vitest.config.ts'], filters: [], env: {}, prepare: [] },
  env: { ...cleanEnv, ...env },
  vitest: resolve(root, 'node_modules/.bin/vitest'),
  out,
  deadline: Date.now() + 5 * 60_000,
  attemptTimeout: 60_000,
});

const options = (file: string, test: string, seed: number): PlanOptions & { probeSeeds: number } => ({
  seed,
  file: resolve(fixtures, file),
  test,
  vitestMajor: 5,
  copies: 2,
  faketimeLibrary: undefined,
  taskset: false,
  netPreload: join(out, 'net-preload.mjs'),
  netLatency: 10,
  heapMb: 256,
  year: 2026,
  projectFilters: [],
  probeSeeds: 6,
});

const quiet = (): undefined => undefined;

describe('flake-repro against seeded fixtures', () => {
  it('reports a seeded flake rate within its binomial interval under repeat', { timeout: 180_000 }, async () => {
    const rate = 0.3;
    const attempts = 12;
    const seed = 7;
    const test = 'passes unless its seed draws under the rate';
    const { rows, truncated } = await reproduce(
      context('seeded-flake.fixture.ts', test, { FLAKE_FIXTURE_RATE: String(rate) }),
      {
        variants: parseModes('repeat'),
        attempts,
        options: options('seeded-flake.fixture.ts', test, seed),
        log: quiet,
      },
    );
    const expected = Array.from({ length: attempts }, (_, index) => seed + index).filter(
      (value) => seededDraw(value) < rate,
    );
    expect(expected.length).toBeGreaterThan(0);
    const [row] = rows;
    expect(truncated).toBe(false);
    expect(row).toMatchObject({ mode: 'repeat', variant: 'alone', attempts, failures: expected.length });
    expect(row?.failingSeeds).toEqual(expected);
    expect(row?.wilson.lower).toBeLessThanOrEqual(rate);
    expect(row?.wilson.upper).toBeGreaterThanOrEqual(rate);
    expect(row?.exact.lower).toBeLessThanOrEqual(rate);
    expect(row?.exact.upper).toBeGreaterThanOrEqual(rate);
  });

  it('finds the seeded polluter under shuffle, and nothing under repeat', { timeout: 180_000 }, async () => {
    const test = 'order > victim';
    const { rows } = await reproduce(context('polluter.fixture.ts', test), {
      variants: parseModes('repeat,shuffle:file'),
      attempts: 4,
      options: options('polluter.fixture.ts', test, 1),
      log: quiet,
    });
    const [repeat, shuffle] = rows;
    expect(repeat).toMatchObject({ mode: 'repeat', failures: 0, attempts: 4 });
    expect(shuffle?.failures).toBeGreaterThan(0);
    expect(shuffle?.polluter).toMatchObject({ polluter: 'order > polluter' });
  });

  /** Judge a run, write its report under `out/<name>` as the CLI does, and return the code and the written report. */
  const finish = async (
    name: string,
    test: string,
    run: { rows: Row[]; truncated: boolean; missing?: Parameters<typeof judge>[1]['missing'] },
  ): Promise<{ code: number; report: Report; summary: string; printed: Array<['stdout' | 'stderr', string]> }> => {
    const { verdict, invalid } = judge(run.rows, { test, ...(run.missing ? { missing: run.missing } : {}) });
    const directory = join(out, name);
    const printed: Array<['stdout' | 'stderr', string]> = [];
    const summaryPath = join(out, `${name}.md`);
    const code = await writeReport(
      {
        schema: 'flake-repro/1',
        identity: { project: 'fixture', target: 'test', file: 'polluter.fixture.ts', test },
        ref: undefined,
        sha: undefined,
        seed: 1,
        attemptsPerVariant: 2,
        startedAt: '',
        finishedAt: '',
        minutes: 0,
        launcher: { cwd: '.', command: ['vitest'], prepare: [] },
        environment: {},
        rows: run.rows,
        verdict,
        ...(invalid ? { invalid } : {}),
        truncated: run.truncated,
      },
      { out: directory, summary: summaryPath, print: (line, stream) => printed.push([stream, line]) },
    );
    return {
      code,
      report: JSON.parse(readFileSync(join(directory, 'report.json'), 'utf8')) as Report,
      summary: readFileSync(summaryPath, 'utf8'),
      printed,
    };
  };

  it('writes an invalid report and exits 1 for titles joined by spaces under suite', { timeout: 120_000 }, async () => {
    // The json reporter's `fullName` form, not the ' > ' form the harness matches: the silent false negative of F8.
    const test = 'order victim';
    const run = await reproduce(context('polluter.fixture.ts', test), {
      variants: parseModes('suite'),
      attempts: 2,
      options: options('polluter.fixture.ts', test, 1),
      log: quiet,
    });
    expect(run.missing).toMatchObject({ variant: { mode: 'suite', variant: 'file' }, index: 0 });
    // The run stops at the first attempt that ran no such test.
    expect(run.rows.map((row) => row.outcomes)).toEqual([{ missing: 1 }, {}]);
    const { code, report, summary, printed } = await finish('wrong-join', test, run);
    expect(code).toBe(1);
    expect(printed).toContainEqual([
      'stderr',
      '::error title=Flake reproduction invalid::test not found; see the job summary',
    ]);
    expect(report.verdict).toBe('invalid');
    expect(report.invalid).toMatchObject({ reason: 'test not found', searched: test, variant: 'suite:file' });
    expect(report.invalid?.diagnosis?.contains).toContain('order > victim');
    expect(summary).toContain('## Flake reproduction: invalid: test not found');
    expect(summary).toContain('for the test "order victim"');
    expect(summary).toContain('- "order > victim"');
  });

  it('keeps the verdict of a correct name under suite', { timeout: 180_000 }, async () => {
    const test = 'order > victim';
    const run = await reproduce(context('polluter.fixture.ts', test), {
      variants: parseModes('suite'),
      attempts: 2,
      options: options('polluter.fixture.ts', test, 1),
      log: quiet,
    });
    expect(run.missing).toBeUndefined();
    expect(run.rows).toMatchObject([
      { variant: 'file', attempts: 2, failures: 0 },
      { variant: 'project', attempts: 2, failures: 0 },
    ]);
    const { code, report, printed } = await finish('correct-name', test, run);
    expect(code).toBe(0);
    expect(printed.map(([stream]) => stream)).toEqual(['stdout']);
    expect(report.verdict).toBe('not-reproduced');
    expect(report.invalid).toBeUndefined();
  });

  it('stops at an identity that names no test under repeat', { timeout: 60_000 }, async () => {
    const run = await reproduce(context('polluter.fixture.ts', 'no such test'), {
      variants: parseModes('repeat'),
      attempts: 2,
      options: options('polluter.fixture.ts', 'no such test', 1),
      log: quiet,
    });
    expect(run.rows[0]?.outcomes).toEqual({ missing: 1 });
    expect(judge(run.rows, { test: 'no such test', ...(run.missing ? { missing: run.missing } : {}) }).verdict).toBe(
      'invalid',
    );
  });
});
