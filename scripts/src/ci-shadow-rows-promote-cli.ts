/**
 * Shadow-row promotion (FQ-13 of the CI flake quarantine blueprint, Brain `research/ci-flake-quarantine-blueprint.md`,
 * D5; the CI decomposition blueprint's Q1 ruling): for every project whose shadow rows have reached the bar in the
 * flake ledger's state (`ci-shadow-rows.ts`, 100 consecutive passing runs), open one pull request that moves every
 * such suite from the project's `test:e2e:shadow` to its `test:e2e:queue`, so they gate the merge queue.
 *
 * **One proposal per `project.json`.** Rows of one project are edits of one file, so a pull request per row made
 * every pair of them conflict. The proposal is one commit on `shadow-promote/<project>`, based on the tip of `--base`,
 * that moves every row of the project at the bar; its body lists the rows (and a marker the next run reads back),
 * their counts and the runs they were counted over.
 *
 * **Ruling 4.** A row at the bar is proposed only when the ledger's timings of it (`timings` in `shadowRows`, measured
 * by the ingestion from green merge-group runs) give a p90 end offset of at most +14 min and a p90 job of at most
 * 12 min over at least 20 runs (`applyRuling4`). A held row stays a shadow row and is listed in the body and summary;
 * "the rows at the bar" below means the rows ruling 4 lets through.
 *
 * **Refresh: update the open proposal in place.** Each run compares the rows at the bar with the newest pull request
 * from the project's branch:
 * - none, or a merged one: the branch is set to a new commit on the tip of `--base` and a pull request is opened;
 * - an open one that lists the same rows: left alone, so a review in progress is never disturbed for nothing;
 * - an open one that lists other rows (another row reached the bar, or one of its rows failed since): the branch is
 *   force-updated to the new commit and the pull request's title and body are rewritten in place (autonomous flake
 *   blueprint D18). Promotion stays one human decision per project: closing and proposing again on every change of
 *   the set opened a new pull request, and a new review request, each time (13 on 2026-11-30). The body names the
 *   rows it proposes and says the branch moves with them, so the reviewer reads the rows when enabling auto-merge;
 * - an open one while no row of the project meets the bar any more: closed with a comment;
 * - a closed one that was not merged and lists every row at the bar: a human declined it, so nothing is proposed
 *   until another row reaches the bar.
 *
 * The pull request is a proposal: promotion changes the gate, so this never merges it or enables auto-merge.
 *
 * `shadow-row-promotion.yml` opens it with a `tau-flake-bot` App token when the `flake-bot` environment holds the
 * App's secrets (`PULL_REQUEST_STARTS_CI=true`): its pull request starts CI. Otherwise it falls back to the workflow's
 * token, whose pull request starts no workflow, so the body asks the reviewer to close and reopen it, which runs CI
 * as the reviewer. When the repository does not let workflows open pull requests (HTTP 403), the branch is kept and
 * the summary names it for a human to open.
 *
 * Usage: node scripts/src/ci-shadow-rows-promote-cli.ts [--base main] [--state-branch flake-ledger]
 *          [--state-file <path>] [--root .] [--dry-run] [--summary <file>]
 * `--state-file` reads a local state; `--dry-run` writes nothing to GitHub and prints each edit.
 * Env: GITHUB_TOKEN (`contents: write` for the branch, `pull-requests: write` for the pull request),
 * PULL_REQUEST_STARTS_CI (`true` when GITHUB_TOKEN is the App's), GITHUB_REPOSITORY (default taucad/tau),
 * GITHUB_API_URL.
 * Exit codes: 0 nothing to promote, or every proposal opened or already open; 1 API failure; 2 usage.
 */
import { appendFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { client, GitHubError } from '#ci-github-client.js';
import type { Client } from '#ci-github-client.js';
import { branchStore, fileStore, stateBranch } from '#ci-flake-ledger-store.js';
import {
  measureRuling4,
  meetsShadowBar,
  promoteProjectJson,
  queueTarget,
  readShadowRegistry,
  renderShadowMarkdown,
  ruling4,
  shadowBar,
  shadowRowKey,
  shadowTarget,
  streakFromHistory,
} from '#ci-shadow-rows.js';
import type { Ruling4Measure, ShadowRow, ShadowRowState } from '#ci-shadow-rows.js';

/**
 * The prefix of every proposal branch. It must not sit under a branch that exists: Git cannot create
 * `refs/heads/a/b` while `refs/heads/a` exists, so a prefix under the ledger's `flake-ledger` state branch made every
 * `POST git/refs` fail with 422 (Brain `research/artifacts/ci-decomposition-blueprint/measurements/2026-11-30-queue-health.md`).
 */
export const promotionBranchPrefix = 'shadow-promote/';

/** The branch a project's proposal is pushed to: one per project, whatever rows it moves. */
export const promotionBranch = (proposal: { readonly project: string }): string =>
  `${promotionBranchPrefix}${proposal.project.replaceAll(/[^\w.-]+/gu, '-')}`;

/** A row at the bar, with its state. */
export type ReadyRow = { readonly row: ShadowRow; readonly state: ShadowRowState };

/** One project's proposal: the rows of its `project.json` at the bar, by target (none when no row of it is). */
export type Proposal = {
  readonly project: string;
  readonly projectFile: string;
  readonly rows: readonly ReadyRow[];
  /** Rows of the project at the bar that ruling 4 holds back, listed in the body. */
  readonly held?: readonly HeldRow[];
};

/** A row at the bar that ruling 4 holds: its timings are too few, or its p90 end or job is over the bound. */
export type HeldRow = { readonly row: ShadowRow; readonly measure: Ruling4Measure };

/**
 * Split the rows at the bar by ruling 4 (CI decomposition global review): a row is proposed only when its p90 end
 * offset is at most +14 min and its p90 job at most 12 min over at least 20 green merge-group runs (`measureRuling4`).
 */
export const applyRuling4 = (
  ready: readonly ReadyRow[],
): { readonly promote: ReadyRow[]; readonly held: HeldRow[] } => {
  const promote: ReadyRow[] = [];
  const held: HeldRow[] = [];
  for (const entry of ready) {
    const measure = measureRuling4(entry.state);
    if (measure.held.length === 0) {
      promote.push(entry);
    } else {
      held.push({ row: entry.row, measure });
    }
  }
  return { promote, held };
};

const format = (value: number): string => (Number.isFinite(value) ? value.toFixed(1) : 'n/a');

const heldHeading = '### Held by ruling 4';
/** The bounds of the held section in a body, so a later run compares the whole section, not a part of it. */
const heldStart = '<!-- shadow-promote held -->';
const heldEnd = '<!-- /shadow-promote held -->';

/** The held section of a body, between its bounds (the bounds included); undefined when the body has none. */
export const heldSectionOf = (body: string): string | undefined => {
  const start = body.indexOf(heldStart);
  const end = body.indexOf(heldEnd, start);
  return start === -1 || end === -1 ? undefined : body.slice(start, end + heldEnd.length);
};

/** The body's "Held by ruling 4" section; none when nothing is held. */
const heldSection = (held: readonly HeldRow[]): string[] => [
  heldStart,
  ...(held.length === 0
    ? []
    : [
        heldHeading,
        '',
        `A row is proposed only when its p90 end offset is at most +${ruling4.maximumEndMinutes} min and its p90 job at most ${ruling4.maximumJobMinutes} min, over at least ${ruling4.minimumSamples} green merge-group runs (CI decomposition global review, ruling 4; the ledger's \`shadowRows\` \`timings\`). These rows of the project are at the bar and stay shadow rows:`,
        '',
        '| Row | Samples | p90 end (min) | p90 job (min) | Held because |',
        '| --- | ---: | ---: | ---: | --- |',
        ...held.map(
          ({ row, measure }) =>
            `| \`${shadowRowKey(row)}\` | ${measure.samples} | ${format(measure.endP90)} | ${format(measure.jobP90)} | ${measure.held.join('; ')} |`,
        ),
        '',
      ]),
  heldEnd,
];

/** The proposal's title: `test(<project>): Gate …`, within the 72 characters of the policy. */
export const promotionTitle = (proposal: Proposal): string => {
  const [only] = proposal.rows;
  const what = proposal.rows.length === 1 && only ? only.row.target : `${proposal.rows.length} shadow rows`;
  const title = `test(${proposal.project}): Gate ${what} in the merge queue`;
  return title.length <= 72 ? title : `test(${proposal.project}): Gate ${what}`;
};

const rowsMarkerPattern = /<!-- shadow-promote rows: ([^>]*?) -->/u;

/** The marker in a proposal's body that names its rows, so the next run can compare them. */
export const rowsMarker = (keys: readonly string[]): string => `<!-- shadow-promote rows: ${keys.join(' ')} -->`;

/** The marker this workflow adds to a body when it closes the pull request, so a later run tells it from a decline. */
export const closedByWorkflowMarker = '<!-- shadow-promote closed-by-workflow -->';

/** The row keys a proposal's body names, sorted; undefined when the body has no marker. */
export const rowsOfBody = (body: string | undefined): string[] | undefined => {
  const match = rowsMarkerPattern.exec(body ?? '');
  return match
    ? (match[1] ?? '')
        .split(/\s+/u)
        .filter((key) => key !== '')
        .sort()
    : undefined;
};

/** The row keys of a proposal, sorted. */
export const proposalKeys = (proposal: Proposal): string[] => proposal.rows.map(({ row }) => shadowRowKey(row)).sort();

const countedRuns = (state: ShadowRowState): ShadowRowState['history'] =>
  state.streak > 0 ? state.history.slice(-state.streak) : [];

/**
 * The characters the per-run tables may take in a body. GitHub refuses a body over 65,536 characters (HTTP 422), and
 * a table of 100 runs is about 13,000, so a project with many rows at the bar would otherwise lose its proposal.
 */
export const maximumTableCharacters = 45_000;

/** The rows' run tables, in order, while they fit in {@link maximumTableCharacters}; a pointer to the ledger for the rest. */
const runTables = (tables: ReadonlyArray<{ readonly key: string; readonly lines: readonly string[] }>): string[] => {
  let used = 0;
  return tables.flatMap(({ key, lines }) => {
    const size = lines.join('\n').length;
    if (used + size > maximumTableCharacters) {
      return [`The runs counted for \`${key}\` are its \`history\` in the ledger's \`shadowRows\`.`, ''];
    }
    used += size;
    return [...lines];
  });
};

type BodyOptions = {
  readonly repository: string;
  readonly server?: string;
  /** The token is `tau-flake-bot`'s, so the pull request starts CI by itself; otherwise the reviewer reruns it. */
  readonly startsCi?: boolean;
};

/** GitHub's limit on a pull request body; a longer one is refused with HTTP 422. */
export const gitHubBodyLimit = 65_536;

/** The characters a proposal's body may take: GitHub's limit, less room for the mark {@link close} adds. */
export const maximumBodyCharacters = gitHubBodyLimit - 64;

/**
 * The proposal's body: each row's count, the runs it was counted over (as many tables as fit), and what the reviewer
 * has to do. When that is over GitHub's limit, each row keeps one line and the runs stay in the ledger; when even that
 * does not fit, it throws, before the run closes a pull request or moves a branch.
 */
export const promotionBody = (proposal: Proposal, options: BodyOptions): string => {
  const full = bodyOf(proposal, options, false);
  if (full.length <= maximumBodyCharacters) {
    return full;
  }
  const compact = bodyOf(proposal, options, true);
  if (compact.length > maximumBodyCharacters) {
    throw new Error(
      `the proposal for ${proposal.project} needs ${compact.length} characters even in short, over the ${maximumBodyCharacters} a body may take (GitHub's limit is ${gitHubBodyLimit})`,
    );
  }
  return compact;
};

const bodyOf = (proposal: Proposal, options: BodyOptions, compact: boolean): string => {
  const server = options.server ?? 'https://github.com';
  const rows = proposal.rows.map(({ row, state }) => {
    const counted = countedRuns(state);
    const retried = counted.filter((record) => record.retried > 0);
    return { row, state, counted, retried };
  });
  return [
    `${rows.length === 1 ? 'This shadow row' : `These ${rows.length} shadow rows of \`${proposal.project}\``} met the Q1 bar of ${shadowBar} consecutive passing runs (CI flake quarantine blueprint FQ-13). This moves ${rows.length === 1 ? 'it' : 'them'} from \`${shadowTarget}\` to \`${queueTarget}\` in \`${proposal.projectFile}\`, so ${rows.length === 1 ? 'it gates' : 'they gate'} the merge queue.`,
    '',
    ...rows.map(({ row, state, retried }) =>
      compact
        ? `- \`${shadowRowKey(row)}\`: ${state.streak} consecutive passing runs`
        : `- \`${shadowRowKey(row)}\` passed ${state.streak} consecutive runs; ${state.runs} runs counted since ${state.firstSeen.slice(0, 10)}${state.lastFailure ? `, the last failure in run ${state.lastFailure.run} (${state.lastFailure.at.slice(0, 10)})` : ', none failed'}. ${retried.length > 0 ? `${retried.length} of the passing runs passed a test on its recorded retry (${retried.reduce((sum, record) => sum + record.retried, 0)} retried passes); each is a flake event in the ledger.` : 'No test passed on a retry in them.'}`,
    ),
    '',
    `The flake ledger counted them (\`ledger.json\` on the \`${stateBranch}\` branch, \`shadowRows\`).`,
    '',
    options.startsCi === true
      ? '**Promotion changes the gate, so this pull request is not merged automatically.** CI runs on it: review it, then enable auto-merge.'
      : '**Promotion changes the gate, so this pull request is not merged automatically.** It was opened with the workflow token, which starts no CI: close and reopen it to run CI, review, then enable auto-merge.',
    '',
    ...heldSection(proposal.held ?? []),
    '',
    `One pull request proposes every row of \`${proposal.project}\` at the bar. If another of its rows reaches the bar, or a row here fails, before this one lands, the workflow moves this branch to a new commit on the tip of \`main\` and rewrites this description to list the rows at the bar then: check the rows listed here when you enable auto-merge.`,
    '',
    ...(compact
      ? [`The runs counted for each row are its \`history\` in the ledger's \`shadowRows\`.`, '']
      : runTables(
          rows.map(({ row, counted }) => ({
            key: shadowRowKey(row),
            lines: [
              `<details><summary>\`${shadowRowKey(row)}\`: the ${counted.length} runs counted</summary>`,
              '',
              '| Run | Attempt | Completed | Tests | Retried passes |',
              '| --- | ---: | --- | ---: | ---: |',
              ...counted.map(
                (record) =>
                  `| [${record.run}](${server}/${options.repository}/actions/runs/${record.run}/attempts/${record.attempt}) | ${record.attempt} | ${record.at} | ${record.tests} | ${record.retried} |`,
              ),
              '',
              '</details>',
              '',
            ],
          })),
        )),
    rowsMarker(proposalKeys(proposal)),
    '',
    'Opened by `.github/workflows/shadow-row-promotion.yml` (`scripts/src/ci-shadow-rows-promote-cli.ts`).',
    '',
  ].join('\n');
};

/** The rows whose count meets the bar, with their state; a state whose history does not agree is left out. */
export const readyRows = (
  rows: readonly ShadowRow[],
  states: Readonly<Record<string, ShadowRowState>> | undefined,
): ReadyRow[] =>
  rows.flatMap((row) => {
    const state = states?.[shadowRowKey(row)];
    // The proposal lists the runs it counted, so it needs them all in the kept history.
    return state && meetsShadowBar(state) && streakFromHistory(state.history) >= shadowBar ? [{ row, state }] : [];
  });

/** One proposal per `project.json` that lists a shadow row, with its rows at the bar (none, for a project that has none). */
export const proposalsOf = (
  registry: readonly ShadowRow[],
  ready: readonly ReadyRow[],
  held: readonly HeldRow[] = [],
): Proposal[] => {
  const files = new Map<string, string>();
  for (const row of registry) {
    files.set(row.projectFile, row.project);
  }
  for (const { row } of ready) {
    files.set(row.projectFile, row.project);
  }
  return [...files.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([projectFile, project]) => ({
      project,
      projectFile,
      rows: ready
        .filter(({ row }) => row.projectFile === projectFile)
        .toSorted((a, b) => a.row.target.localeCompare(b.row.target)),
      held: held
        .filter(({ row }) => row.projectFile === projectFile)
        .toSorted((a, b) => a.row.target.localeCompare(b.row.target)),
    }));
};

/** The newest pull request from a project's branch, as the decision reads it. */
export type ExistingProposal = {
  readonly number: number;
  readonly url: string;
  readonly open: boolean;
  readonly merged: boolean;
  /** This workflow closed it (withdrawn, or superseded before proposals were updated in place): no human's decline. */
  readonly closedByWorkflow?: boolean;
  /** The rows its body names; undefined when the marker is gone. */
  readonly rows: readonly string[] | undefined;
};

export type ProposalAction =
  /** Set the branch to a new commit and open a pull request: none exists, or the newest one was merged. */
  | { readonly kind: 'open' }
  /** The open pull request lists these rows already. */
  | { readonly kind: 'keep' }
  /** The open pull request lists other rows: move its branch to a commit of these and rewrite its title and body. */
  | { readonly kind: 'update' }
  /** The open pull request lists rows of which none meets the bar now: close it. */
  | { readonly kind: 'withdraw' }
  /** A human closed a proposal of every row at the bar unmerged (not this workflow): wait for another row. */
  | { readonly kind: 'declined' }
  /** Nothing to propose and nothing open. */
  | { readonly kind: 'none' };

/** What a run does for one project, from the rows at the bar and the newest pull request from its branch. */
export const proposalAction = (keys: readonly string[], existing: ExistingProposal | undefined): ProposalAction => {
  const sorted = [...keys].sort();
  if (existing?.open === true) {
    if (existing.rows === undefined) {
      // A body without the marker was edited by hand: leave it to its reviewer.
      return { kind: 'keep' };
    }
    if (sorted.length === 0) {
      return { kind: 'withdraw' };
    }
    return JSON.stringify(existing.rows) === JSON.stringify(sorted) ? { kind: 'keep' } : { kind: 'update' };
  }
  if (sorted.length === 0) {
    return { kind: 'none' };
  }
  if (existing && !existing.merged && existing.closedByWorkflow !== true && existing.rows !== undefined) {
    const declined = new Set(existing.rows);
    if (sorted.every((key) => declined.has(key))) {
      return { kind: 'declined' };
    }
  }
  return { kind: 'open' };
};

const exists = async (github: Client, path: string): Promise<boolean> => {
  try {
    await github.get(path);
    return true;
  } catch (error) {
    if (error instanceof GitHubError && error.status === 404) {
      return false;
    }
    throw error;
  }
};

type PullRequest = {
  readonly number: number;
  readonly html_url: string;
  readonly state: string;
  /** `null` in the payload until it is merged. */
  readonly merged_at?: string;
  /** `null` in the payload when it is empty. */
  readonly body?: string;
  readonly base: { readonly ref: string };
};

/**
 * The proposal a run compares with: the open pull request from `branch` into `base`, else the newest one from it in
 * any state. `otherBase` names an open pull request from the branch into another base, whose branch is never moved.
 */
export const latestProposal = async (
  github: Client,
  input: { readonly branch: string; readonly base: string },
): Promise<
  (ExistingProposal & { readonly body: string }) | { readonly otherBase: string; readonly number: number } | undefined
> => {
  const owner = github.repository.split('/')[0] ?? '';
  const pulls = `/repos/${github.repository}/pulls?head=${encodeURIComponent(`${owner}:${input.branch}`)}&sort=created&direction=desc`;
  const open = await github.get<PullRequest[]>(`${pulls}&state=open&per_page=100`);
  const elsewhere = open.find((pull) => pull.base.ref !== input.base);
  if (elsewhere) {
    return { otherBase: elsewhere.base.ref, number: elsewhere.number };
  }
  const [pull] = open.length > 0 ? open : await github.get<PullRequest[]>(`${pulls}&state=all&per_page=1`);
  return pull
    ? {
        number: pull.number,
        url: pull.html_url,
        open: pull.state === 'open',
        merged: Boolean(pull.merged_at),
        closedByWorkflow: (pull.body ?? '').includes(closedByWorkflowMarker),
        rows: rowsOfBody(pull.body ?? undefined),
        body: pull.body ?? '',
      }
    : undefined;
};

type Outcome = { readonly project: string; readonly line: string };

const comment = async (github: Client, number: number, body: string): Promise<void> => {
  await github.send('POST', `/repos/${github.repository}/issues/${number}/comments`, { body });
};

/** Close a proposal and mark its body in the same request, so no later run reads the close as a human's decline. */
const close = async (github: Client, existing: { readonly number: number; readonly body: string }): Promise<void> => {
  await github.send('PATCH', `/repos/${github.repository}/pulls/${existing.number}`, {
    state: 'closed',
    // A body written before the room was reserved is cut, not refused: the mark matters more than its tail now.
    body: `${existing.body.slice(0, gitHubBodyLimit - closedByWorkflowMarker.length - 2)}\n${closedByWorkflowMarker}\n`,
  });
};

/**
 * Commit the edit on the tip of `base` and point the project's branch at it (force-updated when it exists). Then
 * open the pull request, or, for an open proposal of other rows (`updates`), rewrite its title and body in place:
 * the branch moves first, so a body never names rows its branch does not hold for longer than one request. Undefined
 * when workflows may not open pull requests here (HTTP 403): the branch is kept for a human.
 */
const push = async (
  github: Client,
  input: {
    readonly proposal: Proposal;
    readonly base: string;
    readonly branch: string;
    readonly tip: string;
    readonly edited: string;
    readonly title: string;
    readonly body: string;
    readonly updates: { readonly number: number; readonly url: string } | undefined;
  },
): Promise<{ number: number; html_url: string } | undefined> => {
  const { proposal, base, branch, tip, edited, title, body, updates } = input;
  const repo = `/repos/${github.repository}`;
  const commit = await github.get<{ tree: { sha: string } }>(`${repo}/git/commits/${tip}`);
  const blob = await github.send<{ sha: string }>('POST', `${repo}/git/blobs`, { content: edited });
  const tree = await github.send<{ sha: string }>('POST', `${repo}/git/trees`, {
    // eslint-disable-next-line @typescript-eslint/naming-convention -- the Git data API's field name
    base_tree: commit.tree.sha,
    tree: [{ path: proposal.projectFile, mode: '100644', type: 'blob', sha: blob.sha }],
  });
  const created = await github.send<{ sha: string }>('POST', `${repo}/git/commits`, {
    message: `${title}\n\n${proposal.rows.map(({ row, state }) => `The shadow row ${shadowRowKey(row)} passed ${state.streak} consecutive runs.`).join('\n')}\nThe Q1 bar is ${shadowBar}, as the flake ledger counted them (FQ-13).`,
    tree: tree.sha,
    parents: [tip],
  });
  await ((await exists(github, `${repo}/git/ref/heads/${branch}`))
    ? github.send('PATCH', `${repo}/git/refs/heads/${branch}`, { sha: created.sha, force: true })
    : github.send('POST', `${repo}/git/refs`, { ref: `refs/heads/${branch}`, sha: created.sha }));
  if (updates !== undefined) {
    await github.send('PATCH', `${repo}/pulls/${updates.number}`, { title, body });
    // eslint-disable-next-line @typescript-eslint/naming-convention -- the REST API's field name
    return { number: updates.number, html_url: updates.url };
  }
  try {
    return await github.send<{ number: number; html_url: string }>('POST', `${repo}/pulls`, {
      title,
      head: branch,
      base,
      body,
      // eslint-disable-next-line @typescript-eslint/naming-convention -- the REST API's field name
      maintainer_can_modify: true,
    });
  } catch (error) {
    if (!(error instanceof GitHubError && error.status === 403)) {
      throw error;
    }
    console.log(
      `::warning::Workflows may not open pull requests here; open one from ${branch} by hand, titled "${title}", with the body below: its row marker is what later runs compare.`,
    );
    console.log(body);
    return undefined;
  }
};

/**
 * An open proposal of the same rows stands; only its "Held by ruling 4" section is brought up to date (rows held since
 * it opened, their samples and p90s), by rewriting the body as an open would write it. Nothing is committed or pushed,
 * and a body whose marker was edited away never reaches here (`proposalAction` keeps it untouched).
 */
const keepCurrent = async (
  github: Client,
  input: {
    readonly proposal: Proposal;
    readonly existing: ExistingProposal & { readonly body: string };
    readonly listed: string;
    readonly dryRun: boolean;
    readonly startsCi: boolean;
  },
): Promise<Outcome> => {
  const { proposal, existing, listed, dryRun, startsCi } = input;
  const line = `\`${proposal.project}\`: #${existing.number} proposes ${listed} already`;
  // The whole section, bounds included: a part of it (a held row since dropped) or a body without one is stale.
  const current = heldSectionOf(existing.body) === heldSection(proposal.held ?? []).join('\n');
  if (current) {
    return { project: proposal.project, line };
  }
  if (!dryRun) {
    await github.send('PATCH', `/repos/${github.repository}/pulls/${existing.number}`, {
      body: promotionBody(proposal, { repository: github.repository, startsCi }),
    });
  }
  return { project: proposal.project, line: `${line}; its held rows brought up to date${dryRun ? ' (dry run)' : ''}` };
};

/** The outcome of a run that pushes nothing for a project: its proposal stands, was declined, or is withdrawn. */
const settle = async (
  github: Client,
  input: {
    readonly project: string;
    readonly action: 'keep' | 'declined' | 'withdraw' | 'none';
    readonly existing: (ExistingProposal & { readonly body: string }) | undefined;
    readonly listed: string;
    readonly dryRun: boolean;
  },
): Promise<Outcome> => {
  const { project, action, existing, listed, dryRun } = input;
  switch (action) {
    case 'none': {
      return { project, line: '' };
    }
    case 'keep': {
      return { project, line: `\`${project}\`: #${existing?.number} proposes ${listed || 'its rows'} already` };
    }
    case 'declined': {
      return {
        project,
        line: `\`${project}\`: #${existing?.number} proposed ${listed} and was closed unmerged; nothing is proposed until another row reaches the bar`,
      };
    }
    default: {
      if (existing && !dryRun) {
        await comment(
          github,
          existing.number,
          `No row of this proposal meets the bar of ${shadowBar} consecutive passing runs now (the flake ledger's \`shadowRows\`), so it is closed. The workflow proposes them again once they do.`,
        );
        await close(github, existing);
      }
      return {
        project,
        line: `\`${project}\`: closed #${existing?.number}; no row of it meets the bar now${dryRun ? ' (dry run)' : ''}`,
      };
    }
  }
};

/** Propose, refresh or withdraw one project's promotion, as {@link proposalAction} decides. */
export const propose = async (
  github: Client,
  input: {
    readonly proposal: Proposal;
    readonly base: string;
    readonly dryRun: boolean;
    readonly startsCi: boolean;
  },
): Promise<Outcome> => {
  const { proposal, base, dryRun, startsCi } = input;
  const { project } = proposal;
  const repo = `/repos/${github.repository}`;
  const branch = promotionBranch(proposal);
  const keys = proposalKeys(proposal);
  const listed = keys.map((key) => `\`${key}\``).join(', ');
  const found = await latestProposal(github, { branch, base });
  if (found && 'otherBase' in found) {
    return {
      project,
      line: `\`${project}\`: #${found.number} proposes \`${branch}\` into \`${found.otherBase}\`; its branch is left alone`,
    };
  }
  const existing = found;
  const action = proposalAction(keys, existing);
  if (action.kind === 'keep' && existing?.open === true && existing.rows !== undefined) {
    return keepCurrent(github, { proposal, existing, listed, dryRun, startsCi });
  }
  if (action.kind !== 'open' && action.kind !== 'update') {
    return settle(github, { project, action: action.kind, existing, listed, dryRun });
  }
  // The body is built first: one that cannot fit fails the run before it reads or writes anything.
  const title = promotionTitle(proposal);
  const body = promotionBody(proposal, { repository: github.repository, startsCi });
  const tip = await github.get<{ object: { sha: string } }>(`${repo}/git/ref/heads/${base}`);
  const text = await github.getText(
    `${repo}/contents/${proposal.projectFile}?ref=${tip.object.sha}`,
    'application/vnd.github.raw+json',
  );
  let edited = text;
  for (const { row } of proposal.rows) {
    edited = promoteProjectJson(edited, row.target);
  }
  if (dryRun) {
    console.log(`--- ${proposal.projectFile} (${title})\n${edited}`);
    return {
      project,
      line: `\`${project}\`: would ${action.kind === 'update' ? `update #${existing?.number} in place as` : 'open'} "${title}" for ${listed} (dry run)`,
    };
  }
  const opened = await push(github, {
    proposal,
    base,
    branch,
    tip: tip.object.sha,
    edited,
    title,
    body,
    updates: action.kind === 'update' && existing ? existing : undefined,
  });
  if (!opened) {
    return {
      project,
      line: `\`${project}\`: pushed \`${branch}\` for ${listed}; workflows may not open pull requests, so open it by hand`,
    };
  }
  const done = action.kind === 'update' ? 'updated' : 'opened';
  const where = action.kind === 'update' ? ' in place' : '';
  return { project, line: `\`${project}\`: ${done} #${opened.number} (${opened.html_url})${where} for ${listed}` };
};

const main = async (args: readonly string[]): Promise<number> => {
  let values;
  try {
    ({ values } = parseArgs({
      args: [...args],
      options: {
        base: { type: 'string', default: 'main' },
        'state-branch': { type: 'string', default: stateBranch },
        'state-file': { type: 'string', default: '' },
        root: { type: 'string', default: '.' },
        'dry-run': { type: 'boolean', default: false },
        summary: { type: 'string', default: process.env['GITHUB_STEP_SUMMARY'] ?? '' },
      },
    }));
  } catch (error) {
    console.error(String(error));
    return 2;
  }
  const token = process.env['GITHUB_TOKEN'];
  if (!token || !/^[\w./-]+$/u.test(values.base)) {
    console.error(
      'Usage: GITHUB_TOKEN=... node scripts/src/ci-shadow-rows-promote-cli.ts [--base main] [--state-file <path>] [--dry-run]',
    );
    return 2;
  }
  const repository = process.env['GITHUB_REPOSITORY'] ?? 'taucad/tau';
  const api = process.env['GITHUB_API_URL'] ?? 'https://api.github.com';
  const github = client({ api, token, repository, maxRequests: 500 });
  const store = values['state-file']
    ? fileStore(resolve(values['state-file']))
    : branchStore(github, values['state-branch']);
  const registry = await readShadowRegistry(resolve(values.root));
  const state = await store.read();
  const lines: string[] = [];
  if (state) {
    const { promote, held } = applyRuling4(readyRows(registry.rows, state.shadowRows));
    for (const { row, measure } of held) {
      lines.push(
        `- \`${shadowRowKey(row)}\`: at the bar, held by ruling 4 (${measure.samples} samples, p90 end ${format(measure.endP90)} min, p90 job ${format(measure.jobP90)} min: ${measure.held.join('; ')})`,
      );
    }
    for (const proposal of proposalsOf(registry.rows, promote, held)) {
      // oxlint-disable-next-line no-await-in-loop -- one proposal at a time, in project order
      const outcome = await propose(github, {
        proposal,
        base: values.base,
        dryRun: values['dry-run'],
        startsCi: process.env['PULL_REQUEST_STARTS_CI'] === 'true',
      });
      if (outcome.line !== '') {
        lines.push(`- ${outcome.line}`);
      }
    }
  }
  const markdown = [
    state ? renderShadowMarkdown(state, registry) : '## Shadow rows (FQ-13)\n\nThe flake ledger has no state yet.\n',
    lines.length > 0 ? ['### Promotions', '', ...lines, ''].join('\n') : 'No shadow row has met the bar.\n',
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
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
