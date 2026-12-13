/**
 * One daily number for the merge queue (WP11 of the CI flake strategy reset, Brain
 * `research/ci-flake-strategy-reset-blueprint.md`, "Targets, read from the ledger daily"): unrelated ejections per 100
 * landings over the last seven days, by lane, with the alert at 4. The pure half; `ci-ejection-report-cli.ts` reads the
 * runs, jobs, pull-request timelines and the flake ledger state, and `ci-ejection-report.yml` runs it daily. It replaces
 * the weekly `ci-queue-health.yml`, which re-walked every job of every run and hit its 30-minute timeout.
 *
 * The method is the blueprint's (Methodology, "How an ejection is classed"):
 *
 * - An **ejection** is a `removed_from_merge_queue` event on a pull request that is not followed by `merged` within two
 *   minutes. It is **caused by CI** when the merge-group run of that pull request in flight at the removal (the newest
 *   one created before it) has a job that failed: an own failure. A removal with no such run (the entry was rebuilt
 *   behind another, or the author pushed) is not counted.
 * - It is **unrelated** (not the pull request's fault) when the pull request went back into the queue with no commit or
 *   force-push in between, when the flake ledger paired the failing run's failure with a pass on the same inputs (a
 *   gating `same-hash` or `lineage` event), or when the failure is the machinery's: only the required gate failed, or
 *   the failed step is infrastructure (`infrastructureStep`). It is a **real** regression when a push came first, and
 *   **open** when nothing has followed yet (it is not counted against the rate until it resolves).
 * - A **landing** is a pull request merged into `main` in the window.
 *
 * The lane is the job that failed first, other than the gate and the `Fail fast` jobs ({@link laneOf}).
 */
import type { FlakeEvent, LedgerState } from '#ci-flake-ledger-state.js';
import { requiredGateJob } from '#ci-queue-health.js';
import type { WorkflowJob, WorkflowRun } from '#ci-queue-health.js';

/** Unrelated ejections per 100 landings at or above which the report alerts. */
export const alertRate = 4;
/** The report's window, in days. */
export const windowDays = 7;
/** A removal followed by `merged` within this many milliseconds is the queue landing the entry, not an ejection. */
const mergeSlack = 2 * 60 * 1000;

const failedConclusions = new Set(['failure', 'timed_out']);
const failFastPrefix = 'Fail fast';
const shadowRowPrefix = 'Shadow end-to-end';
/** Steps whose failure is the runner, the network or the CI machinery, never the change. */
export const infrastructureStep =
  /^(Set up job|Checkout|Setup |Install |Download |Restore |Cache |Fetch |Find the merge-queue verdict|Upload )/u;

/** A timeline event (`GET /repos/{repo}/issues/{n}/timeline`), only the fields the report reads. */
export type TimelineEvent = {
  readonly event: string;
  readonly created_at?: string | undefined;
  /** A `committed` event carries no `created_at`: its commit's committer date stands in. */
  readonly committer?: { readonly date?: string | undefined } | undefined;
};

/** A merged pull request (`GET /repos/{repo}/pulls?state=closed`), only the fields the report reads. */
export type PullRequest = { readonly number: number; readonly merged_at?: string | undefined };

export type EjectionClass = 'unrelated' | 'real' | 'open';

/** Why an ejection is unrelated. */
export type UnrelatedReason = 'put back unchanged' | 'ledger-paired' | 'machinery';

export type Ejection = {
  readonly pullRequest: number;
  readonly removedAt: string;
  readonly run: number;
  readonly lane: string;
  readonly class: EjectionClass;
  readonly reason?: UnrelatedReason | undefined;
};

export type LaneCount = { readonly lane: string; readonly unrelated: number; readonly real: number };

export type EjectionReport = {
  readonly window: { readonly from: string; readonly to: string };
  readonly landings: number;
  readonly ejections: readonly Ejection[];
  readonly unrelated: number;
  readonly real: number;
  readonly open: number;
  /** Unrelated ejections per 100 landings, one decimal; undefined with no landing. */
  readonly rate: number | undefined;
  readonly alert: boolean;
  readonly lanes: readonly LaneCount[];
};

const queueBranch = /^gh-readonly-queue\/[^/]+\/pr-(\d+)-[0-9a-f]{40}$/u;

/** The pull request a merge-group run tested. */
export const runPullRequest = (run: WorkflowRun): number | undefined => {
  const match = queueBranch.exec(run.head_branch ?? '');
  return match?.[1] ? Number(match[1]) : undefined;
};

const failed = (job: WorkflowJob): boolean => Boolean(job.conclusion && failedConclusions.has(job.conclusion));

/** The run's own failed jobs: every failed job except the `Fail fast` jobs and the non-gating shadow rows. */
export const ownFailures = (jobs: readonly WorkflowJob[]): WorkflowJob[] =>
  jobs.filter((job) => failed(job) && !job.name.startsWith(failFastPrefix) && !job.name.startsWith(shadowRowPrefix));

/**
 * A job's lane: a called workflow's job by its caller (`Windows unit / Windows unit (host)` is `Windows unit`), a browser
 * end-to-end row by its suite, any other job by its name without the matrix suffix.
 */
export const laneOf = (name: string): string => {
  const caller = name.indexOf(' / ');
  if (caller !== -1) {
    return name.slice(0, caller);
  }
  if (name.startsWith('Browser end-to-end')) {
    return name;
  }
  const open = name.indexOf(' (');
  return open === -1 ? name : name.slice(0, open);
};

/** The lane a failed run is charged to: the first lane job to fail, else the gate. */
export const failedLane = (jobs: readonly WorkflowJob[]): string => {
  const lanes = ownFailures(jobs)
    .filter((job) => job.name !== requiredGateJob)
    .sort((a, b) => (a.completed_at ?? '').localeCompare(b.completed_at ?? '') || a.name.localeCompare(b.name));
  return lanes[0] ? laneOf(lanes[0].name) : `Gate (${requiredGateJob})`;
};

/** Whether a failed run failed in the machinery: only the gate failed, or every failed job failed in an infrastructure step. */
export const machineryFailure = (jobs: readonly WorkflowJob[]): boolean => {
  const own = ownFailures(jobs);
  const lanes = own.filter((job) => job.name !== requiredGateJob);
  if (own.length > 0 && lanes.length === 0) {
    return true;
  }
  return (
    lanes.length > 0 &&
    lanes.every((job) => {
      const step = job.steps?.find((entry) => entry.conclusion && failedConclusions.has(entry.conclusion));
      return step !== undefined && infrastructureStep.test(step.name);
    })
  );
};

/** The failing runs the ledger paired with a pass on the same inputs: gating `same-hash` and `lineage` events. */
export const ledgerPairedRuns = (state: Pick<LedgerState, 'identities'> | undefined): Set<number> =>
  new Set(
    Object.values(state?.identities ?? {}).flatMap((identity) =>
      identity.events
        .filter((event: FlakeEvent) => event.kind !== 'retry' && event.shadow !== true)
        .map((event) => event.failedRun),
    ),
  );

/** One pull request's queue history: its merge-group runs (with their jobs when the run failed) and its timeline. */
export type PullHistory = {
  readonly pullRequest: number;
  readonly runs: ReadonlyArray<{ readonly run: WorkflowRun; readonly jobs?: readonly WorkflowJob[] | undefined }>;
  readonly timeline: readonly TimelineEvent[];
};

const timeOf = (event: TimelineEvent): string | undefined => event.created_at ?? event.committer?.date;
const at = (event: TimelineEvent): number => Date.parse(timeOf(event) ?? '');

/** The ejections of one pull request whose removal falls in the window. */
export const ejectionsOf = (
  history: PullHistory,
  context: { readonly window: { readonly from: string; readonly to: string }; readonly paired: ReadonlySet<number> },
): Ejection[] => {
  const events = history.timeline.filter((event) => timeOf(event) !== undefined).toSorted((a, b) => at(a) - at(b));
  const from = Date.parse(context.window.from);
  const to = Date.parse(context.window.to);
  const result: Ejection[] = [];
  const matched = new Set<number>();
  for (const [index, removal] of events.entries()) {
    const removedAt = at(removal);
    if (removal.event !== 'removed_from_merge_queue' || removedAt < from || removedAt > to) {
      continue;
    }
    const later = events.slice(index + 1);
    if (later.some((event) => event.event === 'merged' && at(event) - removedAt <= mergeSlack)) {
      continue;
    }
    /* The run in flight was built after the entry last went into the queue; one run ejects at most once. */
    const added = events.slice(0, index).findLast((event) => event.event === 'added_to_merge_queue');
    const since = added ? at(added) : Number.NEGATIVE_INFINITY;
    const inFlight = history.runs
      .filter((entry) => {
        const created = Date.parse(entry.run.created_at);
        return created <= removedAt && created >= since && !matched.has(entry.run.id);
      })
      .toSorted((a, b) => Date.parse(b.run.created_at) - Date.parse(a.run.created_at))[0];
    const jobs = inFlight?.jobs;
    if (!inFlight || !jobs || ownFailures(jobs).length === 0) {
      continue;
    }
    matched.add(inFlight.run.id);
    const next = later.find((event) =>
      ['added_to_merge_queue', 'committed', 'head_ref_force_pushed', 'merged'].includes(event.event),
    );
    let ejectionClass: EjectionClass;
    let reason: UnrelatedReason | undefined;
    if (next?.event === 'added_to_merge_queue') {
      ejectionClass = 'unrelated';
      reason = 'put back unchanged';
    } else if (context.paired.has(inFlight.run.id)) {
      ejectionClass = 'unrelated';
      reason = 'ledger-paired';
    } else if (machineryFailure(jobs)) {
      ejectionClass = 'unrelated';
      reason = 'machinery';
    } else {
      ejectionClass = next === undefined ? 'open' : 'real';
    }
    result.push({
      pullRequest: history.pullRequest,
      removedAt: removal.created_at ?? '',
      run: inFlight.run.id,
      lane: failedLane(jobs),
      class: ejectionClass,
      ...(reason ? { reason } : {}),
    });
  }
  return result;
};

/** The report: every pull request's ejections in the window, the landings, the rate and the lanes. */
export const buildEjectionReport = (input: {
  readonly window: { readonly from: string; readonly to: string };
  readonly histories: readonly PullHistory[];
  readonly merged: readonly PullRequest[];
  readonly state?: Pick<LedgerState, 'identities'> | undefined;
}): EjectionReport => {
  const paired = ledgerPairedRuns(input.state);
  const ejections = input.histories
    .flatMap((history) => ejectionsOf(history, { window: input.window, paired }))
    .toSorted((a, b) => a.removedAt.localeCompare(b.removedAt));
  const landings = input.merged.filter(
    (pull) => pull.merged_at && pull.merged_at >= input.window.from && pull.merged_at <= input.window.to,
  ).length;
  const count = (ejectionClass: EjectionClass): number =>
    ejections.filter((ejection) => ejection.class === ejectionClass).length;
  const unrelated = count('unrelated');
  const rate = landings > 0 ? Math.round((unrelated / landings) * 1000) / 10 : undefined;
  const lanes = new Map<string, { unrelated: number; real: number }>();
  for (const ejection of ejections) {
    if (ejection.class === 'open') {
      continue;
    }
    const lane = lanes.get(ejection.lane) ?? { unrelated: 0, real: 0 };
    lane[ejection.class] += 1;
    lanes.set(ejection.lane, lane);
  }
  return {
    window: input.window,
    landings,
    ejections,
    unrelated,
    real: count('real'),
    open: count('open'),
    rate,
    alert: rate !== undefined && rate >= alertRate,
    lanes: [...lanes]
      .map(([lane, counts]) => ({ lane, ...counts }))
      .toSorted((a, b) => b.unrelated - a.unrelated || b.real - a.real || a.lane.localeCompare(b.lane)),
  };
};

const per100 = (count: number, landings: number): string =>
  landings > 0 ? (Math.round((count / landings) * 1000) / 10).toFixed(1) : '—';

const cell = (text: string): string => text.replaceAll('|', String.raw`\|`).replaceAll('`', "'");

/** The report as Markdown: the number, the lanes and every ejection. */
export const renderEjectionReport = (report: EjectionReport, repository: string): string => {
  const rate = report.rate === undefined ? 'no landing' : report.rate.toFixed(1);
  const lines = [
    '## Unrelated ejections per 100 landings',
    '',
    `**${rate}** (${report.unrelated} unrelated ejections, ${report.landings} landings, ${report.window.from.slice(0, 16)}Z to ${report.window.to.slice(0, 16)}Z). Target 2 or less; the alert is at ${alertRate}${report.alert ? ': **alerting**' : ''}.`,
    '',
    `${report.real} real regressions caught (the pull request was pushed before it went back); ${report.open} ejections not resolved yet.`,
    '',
    '| Lane | Unrelated | Per 100 landings | Real |',
    '| --- | ---: | ---: | ---: |',
    ...report.lanes.map(
      (lane) =>
        `| ${cell(lane.lane)} | ${lane.unrelated} | ${per100(lane.unrelated, report.landings)} | ${lane.real} |`,
    ),
    '',
    '<details><summary>Every ejection caused by CI</summary>',
    '',
    '| Removed (UTC) | Pull request | Run | Lane | Class |',
    '| --- | --- | --- | --- | --- |',
    ...report.ejections.map(
      (ejection) =>
        `| ${ejection.removedAt.slice(5, 16).replace('T', ' ')} | #${ejection.pullRequest} | [${ejection.run}](https://github.com/${repository}/actions/runs/${ejection.run}) | ${cell(ejection.lane)} | ${ejection.class}${ejection.reason ? ` (${ejection.reason})` : ''} |`,
    ),
    '',
    '</details>',
    '',
  ];
  return lines.join('\n');
};
