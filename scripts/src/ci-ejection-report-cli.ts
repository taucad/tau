#!/usr/bin/env node
/**
 * The daily ejection report (WP11 of the CI flake strategy reset): the IO half of `ci-ejection-report.ts`. It reads
 *
 * - the merge-group runs of `ci.yml` created in the window and the day before it (a removal early in the window can
 *   belong to a run created before it),
 * - the jobs of each run that did not succeed (`filter=latest`, a run's own failure),
 * - the timeline of each pull request with such a run,
 * - the pull requests merged into `main` in the window,
 * - the flake ledger state on the `flake-ledger` branch (the failing runs it paired),
 *
 * and writes the report to the job summary and, as JSON, to `--out`. With `--alert` it exits 1 when the rate is at or
 * above the alert (4 per 100 landings), so the scheduled run turns red and the nightly watchdog, which alerts on any red
 * scheduled workflow, pages the operator; the summary says why.
 *
 * Usage: GITHUB_TOKEN=... node scripts/src/ci-ejection-report-cli.ts [--days 7] [--to <ISO time>] [--out <file>]
 *          [--summary <file>] [--alert]
 * Exit codes: 0 reported; 1 the rate is at or above the alert (with `--alert`) or a read failed; 2 usage.
 */
import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { buildEjectionReport, renderEjectionReport, runPullRequest, windowDays } from '#ci-ejection-report.js';
import type { PullHistory, PullRequest, TimelineEvent } from '#ci-ejection-report.js';
import { client, listRuns } from '#ci-github-client.js';
import type { Client } from '#ci-github-client.js';
import type { LedgerState } from '#ci-flake-ledger-state.js';
import { branchStore, stateBranch } from '#ci-flake-ledger-store.js';
import type { WorkflowJob, WorkflowRun } from '#ci-queue-health.js';

const dayMilliseconds = 24 * 60 * 60 * 1000;
/** Requests one report may make: runs, a few dozen failed runs' jobs and timelines, the merged pull requests. */
const maxRequests = 1500;
/** Requests in flight at once. */
const concurrency = 8;

/** Map with at most {@link concurrency} calls in flight. */
const pooled = async <T, R>(items: readonly T[], call: (item: T) => Promise<R>): Promise<R[]> => {
  const results: R[] = Array.from({ length: items.length });
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const index = next;
      next += 1;
      // oxlint-disable-next-line no-await-in-loop -- each worker takes the next item when its last one is done
      results[index] = await call(items[index] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return results;
};

/** Every page of a list endpoint. */
const pages = async <T>(github: Client, path: string, until?: (page: readonly T[]) => boolean): Promise<T[]> => {
  const all: T[] = [];
  for (let page = 1; ; page += 1) {
    // oxlint-disable-next-line no-await-in-loop -- pages are read in order
    const batch = await github.get<T[]>(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
    all.push(...batch);
    if (batch.length < 100 || until?.(batch)) {
      return all;
    }
  }
};

const runJobs = async (github: Client, run: WorkflowRun): Promise<WorkflowJob[]> => {
  const jobs: WorkflowJob[] = [];
  for (let page = 1; ; page += 1) {
    // oxlint-disable-next-line no-await-in-loop -- pages are read in order
    const batch = await github.get<{ jobs: WorkflowJob[] }>(
      `/repos/${github.repository}/actions/runs/${run.id}/jobs?filter=latest&per_page=100&page=${page}`,
    );
    jobs.push(...batch.jobs);
    if (batch.jobs.length < 100) {
      return jobs;
    }
  }
};

/** Pull requests merged into `main` since `from`: closed pull requests, newest updated first, until one is older. */
const mergedSince = async (github: Client, from: string): Promise<PullRequest[]> => {
  const pulls = await pages<PullRequest & { readonly updated_at: string }>(
    github,
    `/repos/${github.repository}/pulls?state=closed&base=main&sort=updated&direction=desc`,
    (page) => (page.at(-1)?.updated_at ?? '') < from,
  );
  return pulls.filter((pull) => pull.merged_at);
};

const main = async (args: readonly string[]): Promise<number> => {
  const { values } = parseArgs({
    args: [...args],
    options: {
      days: { type: 'string', default: String(windowDays) },
      to: { type: 'string' },
      out: { type: 'string' },
      summary: { type: 'string' },
      alert: { type: 'boolean', default: false },
    },
  });
  const token = process.env['GITHUB_TOKEN'];
  const days = Number(values.days);
  if (!token || !Number.isFinite(days) || days <= 0) {
    console.error(
      'Usage: GITHUB_TOKEN=... node scripts/src/ci-ejection-report-cli.ts [--days 7] [--to <ISO>] [--out <file>] [--summary <file>] [--alert]',
    );
    return 2;
  }
  const repository = process.env['GITHUB_REPOSITORY'] ?? 'taucad/tau';
  const github = client({
    api: process.env['GITHUB_API_URL'] ?? 'https://api.github.com',
    token,
    repository,
    maxRequests,
  });
  const to = values.to ? new Date(values.to) : new Date();
  const window = {
    from: new Date(to.getTime() - days * dayMilliseconds).toISOString(),
    to: to.toISOString(),
  };
  const started = Date.now();

  const runs = await listRuns(github, {
    workflow: 'ci.yml',
    event: 'merge_group',
    from: new Date(Date.parse(window.from) - dayMilliseconds).toISOString().slice(0, 19),
    to: window.to.slice(0, 19),
  });
  const notPassed = runs.filter((run) => run.status === 'completed' && run.conclusion !== 'success');
  const jobs = new Map(await pooled(notPassed, async (run) => [run.id, await runJobs(github, run)] as const));
  const byPull = new Map<number, WorkflowRun[]>();
  for (const run of runs) {
    const pull = runPullRequest(run);
    if (pull !== undefined) {
      byPull.set(pull, [...(byPull.get(pull) ?? []), run]);
    }
  }
  const suspects = [...byPull].filter(([, list]) => list.some((run) => jobs.has(run.id)));
  const histories: PullHistory[] = await pooled(suspects, async ([pullRequest, list]) => ({
    pullRequest,
    runs: list.map((run) => ({ run, jobs: jobs.get(run.id) })),
    timeline: await pages<TimelineEvent>(github, `/repos/${repository}/issues/${pullRequest}/timeline`),
  }));
  const merged = await mergedSince(github, window.from);
  let state: LedgerState | undefined;
  try {
    state = await branchStore(github, stateBranch).read();
  } catch (error) {
    console.log(
      `::warning::the flake ledger state could not be read (${error instanceof Error ? error.message : String(error)}): no ledger pairing`,
    );
  }

  const report = buildEjectionReport({ window, histories, merged, state });
  const markdown = `${renderEjectionReport(report, repository)}\n_${runs.length} merge-group runs, ${notPassed.length} not passed, ${histories.length} pull-request timelines, ${Math.round((Date.now() - started) / 1000)} s._\n`;
  console.log(markdown);
  if (values.summary) {
    await appendFile(values.summary, markdown);
  }
  if (values.out) {
    const target = resolve(values.out);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, `${JSON.stringify(report, undefined, 2)}\n`);
  }
  if (values.alert && report.alert) {
    console.log(
      `::error title=Unrelated ejections::${report.rate} unrelated ejections per 100 landings over ${days} days, at or above the alert of 4 (CI flake strategy reset WP11)`,
    );
    return 1;
  }
  return 0;
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
