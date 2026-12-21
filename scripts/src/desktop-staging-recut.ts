/**
 * Decide whether the hourly schedule of `release-desktop-staging.yml` re-cuts a failed desktop staging candidate
 * (staging CD R6, Brain `research/desktop-staging-cd.md`, Finding 4).
 *
 * A red cut waits for the next green `ci.yml` push run on `main`. On a busy day that is minutes away; on a quiet one it
 * is not (cut 1703 failed on 2026-11-21 and the next cut started 44 hours later). One infrastructure loss also costs a
 * whole cut. Each hour the schedule's `recut` job runs this and acts on one of three answers:
 *
 * - `rerun` the newest cut's failed jobs, once: every red gate job of that cut lost its runner (the annotation GitHub
 *   writes when a hosted runner stops answering), and it is the cut's first attempt.
 * - `cut` the newest cut's commit again, as a dispatch (Apple silicon only, not notarized, every gate): that cut is
 *   red and no run but these hourly decisions has started for two hours.
 * - `none` otherwise.
 *
 * Every answer but `none` needs all of these:
 * - No run of the workflow is queued or in progress. A cut, a dispatch for any commit, or an automatic run that is
 *   about to cut makes the schedule stand aside, so it never cuts beside a manual dispatch.
 * - The commit has fewer than two cut attempts (`maxCutsPerSha`). A rerun counts as an attempt.
 *
 * A run cut a candidate when it ran for at least `cutMinutes`. A selection that cut nothing (busy, released or
 * unaffected) ends in 1–3 minutes. Its commit is the one its selection log names ("Releasing <sha>, …").
 *
 * Usage: node scripts/src/desktop-staging-recut.ts --run-id <this run's id> [--output <file>]
 * Env: GITHUB_TOKEN, GITHUB_REPOSITORY. Writes `action`, `sha` and `run` lines to `--output` (`$GITHUB_OUTPUT`).
 * Exit codes: 0 decided; 2 usage.
 */
import { appendFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { client } from '#ci-github-client.js';
import type { Client } from '#ci-github-client.js';

/** The wall time below which a run of the workflow selected nothing (see the file header). */
export const cutMinutes = 10;

/** The most cut attempts any one commit gets, counting a dispatched cut and a rerun as attempts. */
export const maxCutsPerSha = 2;

/** How long nothing may have started before the schedule re-cuts a red candidate. */
export const quietHours = 2;

/** How far back the decision reads the workflow's runs. */
export const lookbackHours = 48;

/** The caller job names of the gates `release-desktop-staging.yml` runs before it tags. */
export const gatePrefixes = [
  'Shell gate',
  'Native benchmark gate',
  'Intel native gate',
  'Packaged desktop gate',
  'Rehearsal gate',
] as const;

/** The check-run annotation GitHub writes when a hosted runner stops answering. */
export const lostRunner = 'The hosted runner lost communication with the server';

/** A run of `release-desktop-staging.yml`, as the Actions API reports it. */
export type RecutRun = {
  readonly id: number;
  readonly run_number: number;
  readonly event: string;
  readonly status: string;
  readonly conclusion?: string | undefined;
  readonly created_at: string;
  readonly updated_at: string;
  readonly run_started_at?: string | undefined;
  readonly run_attempt?: number | undefined;
};

/** A job of a run, with the annotations of a red one. */
export type RecutJob = {
  readonly id: number;
  readonly name: string;
  readonly status: string;
  readonly conclusion?: string | undefined;
};

export type Decision =
  | { readonly action: 'none'; readonly reason: string }
  | { readonly action: 'cut'; readonly reason: string; readonly sha: string }
  | { readonly action: 'rerun'; readonly reason: string; readonly sha: string; readonly run: number };

/** Whether a completed run cut a candidate: its gates ran, so it took at least `cutMinutes`. */
export const isCut = (run: RecutRun): boolean =>
  run.status === 'completed' &&
  /* A skipped run selected nothing however long it waited for a runner (run 50374903147: 15 min, skipped). */
  run.conclusion !== 'skipped' &&
  Date.parse(run.updated_at) - Date.parse(run.run_started_at ?? run.created_at) >= cutMinutes * 60 * 1000;

/** The commit a run's selection released, from its log line `Releasing <sha>, the newest main commit with green CI.` */
export const releasedSha = (log: string): string | undefined => /Releasing ([0-9a-f]{40})\b/u.exec(log)?.[1];

/** Whether a job is one of the candidate gates (`<caller job name> / <callee job name>`). */
const isGate = (job: RecutJob): boolean => gatePrefixes.some((prefix) => job.name.startsWith(`${prefix} /`));

/**
 * The gate jobs that made a cut red. When a gate failed, the fail-fast jobs (staging CD R7) cancel the gates beside it,
 * so the cancelled ones are not causes and only the failed or timed-out ones count; a cut that only has cancelled gates
 * (its runner or the job time limit ended it) is judged by those.
 */
export const redGates = (jobs: readonly RecutJob[]): RecutJob[] => {
  const ended = jobs.filter((job) => isGate(job) && job.status === 'completed');
  const failed = ended.filter((job) => job.conclusion === 'failure' || job.conclusion === 'timed_out');
  return failed.length > 0 ? failed : ended.filter((job) => job.conclusion === 'cancelled');
};

/**
 * Decide the hourly schedule's action.
 *
 * @param input.self - This run's id, which is in progress and never counts as in flight.
 * @param input.runs - The workflow's runs of the last `lookbackHours`, any event.
 * @param input.newestCut - The newest completed cut's commit, red gate jobs and whether each lost its runner.
 * @param input.cutsOn - The cut attempts of the newest cut's commit.
 * @param input.now - The decision time.
 */
export const decideRecut = (input: {
  readonly self: number;
  readonly runs: readonly RecutRun[];
  readonly newestCut?:
    | { readonly run: RecutRun; readonly sha: string | undefined; readonly redLostRunner: readonly boolean[] }
    | undefined;
  readonly cutsOn: number;
  readonly now: Date;
}): Decision => {
  const { self, runs, newestCut, cutsOn, now } = input;
  const inFlight = runs.filter((run) => run.id !== self && run.status !== 'completed');
  if (inFlight.length > 0) {
    const names = inFlight.map((run) => `${run.run_number} (${run.event}, ${run.status})`).join(', ');
    return { action: 'none', reason: `a run is in flight: ${names}` };
  }
  if (!newestCut) {
    return { action: 'none', reason: `no cut in the last ${lookbackHours} h` };
  }
  const { run, sha, redLostRunner } = newestCut;
  if (run.conclusion === 'success') {
    return { action: 'none', reason: `the newest cut, ${run.run_number}, is green` };
  }
  if (!sha) {
    return { action: 'none', reason: `the newest cut, ${run.run_number}, names no released commit` };
  }
  if (cutsOn >= maxCutsPerSha) {
    return { action: 'none', reason: `${sha} already has ${cutsOn} cut attempts (at most ${maxCutsPerSha})` };
  }
  if ((run.run_attempt ?? 1) === 1 && redLostRunner.length > 0 && redLostRunner.every(Boolean)) {
    return {
      action: 'rerun',
      reason: `every red gate job of cut ${run.run_number} lost its runner`,
      sha,
      run: run.id,
    };
  }
  // The hourly decisions themselves never end the quiet.
  const started = runs.filter((other) => other.id !== self && other.event !== 'schedule');
  const newestStart = Math.max(Date.parse(run.created_at), ...started.map((other) => Date.parse(other.created_at)));
  const quietFor = (now.getTime() - newestStart) / (60 * 60 * 1000);
  if (quietFor < quietHours) {
    return {
      action: 'none',
      reason: `cut ${run.run_number} is red, but a run started ${quietFor.toFixed(1)} h ago (re-cut after ${quietHours} h)`,
    };
  }
  return {
    action: 'cut',
    reason: `cut ${run.run_number} is red and nothing started for ${quietFor.toFixed(1)} h`,
    sha,
  };
};

const workflowFile = 'release-desktop-staging.yml';

/** What a cut released, from its selection job's log: a commit, `skipped` when its selection was skipped and released
 * nothing, or `undefined` when the commit is unknown. */
const cutSha = async (github: Client, run: RecutRun): Promise<string | undefined> => {
  const { jobs } = await github.get<{ jobs: RecutJob[] }>(
    `/repos/${github.repository}/actions/runs/${run.id}/attempts/1/jobs?per_page=100`,
  );
  const selection = jobs.find((job) => job.name === 'Select the staging desktop candidate');
  /* A skipped selection released nothing and has no log: GitHub answers 404 for it, which failed every re-cut whose
   * window held such a cut (2026-12-18 onward). */
  if (selection?.conclusion === 'skipped') {
    return 'skipped';
  }
  return selection
    ? releasedSha(await github.getText(`/repos/${github.repository}/actions/jobs/${selection.id}/logs`))
    : undefined;
};

const main = async (args: readonly string[]): Promise<number> => {
  let values;
  try {
    ({ values } = parseArgs({
      args: [...args],
      options: { 'run-id': { type: 'string', default: '' }, output: { type: 'string', default: '' } },
    }));
  } catch (error) {
    console.error(String(error));
    return 2;
  }
  const self = Number(values['run-id']);
  const { GITHUB_TOKEN: token, GITHUB_REPOSITORY: repository } = process.env;
  if (!token || !repository || !Number.isSafeInteger(self) || self <= 0) {
    console.error(
      'Usage: GITHUB_TOKEN=... GITHUB_REPOSITORY=... node scripts/src/desktop-staging-recut.ts --run-id <id> [--output <file>]',
    );
    return 2;
  }
  const github = client({ api: 'https://api.github.com', token, repository, maxRequests: 300 });
  const now = new Date();
  const since = `${new Date(now.getTime() - lookbackHours * 60 * 60 * 1000).toISOString().slice(0, 19)}Z`;
  const { workflow_runs: runs } = await github.get<{ workflow_runs: RecutRun[] }>(
    `/repos/${repository}/actions/workflows/${workflowFile}/runs?branch=main&created=>=${since}&per_page=100`,
  );
  const cuts = runs.filter((run) => isCut(run)).sort((a, b) => b.created_at.localeCompare(a.created_at));
  /* The newest cut is the newest run whose selection was not skipped: a run can take `cutMinutes` waiting for a runner
   * and still release nothing, and it must not hide an earlier red cut. A cut whose commit is unknown still stops the
   * search, so the decision stays `none` rather than retrying an older cut. */
  let newest: RecutRun | undefined;
  let sha: string | undefined;
  for (const cut of cuts) {
    // oxlint-disable-next-line no-await-in-loop -- newest first, stopping at the first that was not skipped
    const released = await cutSha(github, cut);
    if (released !== 'skipped') {
      newest = cut;
      sha = released;
      break;
    }
  }
  let newestCut;
  let cutsOn = 0;
  if (newest) {
    const { jobs } = await github.get<{ jobs: RecutJob[] }>(
      `/repos/${repository}/actions/runs/${newest.id}/jobs?per_page=100`,
    );
    const redLostRunner = await Promise.all(
      redGates(jobs).map(async (job) => {
        const annotations = await github.get<ReadonlyArray<{ readonly message: string }>>(
          `/repos/${repository}/check-runs/${job.id}/annotations`,
        );
        return annotations.some((annotation) => annotation.message.includes(lostRunner));
      }),
    );
    newestCut = { run: newest, sha, redLostRunner };
    if (sha) {
      for (const cut of cuts) {
        // oxlint-disable-next-line no-await-in-loop -- one selection log per cut of the window, in order
        if (cut.id === newest.id || (await cutSha(github, cut)) === sha) {
          cutsOn += cut.run_attempt ?? 1;
        }
      }
    }
  }
  const decision = decideRecut({ self, runs, newestCut, cutsOn, now });
  console.log(`${decision.action}: ${decision.reason}`);
  if (values.output) {
    const lines = [`action=${decision.action}`];
    if (decision.action !== 'none') {
      lines.push(`sha=${decision.sha}`);
    }
    if (decision.action === 'rerun') {
      lines.push(`run=${decision.run}`);
    }
    await appendFile(values.output, `${lines.join('\n')}\n`);
  }
  return 0;
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = await main(process.argv.slice(2));
}
