/**
 * Compare the timing-budget specs' samples with their rolling baseline (CI decomposition ruling D-DC17; ring 2 of the
 * CI flake strategy reset, Brain `research/ci-flake-strategy-reset-blueprint.md`, WP5).
 *
 * `e2e-nightly.yml` runs each spec of `ui-e2e test:e2e:timing-budgets` as its own job, `metadata.samples` times, and
 * keeps each sample's Vitest JSON report. This reads them all and, per spec, counts the samples that passed and takes
 * the median wall time. The baseline of a spec is the median of the medians the last {@link baselineRuns} scheduled
 * nightlies on `main` recorded in their `timing-budget-summary` artifact; a spec whose median is more than
 * {@link slowerBy} above it is marked slower, one under it by as much faster. A runner that is slow for a night moves
 * every spec together, so the comparison is read across the table, not as a verdict on one spec. The report gates
 * nothing: the spec jobs are red when most of their samples failed.
 *
 * Usage: node scripts/src/timing-budget-report.ts --reports <dir> --out <summary.json> [--summary <file>]
 * Env: GITHUB_TOKEN, GITHUB_REPOSITORY (`owner/name`), GITHUB_RUN_ID (left out of the baseline).
 * Exit codes: 0 the report was written (a baseline that cannot be read reads as none); 1 the samples cannot be read;
 * 2 usage.
 */
import { execFileSync } from 'node:child_process';
import { appendFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

import { client, listRuns } from '#ci-github-client.js';
import type { Client } from '#ci-github-client.js';

/** Scheduled nightlies whose medians make the baseline. */
export const baselineRuns = 7;
/** A median this far from the baseline, as a fraction of it, is marked. */
export const slowerBy = 0.25;
/** The artifact each nightly keeps its medians in. */
export const summaryArtifact = 'timing-budget-summary';

/** The parts of Vitest's JSON report this reads. */
export type VitestReport = {
  readonly testResults: ReadonlyArray<{
    readonly name: string;
    readonly status: string;
    readonly startTime?: number;
    readonly endTime?: number;
    readonly assertionResults: ReadonlyArray<{ readonly status: string }>;
  }>;
};

/** One spec's samples in one run, as the summary artifact keeps them. */
export type SpecSamples = {
  readonly samples: number;
  readonly passed: number;
  readonly medianTime?: number;
};

export type Summary = {
  readonly version: 1;
  readonly specs: Readonly<Record<string, SpecSamples>>;
};

export type SpecRow = SpecSamples & {
  readonly spec: string;
  /** Milliseconds. */
  readonly baselineTime?: number;
  readonly nights: number;
};

/** The workspace-relative path of a spec file Vitest reports by its absolute path. */
export const specPath = (name: string): string => /(?:^|\/)((?:apps|packages|libs)\/.+)$/u.exec(name)?.[1] ?? name;

export const median = (values: readonly number[]): number | undefined => {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 0) {
    return undefined;
  }
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
};

/** Every `*.json` file under `directory`, parsed; a missing directory reads as none. */
export const readReports = async (directory: string): Promise<VitestReport[]> => {
  let entries: string[];
  try {
    entries = await readdir(directory, { recursive: true });
  } catch {
    return [];
  }
  const files = entries.filter((entry) => entry.endsWith('.json')).sort();
  return Promise.all(
    files.map(async (file) => JSON.parse(await readFile(join(directory, file), 'utf8')) as VitestReport),
  );
};

/** Each spec's samples across the reports: one report per sample of a job. */
export const summarize = (reports: readonly VitestReport[]): Summary => {
  const bySpec = new Map<string, { samples: number; passed: number; times: number[] }>();
  for (const file of reports.flatMap((report) => report.testResults)) {
    const spec = specPath(file.name);
    const entry = bySpec.get(spec) ?? { samples: 0, passed: 0, times: [] };
    entry.samples += 1;
    const failed = file.status === 'failed' || file.assertionResults.some((test) => test.status === 'failed');
    if (!failed) {
      entry.passed += 1;
    }
    if (file.startTime !== undefined && file.endTime !== undefined) {
      entry.times.push(file.endTime - file.startTime);
    }
    bySpec.set(spec, entry);
  }
  const specs: Record<string, SpecSamples> = {};
  for (const [spec, { samples, passed, times }] of [...bySpec].sort(([a], [b]) => a.localeCompare(b))) {
    const medianTime = median(times);
    specs[spec] = {
      samples,
      passed,
      ...(medianTime === undefined ? {} : { medianTime }),
    };
  }
  return { version: 1, specs };
};

/** Tonight's rows against the earlier nights' summaries, newest first. */
export const compare = (tonight: Summary, earlier: readonly Summary[]): SpecRow[] =>
  Object.entries(tonight.specs).map(([spec, samples]) => {
    const history = earlier
      .map((summary) => summary.specs[spec]?.medianTime)
      .filter((value): value is number => value !== undefined);
    const baselineTime = median(history);
    return {
      spec,
      ...samples,
      nights: history.length,
      ...(baselineTime === undefined ? {} : { baselineTime }),
    };
  });

const seconds = (milliseconds: number | undefined): string =>
  milliseconds === undefined ? '' : `${(milliseconds / 1000).toFixed(1)} s`;

/** How a median reads against its baseline. */
export const drift = (row: SpecRow): string => {
  if (row.medianTime === undefined || row.baselineTime === undefined || row.baselineTime === 0) {
    return 'no baseline';
  }
  const change = (row.medianTime - row.baselineTime) / row.baselineTime;
  const percent = `${change >= 0 ? '+' : ''}${(change * 100).toFixed(0)} %`;
  return change > slowerBy ? `**slower** ${percent}` : change < -slowerBy ? `faster ${percent}` : percent;
};

/** The rows as a Markdown table. */
export const resultTable = (rows: readonly SpecRow[]): string =>
  [
    `Each spec ran its samples on one runner; the baseline is the median of the last ${baselineRuns} scheduled nightlies' medians. A spec is red when most of its samples failed. Non-gating.`,
    '',
    '| Spec | Samples passed | Median | Baseline (nights) | Against baseline |',
    '| --- | --- | --- | --- | --- |',
    ...rows.map(
      (row) =>
        `| \`${row.spec}\` | ${row.passed} of ${row.samples} | ${seconds(row.medianTime)} | ${row.baselineTime === undefined ? '' : `${seconds(row.baselineTime)} (${row.nights})`} | ${drift(row)} |`,
    ),
  ].join('\n');

/** The summaries of the last scheduled nightlies on `main` other than `exclude`, newest first. */
export const earlierSummaries = async (github: Client, exclude: number, now: Date): Promise<Summary[]> => {
  const from = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  const listed = await listRuns(github, {
    workflow: 'e2e-nightly.yml',
    event: 'schedule',
    status: 'completed',
    from: `${from.toISOString().slice(0, 19)}Z`,
    to: `${now.toISOString().slice(0, 19)}Z`,
  });
  const runs = listed
    .filter((run) => run.head_branch === 'main' && run.id !== exclude)
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
  const directory = await mkdtemp(join(tmpdir(), 'timing-budget-baseline-'));
  const summaries: Summary[] = [];
  try {
    for (const run of runs) {
      if (summaries.length >= baselineRuns) {
        break;
      }
      // oxlint-disable-next-line no-await-in-loop -- runs are read newest first until the baseline is full
      const { artifacts } = await github.get<{
        artifacts: ReadonlyArray<{
          id: number;
          name: string;
          expired: boolean;
        }>;
      }>(`/repos/${github.repository}/actions/runs/${run.id}/artifacts?name=${summaryArtifact}`);
      const artifact = artifacts.find((entry) => entry.name === summaryArtifact && !entry.expired);
      if (!artifact) {
        continue;
      }
      const zip = join(directory, `${artifact.id}.zip`);
      // oxlint-disable-next-line no-await-in-loop -- one artifact at a time
      await writeFile(zip, await github.getBytes(`/repos/${github.repository}/actions/artifacts/${artifact.id}/zip`));
      const text = execFileSync('unzip', ['-p', zip, 'summary.json'], {
        encoding: 'utf8',
        maxBuffer: 16 * 1024 * 1024,
      });
      const parsed = JSON.parse(text) as Partial<Summary>;
      if (parsed.version === 1 && parsed.specs) {
        summaries.push(parsed as Summary);
      }
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
  return summaries;
};

const main = async (args: readonly string[]): Promise<number> => {
  let reportsDirectory: string | undefined;
  let out: string | undefined;
  let summaryFile: string | undefined;
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === '--reports' && args[index + 1]) {
      reportsDirectory = args[++index];
    } else if (args[index] === '--out' && args[index + 1]) {
      out = args[++index];
    } else if (args[index] === '--summary' && args[index + 1]) {
      summaryFile = args[++index];
    } else {
      console.error(`Unknown argument: ${args[index]}`);
      return 2;
    }
  }
  const { GITHUB_TOKEN: token, GITHUB_REPOSITORY: repository = 'taucad/tau', GITHUB_RUN_ID: runId = '0' } = process.env;
  if (!reportsDirectory || !out || !token) {
    console.error(
      'Usage: node scripts/src/timing-budget-report.ts --reports <dir> --out <summary.json> [--summary <file>] (env: GITHUB_TOKEN)',
    );
    return 2;
  }
  let tonight: Summary;
  try {
    tonight = summarize(await readReports(reportsDirectory));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, `${JSON.stringify(tonight, undefined, 2)}\n`);
  let earlier: Summary[] = [];
  try {
    const github = client({
      api: 'https://api.github.com',
      token,
      repository,
      maxRequests: 200,
    });
    earlier = await earlierSummaries(github, Number(runId), new Date());
  } catch (error) {
    console.error(`No baseline: ${error instanceof Error ? error.message : String(error)}`);
  }
  const table = resultTable(compare(tonight, earlier));
  console.log(table);
  if (summaryFile) {
    await appendFile(summaryFile, `## Timing budgets\n\n${table}\n`);
  }
  return 0;
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = await main(process.argv.slice(2));
}
