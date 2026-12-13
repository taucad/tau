/**
 * Move the flake owner issues left on this repository to the private tracker (CI flake strategy reset, ruling O4;
 * `ci-flake-tracker.ts`). `flake-ledger.yml` runs it before the entry step, and only when the tracker token was
 * minted: without `FLAKE_TRACKER_TOKEN` it does nothing.
 *
 * An issue to move is the owner issue of a quarantine entry on `main` without a `tracker` (an issue opened before the
 * tracker, or on a run whose tracker mint failed), or an open `flake` issue the automation opened here that backs no
 * entry. For each, it:
 *
 * 1. **Copies** it to the tracker: its title, labels and body, under a "Moved from" line and {@link movedFromMarker},
 *    which names the source. A rerun finds the copy by that marker and copies nothing twice; the release step finds
 *    the fixes linked to the old number through it (`readLinkedFixes`).
 * 2. **Points the entry at the copy** on one `flake-tracker/*` branch that changes only `quarantine.json` files: the
 *    entry's `issue` becomes the copy and its `tracker` the tracker. Its pull request auto-merges through the merge
 *    queue when the tree validates, as the entry, release and expiry pull requests do (testing policy § 16.3: only the
 *    ledger job edits `quarantine.json`). The entry keeps its release count (`openQuarantineTracks`). The branch is
 *    named by the files it writes, so a rerun on the same `main` finds it; one that `main` has left behind is closed.
 * 3. **Closes the public issue** as not planned, with one comment ({@link movedNote}), once no entry on `main` names
 *    it any more: at once for an issue with no entry, after the pointer lands for one with an entry. An issue already
 *    closed is left as it is.
 *
 * Writes start only when the checkout is the base branch's current commit, as in the entry and release steps.
 *
 * Usage: node scripts/src/ci-flake-tracker-migration-cli.ts [--dry-run] [--base main] [--root .] [--today YYYY-MM-DD]
 *          [--summary <file>] [--max-requests 1500]
 * Env: GITHUB_TOKEN (`contents: write`, `issues: write`, `pull-requests: write` on this repository),
 * FLAKE_TRACKER_TOKEN (`issues: write` on the tracker; absent, nothing is done), FLAKE_TRACKER_REPOSITORY,
 * FLAKE_BOT_LOGIN, GITHUB_REPOSITORY (default taucad/tau), GITHUB_API_URL.
 * Exit codes: 0 done, or nothing to move; 1 API failure; 2 usage.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { dayNumber, parseQuarantine, utcDay } from '@taucad/vitest-ci/quarantine';
import type { QuarantineEntry } from '@taucad/vitest-ci/quarantine';

import { client, GitHubError, isMarkerAuthor, markerAuthors } from '#ci-github-client.js';
import type { Client } from '#ci-github-client.js';
import { flakeLabel } from '#ci-flake-quarantine-entry.js';
import type { QuarantineText } from '#ci-flake-quarantine-entry.js';
import {
  automationComments,
  branchExists,
  comment,
  enableAutoMerge,
  encodePath,
  mayAutoMerge,
  pushFiles,
  readPages,
  readTestFiles,
  readWorkspace,
  trackedPaths,
  treeProblems,
  withIssue,
} from '#ci-flake-quarantine-entry-cli.js';
import type { Workspace } from '#ci-flake-quarantine-entry-cli.js';
import { movedFrom, movedFromMarker, trackerRepository } from '#ci-flake-tracker.js';

/** The branches that point entries at their moved issues. */
export const moveBranchPrefix = 'flake-tracker/';

/** The marker of the comment that closes a moved issue. */
export const movedMarker = '<!-- flake-moved-to-tracker -->';

/* eslint-disable @typescript-eslint/naming-convention -- REST API field names */
type Label = { readonly name?: string; readonly color?: string; readonly description?: string };
type Issue = {
  readonly number: number;
  readonly title?: string;
  readonly body?: string;
  readonly state?: string;
  readonly labels?: ReadonlyArray<Label | string>;
  readonly user?: { readonly login?: string };
  readonly pull_request?: unknown;
};
type Pull = { readonly number: number; readonly state: string; readonly merged_at?: string };
/* eslint-enable @typescript-eslint/naming-convention -- REST API field names end here */

/** One entry's move: the entry on `main`, in its file, from its issue here to the copy on the tracker. */
export type Move = { readonly path: string; readonly test: string; readonly from: number; readonly to: number };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The owner issues on this repository that entries on `main` name: those without a `tracker`, or with this one. */
export const homeIssues = (quarantines: readonly QuarantineText[], repository: string): Set<number> => {
  const issues = new Set<number>();
  for (const file of quarantines) {
    for (const entry of parseQuarantine(file.text).entries) {
      if (
        isRecord(entry) &&
        typeof entry['issue'] === 'number' &&
        (entry['tracker'] === undefined || entry['tracker'] === repository)
      ) {
        issues.add(entry['issue']);
      }
    }
  }
  return issues;
};

/**
 * Point each entry whose issue has a copy on the tracker at that copy: the files that change, and one move per entry.
 * Every other entry, and every other field, stays as it is.
 */
export const planMoves = (
  quarantines: readonly QuarantineText[],
  copies: ReadonlyMap<number, number>,
  where: { readonly repository: string; readonly tracker: string },
): { files: QuarantineText[]; moves: Move[] } => {
  const files: QuarantineText[] = [];
  const moves: Move[] = [];
  for (const file of quarantines) {
    const parsed = JSON.parse(file.text) as Record<string, unknown>;
    const entries = Array.isArray(parsed['entries']) ? (parsed['entries'] as unknown[]) : [];
    const before = moves.length;
    const next = entries.map((entry) => {
      if (
        !isRecord(entry) ||
        typeof entry['issue'] !== 'number' ||
        (entry['tracker'] !== undefined && entry['tracker'] !== where.repository)
      ) {
        return entry;
      }
      const to = copies.get(entry['issue']);
      if (to === undefined) {
        return entry;
      }
      moves.push({ path: file.path, test: String(entry['test']), from: entry['issue'], to });
      return withIssue(entry as QuarantineEntry, to, where);
    });
    if (moves.length > before) {
      files.push({ path: file.path, text: `${JSON.stringify({ ...parsed, entries: next }, undefined, 2)}\n` });
    }
  }
  return { files, moves };
};

/** The branch of a set of moves: named by the files it writes, so the same `main` gives the same branch. */
export const moveBranch = (files: readonly QuarantineText[]): string => {
  const hash = createHash('sha256');
  for (const file of files) {
    hash.update(`${file.path}\0${file.text}\0`);
  }
  return `${moveBranchPrefix}${hash.digest('hex').slice(0, 12)}`;
};

/** The body of an issue's copy on the tracker: the marker, where it came from, then the body as it was. */
export const copyBody = (repository: string, issue: Issue): string =>
  [
    movedFromMarker(repository, issue.number),
    `Moved from ${repository}#${issue.number} (https://github.com/${repository}/issues/${issue.number}) by the flake ledger (ruling O4).`,
    '',
    issue.body ?? '',
  ].join('\n');

/** The comment that closes a moved issue. It names no private link. */
export const movedNote = [
  movedMarker,
  "Moved to Tau's private CI tracker: the flake ledger keeps this test's owner issue there from now on (CI flake strategy reset, ruling O4). Closed as not planned here; nothing was fixed or released by this close.",
  '',
  '_Closed by the flake ledger (`.github/workflows/flake-ledger.yml`)._',
].join('\n');

/** The pull request that points the entries at their moved issues. */
export const movesTitle = (moves: readonly Move[]): string =>
  `test(root): Point ${moves.length} quarantine entr${moves.length === 1 ? 'y' : 'ies'} at the flake tracker`;

export const movesBody = (
  moves: readonly Move[],
  context: { readonly tracker: string; readonly autoMerge: boolean; readonly problems: readonly string[] },
): string =>
  [
    `The owner issues of these quarantine entries moved to the private flake tracker \`${context.tracker}\` (CI flake strategy reset, ruling O4). This points each entry's \`issue\` and \`tracker\` at its copy; nothing else changes, and each entry keeps its release count. The issues here close as not planned once this lands.`,
    '',
    '| File | Test | Issue | Moved to |',
    '| --- | --- | --- | --- |',
    ...moves.map(
      (move) =>
        `| \`${move.path}\` | \`${move.test
          .replaceAll(/\s+/gu, ' ')
          .replaceAll('`', "'")
          .replaceAll('|', String.raw`\|`)}\` | #${move.from} | ${context.tracker}#${move.to} |`,
    ),
    '',
    context.autoMerge
      ? 'It changes only `quarantine.json` files and the tree validates, so it lands through the merge queue (testing policy § 16.3).'
      : `Auto-merge is off: ${context.problems.length > 0 ? context.problems.join('; ') : 'it touches more than quarantine.json'}.`,
    '',
    '_Opened by the flake ledger (`.github/workflows/flake-ledger.yml`, `ci-flake-tracker-migration-cli.ts`)._',
  ].join('\n');

const labelNames = (labels: Issue['labels']): string[] =>
  (labels ?? []).map((label) => (typeof label === 'string' ? label : (label.name ?? ''))).filter((name) => name !== '');

/** The copies on the tracker, by the number they were moved from: the oldest copy if a source has two. */
export const readCopies = async (
  tracker: Client,
  repository: string,
  authors: ReadonlySet<string>,
): Promise<Map<number, number>> => {
  const issues = await readPages<Issue>(tracker, `/repos/${tracker.repository}/issues?state=all&direction=asc`);
  const copies = new Map<number, number>();
  for (const issue of issues) {
    const source = movedFrom(issue.body ?? '', repository);
    if (issue.pull_request === undefined && isMarkerAuthor(issue.user, authors) && source !== undefined) {
      const held = copies.get(source);
      copies.set(source, held === undefined ? issue.number : Math.min(held, issue.number));
    }
  }
  return copies;
};

/** The open `flake` issues the automation opened on this repository. */
export const readOpenIssues = async (home: Client, authors: ReadonlySet<string>): Promise<Issue[]> => {
  const issues = await readPages<Issue>(home, `/repos/${home.repository}/issues?state=open&labels=${flakeLabel}`);
  return issues.filter((issue) => issue.pull_request === undefined && isMarkerAuthor(issue.user, authors));
};

/** Copy an issue to the tracker with its labels, creating a label the tracker lacks. Returns the copy's number. */
export const copyIssue = async (
  tracker: Client,
  issue: Issue,
  context: { readonly repository: string; readonly labels: Set<string> },
): Promise<number> => {
  const names = labelNames(issue.labels);
  for (const label of issue.labels ?? []) {
    const name = typeof label === 'string' ? label : (label.name ?? '');
    if (name === '' || context.labels.has(name)) {
      continue;
    }
    try {
      // oxlint-disable-next-line no-await-in-loop -- a few labels, once each
      await tracker.get(`/repos/${tracker.repository}/labels/${encodeURIComponent(name)}`);
    } catch (error) {
      if (!(error instanceof GitHubError) || error.status !== 404) {
        throw error;
      }
      // oxlint-disable-next-line no-await-in-loop -- a few labels, once each
      await tracker.send('POST', `/repos/${tracker.repository}/labels`, {
        name,
        ...(typeof label === 'string' ? {} : { color: label.color ?? 'ededed', description: label.description ?? '' }),
      });
    }
    context.labels.add(name);
  }
  const copy = await tracker.send<{ number: number }>('POST', `/repos/${tracker.repository}/issues`, {
    title: issue.title ?? `Moved from ${context.repository}#${issue.number}`,
    body: copyBody(context.repository, issue),
    labels: names,
  });
  return copy.number;
};

/** Comment on a moved issue (once, by its marker) and close it as not planned; an issue already closed is left. */
export const closeMoved = async (home: Client, issue: number, authors: ReadonlySet<string>): Promise<string> => {
  const repo = `/repos/${home.repository}`;
  const current = await home.get<Issue>(`${repo}/issues/${issue}`);
  if (current.state !== 'open') {
    return `#${issue} is already closed.`;
  }
  const comments = await automationComments(home, issue, authors);
  if (!comments.some((body) => body.includes(movedMarker))) {
    await comment(home, issue, movedNote);
  }
  // eslint-disable-next-line @typescript-eslint/naming-convention -- the REST API's field name
  await home.send('PATCH', `${repo}/issues/${issue}`, { state: 'closed', state_reason: 'not_planned' });
  return `Closed #${issue} as moved.`;
};

/**
 * Open the pull request of the moves on {@link moveBranch}, or find it from an earlier run; close the pull requests of
 * older move branches, which `main` has left behind. A move branch whose pull request someone closed is not reopened.
 */
export const proposeMoves = async (
  home: Client,
  proposal: {
    readonly files: readonly QuarantineText[];
    readonly moves: readonly Move[];
    readonly base: string;
    readonly baseSha: string;
    readonly tracker: string;
    readonly problems: readonly string[];
  },
): Promise<string[]> => {
  const repo = `/repos/${home.repository}`;
  const owner = home.repository.split('/')[0] ?? '';
  const outcome: string[] = [];
  const branch = moveBranch(proposal.files);
  const pullsOf = async (head: string): Promise<Pull[]> =>
    home.get<Pull[]>(`${repo}/pulls?state=all&per_page=10&head=${encodeURIComponent(`${owner}:${head}`)}`);

  const listed = await home.get<Array<{ readonly ref: string }>>(
    `${repo}/git/matching-refs/heads/${moveBranchPrefix.slice(0, -1)}`,
  );
  for (const reference of listed) {
    const other = reference.ref.replace(/^refs\/heads\//u, '');
    if (!other.startsWith(moveBranchPrefix) || other === branch) {
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop -- few branches
    for (const pull of await pullsOf(other)) {
      if (pull.state === 'open') {
        // oxlint-disable-next-line no-await-in-loop -- few pull requests
        await home.send('PATCH', `${repo}/pulls/${pull.number}`, { state: 'closed' });
        outcome.push(`Closed #${pull.number}: \`main\` has changed since \`${other}\` was pushed.`);
      }
    }
  }

  if (await branchExists(home, branch)) {
    const pulls = await pullsOf(branch);
    if (pulls.some((pull) => pull.state === 'open')) {
      outcome.push(`\`${branch}\` is open as #${pulls.find((pull) => pull.state === 'open')?.number}.`);
      return outcome;
    }
    if (pulls.length > 0) {
      outcome.push(`\`${branch}\`'s pull request was closed; it is not reopened.`);
      return outcome;
    }
  } else {
    await pushFiles(home, {
      baseSha: proposal.baseSha,
      branch,
      files: proposal.files,
      message: `${movesTitle(proposal.moves)}\n\n${proposal.moves.map((move) => `- ${move.test} (#${move.from} -> ${proposal.tracker}#${move.to})`).join('\n')}\n`,
    });
    outcome.push(`Pushed \`${branch}\`.`);
  }
  const autoMerge = mayAutoMerge(
    proposal.files.map((file) => file.path),
    proposal.problems,
  );
  const pull = await home.send<{ number: number; node_id: string }>('POST', `${repo}/pulls`, {
    title: movesTitle(proposal.moves),
    head: branch,
    base: proposal.base,
    body: movesBody(proposal.moves, { tracker: proposal.tracker, autoMerge, problems: proposal.problems }),
  });
  outcome.push(`Opened #${pull.number}.`);
  if (autoMerge) {
    const refused = await enableAutoMerge(home, pull.node_id);
    outcome.push(refused === undefined ? 'Enabled squash auto-merge.' : `Auto-merge refused: ${refused}.`);
  }
  return outcome;
};

/** The problems the moves add to the tree on `main`, by `validate-quarantine`'s rules. */
const moveProblems = async (
  home: Client,
  context: {
    readonly workspace: Workspace;
    readonly files: readonly QuarantineText[];
    readonly root: string;
    readonly baseSha: string;
    readonly today: string;
  },
): Promise<string[]> => {
  const contents = await readTestFiles(home, {
    root: context.root,
    paths: trackedPaths(context.workspace, []),
    ref: context.baseSha,
  });
  const checks = { readTracked: (path: string) => contents.get(path), today: context.today };
  const baseline = new Set(treeProblems(context.workspace, [], checks));
  return treeProblems(context.workspace, context.files, checks).filter((problem) => !baseline.has(problem));
};

export const main = async (args: readonly string[]): Promise<number> => {
  let values;
  try {
    ({ values } = parseArgs({
      args: [...args],
      options: {
        'dry-run': { type: 'boolean', default: false },
        base: { type: 'string', default: 'main' },
        root: { type: 'string', default: '.' },
        today: { type: 'string', default: utcDay() },
        summary: { type: 'string', default: process.env['GITHUB_STEP_SUMMARY'] ?? '' },
        'max-requests': { type: 'string', default: '1500' },
      },
    }));
  } catch (error) {
    console.error(String(error));
    return 2;
  }
  const repository = process.env['GITHUB_REPOSITORY'] ?? 'taucad/tau';
  const trackerName = trackerRepository(process.env);
  if (trackerName === undefined || trackerName === repository) {
    console.log('No FLAKE_TRACKER_TOKEN: no owner issue is moved to the tracker.');
    return 0;
  }
  const token = process.env['GITHUB_TOKEN'] ?? '';
  const maxRequests = Number(values['max-requests']);
  if (token === '' || dayNumber(values.today) === undefined || !Number.isInteger(maxRequests) || maxRequests <= 0) {
    console.error(
      'Usage: GITHUB_TOKEN=... FLAKE_TRACKER_TOKEN=... node scripts/src/ci-flake-tracker-migration-cli.ts [--dry-run]',
    );
    return 2;
  }
  const root = resolve(values.root);
  const api = process.env['GITHUB_API_URL'] ?? 'https://api.github.com';
  const home = client({ api, token, repository, maxRequests });
  const tracker = client({
    api,
    token: process.env['FLAKE_TRACKER_TOKEN'] ?? '',
    repository: trackerName,
    maxRequests,
  });
  const authors = markerAuthors();
  const baseSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  const outcome: string[] = [];
  let write = !values['dry-run'];
  if (write) {
    const base = await home.get<{ object: { sha: string } }>(
      `/repos/${repository}/git/ref/heads/${encodePath(values.base)}`,
    );
    if (base.object.sha !== baseSha) {
      write = false;
      outcome.push(
        `The checkout (${baseSha.slice(0, 12)}) is not \`${values.base}\` (${base.object.sha.slice(0, 12)}): nothing is written.`,
      );
    }
  }
  const workspace = await readWorkspace(root);
  const onMain = homeIssues(workspace.quarantines, repository);
  const open = await readOpenIssues(home, authors);
  if (onMain.size === 0 && open.length === 0) {
    console.log('No owner issue left to move to the tracker.');
    return 0;
  }

  const copies = await readCopies(tracker, repository, authors);
  const labels = new Set<string>();
  const sources = new Map<number, Issue | undefined>([
    ...[...onMain].map((issue) => [issue, undefined] as const),
    ...open.map((issue) => [issue.number, issue] as const),
  ]);
  for (const [number, listed] of sources) {
    if (copies.has(number)) {
      continue;
    }
    if (!write) {
      outcome.push(`Would copy #${number} to ${trackerName}.`);
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop -- one issue at a time
    const issue = listed ?? (await home.get<Issue>(`/repos/${repository}/issues/${number}`));
    // oxlint-disable-next-line no-await-in-loop -- one issue at a time
    const copy = await copyIssue(tracker, issue, { repository, labels });
    copies.set(number, copy);
    outcome.push(`Copied #${number} to ${trackerName}#${copy}.`);
  }

  // The public issue closes once no entry on `main` names it: an issue with no entry at once, one with an entry after
  // the pointer lands.
  for (const issue of open) {
    if (!copies.has(issue.number) || onMain.has(issue.number)) {
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop -- one issue at a time
    outcome.push(write ? await closeMoved(home, issue.number, authors) : `Would close #${issue.number} as moved.`);
  }

  const { files, moves } = planMoves(workspace.quarantines, copies, { repository, tracker: trackerName });
  if (moves.length > 0) {
    const problems = await moveProblems(home, { workspace, files, root, baseSha, today: values.today });
    if (write) {
      outcome.push(
        ...(await proposeMoves(home, {
          files,
          moves,
          base: values.base,
          baseSha,
          tracker: trackerName,
          problems,
        })),
      );
    } else {
      outcome.push(`Would point ${moves.length} entries at the tracker on \`${moveBranch(files)}\`.`);
    }
  }
  const markdown = [
    '## Owner issues moved to the flake tracker (ruling O4)',
    '',
    ...(outcome.length > 0 ? outcome.map((line) => `- ${line}`) : ['- Nothing to do.']),
  ].join('\n');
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
    const message = error instanceof Error ? error.message : String(error);
    console.error(message);
    // The step continues on error, so the annotation is what shows the failure.
    console.log(`::error title=Owner issue move failed::${message.replaceAll(/[\n\r%]/gu, ' ')}`);
    process.exitCode = 1;
  }
}
