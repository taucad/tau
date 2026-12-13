/**
 * The suites of `e2e-nightly.yml`, ring 2 of the CI flake strategy reset (Brain
 * `research/ci-flake-strategy-reset-blueprint.md`, WP5; operator ruling O2): one row per suite, its owner and how long
 * it has been red.
 *
 * A suite is one job of the nightly, or the jobs of one sharded target together (`ui-e2e test:e2e 3/12` belongs to
 * `ui-e2e test:e2e`, and so does its `Validate chat logs` job). Its result in a run is `failed` when any of its jobs
 * failed, timed out or was cancelled. It has been red since the oldest run of its current run of failures among the
 * scheduled runs on `main` created from {@link ringTwoEpoch} on, so every suite's 14- and 30-day clocks start with ring 2,
 * not with the history before the rule existed.
 *
 * `nightly-watchdog.ts` judges the rows (via {@link judgeNightly}): no scheduled run created in {@link missingHours}
 * hours, or a run whose machinery failed (its plan, or the run cancelled), alerts; a suite red for {@link alertDays}
 * days alerts every day, naming its owner and the day its fix-or-delete decision falls due; from {@link fixOrDeleteDays}
 * days the alert says the decision is overdue: the suite is fixed, rewritten or deleted by decision, not left to run.
 * A suite with no owner in `.github/e2e-nightly-owners.json` alerts at once.
 *
 * The nightly's `report` job runs this file as a CLI and writes the table to its summary.
 *
 * Usage: node scripts/src/end-to-end-nightly-suites.ts --run <id> [--summary <file>]
 * Env: GITHUB_TOKEN, GITHUB_REPOSITORY (`owner/name`).
 * Exit codes: 0 the table was written; 1 the runs could not be read or a suite of the run has no owner; 2 usage.
 */
import { appendFile, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

import { client, listRuns } from '#ci-github-client.js';
import type { Client } from '#ci-github-client.js';

export const nightlyWorkflowFile = 'e2e-nightly.yml';
/** The owner of every suite: suite name to an owner issue (`owner/repo#number`). */
export const ownersFile = '.github/e2e-nightly-owners.json';
/** Ring 2 starts: runs before it count for nothing, so no clock starts in the dispatch-only history. */
export const ringTwoEpoch = '2026-12-09T00:00:00Z';
/** A scheduled run must have been created this recently, or the nightly did not run. */
export const missingHours = 26;
/** A suite red this many days alerts every day. */
export const alertDays = 14;
/** A suite red this many days is fixed, rewritten or deleted by decision (ruling O2). */
export const fixOrDeleteDays = 30;
/** The scheduled runs read for the red streaks: more than {@link fixOrDeleteDays} nights. */
export const historyRuns = 40;

/** The jobs that run the nightly rather than a suite. */
export const planJob = 'Plan nightly suites';
export const machineryJobs: ReadonlySet<string> = new Set([
  planJob,
  'Timing-budget baseline',
  'Report the nightly suites',
]);

const hour = 60 * 60 * 1000;
const day = 24 * hour;

export type NightlyJob = {
  readonly name: string;
  readonly status?: string | undefined;
  /** Absent or the API's `null` while it runs. */
  readonly conclusion?: string | undefined;
  readonly html_url?: string | undefined;
};

export type NightlyRun = {
  readonly id: number;
  readonly event?: string | undefined;
  readonly status?: string | undefined;
  /** Absent or the API's `null` while it runs. */
  readonly conclusion?: string | undefined;
  readonly created_at: string;
  readonly html_url: string;
  readonly head_branch?: string | undefined;
};

export type RunWithJobs = {
  readonly run: NightlyRun;
  readonly jobs: readonly NightlyJob[];
};

/** The suite a job belongs to, or `undefined` for a job that runs the nightly itself. */
export const suiteOf = (name: string): string | undefined => {
  if (machineryJobs.has(name)) {
    return undefined;
  }
  const browser = /^Browser end-to-end \((.+)\)$/u.exec(name)?.[1];
  if (browser !== undefined) {
    return browser.replace(/ \d+\/\d+$/u, '');
  }
  return /^Validate chat logs \((.+)\)$/u.exec(name)?.[1] ?? name;
};

export type SuiteResult = 'passed' | 'failed' | 'skipped' | 'running';

const red = new Set(['failure', 'timed_out', 'cancelled', 'startup_failure']);

/** Each suite's result in one run, with a link to its first red job (or its first job). */
export const suiteResults = (jobs: readonly NightlyJob[]): Map<string, { result: SuiteResult; url?: string }> => {
  const grouped = new Map<string, NightlyJob[]>();
  for (const job of jobs) {
    const suite = suiteOf(job.name);
    if (suite !== undefined) {
      grouped.set(suite, [...(grouped.get(suite) ?? []), job]);
    }
  }
  const results = new Map<string, { result: SuiteResult; url?: string }>();
  for (const [suite, list] of grouped) {
    const failed = list.find((job) => red.has(job.conclusion ?? ''));
    const result: SuiteResult = failed
      ? 'failed'
      : list.some((job) => job.status !== undefined && job.status !== 'completed')
        ? 'running'
        : list.every((job) => job.conclusion === 'skipped')
          ? 'skipped'
          : 'passed';
    const url = (failed ?? list[0])?.html_url;
    results.set(suite, { result, ...(url ? { url } : {}) });
  }
  return results;
};

export type SuiteHistory = {
  readonly suite: string;
  /** The newest run's result that was not skipped or running; `running` when no run has one yet. */
  readonly result: SuiteResult;
  readonly url?: string | undefined;
  /** The oldest run of the current run of failures; set only while the suite is red. */
  readonly redSince?: string | undefined;
  /** The newest run the suite passed in, if any in the window. */
  readonly lastGreen?: string | undefined;
};

/** Each suite's newest result and red streak, from runs newest first. Suites are listed in the newest run's order. */
export const suiteHistory = (runs: readonly RunWithJobs[]): SuiteHistory[] => {
  const perRun = runs.map(({ run, jobs }) => ({
    run,
    results: suiteResults(jobs),
  }));
  const suites = [...new Set(perRun.flatMap(({ results }) => [...results.keys()]))];
  return suites.map((suite): SuiteHistory => {
    let newest: { result: SuiteResult; url?: string | undefined } | undefined;
    let redSince: string | undefined;
    let lastGreen: string | undefined;
    for (const { run, results } of perRun) {
      const entry = results.get(suite);
      if (!entry || entry.result === 'skipped' || entry.result === 'running') {
        continue;
      }
      newest ??= entry;
      if (entry.result === 'passed') {
        lastGreen = run.created_at;
        break;
      }
      if (newest.result === 'failed') {
        redSince = run.created_at;
      }
    }
    if (!newest) {
      const first = perRun.map(({ results }) => results.get(suite)).find((entry) => entry !== undefined);
      return { suite, result: first?.result ?? 'running', url: first?.url };
    }
    return {
      suite,
      result: newest.result,
      url: newest.url,
      ...(newest.result === 'failed' ? { redSince } : {}),
      ...(lastGreen ? { lastGreen } : {}),
    };
  });
};

/** Whole days a suite has been red, 0 when it is not. */
export const daysRed = (history: SuiteHistory, now: Date): number =>
  history.redSince === undefined ? 0 : Math.floor((now.getTime() - Date.parse(history.redSince)) / day);

export type Owners = Readonly<Record<string, string>>;

/** The owners of `ownersFile` under `root`. */
export const readOwners = async (root: string): Promise<Owners> => {
  const parsed = JSON.parse(await readFile(resolve(root, ownersFile), 'utf8')) as { readonly owners?: Owners };
  return parsed.owners ?? {};
};

/** A Markdown link to an owner issue (`owner/repo#number`), or the owner as written. */
export const ownerLink = (owner: string | undefined): string => {
  if (owner === undefined) {
    return '**none**';
  }
  const match = /^([\w.-]+\/[\w.-]+)#(\d+)$/u.exec(owner);
  return match ? `[${owner}](https://github.com/${match[1]}/issues/${match[2]})` : owner;
};

const date = (iso: string | undefined): string => iso?.slice(0, 10) ?? 'none';

/** The suite table: one row per suite, red ones first, longest red first. */
export const suiteTable = (histories: readonly SuiteHistory[], owners: Owners, now: Date): string => {
  const rows = [...histories].sort(
    (a, b) =>
      Number(b.result === 'failed') - Number(a.result === 'failed') ||
      daysRed(b, now) - daysRed(a, now) ||
      a.suite.localeCompare(b.suite),
  );
  const green = histories.filter((history) => history.result === 'passed').length;
  return [
    `${green} of ${histories.length} suites green. A suite red ${alertDays} days alerts daily; at ${fixOrDeleteDays} days it is fixed, rewritten or deleted by decision.`,
    '',
    '| Suite | Result | Red for | Last green | Owner |',
    '| --- | --- | --- | --- | --- |',
    ...rows.map((history) => {
      const result = history.url ? `[${history.result}](${history.url})` : history.result;
      const redFor = history.result === 'failed' ? `${daysRed(history, now)} d (since ${date(history.redSince)})` : '';
      return `| \`${history.suite}\` | ${result} | ${redFor} | ${date(history.lastGreen)} | ${ownerLink(owners[history.suite])} |`;
    }),
  ].join('\n');
};

/** A row the watchdog reports: `red` is reported, never alerted. */
export type NightlyVerdict = {
  readonly name: string;
  readonly state: 'ok' | 'pending' | 'red' | 'failed' | 'missing';
  readonly detail: string;
  readonly url?: string | undefined;
};

/** The run row of a completed nightly: failed when its machinery did not complete the suites (its plan, or the run). */
const ranVerdict = ({ run, jobs }: RunWithJobs): NightlyVerdict => {
  const plan = jobs.find((job) => job.name === planJob);
  const broken =
    ['cancelled', 'startup_failure', 'timed_out'].includes(run.conclusion ?? '') || plan?.conclusion !== 'success';
  return broken
    ? {
        name: 'E2E nightly',
        state: 'failed',
        detail: `the run did not complete its suites (run ${run.conclusion ?? 'no conclusion'}, plan ${plan?.conclusion ?? 'absent'})`,
        url: run.html_url,
      }
    : { name: 'E2E nightly', state: 'ok', detail: `ran ${run.created_at}; suites judged below`, url: run.html_url };
};

/**
 * The watchdog's rows for the nightly, from its scheduled runs on `main` since the epoch, newest first: one for the
 * run (missing, pending, its machinery failed, or ok) and one per suite that is red or has no owner.
 */
export const judgeNightly = (runs: readonly RunWithJobs[], owners: Owners, now: Date): NightlyVerdict[] => {
  const [newest] = runs;
  const verdicts: NightlyVerdict[] = [];
  if (!newest || now.getTime() - Date.parse(newest.run.created_at) > missingHours * hour) {
    verdicts.push({
      name: 'E2E nightly',
      state: 'missing',
      detail: `no scheduled run created in the last ${missingHours} h${newest ? ` (newest ${newest.run.created_at})` : ''}`,
      url: newest?.run.html_url,
    });
  } else if (newest.run.status === 'completed') {
    verdicts.push(ranVerdict(newest));
  } else {
    verdicts.push({
      name: 'E2E nightly',
      state: 'pending',
      detail: newest.run.status ?? 'queued',
      url: newest.run.html_url,
    });
  }
  for (const history of suiteHistory(runs)) {
    const owner = owners[history.suite];
    const name = `E2E nightly suite ${history.suite}`;
    if (owner === undefined) {
      verdicts.push({
        name,
        state: 'failed',
        detail: `no owner in ${ownersFile}: every nightly suite has one`,
        url: history.url,
      });
      continue;
    }
    if (history.result !== 'failed') {
      continue;
    }
    const days = daysRed(history, now);
    const since = date(history.redSince);
    const due = new Date(Date.parse(history.redSince ?? now.toISOString()) + fixOrDeleteDays * day)
      .toISOString()
      .slice(0, 10);
    if (days >= fixOrDeleteDays) {
      verdicts.push({
        name,
        state: 'failed',
        detail: `red for ${days} days (since ${since}), past the ${fixOrDeleteDays}-day fix-or-delete rule: ${owner} fixes, rewrites or deletes it by decision`,
        url: history.url,
      });
    } else if (days >= alertDays) {
      verdicts.push({
        name,
        state: 'failed',
        detail: `red for ${days} days (since ${since}); owner ${owner}; fix or delete by ${due}`,
        url: history.url,
      });
    } else {
      verdicts.push({
        name,
        state: 'red',
        detail: `red for ${days} days (since ${since}); owner ${owner}; alerts from day ${alertDays}`,
        url: history.url,
      });
    }
  }
  return verdicts;
};

/** Every job of a run, page by page. */
export const runJobs = async (github: Client, runId: number): Promise<NightlyJob[]> => {
  const jobs: NightlyJob[] = [];
  for (let page = 1; ; page += 1) {
    // oxlint-disable-next-line no-await-in-loop -- pages are read in order until the count is reached
    const body = await github.get<{ total_count: number; jobs: NightlyJob[] }>(
      `/repos/${github.repository}/actions/runs/${runId}/jobs?filter=latest&per_page=100&page=${page}`,
    );
    jobs.push(...body.jobs);
    if (body.jobs.length === 0 || jobs.length >= body.total_count) {
      return jobs;
    }
  }
};

/** The scheduled runs on `main` since the epoch, newest first, at most {@link historyRuns}, each with its jobs. */
export const scheduledHistory = async (github: Client, now: Date): Promise<RunWithJobs[]> => {
  const from = new Date(Math.max(Date.parse(ringTwoEpoch), now.getTime() - (fixOrDeleteDays + 10) * day));
  const runs = (
    (await listRuns(github, {
      workflow: nightlyWorkflowFile,
      event: 'schedule',
      from: `${from.toISOString().slice(0, 19)}Z`,
      to: `${now.toISOString().slice(0, 19)}Z`,
    })) as unknown as NightlyRun[]
  )
    .filter((run) => run.head_branch === 'main')
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .slice(0, historyRuns);
  return Promise.all(runs.map(async (run) => ({ run, jobs: await runJobs(github, run.id) })));
};

const main = async (args: readonly string[]): Promise<number> => {
  let runId: number | undefined;
  let summary: string | undefined;
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === '--run' && args[index + 1]) {
      runId = Number(args[++index]);
    } else if (args[index] === '--summary' && args[index + 1]) {
      summary = args[++index];
    } else {
      return 2;
    }
  }
  const { GITHUB_TOKEN: token, GITHUB_REPOSITORY: repository = 'taucad/tau' } = process.env;
  if (!token || runId === undefined || !Number.isSafeInteger(runId)) {
    console.error(
      'Usage: GITHUB_TOKEN=... node scripts/src/end-to-end-nightly-suites.ts --run <id> [--summary <file>]',
    );
    return 2;
  }
  const github = client({
    api: 'https://api.github.com',
    token,
    repository,
    maxRequests: 400,
  });
  const now = new Date();
  const owners = await readOwners(resolve(import.meta.dirname, '../..'));
  try {
    const run = await github.get<NightlyRun>(`/repos/${repository}/actions/runs/${runId}`);
    const current = { run, jobs: await runJobs(github, runId) };
    const scheduled = await scheduledHistory(github, now);
    const history = scheduled.filter((entry) => entry.run.id !== runId);
    // This run first: a dispatched run reads as the newest night, so an owner's dispatch shows the fix at once.
    const histories = suiteHistory([current, ...history]).filter((entry) =>
      suiteResults(current.jobs).has(entry.suite),
    );
    const table = suiteTable(histories, owners, now);
    console.log(table);
    if (summary) {
      await appendFile(summary, `## Nightly suites\n\n${table}\n`);
    }
    const ownerless = histories.filter((entry) => owners[entry.suite] === undefined).map((entry) => entry.suite);
    if (ownerless.length > 0) {
      console.error(`No owner in ${ownersFile}: ${ownerless.join(', ')}`);
      return 1;
    }
    return 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = await main(process.argv.slice(2));
}
