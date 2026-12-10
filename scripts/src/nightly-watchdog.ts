/**
 * Alert the operator when a scheduled (nightly or weekly) workflow on `main` was red, cancelled or did not run.
 *
 * `nightly-watchdog.yml` runs this once a day. It finds every workflow under `.github/workflows` with a `schedule`
 * trigger, so a new nightly is watched without editing this file, and reads each one's newest `schedule` run on `main`
 * (and any red one of the last 24 hours behind it, for a workflow scheduled more than once a day, such as the release
 * gate).
 * A daily cron must have a run created in the last 36 hours (GitHub starts scheduled runs up to about 7 hours late under load: on 2026-11-07 the 03:17 crons were created at 10:03), a weekly cron (day-of-week set) in the last 8 days. A run
 * that is still in progress is reported as pending, not as a failure. When anything is red, cancelled or missing it
 * sends one Grafana IRM formatted-webhook alert, so the operator gets a phone push without a GitHub issue (operator
 * decision 2026-11-08, tau-brain `research/ci-throughput-review.md`).
 *
 * It also checks the release gate (WD-1a of the CI affected-first program): every `desktop-staging@*` candidate tag
 * whose `release-desktop-staging.yml` run started in the last 36 hours must have a green "Shell gate" (the
 * `shell-conformance.yml` call that runs on the candidate commit before the tag exists, #1591). A tag with no such run,
 * or whose gate jobs are not all green, is a problem like a red nightly. WD-1c adds the second gate the same run holds:
 * each such candidate must also have a green "Packaged desktop gate" (the `desktop-packaged.yml` call that runs the
 * packaged suite on the candidate commit after the shell gate, DS-3 #1810). Each gate is reported as its own row.
 * Those rows judge tags that exist, so a gate that turns every cut red leaves nothing to judge; the "Desktop staging
 * cadence" row fails when the newest tag is more than 12 hours old and at least two cuts after it failed in the last 36
 * hours (Brain `research/desktop-staging-cd.md`, R1).
 *
 * The daily drift check (`drift-check.yml`, Q-7) is watched as any scheduled workflow is (WD-1b): it waits for every
 * workflow it dispatches and fails on a red one, so its newest scheduled run being green and in the 36-hour window
 * means it ran and every dispatch it made is green.
 *
 * It also pages for the flake quarantine (FQ-9 of the CI flake quarantine blueprint; testing policy § 16.3): every
 * `quarantine.json` entry on `main` at or past its `expires` day (day 14, or 28 after the one operator renewal) is a
 * problem row, every day until the flake ledger's removal lands and the test gates again.
 *
 * And it watches the rest of the flake quarantine (FQ-11, the alerts of blueprint D9), each as its own row:
 *
 * - **The ledger job.** A `flake-ledger.yml` run of the last 24 hours that failed or timed out, whatever started it:
 *   the ingestion runs after every CI run, and its daily schedule (watched above) only catches up a quiet day.
 * - **A full debt.** The workspace's `quarantine.json` files hold the workspace cap (20) or one holds the project cap
 *   (8): the next qualifying flake is refused and keeps gating.
 * - **A never-quarantine flake.** A gating flake event of the last 24 hours, in the ledger state on the `flake-ledger`
 *   branch, of a test in the never-quarantine set (testing policy § 16.4): it keeps gating. The fixer claims it ahead
 *   of every other issue, so it pages only when its owner issue is escalated (`flake:needs-operator`), or still
 *   unclaimed two hours after it became claimable (autonomous flake blueprint W9), or has no owner issue two hours
 *   after the event.
 * - **The flake inbox** (W10), one row per stuck owner issue: claimable and unclaimed for more than 6 hours (the fixer
 *   runs hourly); `flake:in-progress` under a claim that expired more than 12 hours ago (a dead session nobody took
 *   over).
 *
 * - **A stuck quarantine pull request** (CI flake strategy reset WP4): a flake ledger pull request (`flake-quarantine/*`,
 *   `flake-release/*`, `flake-expiry/*`) open for more than two hours. It changes only `quarantine.json` files, so its
 *   CI is `validate-quarantine` alone and it should land in minutes; #3258 sat open for a week.
 *
 * The e2e nightly (`e2e-nightly.yml`, ring 2 of the CI flake strategy reset, WP5) is judged by its suites, not by
 * its run's conclusion, since it holds the red suites on purpose (`end-to-end-nightly-suites.ts`): it alerts when no
 * scheduled run was created in 26 hours, when the newest run's machinery failed, when a suite has been red for 14 days
 * (every day, naming its owner and its fix-or-delete date), past 30 days as an overdue fix-or-delete decision, and for
 * a suite with no owner. A suite red for less than 14 days is reported as `red`, without an alert.
 *
 * With `--cadence-only` it judges only the desktop staging cadence row and the stuck quarantine pull requests, and
 * alerts under its own daily id: the 6-hourly crons run it so a stopped staging pipeline or a stuck quarantine pages
 * within hours (staging CD R2).
 *
 * With `--main-only` it judges only whether `main` is red (the hourly cron): the newest completed `ci.yml` push run
 * on `main` failed and the red streak began more than {@link mainRedHours} hour ago. A red `main` skips the automatic
 * staging release, so the cadence row never sees a failed cut; on 2026-12-10 `main` stayed red about 20 hours. It alerts
 * under one id per red streak (`tau-main-red-<first red run id>`), so the hourly runs add to one IRM alert group and a
 * new streak opens a new one.
 *
 * The owner issues live on the private flake tracker (CI flake strategy reset, ruling O4; `ci-flake-tracker.ts`), whose
 * token is in the `flake-bot` environment while the alert webhook is in `ci-alerts`. So `--inbox-verdicts <file>`
 * computes only the never-quarantine and inbox rows and appends them to `<file>` (`$GITHUB_OUTPUT`) as `verdicts=`, and
 * the alerting run takes them from `INBOX_VERDICTS`. Without `FLAKE_TRACKER_TOKEN` the issues are read on the
 * repository itself, as before the tracker.
 *
 * Usage: node scripts/src/nightly-watchdog.ts [--summary <file>] [--test-alert] [--cadence-only | --main-only] [--inbox-verdicts <file>]
 * Env: GITHUB_TOKEN, GITHUB_REPOSITORY (`owner/name`), CI_ALERT_WEBHOOK_URL (unset: report only and exit 1 on a
 * problem, so the run itself turns red), GITHUB_SERVER_URL, GITHUB_RUN_ID (for the alert's link), INBOX_VERDICTS (the
 * inbox job's rows; unset: read here), FLAKE_TRACKER_TOKEN and FLAKE_TRACKER_REPOSITORY (the tracker).
 * Exit codes: 0 every scheduled workflow is healthy or the alert was delivered; 1 a problem with no delivered alert,
 * or a delivery failure; 2 usage.
 */
import { execFileSync } from 'node:child_process';
import { appendFile, readFile, readdir } from 'node:fs/promises';
import { posix, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { load } from 'js-yaml';

import { neverQuarantineArea, parseQuarantine, quarantineBounds } from '@taucad/vitest-ci/quarantine';

import { client } from '#ci-github-client.js';
import {
  claimExpiryHours,
  claimLive,
  hoursSince,
  inboxLabel,
  inboxState,
  parseClaims,
  readInbox,
  stateLabels,
  unclaimedSince,
} from '#ci-flake-metrics-inbox.js';
import type { InboxIssue } from '#ci-flake-metrics-inbox.js';
import type { LedgerState } from '#ci-flake-ledger-state.js';
import { branchStore, stateBranch } from '#ci-flake-ledger-store.js';
import { readWorkspace } from '#ci-flake-quarantine-entry-cli.js';
import type { WorkspaceProject } from '#ci-flake-quarantine-entry.js';
import { trackerFollowUp, trackerRepository, trackerRouting } from '#ci-flake-tracker.js';
import { identityMarker } from '#flake-regression.js';
import { judgeNightly, nightlyWorkflowFile, readOwners, scheduledHistory } from '#end-to-end-nightly-suites.js';

/** A workflow file with at least one cron schedule. */
export type ScheduledWorkflow = {
  readonly file: string;
  readonly name: string;
  readonly crons: readonly string[];
};

/** The newest scheduled run of a workflow, as the Actions API reports it. */
export type ScheduledRun = {
  readonly status: string;
  readonly conclusion: string | undefined;
  readonly created_at: string;
  readonly html_url: string;
};

export type Verdict = {
  readonly workflow: ScheduledWorkflow;
  /** `red` reports without alerting (a nightly suite red for less than 14 days). */
  readonly state: 'ok' | 'pending' | 'red' | 'failed' | 'missing';
  readonly detail: string;
  readonly url?: string;
};

const hour = 60 * 60 * 1000;

/** Conclusions that mean the scheduled work passed or had nothing to do. */
const passing = new Set(['success', 'skipped', 'neutral']);

/** A cron runs weekly or less often when its day-of-month or day-of-week field is set. */
/** Milliseconds. */
export const maxAge = (crons: readonly string[]): number => {
  const daily = crons.some((cron) => {
    const fields = cron.trim().split(/\s+/u);
    return fields[2] === '*' && fields[4] === '*';
  });
  return daily ? 36 * hour : 8 * 24 * hour;
};

/** Read every workflow file and keep those with a cron schedule. */
export const scheduledWorkflows = async (directory: string): Promise<ScheduledWorkflow[]> => {
  const entries = await readdir(directory);
  const files = entries.filter((file) => /\.ya?ml$/u.test(file)).sort();
  const parsed = await Promise.all(
    files.map(async (file) => {
      const workflow = load(await readFile(resolve(directory, file), 'utf8')) as
        | {
            readonly name?: string;
            readonly on?: { readonly schedule?: ReadonlyArray<{ readonly cron?: string }> };
          }
        | undefined;
      const crons = (workflow?.on?.schedule ?? [])
        .map((entry) => entry.cron)
        .filter((cron): cron is string => Boolean(cron));
      return { file, name: workflow?.name ?? file, crons };
    }),
  );
  const found = parsed.filter((workflow) => workflow.crons.length > 0);
  return found;
};

/** Judge one workflow from its newest scheduled run on `main`. */
export const judge = (workflow: ScheduledWorkflow, run: ScheduledRun | undefined, now: Date): Verdict => {
  const limit = maxAge(workflow.crons);
  if (!run || now.getTime() - Date.parse(run.created_at) > limit) {
    return { workflow, state: 'missing', detail: `no scheduled run in the last ${Math.round(limit / hour)} h` };
  }
  if (run.status !== 'completed') {
    return { workflow, state: 'pending', detail: run.status, url: run.html_url };
  }
  if (run.conclusion && passing.has(run.conclusion)) {
    return { workflow, state: 'ok', detail: run.conclusion, url: run.html_url };
  }
  return { workflow, state: 'failed', detail: run.conclusion ?? 'no conclusion', url: run.html_url };
};

/** How far back a red scheduled run behind a newer one is still reported: one watchdog day, so none is reported twice. */
export const recentWindow = 24 * hour;

/**
 * Judge one workflow from its scheduled runs on `main`, newest first. The newest run decides, except that a run
 * created in the last {@link recentWindow} that completed red or cancelled reports the workflow failed even when a
 * newer run passed or is still running: a workflow scheduled more than once a day (the release gate's three daily
 * runs, CI scaling review C3) cannot hide a red run behind a later green one.
 */
export const judgeRuns = (workflow: ScheduledWorkflow, runs: readonly ScheduledRun[], now: Date): Verdict => {
  const newest = judge(workflow, runs[0], now);
  if (newest.state === 'failed' || newest.state === 'missing') {
    return newest;
  }
  const red = runs
    .slice(1)
    .find(
      (run) =>
        now.getTime() - Date.parse(run.created_at) <= recentWindow &&
        run.status === 'completed' &&
        !(run.conclusion && passing.has(run.conclusion)),
    );
  if (red) {
    return {
      workflow,
      state: 'failed',
      detail: `${red.conclusion ?? 'no conclusion'} (an earlier run of the last 24 h; the newest is ${newest.detail})`,
      url: red.html_url,
    };
  }
  return newest;
};

/** A `quarantine.json` on `main`: its workspace-relative path and its text. */
export type QuarantineFile = { readonly path: string; readonly text: string };

/**
 * One problem row per quarantine entry at or past its `expires` day (testing policy § 16.3): the operator is paged on
 * day 14 (28 after a renewal), and every day after until the entry leaves `main`. An entry that is not an object with
 * a `test` and an `expires` is `validate-quarantine`'s to report.
 */
export const judgeQuarantine = (
  files: readonly QuarantineFile[],
  today: string,
  repository = 'taucad/tau',
): Verdict[] =>
  files.flatMap((file) =>
    parseQuarantine(file.text).entries.flatMap((entry): Verdict[] => {
      if (typeof entry !== 'object' || entry === null) {
        return [];
      }
      const { test, expires, issue, renewal, tracker } = entry as Record<string, unknown>;
      if (typeof test !== 'string' || typeof expires !== 'string' || expires > today) {
        return [];
      }
      const owner =
        typeof issue === 'number'
          ? ` (owner issue ${typeof tracker === 'string' && tracker !== repository ? tracker : ''}#${issue})`
          : '';
      return [
        {
          workflow: { file: file.path, name: 'Flake quarantine expiry', crons: [] },
          state: 'failed',
          detail:
            `${test.replaceAll(/\s+/gu, ' ').slice(0, 200)}${owner} ${expires === today ? 'expires today' : `expired on ${expires}`}: ` +
            `the flake ledger removes the entry and the test gates again${renewal === undefined ? '; the operator may renew it once, to 28 days' : ''}`,
          ...(typeof issue === 'number'
            ? { url: `https://github.com/${typeof tracker === 'string' ? tracker : repository}/issues/${issue}` }
            : {}),
        },
      ];
    }),
  );

/** The flake ledger's workflow, under which its job's verdict is reported. */
export const ledgerWorkflow: ScheduledWorkflow = { file: 'flake-ledger.yml', name: 'Flake ledger job', crons: [] };

/** A `flake-ledger.yml` run, as the Actions API lists it. */
export type LedgerRun = ScheduledRun & { readonly event?: string | undefined };

/** Conclusions that make the ledger job red. A cancelled run is one the concurrency group replaced, not a failure. */
const redLedger = new Set(['failure', 'timed_out', 'startup_failure']);

/**
 * The ledger job's row: red when a run of the last 24 hours, started by a CI run or by hand, failed. Its scheduled
 * runs are left to the scheduled-workflow row, so a red schedule is reported once.
 */
export const judgeLedgerJob = (runs: readonly LedgerRun[], now: Date): Verdict => {
  const red = runs
    .filter(
      (run) =>
        run.event !== 'schedule' &&
        now.getTime() - Date.parse(run.created_at) <= recentWindow &&
        run.status === 'completed' &&
        redLedger.has(run.conclusion ?? ''),
    )
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
  const [newest] = red;
  if (!newest) {
    return { workflow: ledgerWorkflow, state: 'ok', detail: 'no red ledger run in the last 24 h' };
  }
  return {
    workflow: ledgerWorkflow,
    state: 'failed',
    detail: `${red.length} red ledger run${red.length === 1 ? '' : 's'} in the last 24 h (newest ${newest.conclusion ?? 'no conclusion'}): the ledger stops counting, entering, releasing and expiring until it runs green`,
    url: newest.html_url,
  };
};

/** The name the quarantine debt is reported under. */
export const debtWorkflow: ScheduledWorkflow = { file: 'quarantine.json', name: 'Flake quarantine debt', crons: [] };

/**
 * The quarantine debt's row: failed when the workspace holds its cap of entries or one file holds a project's, so the
 * next qualifying flake is refused (testing policy § 16.3). Every entry on `main` counts, expired or not, until the
 * ledger removes it.
 */
export const judgeDebt = (files: readonly QuarantineFile[]): Verdict => {
  const counts = files
    .map((file) => ({
      path: file.path,
      entries: parseQuarantine(file.text).entries.filter((entry) => typeof entry === 'object' && entry !== null).length,
    }))
    .sort((a, b) => b.entries - a.entries || a.path.localeCompare(b.path));
  const total = counts.reduce((sum, file) => sum + file.entries, 0);
  const full = counts.filter((file) => file.entries >= quarantineBounds.projectEntries);
  const [fullest] = counts;
  const workspace = `${total} of ${quarantineBounds.workspaceEntries} entries in the workspace`;
  if (total < quarantineBounds.workspaceEntries && full.length === 0) {
    return {
      workflow: debtWorkflow,
      state: 'ok',
      detail: `${workspace}${fullest && fullest.entries > 0 ? `; fullest ${fullest.path} ${fullest.entries} of ${quarantineBounds.projectEntries}` : ''}`,
    };
  }
  return {
    workflow: debtWorkflow,
    state: 'failed',
    detail:
      `the quarantine debt is full: ${workspace}` +
      `${full.map((file) => `; ${file.path} ${file.entries} of ${quarantineBounds.projectEntries}`).join('')}` +
      ': a new qualifying flake is refused and keeps gating; the fix loop is behind',
  };
};

/** The name a never-quarantine flake is reported under. */
export const neverQuarantineWorkflow: ScheduledWorkflow = {
  file: 'flake-ledger',
  name: 'Never-quarantine flake',
  crons: [],
};

/** Hours a never-quarantine flake may wait for the fixer's claim before the operator is paged (W9). */
export const neverQuarantineClaimHours = 2;

/**
 * Whether a never-quarantine flake's owner issue needs the operator, and why: escalated, unclaimed past
 * {@link neverQuarantineClaimHours} since it became claimable, or missing that long after the newest event. A detail
 * for a healthy row otherwise. Without an inbox (it could not be read) every such flake pages, as before W9.
 */
const ownerIssueVerdict = (
  flake: { readonly id: string; readonly newestEvent: string },
  issues: readonly InboxIssue[] | undefined,
  now: Date,
): { readonly page: boolean; readonly detail: string } => {
  if (issues === undefined) {
    return { page: true, detail: 'the agent owes a class within 24 hours' };
  }
  const marker = identityMarker(flake.id);
  const issue = issues.find((entry) => entry.state === 'open' && entry.body.includes(marker));
  if (issue === undefined) {
    const hours = hoursSince(flake.newestEvent, now);
    return hours > neverQuarantineClaimHours
      ? { page: true, detail: `no open owner issue ${hours.toFixed(1)} h after the event` }
      : { page: false, detail: 'the entry job opens its owner issue' };
  }
  if (inboxState(issue) === 'needsOperator') {
    return { page: true, detail: `escalated to the operator (#${issue.number}, \`${stateLabels.needsOperator}\`)` };
  }
  const since = unclaimedSince(issue, now);
  if (since === undefined) {
    return { page: false, detail: `claimed by the flake agent (#${issue.number}, ${inboxState(issue)})` };
  }
  const hours = hoursSince(since, now);
  return hours > neverQuarantineClaimHours
    ? { page: true, detail: `unclaimed for ${hours.toFixed(1)} h (#${issue.number}): the fixer is not running` }
    : { page: false, detail: `waiting for the fixer's next run (#${issue.number}, unclaimed ${hours.toFixed(1)} h)` };
};

/**
 * One row per test in the never-quarantine set (testing policy § 16.4) with a gating flake event in the last 24 hours.
 * The test keeps gating and the fixer claims its owner issue first, so the row is a problem only when the issue is
 * escalated or unclaimed after two hours (W9); otherwise it is a healthy row that names the issue. Without a ledger
 * state there is nothing to read, which is a healthy row; a test whose project the checkout does not hold is left to
 * the entry job's refusal. `issues` are the open owner issues; without them every such flake pages.
 */
export const judgeNeverQuarantine = (
  state: LedgerState | undefined,
  projects: ReadonlyMap<string, WorkspaceProject>,
  context: { readonly now: Date; readonly issues?: readonly InboxIssue[] | undefined },
): Verdict[] => {
  const { now, issues } = context;
  if (!state) {
    return [{ workflow: neverQuarantineWorkflow, state: 'ok', detail: 'no ledger state yet' }];
  }
  const problems = Object.entries(state.identities).flatMap(([id, identity]): Verdict[] => {
    const project = projects.get(identity.project);
    if (!project || identity.file === undefined) {
      return [];
    }
    const area = neverQuarantineArea(posix.join(project.root, identity.file), project.tags);
    const events = identity.events.filter(
      (event) => event.shadow !== true && now.getTime() - Date.parse(event.at) <= recentWindow,
    );
    if (area === undefined || events.length === 0) {
      return [];
    }
    const runs = [...new Set(events.map((event) => event.failedRun))];
    const newestEvent =
      events
        .map((event) => event.at)
        .sort()
        .at(-1) ?? now.toISOString();
    const owner = ownerIssueVerdict({ id, newestEvent }, issues, now);
    return [
      {
        workflow: neverQuarantineWorkflow,
        state: owner.page ? 'failed' : 'ok',
        detail:
          `${id.replaceAll(/\s+/gu, ' ').slice(0, 200)} (${area}): ${events.length} flake event${events.length === 1 ? '' : 's'} in the last 24 h, ` +
          `failing run${runs.length === 1 ? '' : 's'} ${runs.slice(0, 5).join(', ')}: it keeps gating; ${owner.detail}`,
      },
    ];
  });
  return problems.length > 0
    ? problems
    : [
        {
          workflow: neverQuarantineWorkflow,
          state: 'ok',
          detail: 'no flake event of a never-quarantine test in the last 24 h',
        },
      ];
};

/** The limits of the inbox rows (W10), in hours. */
export const inboxLimits = { unclaimed: 6, expiredClaim: 12 } as const;

/** The names the inbox rows are reported under. */
export const inboxWorkflows = {
  unclaimed: { file: 'flake inbox', name: 'Flake issue unclaimed', crons: [] },
  expiredClaim: { file: 'flake inbox', name: 'Flake claim expired', crons: [] },
} as const satisfies Record<string, ScheduledWorkflow>;

/**
 * The inbox rows (W10): one problem row per open owner issue that is claimable and unclaimed for more than 6 hours,
 * or `flake:in-progress` under a claim that expired more than 12 hours ago; one healthy row per kind with none. Without
 * an inbox (it could not be read) each kind is one problem row.
 */
export const judgeInbox = (issues: readonly InboxIssue[] | undefined, now: Date): Verdict[] => {
  if (issues === undefined) {
    return Object.values(inboxWorkflows).map((workflow) => ({
      workflow,
      state: 'failed',
      detail: 'the open flake issues could not be read',
    }));
  }
  const open = issues.filter((issue) => issue.state === 'open' && issue.labels.includes(inboxLabel));
  const link = (issue: InboxIssue): { url?: string } => (issue.url ? { url: issue.url } : {});
  const unclaimed = open.flatMap((issue): Verdict[] => {
    const since = unclaimedSince(issue, now);
    const hours = since === undefined ? 0 : hoursSince(since, now);
    return hours > inboxLimits.unclaimed
      ? [
          {
            workflow: inboxWorkflows.unclaimed,
            state: 'failed',
            detail: `#${issue.number} has waited ${hours.toFixed(1)} h for a claim: the fixer task is not running or not claiming`,
            ...link(issue),
          },
        ]
      : [];
  });
  const expired = open.flatMap((issue): Verdict[] => {
    const claim = parseClaims(issue.comments).at(-1);
    if (inboxState(issue) !== 'inProgress' || claim === undefined || claimLive(claim, now)) {
      return [];
    }
    const hours = hoursSince(claim.at, now) - claimExpiryHours;
    return hours > inboxLimits.expiredClaim
      ? [
          {
            workflow: inboxWorkflows.expiredClaim,
            state: 'failed',
            detail: `#${issue.number}'s claim by ${claim.session} expired ${hours.toFixed(1)} h ago and nobody took it over`,
            ...link(issue),
          },
        ]
      : [];
  });
  const healthy = (workflow: ScheduledWorkflow, detail: string): Verdict[] => [{ workflow, state: 'ok', detail }];
  return [
    ...(unclaimed.length > 0
      ? unclaimed
      : healthy(inboxWorkflows.unclaimed, `no issue unclaimed for more than ${inboxLimits.unclaimed} h`)),
    ...(expired.length > 0
      ? expired
      : healthy(inboxWorkflows.expiredClaim, `no claim expired for more than ${inboxLimits.expiredClaim} h`)),
  ];
};

/** Every tracked `quarantine.json` under `root`. */
export const readQuarantineFiles = async (root: string): Promise<QuarantineFile[]> => {
  const paths = execFileSync('git', ['ls-files', '-z', '--', ':(glob)**/quarantine.json'], {
    cwd: root,
    encoding: 'utf8',
  })
    .split('\0')
    .filter((path) => path !== '')
    .sort();
  return Promise.all(paths.map(async (path) => ({ path, text: await readFile(resolve(root, path), 'utf8') })));
};

/** Grafana IRM formatted-webhook fields. */
export type AlertPayload = {
  alert_uid: string;
  title: string;
  readonly state: 'alerting';
  readonly link_to_upstream_details: string;
  readonly message: string;
};

/** The Grafana IRM formatted-webhook payload for one day's problems. */
export const alertPayload = (problems: readonly Verdict[], now: Date, runUrl: string): AlertPayload => ({
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Grafana IRM formatted-webhook field.
  alert_uid: `tau-nightly-${now.toISOString().slice(0, 10)}`,
  title: `${problems.length} Tau nightly workflow${problems.length === 1 ? '' : 's'} need attention`,
  state: 'alerting',
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Grafana IRM formatted-webhook field.
  link_to_upstream_details: runUrl,
  message: problems
    .map(
      (problem) =>
        `${problem.workflow.name} (${problem.workflow.file}): ${problem.state}, ${problem.detail}${problem.url ? ` ${problem.url}` : ''}`,
    )
    .join('\n'),
});

/** A `release-desktop-staging.yml` run, as the Actions API reports it. */
export type CandidateRun = {
  readonly id: number;
  readonly run_number: number;
  readonly created_at: string;
  readonly html_url: string;
  /** `completed` once every job ended; the cadence judge counts only completed runs. */
  readonly status?: string;
  readonly conclusion?: string;
};

/** A job of a run, as the Actions API reports it. */
export type RunJob = { readonly name: string; readonly status: string; readonly conclusion: string | undefined };

/** The workflow that cuts candidates, under which candidate shell gate verdicts are reported. */
export const candidateWorkflow: ScheduledWorkflow = {
  file: 'release-desktop-staging.yml',
  name: 'Candidate shell gate',
  crons: [],
};

/** The same workflow, under which candidate packaged gate verdicts are reported (WD-1c). */
export const candidatePackagedWorkflow: ScheduledWorkflow = {
  file: 'release-desktop-staging.yml',
  name: 'Candidate packaged gate',
  crons: [],
};

/**
 * The gates every candidate run must pass, by the job-name prefix GitHub gives a reusable workflow's jobs
 * (`<caller job name> / <callee job name>`): `shell` and `packaged` in `release-desktop-staging.yml`.
 */
export const candidateGates: ReadonlyArray<{ readonly prefix: string; readonly workflow: ScheduledWorkflow }> = [
  { prefix: 'Shell gate', workflow: candidateWorkflow },
  { prefix: 'Packaged desktop gate', workflow: candidatePackagedWorkflow },
];

/** The build number a candidate tag carries: `desktop-staging@<version>-staging.<run number>`. */
export const candidateRunNumber = (tag: string): number | undefined => {
  const match = /^desktop-staging@\d+\.\d+\.\d+-staging\.(\d+)$/u.exec(tag);
  return match ? Number(match[1]) : undefined;
};

/**
 * Judge each candidate tag of the last 36 hours by its run's gate jobs: one verdict per gate in `candidateGates`.
 *
 * A tag is in the window when the run with its build number started in the last 36 hours. A tag whose build number is
 * newer than every listed run has no run at all (it was not cut by the workflow), and is judged `missing`.
 */
export const judgeCandidates = ({
  tags,
  runs,
  jobsOf,
  now,
}: {
  readonly tags: readonly string[];
  readonly runs: readonly CandidateRun[];
  readonly jobsOf: (run: CandidateRun) => readonly RunJob[];
  readonly now: Date;
}): Verdict[] => {
  const byNumber = new Map(runs.map((run) => [run.run_number, run]));
  const newest = Math.max(0, ...runs.map((run) => run.run_number));
  const verdicts: Verdict[] = [];
  for (const tag of [...tags].sort()) {
    const number = candidateRunNumber(tag);
    if (number === undefined) {
      continue;
    }
    const run = byNumber.get(number);
    if (!run) {
      if (number > newest) {
        verdicts.push({ workflow: candidateWorkflow, state: 'missing', detail: `${tag}: no release run cut it` });
      }
      continue;
    }
    if (now.getTime() - Date.parse(run.created_at) > 36 * hour) {
      continue;
    }
    const jobs = jobsOf(run);
    for (const { prefix, workflow } of candidateGates) {
      const gate = jobs.filter((job) => job.name.startsWith(prefix));
      const green =
        gate.length > 0 &&
        gate.every((job) => job.status === 'completed' && passing.has(job.conclusion ?? '')) &&
        gate.some((job) => job.conclusion === 'success');
      const label = prefix.toLowerCase();
      verdicts.push({
        workflow,
        state: green ? 'ok' : 'failed',
        detail: green
          ? `${tag}: ${gate.length} ${label} jobs green`
          : `${tag}: ${label} not green (${gate.map((job) => job.conclusion ?? job.status).join(', ') || 'no gate jobs'})`,
        url: run.html_url,
      });
    }
  }
  return verdicts;
};

/** The verdict row for the staging cadence: whether automatic candidates still reach a tag. */
export const stagingCadenceWorkflow: ScheduledWorkflow = {
  file: 'release-desktop-staging.yml',
  name: 'Desktop staging cadence',
  crons: [],
};

/**
 * Hours since the newest tag after which failed cuts mean staging has stopped. Outside outages the longest gap between
 * automatic tags from 2026-11-16 to 12-02 was 7.9 h (Brain `research/desktop-staging-cd.md`, Finding 5).
 */
export const stagingStallHours = 12;

/** The caller job names of every gate `release-desktop-staging.yml` runs before it tags. */
const candidateGatePrefixes = [
  'Shell gate',
  'Native benchmark gate',
  'Intel native gate',
  'Packaged desktop gate',
  'Rehearsal gate',
];

/** Failed cuts in the 36-hour window that, with no tag for `stagingStallHours`, mean staging has stopped. */
export const stagingStallCuts = 2;

/**
 * Judge whether desktop staging still tags. A run is a cut when any of its gate jobs ran (not skipped); it failed when
 * it completed without success. The newest `desktop-staging@*` tag is dated by the run with its build number, or is
 * older than every listed run when none has it. Staging has stopped (`failed`) when that tag is more than
 * `stagingStallHours` old and at least `stagingStallCuts` cuts newer than it failed in the 36-hour window: the tag
 * judge above sees no tag at all then, so without this row a red gate on every cut pages no one. A quiet day (no
 * cuts) is `ok`, and so is a single failed cut, which the next green push retries.
 */
export const judgeStagingCadence = ({
  tags,
  runs,
  jobsOf,
  now,
}: {
  readonly tags: readonly string[];
  readonly runs: readonly CandidateRun[];
  readonly jobsOf: (run: CandidateRun) => readonly RunJob[];
  readonly now: Date;
}): Verdict => {
  const numbers = tags.map((tag) => candidateRunNumber(tag)).filter((number) => number !== undefined);
  const newestNumber = Math.max(0, ...numbers);
  const newestTag = tags.find((tag) => candidateRunNumber(tag) === newestNumber);
  const tagRun = runs.find((run) => run.run_number === newestNumber);
  const oldestListed = Math.min(...runs.map((run) => Date.parse(run.created_at)));
  const taggedAt = tagRun ? Date.parse(tagRun.created_at) : Math.min(oldestListed, now.getTime());
  const age = (now.getTime() - taggedAt) / hour;
  const ageText = `${tagRun ? '' : 'over '}${Math.floor(age)} h`;
  const isGate = (job: RunJob): boolean => candidateGatePrefixes.some((prefix) => job.name.startsWith(`${prefix} /`));
  const failedCuts = runs
    .filter((run) => run.run_number > newestNumber && now.getTime() - Date.parse(run.created_at) <= 36 * hour)
    .filter((run) => run.status === 'completed' && run.conclusion !== 'success')
    .map((run) => ({ run, gates: jobsOf(run).filter((job) => isGate(job)) }))
    .filter(({ gates }) => gates.some((job) => job.conclusion !== 'skipped'))
    .sort((left, right) => right.run.run_number - left.run.run_number);
  const last = newestTag ?? 'no desktop-staging tag';
  if (age <= stagingStallHours || failedCuts.length < stagingStallCuts) {
    return {
      workflow: stagingCadenceWorkflow,
      state: 'ok',
      detail: `newest ${last} ${ageText} ago; ${failedCuts.length} failed cuts since in the last 36 h`,
    };
  }
  const [newest] = failedCuts;
  const ended = newest?.gates.filter((job) => job.status === 'completed' && !passing.has(job.conclusion ?? '')) ?? [];
  // A red gate ends the cut early (staging CD R7), which leaves the gates beside it `cancelled`: name the failed one.
  const failed = ended.filter((job) => job.conclusion === 'failure');
  const red = failed.length > 0 ? failed : ended;
  const gates = [...new Set(red.map((job) => job.name.split(' / ')[0]))].join(', ') || 'no red gate job';
  return {
    workflow: stagingCadenceWorkflow,
    state: 'failed',
    detail: `no tag for ${ageText} (newest ${last}); ${failedCuts.length} cuts failed since in the last 36 h, newest ${newest?.run.run_number} red in ${gates}`,
    url: newest?.run.html_url,
  };
};

/** The name a stuck quarantine pull request is reported under. */
export const quarantinePullWorkflow: ScheduledWorkflow = {
  file: 'flake-ledger.yml',
  name: 'Quarantine pull request open',
  crons: [],
};

/** Branches of the flake ledger's quarantine pull requests. */
export const quarantinePullBranches = ['flake-quarantine/', 'flake-release/', 'flake-expiry/'] as const;

/** Hours a quarantine pull request may stay open before the operator is alerted. */
export const quarantinePullHours = 2;

/** An open pull request, only the fields the check reads. */
export type OpenPull = {
  readonly number: number;
  readonly created_at: string;
  readonly html_url: string;
  readonly head: { readonly ref: string };
};

/**
 * One problem row per flake ledger pull request open for more than {@link quarantinePullHours} hours, else one
 * healthy row; one problem row when the pull requests could not be read.
 */
export const judgeQuarantinePulls = (pulls: readonly OpenPull[] | undefined, now: Date): Verdict[] => {
  if (pulls === undefined) {
    return [{ workflow: quarantinePullWorkflow, state: 'failed', detail: 'the open pull requests could not be read' }];
  }
  const stuck = pulls.flatMap((pull): Verdict[] => {
    const hours = (now.getTime() - Date.parse(pull.created_at)) / hour;
    return quarantinePullBranches.some((prefix) => pull.head.ref.startsWith(prefix)) && hours > quarantinePullHours
      ? [
          {
            workflow: quarantinePullWorkflow,
            state: 'failed',
            detail: `#${pull.number} (\`${pull.head.ref}\`) has been open ${hours.toFixed(1)} h: a quarantine change should land in minutes`,
            url: pull.html_url,
          },
        ]
      : [];
  });
  return stuck.length > 0
    ? stuck
    : [
        {
          workflow: quarantinePullWorkflow,
          state: 'ok',
          detail: `no quarantine pull request open for more than ${quarantinePullHours} h`,
        },
      ];
};

/** The open pull requests, or `undefined` when they cannot be read. */
const openPulls = async (repository: string, token: string): Promise<OpenPull[] | undefined> => {
  try {
    return await githubGet<OpenPull[]>(`repos/${repository}/pulls?state=open&per_page=100`, token);
  } catch {
    return undefined;
  }
};

/**
 * The rows a `--cadence-only` run judges: the staging cadence alone (staging CD R2). The 6-hourly crons of
 * `nightly-watchdog.yml` run it so a stopped staging pipeline pages within hours; the 18:30 run still judges everything.
 */
export const cadenceVerdicts = (verdicts: readonly Verdict[]): Verdict[] =>
  verdicts.filter((verdict) => verdict.workflow === stagingCadenceWorkflow);

/** One IRM alert group per day for a stopped staging pipeline, apart from the daily run's own alert. */
export const cadenceAlertUid = (now: Date): string => `tau-staging-cadence-${now.toISOString().slice(0, 10)}`;

/** The verdict row for `main` itself: whether its newest CI push run is green. */
export const mainWorkflow: ScheduledWorkflow = { file: 'ci.yml', name: 'main is red', crons: [] };

/** Hours `main` may stay red before the operator is alerted: long enough for the author's own fix-forward. */
export const mainRedHours = 1;

/** A `ci.yml` push run on `main`, only the fields the check reads. */
export type MainRun = {
  readonly id: number;
  readonly status: string;
  readonly conclusion: string | undefined;
  readonly created_at: string;
  readonly html_url: string;
  readonly head_sha: string;
};

/** A cancelled run (a newer push superseded it) says nothing about `main`'s colour. */
const decides = (run: MainRun): boolean => run.status === 'completed' && run.conclusion !== 'cancelled';

/**
 * The red streak `main` is in: the completed, not-cancelled push runs, newest first, from the newest down to the last
 * green one. Empty when the newest such run passed.
 */
export const mainRedStreak = (runs: readonly MainRun[]): MainRun[] => {
  const decided = [...runs]
    .filter((run) => decides(run))
    .sort((left, right) => Date.parse(right.created_at) - Date.parse(left.created_at));
  const green = decided.findIndex((run) => passing.has(run.conclusion ?? ''));
  return green === -1 ? decided : decided.slice(0, green);
};

/**
 * Judge `main`: `failed` when its newest decided CI push run is red and the streak began more than
 * {@link mainRedHours} ago, naming the newest run's failed jobs; `ok` otherwise (green, or red within the hour).
 */
export const judgeMain = (runs: readonly MainRun[] | undefined, failedJobs: readonly string[], now: Date): Verdict => {
  if (runs === undefined) {
    return { workflow: mainWorkflow, state: 'failed', detail: "main's CI runs could not be read" };
  }
  const streak = mainRedStreak(runs);
  const [newest] = streak;
  const first = streak.at(-1);
  if (newest === undefined || first === undefined) {
    return { workflow: mainWorkflow, state: 'ok', detail: 'the newest CI push run on main passed' };
  }
  const hours = (now.getTime() - Date.parse(first.created_at)) / hour;
  const since = `red for ${hours.toFixed(1)} h over ${streak.length} push${streak.length === 1 ? '' : 'es'}, since ${first.head_sha.slice(0, 9)}`;
  if (hours <= mainRedHours) {
    return { workflow: mainWorkflow, state: 'pending', detail: since, url: newest.html_url };
  }
  const jobs = failedJobs.length > 0 ? failedJobs.slice(0, 3).join(', ') : 'no failed job listed';
  return {
    workflow: mainWorkflow,
    state: 'failed',
    detail: `${since}; newest ${newest.head_sha.slice(0, 9)} red in ${jobs}. A red main blocks the automatic staging release.`,
    url: newest.html_url,
  };
};

/** One IRM alert group per red streak: the hourly runs of one streak share it, and the next streak opens another. */
export const mainAlertUid = (runs: readonly MainRun[]): string =>
  `tau-main-red-${mainRedStreak(runs).at(-1)?.id ?? 'unknown'}`;

const githubGet = async <T>(path: string, token: string): Promise<T> => {
  const response = await fetch(`https://api.github.com/${path}`, {
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
    },
  });
  if (!response.ok) {
    throw new Error(`${path}: GitHub API ${response.status}`);
  }
  return (await response.json()) as T;
};

const candidateVerdicts = async (repository: string, token: string, now: Date): Promise<Verdict[]> => {
  const references = await githubGet<ReadonlyArray<{ readonly ref: string }>>(
    `repos/${repository}/git/matching-refs/tags/desktop-staging@`,
    token,
  );
  const tags = references.map((ref) => ref.ref.replace(/^refs\/tags\//u, ''));
  const { workflow_runs: runs } = await githubGet<{ readonly workflow_runs: readonly CandidateRun[] }>(
    `repos/${repository}/actions/workflows/${candidateWorkflow.file}/runs?per_page=100`,
    token,
  );
  const recent = runs.filter((run) => now.getTime() - Date.parse(run.created_at) <= 36 * hour);
  const jobs = new Map(
    await Promise.all(
      recent.map(async (run) => {
        const page = await githubGet<{ readonly jobs: readonly RunJob[] }>(
          `repos/${repository}/actions/runs/${run.id}/jobs?per_page=100`,
          token,
        );
        return [run.id, page.jobs] as const;
      }),
    ),
  );
  const jobsOf = (run: CandidateRun): readonly RunJob[] => jobs.get(run.id) ?? [];
  return [...judgeCandidates({ tags, runs, jobsOf, now }), judgeStagingCadence({ tags, runs, jobsOf, now })];
};

/** The newest scheduled runs of a workflow on `main`, newest first: enough to cover a day of several crons. */
const recentScheduledRuns = async (
  repository: string,
  file: string,
  token: string,
): Promise<readonly ScheduledRun[]> => {
  const url = `https://api.github.com/repos/${repository}/actions/workflows/${encodeURIComponent(file)}/runs?event=schedule&branch=main&per_page=10`;
  const response = await fetch(url, {
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
    },
  });
  if (!response.ok) {
    throw new Error(`${file}: GitHub API ${response.status}`);
  }
  const body = (await response.json()) as { readonly workflow_runs: readonly ScheduledRun[] };
  return body.workflow_runs;
};

/** One page of a workflow's runs, as the Actions API lists it. */
export type LedgerRunPage = { readonly total_count: number; readonly workflow_runs: readonly LedgerRun[] };

/** The most results the runs API returns for one filtered listing. */
const listingCap = 1000;

/**
 * Every run a listing holds, page by page, counted against the `total_count` of its first page (a page past the end
 * reports 0). A listing at the API's 1,000-result cap (it may be cut there), or one whose pages end before that count, throws: a partial
 * list could hide a red run, so it fails closed.
 */
export const readAllRuns = async (getPage: (page: number) => Promise<LedgerRunPage>): Promise<LedgerRun[]> => {
  const first = await getPage(1);
  const total = first.total_count;
  if (total >= listingCap) {
    throw new Error(`${total} ledger runs in a day, at or over the listing cap of ${listingCap}; not read in part`);
  }
  const runs: LedgerRun[] = [...first.workflow_runs];
  for (let page = 2; runs.length < total; page += 1) {
    // oxlint-disable-next-line no-await-in-loop -- pages are read in order until the count is reached
    const body = await getPage(page);
    if (body.workflow_runs.length === 0) {
      throw new Error(`the listing ended at ${runs.length} of ${total} runs; not read in part`);
    }
    runs.push(...body.workflow_runs);
  }
  return runs;
};

/** The ledger job's completed runs of the last 24 hours, any event; the judge picks the red ones. */
const recentLedgerRuns = async (repository: string, token: string, now: Date): Promise<LedgerRun[]> => {
  const since = `${new Date(now.getTime() - recentWindow).toISOString().slice(0, 19)}Z`;
  return readAllRuns(async (page) =>
    githubGet<LedgerRunPage>(
      `repos/${repository}/actions/workflows/${ledgerWorkflow.file}/runs?status=completed&created=${encodeURIComponent(`>=${since}`)}&per_page=100&page=${page}`,
      token,
    ),
  );
};

/**
 * The ledger job's row from its runs, or a problem row when they cannot be read: a failed read never stops the other
 * rows from being reported and delivered.
 */
export const ledgerJobVerdict = async (read: () => Promise<readonly LedgerRun[]>, now: Date): Promise<Verdict> => {
  try {
    return judgeLedgerJob(await read(), now);
  } catch (error) {
    return {
      workflow: ledgerWorkflow,
      state: 'failed',
      detail: `the ledger job's runs could not be read: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
};

/**
 * The never-quarantine rows from the ledger state and the open owner issues, or one problem row when the state cannot
 * be read. An inbox that cannot be read leaves every such flake paging.
 */
const neverQuarantineVerdicts = async (options: {
  readonly repository: string;
  readonly token: string;
  readonly root: string;
  readonly now: Date;
  readonly issues: readonly InboxIssue[] | undefined;
}): Promise<Verdict[]> => {
  const { repository, token, root, now, issues } = options;
  let state: LedgerState | undefined;
  try {
    const github = client({ api: 'https://api.github.com', token, repository, maxRequests: 10 });
    state = await branchStore(github, stateBranch).read();
  } catch (error) {
    return [
      {
        workflow: neverQuarantineWorkflow,
        state: 'failed',
        detail: `the ledger state could not be read: ${error instanceof Error ? error.message : String(error)}`,
      },
    ];
  }
  const { projects } = await readWorkspace(root);
  return judgeNeverQuarantine(state, projects, { now, issues });
};

/**
 * The open owner issues with their comments and state times, from the flake tracker (ruling O4,
 * `ci-flake-tracker.ts`) when `env` holds its token and from the repository itself otherwise, or `undefined` when they
 * cannot be read.
 */
const openInbox = async (
  repository: string,
  token: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<InboxIssue[] | undefined> => {
  try {
    const api = 'https://api.github.com';
    const tracker = trackerRepository(env);
    const { client: github } = trackerRouting(
      client({ api, token, repository, maxRequests: 300 }),
      tracker === undefined
        ? undefined
        : client({ api, token: env['FLAKE_TRACKER_TOKEN'] ?? '', repository: tracker, maxRequests: 300 }),
    );
    return await readInbox(github, { state: 'open', label: inboxLabel, stateSince: true });
  } catch {
    return undefined;
  }
};

/**
 * The rows that read the owner issues: the never-quarantine flakes and the inbox (W9, W10). The workflow reads them in
 * its own job, which holds the flake tracker's token, and hands them to the alerting job as `INBOX_VERDICTS`.
 */
export const inboxVerdicts = async (options: {
  readonly repository: string;
  readonly token: string;
  readonly root: string;
  readonly now: Date;
  readonly env: Readonly<Record<string, string | undefined>>;
}): Promise<Verdict[]> => {
  const { repository, token, root, now, env } = options;
  const inbox = await openInbox(repository, token, env);
  return [
    ...(await neverQuarantineVerdicts({ repository, token, root, now, issues: inbox })),
    ...judgeInbox(inbox, now),
  ];
};

/** The workflow names the inbox job's rows are reported under, when the job did not report. */
const inboxJobWorkflows: readonly ScheduledWorkflow[] = [neverQuarantineWorkflow, ...Object.values(inboxWorkflows)];

const verdictStates = new Set<string>(['ok', 'pending', 'red', 'failed', 'missing']);

const isVerdict = (value: unknown): value is Verdict => {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const { workflow, state, detail, url } = value as Record<string, unknown>;
  if (typeof workflow !== 'object' || workflow === null) {
    return false;
  }
  const { file, name, crons } = workflow as Record<string, unknown>;
  return (
    typeof file === 'string' &&
    typeof name === 'string' &&
    Array.isArray(crons) &&
    crons.every((cron) => typeof cron === 'string') &&
    typeof state === 'string' &&
    verdictStates.has(state) &&
    typeof detail === 'string' &&
    (url === undefined || typeof url === 'string')
  );
};

/**
 * The inbox job's rows from its output: a JSON array of verdicts. An empty or malformed output (the job failed, or a
 * dispatch from another ref was refused its environment) is one problem row per kind, as an unreadable inbox is.
 */
export const parseInboxVerdicts = (text: string): Verdict[] => {
  try {
    const parsed: unknown = JSON.parse(text);
    if (Array.isArray(parsed) && parsed.length > 0 && parsed.every((verdict) => isVerdict(verdict))) {
      return parsed;
    }
  } catch {
    // Reported below.
  }
  return inboxJobWorkflows.map((workflow) => ({
    workflow,
    state: 'failed',
    detail: 'the flake inbox job did not report: the owner issues could not be read',
  }));
};

/** The e2e nightly's rows (WP5), or one failed row when its runs or owners cannot be read. */
export const nightlyVerdicts = async (
  workflow: ScheduledWorkflow,
  read: () => Promise<ReturnType<typeof judgeNightly>>,
): Promise<Verdict[]> => {
  try {
    const rows = await read();
    return rows.map((row) => ({
      workflow: { ...workflow, name: row.name },
      state: row.state,
      detail: row.detail,
      ...(row.url ? { url: row.url } : {}),
    }));
  } catch (error) {
    return [
      {
        workflow,
        state: 'failed',
        detail: `the nightly's runs could not be read: ${error instanceof Error ? error.message : String(error)}`,
      },
    ];
  }
};

/** The `main` row and its streak's runs (`undefined` when they cannot be read). */
const mainVerdict = async (
  repository: string,
  token: string,
  now: Date,
): Promise<{ readonly verdict: Verdict; readonly runs: readonly MainRun[] | undefined }> => {
  let runs: readonly MainRun[] | undefined;
  try {
    ({ workflow_runs: runs } = await githubGet<{ readonly workflow_runs: readonly MainRun[] }>(
      `repos/${repository}/actions/workflows/${mainWorkflow.file}/runs?branch=main&event=push&per_page=50`,
      token,
    ));
  } catch {
    return { verdict: judgeMain(undefined, [], now), runs: undefined };
  }
  const [newest] = mainRedStreak(runs);
  let failedJobs: string[] = [];
  if (newest !== undefined) {
    try {
      const { jobs } = await githubGet<{ readonly jobs: readonly RunJob[] }>(
        `repos/${repository}/actions/runs/${newest.id}/jobs?per_page=100`,
        token,
      );
      failedJobs = jobs.filter((job) => job.conclusion === 'failure').map((job) => job.name);
    } catch {
      // The row still alerts without the job names.
    }
  }
  return { verdict: judgeMain(runs, failedJobs, now), runs };
};

/** Every row of the daily run: scheduled workflows, candidate gates and cadence, and the flake quarantine. */
const everyVerdict = async (context: {
  readonly repository: string;
  readonly token: string;
  readonly now: Date;
  /** The never-quarantine and inbox rows. */
  readonly inbox: () => Promise<Verdict[]>;
}): Promise<Verdict[]> => {
  const { repository, token, now, inbox } = context;
  const root = resolve(import.meta.dirname, '../..');
  const workflows = await scheduledWorkflows(resolve(root, '.github/workflows'));
  const quarantineFiles = await readQuarantineFiles(root);
  const scheduled = await Promise.all(
    workflows.map(async (workflow) =>
      workflow.file === nightlyWorkflowFile
        ? nightlyVerdicts(workflow, async () => {
            const github = client({ api: 'https://api.github.com', token, repository, maxRequests: 300 });
            const history = await scheduledHistory(github, now);
            const owners = await readOwners(root);
            return judgeNightly(history, owners, now);
          })
        : [judgeRuns(workflow, await recentScheduledRuns(repository, workflow.file, token), now)],
    ),
  );
  return [
    ...scheduled.flat(),
    ...(await candidateVerdicts(repository, token, now)),
    ...judgeQuarantine(quarantineFiles, now.toISOString().slice(0, 10), repository),
    await ledgerJobVerdict(async () => recentLedgerRuns(repository, token, now), now),
    judgeDebt(quarantineFiles),
    ...(await inbox()),
    ...judgeQuarantinePulls(await openPulls(repository, token), now),
  ];
};

const main = async (args: readonly string[]): Promise<number> => {
  let summary: string | undefined;
  let testAlert = false;
  let only: 'cadence' | 'main' | undefined;
  let inboxOutput: string | undefined;
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === '--summary' && args[index + 1]) {
      summary = args[++index];
    } else if (args[index] === '--inbox-verdicts' && args[index + 1]) {
      inboxOutput = args[++index];
    } else if (args[index] === '--test-alert') {
      testAlert = true;
    } else if (args[index] === '--cadence-only' || args[index] === '--main-only') {
      only = args[index] === '--main-only' ? 'main' : 'cadence';
    } else {
      return 2;
    }
  }
  const cadenceOnly = only === 'cadence';
  const { GITHUB_TOKEN: token, GITHUB_REPOSITORY: repository, CI_ALERT_WEBHOOK_URL: webhook } = process.env;
  if (!token || !repository) {
    return 2;
  }
  const root = resolve(import.meta.dirname, '../..');
  if (inboxOutput !== undefined) {
    if (trackerRepository(process.env) === undefined) {
      console.log(`::warning title=Flake tracker::${trackerFollowUp}`);
    }
    const rows = await inboxVerdicts({ repository, token, root, now: new Date(), env: process.env });
    await appendFile(inboxOutput, `verdicts=${JSON.stringify(rows)}\n`);
    console.log(`${rows.length} inbox row(s) written.`);
    return 0;
  }
  const runUrl = `${process.env['GITHUB_SERVER_URL'] ?? 'https://github.com'}/${repository}/actions/runs/${process.env['GITHUB_RUN_ID'] ?? ''}`;
  const now = new Date();

  const mainRow = only === 'main' ? await mainVerdict(repository, token, now) : undefined;
  const verdicts = mainRow
    ? [mainRow.verdict]
    : cadenceOnly
      ? [
          ...cadenceVerdicts(await candidateVerdicts(repository, token, now)),
          ...judgeQuarantinePulls(await openPulls(repository, token), now),
        ]
      : await everyVerdict({
          repository,
          token,
          now,
          inbox: async () => {
            // The workflow's inbox job reads the owner issues with the tracker's token; a local run reads them itself.
            const handed = process.env['INBOX_VERDICTS'];
            return handed === undefined
              ? inboxVerdicts({ repository, token, root, now, env: process.env })
              : parseInboxVerdicts(handed);
          },
        });
  const problems = verdicts.filter((verdict) => verdict.state === 'failed' || verdict.state === 'missing');

  const table = [
    '| Workflow | State | Detail |',
    '| --- | --- | --- |',
    ...verdicts.map(
      (verdict) =>
        `| ${verdict.workflow.name} (\`${verdict.workflow.file}\`) | ${verdict.state} | ${verdict.url ? `[${verdict.detail}](${verdict.url})` : verdict.detail} |`,
    ),
  ].join('\n');
  console.log(table);
  if (summary) {
    await appendFile(summary, `## Nightly watchdog\n\n${table}\n`);
  }

  const toSend: readonly Verdict[] = testAlert
    ? [
        {
          workflow: { file: 'nightly-watchdog.yml', name: 'Nightly watchdog', crons: [] },
          state: 'failed',
          detail: 'test alert, no action needed',
        },
      ]
    : problems;
  if (toSend.length === 0) {
    return 0;
  }
  if (!webhook) {
    console.error('CI_ALERT_WEBHOOK_URL is not set: nothing was delivered.');
    return 1;
  }
  const payload = alertPayload(toSend, now, runUrl);
  if (cadenceOnly) {
    payload.alert_uid = cadenceAlertUid(now);
  }
  if (mainRow) {
    payload.alert_uid = mainAlertUid(mainRow.runs ?? []);
    payload.title = 'Tau main is red';
  }
  if (testAlert) {
    payload.alert_uid = `tau-nightly-test-${now.toISOString()}`;
  }
  const response = await fetch(webhook, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    console.error(`Alert delivery failed: HTTP ${response.status}`);
    return 1;
  }
  console.log(`Alert delivered for ${toSend.length} workflow(s).`);
  return 0;
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = await main(process.argv.slice(2));
}
