/**
 * The D9 metrics table (FQ-11 of the CI flake quarantine blueprint, Brain `research/ci-flake-quarantine-blueprint.md`,
 * D9): the IO half of `ci-flake-metrics.ts`, and the readers the weekly report (`ci-queue-health-cli.ts`) shares.
 *
 * `flake-ledger.yml` runs it after every ingestion, so the ledger job writes the D9 table to its summary on every
 * run. It reads the ledger state from the `flake-ledger` branch, the `quarantine.json` files of the checkout and the
 * owner issues the release automation marks (`flake:released`, `flake:needs-operator`) with their automation
 * comments, and the flake inbox (W10): the open owner issues with every comment and when each took its state label,
 * the issues updated in the window, the reviewer's markers on the flake pull requests and the `flake-review.yml` runs
 * that refused. The rows that need every merge-group run's jobs, the merged pull requests' queue events or the stress
 * workflows' jobs and reports (thousands of requests) are left to the weekly report, which shows every row.
 *
 * `--dashboard` also rewrites the body of the one open "Flake inbox" issue (W12; operator decision E3 B: no digest),
 * found by its label `flake:dashboard` and its marker in a body the automation wrote, and opens it when none exists. It
 * never comments, mentions or assigns, and writes only when the body changed beyond its time. An edit notifies nobody;
 * the opening does once, the repository's watchers. A dashboard someone closed is left closed (the switch to stop it).
 * The REST API cannot pin an issue: pin it once by hand (or with the GraphQL `pinIssue` mutation).
 *
 * Usage: node scripts/src/ci-flake-metrics-cli.ts [--days 7] [--state-branch flake-ledger] [--root .]
 *          [--today YYYY-MM-DD] [--summary <file>] [--max-requests 300] [--dashboard]
 * Env: GITHUB_TOKEN (`contents: read`, `issues: read`, `actions: read`; `issues: write` with `--dashboard`), FLAKE_BOT_LOGIN (default
 * `tau-flake-bot[bot]`), GITHUB_REPOSITORY (default taucad/tau), GITHUB_API_URL.
 * Exit codes: 0 written; 1 API failure; 2 usage.
 */
import { execFileSync } from 'node:child_process';
import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { utcDay } from '@taucad/vitest-ci/quarantine';

import { client, GitHubError, isMarkerAuthor, listRuns, markerAuthors } from '#ci-github-client.js';
import type { Client } from '#ci-github-client.js';
import { branchStore, stateBranch } from '#ci-flake-ledger-store.js';
import {
  dashboardLabel,
  dashboardMarker,
  dashboardTitle,
  metricRows,
  renderDashboard,
  renderMetricsMarkdown,
  stressWorkflows,
} from '#ci-flake-metrics.js';
import type { InboxInputs, Landing, OwnerIssue, UsageStats, Window } from '#ci-flake-metrics.js';
import {
  inboxLabel,
  parseReviewMarkers,
  readComments,
  readInbox,
  stateLabels,
  modifierLabels,
} from '#ci-flake-metrics-inbox.js';
import type { InboxIssue, ReviewMarker } from '#ci-flake-metrics-inbox.js';
import { automationComments, readPages, readWorkspace } from '#ci-flake-quarantine-entry-cli.js';
import { operatorLabel, releasedLabel, returnWindowDays } from '#ci-flake-quarantine-release.js';
import { reportWindow, runnerMinutesOf } from '#ci-queue-health.js';
import type { WorkflowJob } from '#ci-queue-health.js';

const dayMilliseconds = 24 * 60 * 60 * 1000;

type ListedIssue = {
  readonly number: number;
  readonly labels?: ReadonlyArray<{ readonly name?: string } | string>;
  readonly pull_request?: unknown;
};

/**
 * The owner issues a release or an expiry touched in the last 30 days (labels `flake:released` and
 * `flake:needs-operator`), each with its labels and the comments the automation wrote: the markers are read only from
 * those, so a person's comment cannot pose as a record.
 */
export const readOwnerIssues = async (github: Client, today: string): Promise<OwnerIssue[]> => {
  const since = new Date(Date.parse(`${today}T00:00:00Z`) - returnWindowDays * dayMilliseconds).toISOString();
  const repo = `/repos/${github.repository}`;
  const listed = new Map<number, ListedIssue>();
  for (const label of [releasedLabel, operatorLabel]) {
    // oxlint-disable-next-line no-await-in-loop -- two labels, read in order
    const issues = await readPages<ListedIssue>(
      github,
      `${repo}/issues?state=all&labels=${encodeURIComponent(label)}&since=${since}`,
    );
    for (const issue of issues.filter((entry) => entry.pull_request === undefined)) {
      listed.set(issue.number, issue);
    }
  }
  const owners: OwnerIssue[] = [];
  for (const issue of [...listed.values()].sort((a, b) => a.number - b.number)) {
    owners.push({
      number: issue.number,
      labels: (issue.labels ?? []).flatMap((label) => {
        const name = typeof label === 'string' ? label : label.name;
        return name === undefined ? [] : [name];
      }),
      // oxlint-disable-next-line no-await-in-loop -- one issue's comments at a time
      comments: await automationComments(github, issue.number),
    });
  }
  return owners;
};

type ClosedPull = {
  readonly number: number;
  readonly merged_at?: string | undefined;
  readonly updated_at: string;
};

type IssueEvent = {
  readonly event: string;
  readonly created_at: string;
};

/** The most pages of closed pull requests read, newest updated first: a week holds about four. */
const maximumPullPages = 20;

/**
 * The pull requests merged into `base` in the window and their first `added_to_merge_queue` event (the re-measure's
 * `merged-prs` method). Closed pull requests are read newest updated first, until one was last updated before the
 * window: a pull request merged in it was updated then or later.
 */
export const readLandings = async (github: Client, window: Window, base = 'main'): Promise<Landing[]> => {
  const repo = `/repos/${github.repository}`;
  const merged: ClosedPull[] = [];
  for (let page = 1; page <= maximumPullPages; page += 1) {
    // oxlint-disable-next-line no-await-in-loop -- pages are read in order until one predates the window
    const pulls = await github.get<ClosedPull[]>(
      `${repo}/pulls?state=closed&base=${encodeURIComponent(base)}&sort=updated&direction=desc&per_page=100&page=${page}`,
    );
    merged.push(
      ...pulls.filter((pull) => pull.merged_at && pull.merged_at >= window.from && pull.merged_at <= window.to),
    );
    if (pulls.length < 100 || pulls.some((pull) => pull.updated_at < window.from)) {
      break;
    }
  }
  const landings: Landing[] = [];
  for (const pull of merged) {
    // oxlint-disable-next-line no-await-in-loop -- one pull request's events at a time
    const events = await readPages<IssueEvent>(github, `${repo}/issues/${pull.number}/events`);
    const enqueued = events
      .filter((event) => event.event === 'added_to_merge_queue')
      .map((event) => event.created_at)
      .sort()[0];
    landings.push({
      number: pull.number,
      mergedAt: pull.merged_at ?? '',
      firstEnqueuedAt: enqueued,
    });
  }
  return landings;
};

/** Every job of every attempt of a run, page by page until the count is reached. */
const readJobs = async (github: Client, runId: number): Promise<WorkflowJob[]> => {
  const jobs: WorkflowJob[] = [];
  for (let page = 1; ; page += 1) {
    // oxlint-disable-next-line no-await-in-loop -- pages are read in order until the count is reached
    const body = await github.get<{ total_count: number; jobs: WorkflowJob[] }>(
      `/repos/${github.repository}/actions/runs/${runId}/jobs?filter=all&per_page=100&page=${page}`,
    );
    jobs.push(...body.jobs);
    if (body.jobs.length === 0 || jobs.length >= body.total_count) {
      return jobs;
    }
  }
};

/** A `flake-repro.yml` report's `report.json` from its artifact's zip: data from pull-request code, parsed, never run. */
export const unzipReport = async (zip: Uint8Array<ArrayBuffer>): Promise<unknown> => {
  const directory = await mkdtemp(join(tmpdir(), 'flake-metrics-'));
  try {
    const path = join(directory, 'report.zip');
    await writeFile(path, zip);
    return JSON.parse(
      execFileSync('unzip', ['-p', path, 'report.json'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }),
    );
  } catch {
    return undefined;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
};

type Artifact = { readonly id: number; readonly name: string; readonly expired?: boolean };

/** Whether a failed `flake-repro.yml` run reported `invalid` (W1): its report artifact's `verdict`. */
const reportedInvalid = async (
  github: Client,
  run: number,
  readReport: (zip: Uint8Array<ArrayBuffer>) => Promise<unknown>,
): Promise<boolean> => {
  const { artifacts } = await github.get<{ artifacts: Artifact[] }>(
    `/repos/${github.repository}/actions/runs/${run}/artifacts?per_page=100`,
  );
  const artifact = artifacts.find((entry) => entry.name.startsWith('flake-repro-') && entry.expired !== true);
  if (!artifact) {
    return false;
  }
  const report = await readReport(
    await github.getBytes(`/repos/${github.repository}/actions/artifacts/${artifact.id}/zip`),
  );
  return (report as { verdict?: unknown } | undefined)?.verdict === 'invalid';
};

/**
 * Runner minutes of the stress harness and agent workflows' runs created in the window, over every attempt, and the
 * `flake-repro.yml` runs among them that failed with an `invalid` report and what they spent.
 */
export const readUsage = async (
  github: Client,
  window: Window,
  readReport: (zip: Uint8Array<ArrayBuffer>) => Promise<unknown> = unzipReport,
): Promise<UsageStats> => {
  let runs = 0;
  let runnerMinutes = 0;
  let invalidRuns = 0;
  let invalidMinutes = 0;
  for (const workflow of stressWorkflows) {
    // oxlint-disable-next-line no-await-in-loop -- two workflows, read in order
    const listed = await listRuns(github, { workflow, ...window });
    for (const run of listed) {
      // oxlint-disable-next-line no-await-in-loop -- one run's jobs at a time
      const jobs = await readJobs(github, run.id);
      const minutes = runnerMinutesOf(jobs);
      runs += 1;
      runnerMinutes += minutes;
      const failedRepro = workflow === 'flake-repro.yml' && run.conclusion === 'failure';
      // oxlint-disable-next-line no-await-in-loop -- one run's report at a time
      if (failedRepro && (await reportedInvalid(github, run.id, readReport))) {
        invalidRuns += 1;
        invalidMinutes += minutes;
      }
    }
  }
  const round = (value: number): number => Math.round(value * 10) / 10;
  return {
    runs,
    runnerMinutes: round(runnerMinutes),
    invalid: { runs: invalidRuns, runnerMinutes: round(invalidMinutes) },
  };
};

/** The flake pull requests the reviewer judges: those that carry either review label. */
const reviewedPullLabels = [stateLabels.awaitingReview, modifierLabels.reviewed] as const;

type ListedPull = { readonly number: number; readonly pull_request?: unknown };

/** The `flake-review.yml` runs of the window that failed: refusals. `undefined` before the workflow exists. */
export const readRefusals = async (github: Client, window: Window): Promise<number | undefined> => {
  try {
    const runs = await listRuns(github, { workflow: 'flake-review.yml', ...window, status: 'completed' });
    return runs.filter((run) => run.conclusion === 'failure').length;
  } catch (error) {
    if (error instanceof GitHubError && error.status === 404) {
      return undefined;
    }
    throw error;
  }
};

/**
 * The flake inbox for the metrics (W10): every open owner issue, with when it took its state label, and every one
 * updated in the window; the reviewer's markers on the flake pull requests updated in the window; and the refusals.
 */
export const readInboxInputs = async (github: Client, window: Window): Promise<InboxInputs> => {
  const open = await readInbox(github, { state: 'open', label: inboxLabel, stateSince: true });
  const recent = await readInbox(github, { state: 'all', label: inboxLabel, since: window.from });
  const issues = new Map<number, InboxIssue>(recent.map((issue) => [issue.number, issue]));
  for (const issue of open) {
    issues.set(issue.number, issue);
  }
  const pulls = new Set<number>();
  for (const label of reviewedPullLabels) {
    // oxlint-disable-next-line no-await-in-loop -- two labels, read in order
    const listed = await readPages<ListedPull>(
      github,
      `/repos/${github.repository}/issues?state=all&labels=${encodeURIComponent(label)}&since=${window.from}`,
    );
    for (const pull of listed.filter((entry) => entry.pull_request !== undefined)) {
      pulls.add(pull.number);
    }
  }
  const reviews: ReviewMarker[] = [];
  for (const pull of [...pulls].sort((a, b) => a - b)) {
    // oxlint-disable-next-line no-await-in-loop -- one pull request's comments at a time
    reviews.push(...parseReviewMarkers(await readComments(github, pull)));
  }
  return {
    issues: [...issues.values()].sort((a, b) => a.number - b.number),
    reviews,
    refused: await readRefusals(github, window),
    automation: markerAuthors(),
  };
};

type DashboardIssue = {
  readonly number: number;
  readonly state?: string;
  readonly body?: string | undefined;
  readonly user?: { readonly login?: string } | undefined;
  readonly pull_request?: unknown;
};

/** A body without its "Last rewritten" time, so a run that changes nothing else writes nothing. */
const timeless = (body: string): string => body.replace(/ Last rewritten \S+Z\./u, '');

/**
 * Find or open the dashboard issue and rewrite its body silently (W12). Only an issue the automation opened, with the
 * marker, counts. An open one is rewritten when its body changed beyond its time; with none open, a closed one means
 * someone stopped the dashboard and nothing is written; with none at all, one is opened.
 */
export const writeDashboard = async (
  github: Client,
  body: string,
  authors: ReadonlySet<string> = markerAuthors(),
): Promise<string> => {
  const repo = `/repos/${github.repository}`;
  const listed = await readPages<DashboardIssue>(
    github,
    `${repo}/issues?state=all&labels=${encodeURIComponent(dashboardLabel)}&sort=created&direction=asc`,
  );
  const ours = listed.filter(
    (issue) =>
      issue.pull_request === undefined &&
      isMarkerAuthor(issue.user, authors) &&
      (issue.body ?? '').includes(dashboardMarker),
  );
  const open = ours.find((issue) => issue.state === 'open');
  if (open) {
    if (timeless(open.body ?? '') === timeless(body)) {
      return `Dashboard #${open.number} is current.`;
    }
    await github.send('PATCH', `${repo}/issues/${open.number}`, { body });
    return `Rewrote dashboard #${open.number}.`;
  }
  const [closed] = ours;
  if (closed) {
    return `Dashboard #${closed.number} is closed: not rewritten. Reopen it to resume.`;
  }
  try {
    await github.get(`${repo}/labels/${encodeURIComponent(dashboardLabel)}`);
  } catch (error) {
    if (!(error instanceof GitHubError) || error.status !== 404) {
      throw error;
    }
    await github.send('POST', `${repo}/labels`, {
      name: dashboardLabel,
      color: 'c5def5',
      description: 'The flake inbox dashboard the flake ledger rewrites (no digest, no notifications)',
    });
  }
  const created = await github.send<{ number: number }>('POST', `${repo}/issues`, {
    title: dashboardTitle,
    body,
    labels: [dashboardLabel],
  });
  return `Opened dashboard #${created.number}. The REST API cannot pin it: pin it once by hand.`;
};

const main = async (args: readonly string[]): Promise<number> => {
  let values;
  try {
    ({ values } = parseArgs({
      args: [...args],
      options: {
        days: { type: 'string', default: '7' },
        'state-branch': { type: 'string', default: stateBranch },
        root: { type: 'string', default: '.' },
        today: { type: 'string', default: '' },
        summary: {
          type: 'string',
          default: process.env['GITHUB_STEP_SUMMARY'] ?? '',
        },
        'max-requests': { type: 'string', default: '300' },
        dashboard: { type: 'boolean', default: false },
      },
    }));
  } catch (error) {
    console.error(String(error));
    return 2;
  }
  const days = Number(values.days);
  const maxRequests = Number(values['max-requests']);
  const token = process.env['GITHUB_TOKEN'];
  if (!token || !Number.isFinite(days) || days <= 0 || !Number.isInteger(maxRequests) || maxRequests <= 0) {
    console.error('Usage: GITHUB_TOKEN=... node scripts/src/ci-flake-metrics-cli.ts [--days <n>] [--summary <file>]');
    return 2;
  }
  const now = new Date();
  const today = values.today || utcDay(now);
  const github = client({
    api: process.env['GITHUB_API_URL'] ?? 'https://api.github.com',
    token,
    repository: process.env['GITHUB_REPOSITORY'] ?? 'taucad/tau',
    maxRequests,
  });
  const window = reportWindow(now, days);
  const [ledger, workspace, issues, inbox] = await Promise.all([
    branchStore(github, values['state-branch']).read(),
    readWorkspace(resolve(values.root)),
    readOwnerIssues(github, today),
    readInboxInputs(github, window),
  ]);
  const rows = metricRows({
    window,
    today,
    ledger,
    quarantines: workspace.quarantines,
    issues,
    inbox,
  });
  const dashboard = values.dashboard
    ? `\n${await writeDashboard(github, renderDashboard({ rows, inbox, window, repository: github.repository }))}\n`
    : '';
  const markdown = `${renderMetricsMarkdown(rows, window)}${ledger ? '' : `\nNo ledger state on \`${values['state-branch']}\` yet.\n`}${dashboard}`;
  console.log(markdown);
  if (values.summary) {
    await appendFile(values.summary, `${markdown}\n`);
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
