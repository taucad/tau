/**
 * Flake review attestation (autonomous flake resolution blueprint, D4–D6, W5; invariants I2 and I7).
 *
 * A delegated flake fix (`validate-flake-fix` labels it `flake:awaiting-review`) lands only after an independent
 * reviewer session approves it. The session is the operator's account, so its verdict cannot be a GitHub approval:
 * `flake-review.yml` runs this script, which re-checks the evidence and writes the verdict as one marker comment from
 * the workflow token's account (`github-actions[bot]`), keyed to the head SHA. The `validate-flake-review` job of
 * `validate-flake-fix.yml` reads the newest such marker, so a new push invalidates the review by construction.
 *
 * `attest` refuses, with every reason, unless:
 * - the pull request is open, in scope (a `flake/*` or `flake-retraction/*` branch, or labelled `flake`) and its head
 *   is `--head`;
 * - every commit carries a `Claude-Session:` trailer, and `--session` is in none of them, nor in the body, nor in a
 *   `flake-claim` marker on an owner issue the body references with `Refs #<issue>` (a session never reviews a fix
 *   it wrote, I7);
 * - on approve, the evidence holds. Every cited run is a successful `flake-repro.yml` dispatch from `main` (the
 *   harness is checked out from the workflow's commit) whose `report.json` has no `missing` attempt, no truncation and
 *   no variant without a counted attempt (I2):
 *   - `--after` tested the head (`ref` and `sha` are `--head`) with zero failures;
 *   - when `--before` reproduced (`k ≥ 1` in `m`), every reproducing variant has `n ≥ 100` straight passes after it
 *     with `(1 − k/m)ⁿ ≤ 0.01` (`proofRuns`);
 *   - when it did not, both runs show at least 300 counted attempts across `repeat`, `suite` and `shuffle`, with each
 *     of the three modes run and zero failures;
 *   - a retraction (`flake-retraction/*`) whose body names the fixing commit, a commit on `main`, needs no run.
 * A reject is recorded without the evidence checks: it only needs the scope and the independence.
 *
 * `check` is the `validate-flake-review` gate: it passes only when the newest marker from `github-actions[bot]` names
 * the head with `verdict=approve`.
 *
 * Reports are data from runs of pull-request code: parsed, never executed. Nothing from the pull request runs here.
 *
 * Usage:
 *   GITHUB_TOKEN=... node scripts/src/flake-review.ts attest --pull <n> --head <sha> --verdict approve|reject
 *     --session <url> [--before <run id>] [--after <run id>] [--summary-file <path>]
 *   GITHUB_TOKEN=... node scripts/src/flake-review.ts check --pull <n> --head <sha>
 * Environment: `GITHUB_TOKEN`; `GITHUB_REPOSITORY` (default `taucad/tau`); `GITHUB_API_URL`; `GITHUB_STEP_SUMMARY`.
 * Exit codes: 0 attested, or the review approves the head; 1 refused, or no approval of the head; 2 usage or API error.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { client, workflowTokenLogin } from '#ci-github-client.js';
import type { Client } from '#ci-github-client.js';
import { minimumProofRuns, proofRuns } from '#flake-repro.js';

/** The workflow whose reports are the only accepted proof (I2). */
export const reproWorkflowPath = '.github/workflows/flake-repro.yml';
/** Counted attempts an unreproduced fix needs before and after, across {@link unreproducedModes}. */
export const unreproducedAttempts = 300;
/** The modes the unreproduced rule counts; each must have run. */
export const unreproducedModes: readonly string[] = ['repeat', 'suite', 'shuffle'];
/** The longest summary the marker comment carries; GitHub refuses a comment over 65,536 characters. */
const maximumSummary = 60_000;

export type ReviewVerdict = 'approve' | 'reject';

/** The marker a review comment starts with. */
export type Marker = { readonly verdict: ReviewVerdict; readonly sha: string; readonly session: string };

const markerPattern = /^<!-- flake-review: verdict=(approve|reject) sha=([\da-f]{40}) session=(\S+) -->/u;

/** The marker line of a review comment. */
export const reviewMarker = ({ verdict, sha, session }: Marker): string =>
  `<!-- flake-review: verdict=${verdict} sha=${sha} session=${session} -->`;

/** The marker a comment starts with; a marker anywhere else in it (a quoted summary, say) does not count. */
export const parseMarker = (body: string): Marker | undefined => {
  const match = markerPattern.exec(body);
  return match ? { verdict: match[1] as ReviewVerdict, sha: match[2]!, session: match[3]! } : undefined;
};

/** The review comment: the marker, then the reviewer's summary with no HTML comment that could pose as a marker. */
export const reviewComment = (marker: Marker, summary: string): string => {
  const text = summary.replaceAll('<!--', '&lt;!--').trim().slice(0, maximumSummary);
  return `${reviewMarker(marker)}\n\n**Flake review: ${marker.verdict}** of ${marker.sha} by ${marker.session}.\n\n${text}\n`;
};

// --- The gate ---------------------------------------------------------------------------------------------------

/** An issue comment as the REST API returns it; a deleted account has no `user` (`null`, which `?.` reads as none). */
export type Comment = { readonly body?: string; readonly user?: { readonly login?: string } };

export type ReviewState = { readonly approved: boolean; readonly reason: string };

/**
 * Whether the newest review marker from `github-actions[bot]` approves `head`. Comments come oldest first. A marker
 * from any other account is ignored: only `flake-review.yml` writes as that account.
 */
export const reviewState = (comments: readonly Comment[], head: string): ReviewState => {
  const markers = comments.flatMap((comment) => {
    const marker = comment.user?.login === workflowTokenLogin ? parseMarker(comment.body ?? '') : undefined;
    return marker ? [marker] : [];
  });
  const newest = markers.at(-1);
  if (!newest) {
    return { approved: false, reason: 'no flake review yet: the reviewer session has not attested this fix' };
  }
  if (newest.sha !== head) {
    return {
      approved: false,
      reason: `the newest flake review is of ${newest.sha}, not the head ${head}: a push since needs a new review`,
    };
  }
  if (newest.verdict !== 'approve') {
    return { approved: false, reason: `the reviewer session rejected ${head}` };
  }
  return { approved: true, reason: `the reviewer session ${newest.session} approved ${head}` };
};

// --- The pull request -------------------------------------------------------------------------------------------

/** A pull request as the REST API returns it. */
export type Pull = {
  readonly number: number;
  readonly state: string;
  /** Absent or `null` when empty. */
  readonly body?: string;
  readonly head: { readonly ref: string; readonly sha: string };
  readonly labels?: ReadonlyArray<{ readonly name?: string }>;
};

/** A pull-request commit as the REST API returns it. */
export type PullCommit = { readonly sha: string; readonly commit: { readonly message: string } };

/** Whether the pull request is a retraction of ledger events (D10). */
export const isRetraction = (pull: Pull): boolean => pull.head.ref.startsWith('flake-retraction/');

/** Why the pull request is not an open, in-scope flake fix at `head`. */
export const scopeProblems = (pull: Pull, head: string): string[] => {
  const problems: string[] = [];
  if (pull.state !== 'open') {
    problems.push(`#${pull.number} is ${pull.state}, not open`);
  }
  const labelled = (pull.labels ?? []).some((label) => label.name === 'flake');
  if (!pull.head.ref.startsWith('flake/') && !isRetraction(pull) && !labelled) {
    problems.push(
      `#${pull.number} is not a flake fix (no \`flake/*\` or \`flake-retraction/*\` branch, no \`flake\` label)`,
    );
  }
  if (pull.head.sha !== head) {
    problems.push(`the head of #${pull.number} is ${pull.head.sha}, not ${head}: review the current head`);
  }
  return problems;
};

/** A session's identity: its `session_…` id when the URL has one, else the URL without a trailing slash. */
const sessionId = (session: string): string =>
  /session_[\w-]+/u.exec(session)?.[0] ?? session.trim().replace(/\/+$/u, '');

/** The `Claude-Session:` trailers of a commit message. */
export const sessionTrailers = (message: string): string[] =>
  [...message.matchAll(/^Claude-Session:[ \t]*(\S+)[ \t]*$/gmu)].map((match) => match[1]!);

/**
 * Why `session` may not review the pull request (I7, D6): it wrote a commit or the body, or a commit carries no
 * `Claude-Session:` trailer, so its author is unknown.
 */
export const independenceProblems = (session: string, commits: readonly PullCommit[], body: string): string[] => {
  const problems: string[] = [];
  const id = sessionId(session);
  if (commits.length === 0) {
    problems.push('the pull request has no commits');
  }
  for (const { sha, commit } of commits) {
    const trailers = sessionTrailers(commit.message);
    if (trailers.length === 0) {
      problems.push(`commit ${sha} has no \`Claude-Session:\` trailer, so the session that wrote it is unknown`);
    } else if (trailers.some((trailer) => sessionId(trailer) === id)) {
      problems.push(`this session wrote commit ${sha}: a session never reviews its own fix`);
    }
  }
  if (body.includes(id)) {
    problems.push('the pull request body names this session: a session never reviews its own fix');
  }
  return problems;
};

/** The owner issues a flake pull request's body references: `Refs #<issue>` (flake bodies never close an issue). */
export const referencedIssues = (body: string): number[] => [
  ...new Set([...body.matchAll(/\bRefs:?\s+#(\d+)\b/giu)].map((match) => Number(match[1]))),
];

/** The sessions of the `flake-claim` markers in an issue's comments, replaced claims included. */
export const claimSessions = (comments: readonly Comment[]): string[] =>
  comments.flatMap((comment) => {
    const marker = /<!-- flake-claim: ([^>]*?) -->/u.exec(comment.body ?? '')?.[1] ?? '';
    return [...marker.matchAll(/\b(?:session|replaces)=(\S+)/gu)].map((match) => match[1]!);
  });

/** Why `session` may not review a fix whose owner issue it claimed (I7): a claimant is the fix's author. */
export const claimProblems = (session: string, issue: number, comments: readonly Comment[]): string[] => {
  const id = sessionId(session);
  return claimSessions(comments).some((claimed) => sessionId(claimed) === id)
    ? [`this session claimed #${issue} (a \`flake-claim\` marker names it): a session never reviews its own fix`]
    : [];
};

// --- The evidence -----------------------------------------------------------------------------------------------

/** A workflow run as the REST API returns it. */
export type Run = {
  readonly id: number;
  readonly path?: string;
  readonly event?: string;
  readonly status?: string;
  /** `null` until the run completes. */
  readonly conclusion?: string;
  readonly head_branch?: string;
  readonly html_url?: string;
};

/** The fields of a `flake-repro/1` report this reads; anything else in it is ignored. */
export type ReportRow = {
  readonly mode: string;
  readonly variant: string;
  readonly attempts: number;
  readonly failures: number;
  readonly truncated?: boolean;
  readonly unavailable?: string;
  readonly outcomes?: Readonly<Record<string, number | undefined>>;
};
export type ReproReport = {
  readonly identity?: Readonly<Record<string, unknown>>;
  readonly ref?: string;
  readonly sha?: string;
  readonly verdict?: string;
  readonly truncated?: boolean;
  readonly missing?: unknown;
  readonly rows: readonly ReportRow[];
};

/** A cited run with its report, as read. */
export type Evidence = { readonly run: Run; readonly report: ReproReport | undefined };

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && Boolean(value);

const isRow = (value: unknown): value is ReportRow =>
  isObject(value) &&
  typeof value['mode'] === 'string' &&
  typeof value['variant'] === 'string' &&
  Number.isInteger(value['attempts']) &&
  Number.isInteger(value['failures']);

/** A report from its JSON, or `undefined` when it is not one. */
export const parseReport = (value: unknown): ReproReport | undefined => {
  if (!isObject(value) || !Array.isArray(value['rows']) || !value['rows'].every((entry) => isRow(entry))) {
    return undefined;
  }
  return value as ReproReport;
};

const key = (row: ReportRow): string => `${row.mode}:${row.variant}`;
const keys = (rows: readonly ReportRow[]): string => rows.map((row) => key(row)).join(', ');

/** Why a cited run is not a valid `flake-repro.yml` report (I2; F8: a `missing` attempt hides a wrong identity). */
export const runProblems = (name: string, { run, report }: Evidence): string[] => {
  const problems: string[] = [];
  const path = (run.path ?? '').replace(/@.*$/u, '');
  if (path !== reproWorkflowPath) {
    problems.push(`${name} run ${run.id} is not a \`flake-repro.yml\` run`);
  }
  if (run.event !== 'workflow_dispatch' || run.head_branch !== 'main') {
    problems.push(`${name} run ${run.id} was not dispatched from \`main\`, so its harness is not the reviewed one`);
  }
  if (run.status !== 'completed' || run.conclusion !== 'success') {
    problems.push(`${name} run ${run.id} did not succeed (${run.conclusion ?? run.status ?? 'unknown'})`);
  }
  if (!report) {
    problems.push(`${name} run ${run.id} has no readable \`report.json\``);
    return problems;
  }
  const missing = report.rows.filter((row) => (row.outcomes?.['missing'] ?? 0) > 0);
  if (missing.length > 0 || flagsMissing(report.missing)) {
    problems.push(
      `${name} run ${run.id} has \`missing\` attempts${missing.length > 0 ? ` in ${keys(missing)}` : ''}: the test identity did not match`,
    );
  }
  if (report.truncated === true || report.rows.some((row) => row.truncated === true)) {
    problems.push(`${name} run ${run.id} was cut short by its minute budget`);
  }
  if (report.verdict === 'invalid') {
    problems.push(`${name} run ${run.id} has verdict \`invalid\``);
  }
  const empty = report.rows.filter((row) => row.attempts === 0);
  if (report.rows.length === 0 || empty.length > 0) {
    problems.push(
      `${name} run ${run.id} has a variant without a counted attempt${empty.length > 0 ? `: ${keys(empty)}` : ''}`,
    );
  }
  return problems;
};

const sameIdentity = (a: ReproReport, b: ReproReport): boolean =>
  ['project', 'target', 'file', 'test'].every(
    (field) => typeof a.identity?.[field] === 'string' && a.identity[field] === b.identity?.[field],
  );

/** The counted attempts and failures of the unreproduced rule's modes, and the modes that did not run. */
const unreproducedTally = (report: ReproReport): { attempts: number; failures: number; absent: string[] } => {
  const rows = report.rows.filter((row) => unreproducedModes.includes(row.mode));
  return {
    attempts: rows.reduce((sum, row) => sum + row.attempts, 0),
    failures: report.rows.reduce((sum, row) => sum + row.failures, 0),
    absent: unreproducedModes.filter((mode) => !rows.some((row) => row.mode === mode && row.attempts > 0)),
  };
};

/** Why the after-run does not meet the proof bound in every variant the before-run reproduced in. */
const boundProblems = (before: ReproReport, after: ReproReport): string[] =>
  before.rows
    .filter((row) => row.failures > 0)
    .flatMap((row) => {
      const needed = proofRuns(row.failures, row.attempts) ?? minimumProofRuns;
      const passes = after.rows.find((candidate) => key(candidate) === key(row));
      if (passes?.failures === 0 && passes.attempts >= needed) {
        return [];
      }
      const has = passes ? `${passes.attempts - passes.failures} of ${passes.attempts}` : 'none';
      return [
        `${key(row)} reproduced ${row.failures} in ${row.attempts}, so the fix needs ${needed} straight passes there; the after-run has ${has}`,
      ];
    });

/** Why an unreproduced fix's runs do not meet the 300-attempt rule, before and after. */
const unreproducedProblems = (before: ReproReport, after: ReproReport): string[] =>
  (
    [
      ['before', before],
      ['after', after],
    ] as const
  ).flatMap(([name, report]) => {
    const tally = unreproducedTally(report);
    if (tally.attempts >= unreproducedAttempts && tally.absent.length === 0 && tally.failures === 0) {
      return [];
    }
    const absent = tally.absent.length > 0 ? `, and ${tally.absent.join(', ')} did not run` : '';
    return [
      `unreproduced: the ${name}-run needs ${unreproducedAttempts} counted attempts across ${unreproducedModes.join(', ')} with no failure; it has ${tally.attempts}${absent}`,
    ];
  });

/** Whether a report's own `missing` field flags attempts: a count, a list or a flag. */
const flagsMissing = (value: unknown): boolean => {
  if (Array.isArray(value)) {
    return value.length > 0;
  }
  return typeof value === 'number' ? value > 0 : value === true;
};

export type EvidenceInput = {
  readonly head: string;
  readonly before: Evidence | undefined;
  readonly after: Evidence | undefined;
  /** A retraction whose body names its fixing commit on `main`: no run is needed. */
  readonly retractionWithFix: boolean;
};

/** Why the cited runs do not prove the fix at `head`; empty when they do. */
export const evidenceProblems = ({ head, before, after, retractionWithFix }: EvidenceInput): string[] => {
  if (retractionWithFix && !before && !after) {
    return [];
  }
  const problems: string[] = [];
  if (!after) {
    problems.push('no after-run: the fix needs a `flake-repro.yml` report at its head');
  }
  if (!before) {
    problems.push('no before-run: the fix needs a `flake-repro.yml` report from before it');
  }
  if (!before || !after) {
    return problems;
  }
  problems.push(...runProblems('before', before), ...runProblems('after', after));
  if (!before.report || !after.report) {
    return problems;
  }
  if (after.report.ref !== head || after.report.sha !== head) {
    problems.push(
      `the after-run tested ${after.report.sha ?? after.report.ref ?? 'an unknown commit'}, not the head ${head}`,
    );
  }
  if (!sameIdentity(before.report, after.report)) {
    problems.push('the before-run and the after-run tested different tests');
  }
  const failed = after.report.rows.filter((row) => row.failures > 0);
  if (failed.length > 0) {
    problems.push(
      `the after-run failed: ${failed.map((row) => `${row.failures} in ${row.attempts} on ${key(row)}`).join(', ')}`,
    );
  }
  const reproduced = before.report.rows.some((row) => row.failures > 0);
  problems.push(
    ...(reproduced ? boundProblems(before.report, after.report) : unreproducedProblems(before.report, after.report)),
  );
  return problems;
};

/**
 * The hexadecimal words of a body that could name a commit (7 to 40 digits), at most five. An all-decimal word is a
 * run id or a count (the `flake-run` markers carry both), not a commit.
 */
export const commitCandidates = (body: string): string[] =>
  [
    ...new Set(
      [...body.matchAll(/(?<![\w/=])[\da-f]{7,40}(?![\w/])/gu)]
        .map((match) => match[0])
        .filter((word) => /[a-f]/u.test(word)),
    ),
  ].slice(0, 5);

// --- GitHub -----------------------------------------------------------------------------------------------------

const readPages = async <T>(github: Client, path: string, maximumPages = 10): Promise<T[]> => {
  const items: T[] = [];
  for (let page = 1; page <= maximumPages; page += 1) {
    // oxlint-disable-next-line no-await-in-loop -- pages are read in order
    const batch = await github.get<T[]>(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
    items.push(...batch);
    if (batch.length < 100) {
      return items;
    }
  }
  throw new Error(`${path}: more than ${maximumPages * 100} items; not read in part`);
};

/** `report.json` from an artifact's zip, parsed as data. */
const unzipReport = async (zip: Uint8Array<ArrayBuffer>): Promise<unknown> => {
  const directory = await mkdtemp(join(tmpdir(), 'flake-review-'));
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

export type Dependencies = {
  readonly github: Client;
  /** `report.json` from an artifact's zip. */
  readonly readReport: (zip: Uint8Array<ArrayBuffer>) => Promise<unknown>;
};

/** A cited run and the report of its `flake-repro-<id>` artifact. */
const readEvidence = async ({ github, readReport }: Dependencies, id: number): Promise<Evidence> => {
  const repo = `/repos/${github.repository}`;
  const run = await github.get<Run>(`${repo}/actions/runs/${id}`);
  const { artifacts } = await github.get<{ artifacts: Array<{ id: number; name: string; expired?: boolean }> }>(
    `${repo}/actions/runs/${id}/artifacts?per_page=100`,
  );
  const artifact = artifacts.find((entry) => entry.name === `flake-repro-${id}` && !entry.expired);
  if (!artifact) {
    return { run, report: undefined };
  }
  const zip = await github.getBytes(`${repo}/actions/artifacts/${artifact.id}/zip`);
  return { run, report: parseReport(await readReport(zip)) };
};

/** Whether a word of the body names a commit on `main`: the retraction's fixing commit. */
const namesFixingCommit = async (github: Client, body: string): Promise<boolean> => {
  for (const candidate of commitCandidates(body)) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- at most five, in order
      const comparison = await github.get<{ status?: string }>(
        `/repos/${github.repository}/compare/${candidate}...main`,
      );
      if (comparison.status === 'ahead' || comparison.status === 'identical') {
        return true;
      }
    } catch {
      // Not a commit of this repository.
    }
  }
  return false;
};

export type AttestInput = {
  readonly pull: number;
  readonly head: string;
  readonly verdict: ReviewVerdict;
  readonly session: string;
  readonly before: number | undefined;
  readonly after: number | undefined;
  readonly summary: string;
};

export type AttestResult = { readonly problems: readonly string[]; readonly comment?: string };

/** Checks a review and, when nothing refuses it, writes its marker comment on the pull request. */
export const attest = async (deps: Dependencies, input: AttestInput): Promise<AttestResult> => {
  const { github } = deps;
  const repo = `/repos/${github.repository}`;
  const pull = await github.get<Pull>(`${repo}/pulls/${input.pull}`);
  const commits = await readPages<PullCommit>(github, `${repo}/pulls/${input.pull}/commits`, 3);
  const body = pull.body ?? '';
  const problems = [...scopeProblems(pull, input.head), ...independenceProblems(input.session, commits, body)];
  for (const issue of referencedIssues(body)) {
    // oxlint-disable-next-line no-await-in-loop -- one owner issue, rarely more
    const comments = await readPages<Comment>(github, `${repo}/issues/${issue}/comments`);
    problems.push(...claimProblems(input.session, issue, comments));
  }
  if (input.verdict === 'approve') {
    const [before, after] = await Promise.all([
      input.before === undefined ? undefined : readEvidence(deps, input.before),
      input.after === undefined ? undefined : readEvidence(deps, input.after),
    ]);
    const retractionWithFix = isRetraction(pull) && (await namesFixingCommit(github, body));
    problems.push(...evidenceProblems({ head: input.head, before, after, retractionWithFix }));
  }
  if (problems.length > 0) {
    return { problems };
  }
  const comment = reviewComment({ verdict: input.verdict, sha: input.head, session: input.session }, input.summary);
  await github.send('POST', `${repo}/issues/${input.pull}/comments`, { body: comment });
  return { problems, comment };
};

/** The `validate-flake-review` gate: the review state of the pull request's head. */
export const check = async (github: Client, pull: number, head: string): Promise<ReviewState> =>
  reviewState(await readPages<Comment>(github, `/repos/${github.repository}/issues/${pull}/comments`), head);

// --- CLI --------------------------------------------------------------------------------------------------------

const usage =
  'Usage: node scripts/src/flake-review.ts attest --pull <n> --head <sha> --verdict approve|reject --session <url> [--before <run>] [--after <run>] [--summary-file <path>]\n' +
  '       node scripts/src/flake-review.ts check --pull <n> --head <sha>';

const shaPattern = /^[\da-f]{40}$/u;
const sessionPattern = /^https:\/\/claude\.ai\/code\/session_[\w-]+$/u;

const runId = (text: string | undefined): number | undefined | false => {
  if (text === undefined || text.trim() === '') {
    return undefined;
  }
  return /^\d+$/u.test(text.trim()) ? Number(text.trim()) : false;
};

/** The `attest` input from the command line, or `undefined` when an option is malformed. */
const attestInput = (
  values: Readonly<Record<string, string | undefined>>,
  pull: number,
  head: string,
): AttestInput | undefined => {
  const { verdict, session = '' } = values;
  const before = runId(values['before']);
  const after = runId(values['after']);
  if ((verdict !== 'approve' && verdict !== 'reject') || !sessionPattern.test(session)) {
    return undefined;
  }
  if (before === false || after === false) {
    return undefined;
  }
  const file = values['summary-file'];
  const summary = file === undefined ? '' : readFileSync(file, 'utf8');
  return { pull, head, verdict, session, before, after, summary };
};

const report = (lines: readonly string[]): void => {
  const text = `${lines.join('\n')}\n`;
  console.log(text);
  const summary = process.env['GITHUB_STEP_SUMMARY'];
  if (summary) {
    appendFileSync(summary, text);
  }
};

const main = async (args: readonly string[]): Promise<number> => {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...args],
      allowPositionals: true,
      options: {
        pull: { type: 'string' },
        head: { type: 'string' },
        verdict: { type: 'string' },
        session: { type: 'string' },
        before: { type: 'string' },
        after: { type: 'string' },
        'summary-file': { type: 'string' },
      },
    });
  } catch (error) {
    console.error(`${String(error)}\n${usage}`);
    return 2;
  }
  const { values, positionals } = parsed;
  const [command] = positionals;
  const pull = Number(values.pull);
  const head = values.head ?? '';
  const token = process.env['GITHUB_TOKEN'];
  if (!token || !Number.isInteger(pull) || pull <= 0 || !shaPattern.test(head) || positionals.length !== 1) {
    console.error(usage);
    return 2;
  }
  const github = client({
    api: process.env['GITHUB_API_URL'] ?? 'https://api.github.com',
    token,
    repository: process.env['GITHUB_REPOSITORY'] ?? 'taucad/tau',
    maxRequests: 500,
  });

  if (command === 'check') {
    const state = await check(github, pull, head);
    report([`## validate-flake-review`, '', `${state.approved ? 'Approved' : 'Not approved'}: ${state.reason}.`]);
    return state.approved ? 0 : 1;
  }
  const input = command === 'attest' ? attestInput(values, pull, head) : undefined;
  if (!input) {
    console.error(usage);
    return 2;
  }
  const { verdict, session } = input;
  const result = await attest({ github, readReport: unzipReport }, input);
  if (result.problems.length > 0) {
    report([
      `## Flake review refused`,
      '',
      `The ${verdict} of #${pull} at ${head} is not attested:`,
      '',
      ...result.problems.map((problem) => `- ${problem}`),
    ]);
    return 1;
  }
  report([`## Flake review attested`, '', `\`verdict=${verdict}\` of #${pull} at ${head} by ${session}.`]);
  return 0;
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(`flake-review: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 2;
  }
}
