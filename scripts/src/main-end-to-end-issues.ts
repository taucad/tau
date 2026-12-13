/**
 * Ring 1's suite issues (CI flake strategy reset, "Recommended architecture": "Red: ... one private issue per suite").
 * After a run of `main-e2e.yml`, the `Track red suites` job hands this module the run's jobs: each red suite gets one
 * open issue on the flake tracker, found by its marker or opened, and a comment per red run with the run, the commit
 * range since the last green run and the failing tests its log names. A suite with an open issue that is green again
 * gets one comment saying so; its owner closes the issue.
 *
 * A suite is a job of the run, named without the called workflow's prefix (`Windows unit / `) and without a shard
 * (`revisions 2/3` is `revisions`), so a sharded row keeps one issue. The plan, the report and the called workflows'
 * row selection are machinery, not suites: a red plan is the run's own report.
 *
 * Issues go through the tracker routing client (`ci-flake-tracker.ts`): on `taucad/tau-brain` with a tracker token, and
 * on the repository itself without one, as the flake ledger's owner issues do. Markers count only from the automation's
 * accounts (`markerAuthors`), so another author cannot pose as an issue or a comment of this job.
 *
 * Only `node:` modules and the shared client, so a workflow can run it from a sparse checkout.
 */
import type { Client } from '#ci-github-client.js';
import { isMarkerAuthor } from '#ci-github-client.js';

/** The name of the job that runs this module; never a suite. */
export const trackJobName = 'Track red suites';
/** Jobs of `main-e2e.yml` (and of the workflows it calls) that are machinery, not suites. */
const machinery = [
  /^Plan the ring 1 rows$/u,
  /^Report$/u,
  new RegExp(`^${trackJobName}$`, 'u'),
  /^Select the .+ rows$/u,
];
/** A job conclusion that makes its suite red. A job that hit its own timeout ends `cancelled`. */
const redConclusions = new Set(['failure', 'cancelled', 'timed_out']);
/** Issues opened and comments written per run; the rest wait for the next red run. */
export const maximumWrites = 12;
/** Failing tests listed per suite in one comment. */
const maximumTests = 20;

export type RunJob = {
  readonly id: number;
  readonly name: string;
  readonly status?: string;
  /** `null` while the job runs; read only with `??` or a comparison. */
  readonly conclusion?: string;
  readonly html_url?: string;
};

export type Suite = {
  readonly suite: string;
  readonly red: boolean;
  readonly jobs: readonly RunJob[];
};

/**
 * The suite a job belongs to, or `undefined` for machinery: `Windows unit / Windows unit (revisions 2/3)` is
 * `Windows unit (revisions)`, `Shadow end-to-end (ui-e2e test:e2e:journey-viewer-3)` is itself.
 */
export const suiteOf = (job: string): string | undefined => {
  const name = job.includes(' / ') ? job.slice(job.lastIndexOf(' / ') + 3) : job;
  if (machinery.some((pattern) => pattern.test(name))) {
    return undefined;
  }
  return name.replace(/ \d+\/\d+\)$/u, ')');
};

/**
 * The run's suites: red when any of its jobs ended red, green when every job that ran passed. A suite whose jobs were
 * all skipped or are still running is left out, so it neither files nor clears an issue.
 */
export const suitesOf = (jobs: readonly RunJob[]): Suite[] => {
  const grouped = new Map<string, RunJob[]>();
  for (const job of jobs) {
    const suite = suiteOf(job.name);
    if (suite !== undefined) {
      grouped.set(suite, [...(grouped.get(suite) ?? []), job]);
    }
  }
  const suites: Suite[] = [];
  for (const [suite, members] of grouped) {
    const ran = members.filter((job) => job.status === 'completed' && job.conclusion !== 'skipped');
    if (ran.length === 0 || ran.length !== members.filter((job) => job.conclusion !== 'skipped').length) {
      continue;
    }
    const red = ran.some((job) => redConclusions.has(job.conclusion ?? ''));
    if (red || ran.every((job) => job.conclusion === 'success')) {
      suites.push({ suite, red, jobs: members });
    }
  }
  return suites.sort((a, b) => a.suite.localeCompare(b.suite));
};

// oxlint-disable-next-line no-control-regex -- ANSI colour escapes in Actions logs
const ansi = /\u001B\[[0-9;]*m/gu;
const timestamp = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z ?/u;
/** Nx's `run-many --outputStyle=stream` prefix, `ui-e2e: `. */
const taskPrefix = /^[\w@/.-]+:\s/u;
/** Vitest's `FAIL  [chromium]  <file> > <title> (initial run, 1st retry)`. */
const vitestFail =
  /^\s*FAIL\s+(?:(?:chromium|firefox|webkit|node)\s+)?(\S.*?)(?:\s+\((?:initial run|\d+(?:st|nd|rd|th) retry)[^)]*\))?\s*$/u;
const actionsError = /^##\[error\](.+)$/u;

/**
 * What a red job's log says failed: the tests Vitest marked `FAIL`, else the job's `##[error]` lines (a step that
 * timed out names itself there). Neither list holds "Process completed with exit code".
 */
export const failuresInLog = (log: string): { readonly tests: string[]; readonly errors: string[] } => {
  const tests = new Set<string>();
  const errors = new Set<string>();
  for (const raw of log.split('\n')) {
    const line = raw.replaceAll(ansi, '').replace(timestamp, '');
    const error = actionsError.exec(line)?.[1]?.trim();
    if (error !== undefined) {
      if (!error.startsWith('Process completed with exit code')) {
        errors.add(error);
      }
      continue;
    }
    const test = vitestFail.exec(line.replace(taskPrefix, ''))?.[1];
    if (test !== undefined) {
      tests.add(test);
    }
  }
  return { tests: [...tests].sort(), errors: [...errors] };
};

/** The marker that ties an issue to its suite. */
export const suiteMarker = (suite: string): string => `<!-- main-e2e-suite: ${suite} -->`;
/** The marker of the comment (or new issue) for one attempt of one run, so a rerun of this job writes it once. */
export const runMarker = (run: number, attempt: number): string => `<!-- main-e2e-run: ${run}-${attempt} -->`;
const greenMarker = (run: number): string => `<!-- main-e2e-green: ${run} -->`;
const anyRunMarker = /<!-- main-e2e-(run|green): /u;

export const issueTitle = (suite: string): string => `main-e2e: ${suite} is red`;

export type RunContext = {
  /** `https://github.com/taucad/tau`. */
  readonly repositoryUrl: string;
  readonly run: number;
  readonly attempt: number;
  readonly sha: string;
  /** The commit of the last green run (`nx-set-shas`' base), when known. */
  readonly base: string;
};

export type SuiteFailure = {
  readonly suite: Suite;
  readonly tests: readonly string[];
  readonly errors: readonly string[];
};

const runUrl = (context: RunContext): string => `${context.repositoryUrl}/actions/runs/${context.run}`;

/** The comment (or the issue body's evidence) for one red run of a suite. */
export const renderRed = (context: RunContext, failure: SuiteFailure): string => {
  const range =
    context.base === '' || context.base === context.sha
      ? `\`${context.sha.slice(0, 12)}\` (no earlier green run to compare)`
      : `[\`${context.base.slice(0, 12)}...${context.sha.slice(0, 12)}\`](${context.repositoryUrl}/compare/${context.base}...${context.sha}) (since the last green run)`;
  const jobs = failure.suite.jobs
    .filter((job) => redConclusions.has(job.conclusion ?? ''))
    .map((job) => `[${job.name}](${job.html_url ?? runUrl(context)}) (${job.conclusion ?? 'unknown'})`);
  const listed = failure.tests.slice(0, maximumTests).map((test) => `- \`${test.replaceAll('`', "'")}\``);
  const more = failure.tests.length > maximumTests ? [`- and ${failure.tests.length - maximumTests} more`] : [];
  const errors = failure.errors.map((error) => `- ${error}`);
  const failing =
    listed.length > 0
      ? ['Failing tests:', '', ...listed, ...more]
      : errors.length > 0
        ? ['The log names no failing test. Errors:', '', ...errors]
        : ['The log names no failing test or error: read the job log.'];
  return [
    runMarker(context.run, context.attempt),
    `**Red** in ring 1 run [${context.run}](${runUrl(context)}) (attempt ${context.attempt}) on \`${context.sha.slice(0, 12)}\`.`,
    '',
    `- Jobs: ${jobs.join(', ')}`,
    `- Commit range: ${range}`,
    '',
    ...failing,
    '',
    'To bisect one test, dispatch `flake-repro.yml` with its identity at each commit of the range. A suite that stays red moves to the nightly (`e2e-nightly.yml`, `test:e2e:nightly`) with an owner.',
  ].join('\n');
};

/** The body of a new suite issue: the marker, what it is, and the first red run. */
export const renderIssue = (context: RunContext, failure: SuiteFailure): string =>
  [
    suiteMarker(failure.suite.suite),
    `Ring 1 (\`main-e2e.yml\`) suite \`${failure.suite.suite}\` is red on \`main\`. The CI flake strategy reset (Brain \`research/ci-flake-strategy-reset-blueprint.md\`) files one issue per red ring 1 suite; each later red run adds a comment, and a green run says so once. Nothing here gates the merge queue; the release gate reports ring 1's latest result.`,
    '',
    renderRed(context, failure),
    '',
    'Close this issue when the suite is fixed (a green run is noted here), or when it moves to the nightly with an owner.',
  ].join('\n');

const renderGreen = (context: RunContext, suite: Suite): string =>
  [
    greenMarker(context.run),
    `**Green** again in ring 1 run [${context.run}](${runUrl(context)}) on \`${context.sha.slice(0, 12)}\` (${suite.jobs.length} job${suite.jobs.length === 1 ? '' : 's'} passed). Close this issue once the fix is confirmed.`,
  ].join('\n');

type Issue = {
  readonly number: number;
  readonly title?: string;
  readonly body?: string;
  readonly user?: { readonly login?: string };
  readonly pull_request?: unknown;
};
type Comment = { readonly body?: string; readonly user?: { readonly login?: string } };

/** The open suite issues of the automation, by suite. */
export const openSuiteIssues = (issues: readonly Issue[], authors: ReadonlySet<string>): Map<string, Issue> => {
  const found = new Map<string, Issue>();
  for (const issue of issues) {
    if (issue.pull_request !== undefined || !isMarkerAuthor(issue.user, authors)) {
      continue;
    }
    const suite = /<!-- main-e2e-suite: (.+?) -->/u.exec(issue.body ?? '')?.[1];
    if (suite !== undefined && !found.has(suite)) {
      found.set(suite, issue);
    }
  }
  return found;
};

/** Whether the automation's last run note on an issue (its body counts first) says green. */
export const lastNoteGreen = (issue: Issue, comments: readonly Comment[], authors: ReadonlySet<string>): boolean => {
  let green = false;
  for (const body of [
    issue.body ?? '',
    ...comments.filter((c) => isMarkerAuthor(c.user, authors)).map((c) => c.body ?? ''),
  ]) {
    const kind = anyRunMarker.exec(body)?.[1];
    if (kind !== undefined) {
      green = kind === 'green';
    }
  }
  return green;
};

export type TrackResult = {
  readonly opened: ReadonlyArray<{ readonly suite: string; readonly issue: number }>;
  readonly commented: ReadonlyArray<{ readonly suite: string; readonly issue: number }>;
  readonly cleared: ReadonlyArray<{ readonly suite: string; readonly issue: number }>;
  /** Suites left for the next run by the write limit. */
  readonly deferred: readonly string[];
};

/** Every page of a list, up to `pages` of 100. */
const allPages = async <T>(github: Client, path: string, pages = 10): Promise<T[]> => {
  const items: T[] = [];
  for (let page = 1; page <= pages; page += 1) {
    // oxlint-disable-next-line no-await-in-loop -- pages are read in order until a short one
    const batch = await github.get<T[]>(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
    items.push(...batch);
    if (batch.length < 100) {
      break;
    }
  }
  return items;
};

/**
 * File or refresh one issue per red suite and note a suite that turned green. `github` is the tracker routing client:
 * an issue list and a new issue go to the tracker, and `/issues/<n>` to the repository that holds `n`. `logOf` reads a
 * job's log through the repository's own client.
 */
export const trackSuites = async (input: {
  readonly github: Client;
  readonly logOf: (job: number) => Promise<string>;
  readonly suites: readonly Suite[];
  readonly context: RunContext;
  readonly authors: ReadonlySet<string>;
  readonly dryRun?: boolean;
}): Promise<TrackResult> => {
  const { github, logOf, suites, context, authors } = input;
  const issuesPath = `/repos/${github.repository}/issues`;
  const open = openSuiteIssues(await allPages<Issue>(github, `${issuesPath}?state=open`), authors);
  const opened: Array<{ suite: string; issue: number }> = [];
  const commented: Array<{ suite: string; issue: number }> = [];
  const cleared: Array<{ suite: string; issue: number }> = [];
  const deferred: string[] = [];
  let writes = 0;
  for (const suite of suites) {
    const issue = open.get(suite.suite);
    if (!suite.red && issue === undefined) {
      continue;
    }
    if (writes >= maximumWrites) {
      deferred.push(suite.suite);
      continue;
    }
    if (suite.red) {
      const failures = { tests: new Set<string>(), errors: new Set<string>() };
      for (const job of suite.jobs.filter((entry) => redConclusions.has(entry.conclusion ?? ''))) {
        // oxlint-disable-next-line no-await-in-loop -- one log at a time keeps memory bounded
        const found = failuresInLog(await logOf(job.id));
        for (const test of found.tests) {
          failures.tests.add(test);
        }
        for (const error of found.errors) {
          failures.errors.add(error);
        }
      }
      const failure = { suite, tests: [...failures.tests].sort(), errors: [...failures.errors] };
      if (issue === undefined) {
        writes += 1;
        if (input.dryRun) {
          opened.push({ suite: suite.suite, issue: 0 });
        } else {
          // oxlint-disable-next-line no-await-in-loop -- writes are sequential and counted
          const created = await github.send<Issue>('POST', issuesPath, {
            title: issueTitle(suite.suite),
            body: renderIssue(context, failure),
          });
          opened.push({ suite: suite.suite, issue: created.number });
        }
        continue;
      }
      // oxlint-disable-next-line no-await-in-loop -- one issue at a time
      const comments = await allPages<Comment>(github, `${issuesPath}/${issue.number}/comments`, 5);
      const marker = runMarker(context.run, context.attempt);
      if (
        (issue.body ?? '').includes(marker) ||
        comments.some((comment) => isMarkerAuthor(comment.user, authors) && (comment.body ?? '').includes(marker))
      ) {
        continue;
      }
      writes += 1;
      if (!input.dryRun) {
        // oxlint-disable-next-line no-await-in-loop -- writes are sequential and counted
        await github.send('POST', `${issuesPath}/${issue.number}/comments`, { body: renderRed(context, failure) });
      }
      commented.push({ suite: suite.suite, issue: issue.number });
      continue;
    }
    if (issue === undefined) {
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop -- one issue at a time
    const comments = await allPages<Comment>(github, `${issuesPath}/${issue.number}/comments`, 5);
    if (lastNoteGreen(issue, comments, authors)) {
      continue;
    }
    writes += 1;
    if (!input.dryRun) {
      // oxlint-disable-next-line no-await-in-loop -- writes are sequential and counted
      await github.send('POST', `${issuesPath}/${issue.number}/comments`, { body: renderGreen(context, suite) });
    }
    cleared.push({ suite: suite.suite, issue: issue.number });
  }
  return { opened, commented, cleared, deferred };
};
