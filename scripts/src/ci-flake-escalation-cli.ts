/* eslint-disable @typescript-eslint/naming-convention -- GitHub REST JSON fields. */
/**
 * Escalation routing (autonomous flake resolution blueprint W9, ruling D12; testing policy § 16.5): the one path by
 * which a flake reaches the operator. `flake-ledger.yml` runs it after the release step, with the `tau-flake-bot`
 * token when the App's secrets are set.
 *
 * An escalation is the label `flake:needs-operator` on an open owner issue. The fixer, the reviewer and the ledger set
 * it; none of them can notify the operator, because the agents act as the operator's own account and GitHub does not
 * notify a user of their own actions. So this step, as the bot, assigns the issue's owner (the quarantine entry's
 * `owner` on `main`, else the `flake-ledger.json` entry that names the issue, else the default owner) and posts one
 * comment that @-mentions them, in a fixed shape: what is wanted in one sentence, why an agent cannot do it, the two
 * links needed to decide, and what happens if nothing is done. The comment carries `<!-- flake-escalation -->` and
 * its reason; a labelling that already has one, written by the automation after the label was last added, is skipped,
 * so each labelling notifies once and a rerun never posts twice.
 *
 * The reason is the one the labeller names with `<!-- flake-escalate: reason=<code> -->` in its comment, else an
 * expiry when the ledger's expiry marker is on the issue, else two failed attempts when the newest claim is the
 * second, else `unstated`. Pull requests carrying the label are not escalations and are left alone.
 *
 * Usage: node scripts/src/ci-flake-escalation-cli.ts [--dry-run] [--root .] [--ledger scripts/src/flake-ledger.json]
 *          [--today YYYY-MM-DD] [--max 10] [--summary <file>] [--max-requests 400]
 * Env: GITHUB_TOKEN (`issues: write`; read-only for a dry run), FLAKE_BOT_LOGIN (default `tau-flake-bot[bot]`),
 * GITHUB_REPOSITORY (default taucad/tau), GITHUB_API_URL.
 * Exit codes: 0 done, or nothing to route; 1 API failure; 2 usage.
 */
import { appendFile, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { parseQuarantine, utcDay } from '@taucad/vitest-ci/quarantine';

import { client, isMarkerAuthor, markerAuthors } from '#ci-github-client.js';
import { trackerRepository, trackerRouting } from '#ci-flake-tracker.js';
import type { Client } from '#ci-github-client.js';
import type { Ledger } from '#ci-flake-ledger.js';
import { defaultOwner } from '#ci-flake-quarantine-entry.js';
import { readPages, readWorkspace } from '#ci-flake-quarantine-entry-cli.js';
import type { QuarantineText } from '#ci-flake-quarantine-entry.js';
import { markersIn } from '#ci-flake-quarantine-release.js';
import {
  escalationMarker,
  escalationReasonMarker,
  parseClaims,
  readInbox,
  requestedReason,
  stateLabels,
} from '#ci-flake-metrics-inbox.js';
import type { EscalationReason, InboxComment, InboxIssue } from '#ci-flake-metrics-inbox.js';

/** Escalations posted per run; the rest wait for the next, so a mass relabelling cannot flood the operator. */
export const maximumEscalations = 10;

/** A GitHub login, as `flake-ledger.json` validates an owner. */
const login = /^[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?$/iu;

/** What each reason asks of the operator, why an agent cannot do it, and what waiting costs beyond the entry. */
export const reasonText: Record<
  EscalationReason,
  { readonly wanted: string; readonly why: string; readonly otherwise: string }
> = {
  expiry: {
    wanted: 'Decide whether to renew the expired quarantine entry once, to 28 days, or let the test gate again.',
    why: 'Only the operator renews an entry (testing policy § 16.3); the automation never does.',
    otherwise: 'the ledger removes the entry and the test gates again',
  },
  attempts: {
    wanted: 'Take over this flake, or name the next step for it: two agent attempts failed.',
    why: 'The fixer stops after two failed attempts on one issue (testing policy § 16.5).',
    otherwise: 'no agent works the issue again',
  },
  'review-rejected': {
    wanted: "Decide the fix pull request: the independent reviewer rejected this issue's fix twice.",
    why: 'Two rejections end the delegated route; a third agent attempt would argue with its reviewer.',
    otherwise: 'the fix stays unmerged and no agent works the issue again',
  },
  renewal: {
    wanted: 'Approve or refuse the requested renewal of the quarantine entry.',
    why: 'Only the operator renews an entry (testing policy § 16.3).',
    otherwise: 'the entry is not renewed',
  },
  'sensitive-area': {
    wanted:
      'Review the fix, which changes product code in a never-quarantine area (money, data integrity or security).',
    why: 'Fixes in those areas are human-only (testing policy § 16.4); the reviewer session may not approve them.',
    otherwise: 'the fix stays unmerged',
  },
  'judge-change': {
    wanted:
      'Make or approve the change to a workflow, validator, reporter, ledger script, policy or skill this fix needs.',
    why: 'A flake fix may not edit what judges it (invariant I1), so no agent fix can carry it.',
    otherwise: 'the fix cannot land',
  },
  'test-meaning': {
    wanted: 'Decide whether this test may change or lose meaning: the agent found no fix that keeps it.',
    why: 'Weakening a test is a forbidden transformation for an agent (testing policy § 16.5).',
    otherwise: 'no agent works the issue again',
  },
  unstated: {
    wanted: 'Read the latest report on this issue and decide its next step.',
    why: 'An agent or the ledger marked it human-only without naming a reason.',
    otherwise: 'no agent works the issue again',
  },
};

/** The `flake:needs-operator` labelling an escalation answers: when the label was last added. */
export type Labelling = { readonly at: string };

/** One issue to escalate, with what the comment needs. */
export type Escalation = {
  readonly issue: number;
  readonly owner: string;
  readonly reason: EscalationReason;
  readonly comment: string;
};

/**
 * The quarantine entry on `main` whose `issue` is this one, from the checkout's files. With `where`, only an entry
 * whose issue is on `where.tracker` (its `tracker`, else `where.home`) counts.
 */
export const entryFor = (
  quarantines: readonly QuarantineText[],
  issue: number,
  where?: { readonly home: string; readonly tracker: string },
):
  | {
      readonly path: string;
      readonly owner?: string;
      readonly expiresOn?: string;
    }
  | undefined => {
  for (const file of quarantines) {
    for (const entry of parseQuarantine(file.text).entries) {
      if (typeof entry !== 'object' || entry === null) {
        continue;
      }
      const record = entry as Record<string, unknown>;
      const held = typeof record['tracker'] === 'string' ? record['tracker'] : where?.home;
      if (record['issue'] === issue && held === where?.tracker) {
        return {
          path: file.path,
          ...(typeof record['owner'] === 'string' ? { owner: record['owner'] } : {}),
          ...(typeof record['expires'] === 'string' ? { expiresOn: record['expires'] } : {}),
        };
      }
    }
  }
  return undefined;
};

/**
 * The issue's owner: the quarantine entry's, else the `flake-ledger.json` entry whose note names the issue
 * (`<owner>/<repo>#<n>`), else {@link defaultOwner}. A value that is not a GitHub login falls through.
 */
export const ownerOf = (input: {
  readonly issue: number;
  readonly repository: string;
  readonly entryOwner?: string | undefined;
  readonly ledger?: Ledger | undefined;
}): string => {
  const named = new RegExp(
    `${input.repository.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`)}#${input.issue}(?!\\d)`,
    'u',
  );
  const candidates = [
    input.entryOwner,
    input.ledger?.entries.find((entry) => named.test(entry.note))?.owner,
    defaultOwner,
  ];
  return (
    candidates.find((candidate): candidate is string => candidate !== undefined && login.test(candidate)) ??
    defaultOwner
  );
};

/** Whether the automation already escalated this labelling: its marked comment at or after the label was added. */
export const alreadyEscalated = (
  comments: readonly InboxComment[],
  labelling: Labelling,
  authors: ReadonlySet<string>,
): boolean =>
  comments.some(
    (comment) =>
      comment.body.includes(escalationMarker) &&
      isMarkerAuthor({ login: comment.author }, authors) &&
      Date.parse(comment.at) >= Date.parse(labelling.at),
  );

/** Slack for a labeller that writes its reason just before it adds the label. */
const reasonSlackMilliseconds = 10 * 60 * 1000;

/** The escalation's reason (see the module comment). */
export const reasonOf = (issue: InboxIssue, labelling: Labelling, authors: ReadonlySet<string>): EscalationReason => {
  const since = Date.parse(labelling.at) - reasonSlackMilliseconds;
  const recent = issue.comments.filter((comment) => Date.parse(comment.at) >= since);
  const requested = requestedReason(recent);
  if (requested) {
    return requested;
  }
  const automation = issue.comments.filter((comment) => isMarkerAuthor({ login: comment.author }, authors));
  if (markersIn(automation.map((comment) => comment.body)).some(({ kind }) => kind === 'expiry')) {
    return 'expiry';
  }
  return (parseClaims(issue.comments).at(-1)?.attempt ?? 0) >= 2 ? 'attempts' : 'unstated';
};

/** A Markdown link with inert text. */
const link = (text: string, url: string): string => `[${text}](${url})`;

/** The escalation comment, in the blueprint's fixed shape. */
export const renderEscalation = (input: {
  readonly owner: string;
  readonly reason: EscalationReason;
  /** The newest report on the issue that is not the automation's, or the issue itself. */
  readonly report: { readonly text: string; readonly url: string };
  /** The fix pull request, the quarantine entry, or the issue's event table. */
  readonly evidence: { readonly text: string; readonly url: string };
  /** The entry's `expires` day on `main`, when it is still quarantined and has not yet expired. */
  readonly expiresOn?: string | undefined;
}): string => {
  const text = reasonText[input.reason];
  const otherwise =
    input.expiresOn === undefined
      ? `${text.otherwise}, and the issue stays open with nothing processing it.`
      : `${text.otherwise}; the entry expires on ${input.expiresOn} and the test gates again.`;
  return [
    escalationMarker,
    escalationReasonMarker(input.reason),
    `@${input.owner} **Wanted from you:** ${text.wanted}`,
    '',
    `**Why an agent cannot:** ${text.why}`,
    '',
    `**To decide:** ${link(input.report.text, input.report.url)} and ${link(input.evidence.text, input.evidence.url)}.`,
    '',
    `**If nothing is done:** ${otherwise.charAt(0).toUpperCase()}${otherwise.slice(1)}`,
    '',
    `Remove \`${stateLabels.needsOperator}\` to hand the issue back to the agent.`,
  ].join('\n');
};

type IssueEvent = {
  readonly event: string;
  readonly created_at: string;
  readonly label?: { readonly name?: string };
};

/** When `flake:needs-operator` was last added to the issue, from its events; the issue's opening if never. */
export const readLabelling = async (github: Client, issue: InboxIssue): Promise<Labelling> => {
  const events = await readPages<IssueEvent>(github, `/repos/${github.repository}/issues/${issue.number}/events`);
  const at = events
    .filter((event) => event.event === 'labeled' && event.label?.name === stateLabels.needsOperator)
    .map((event) => event.created_at)
    .sort()
    .at(-1);
  return { at: at ?? issue.createdAt };
};

type Pull = { readonly html_url: string; readonly number: number };

/** The open or merged fix pull request of the issue: `flake/<n>`, or `flake-retraction/<n>`. */
export const readFixPull = async (github: Client, issue: number): Promise<Pull | undefined> => {
  const owner = github.repository.split('/')[0] ?? '';
  for (const branch of [`flake/${issue}`, `flake-retraction/${issue}`]) {
    // oxlint-disable-next-line no-await-in-loop -- two branches, in order
    const pulls = await github.get<Pull[]>(
      `/repos/${github.repository}/pulls?state=all&head=${encodeURIComponent(`${owner}:${branch}`)}&per_page=1`,
    );
    if (pulls[0]) {
      return pulls[0];
    }
  }
  return undefined;
};

/** Everything a run needs besides GitHub. */
export type RunContext = {
  readonly quarantines: readonly QuarantineText[];
  readonly ledger?: Ledger | undefined;
  readonly today: string;
  readonly dryRun?: boolean | undefined;
  readonly maximum?: number | undefined;
  readonly authors?: ReadonlySet<string> | undefined;
  /** The repository the owner issues are on (ruling O4); the client's own by default. */
  readonly tracker?: string | undefined;
};

/** Find the open issues labelled `flake:needs-operator`, and assign and notify each labelling once. */
export const routeEscalations = async (
  github: Client,
  context: RunContext,
): Promise<{
  readonly escalations: Escalation[];
  readonly outcome: string[];
}> => {
  const authors = context.authors ?? markerAuthors();
  const tracker = context.tracker ?? github.repository;
  const repo = `/repos/${github.repository}`;
  const issues = await readInbox(github, {
    state: 'open',
    label: stateLabels.needsOperator,
  });
  const escalations: Escalation[] = [];
  const outcome: string[] = [];
  for (const issue of issues) {
    if (escalations.length >= (context.maximum ?? maximumEscalations)) {
      outcome.push(`#${issue.number} waits for the next run: at most ${context.maximum ?? maximumEscalations} a run.`);
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop -- one issue at a time
    const labelling = await readLabelling(github, issue);
    if (alreadyEscalated(issue.comments, labelling, authors)) {
      outcome.push(`#${issue.number} is already escalated.`);
      continue;
    }
    const entry = entryFor(context.quarantines, issue.number, { home: github.repository, tracker });
    const owner = ownerOf({
      issue: issue.number,
      repository: tracker,
      entryOwner: entry?.owner,
      ledger: context.ledger,
    });
    const reason = reasonOf(issue, labelling, authors);
    const issueUrl = issue.url ?? `https://github.com/${tracker}/issues/${issue.number}`;
    const report = issue.comments.findLast((comment) => !isMarkerAuthor({ login: comment.author }, authors));
    // oxlint-disable-next-line no-await-in-loop -- one issue at a time
    const pull = await readFixPull(github, issue.number);
    const evidence = pull
      ? { text: `the fix pull request #${pull.number}`, url: pull.html_url }
      : entry
        ? {
            text: 'the quarantine entry',
            url: `https://github.com/${github.repository}/blob/main/${entry.path}`,
          }
        : { text: 'the flake events', url: issueUrl };
    const comment = renderEscalation({
      owner,
      reason,
      report: report?.url ? { text: 'the latest report', url: report.url } : { text: 'the issue', url: issueUrl },
      evidence,
      expiresOn: entry?.expiresOn !== undefined && entry.expiresOn >= context.today ? entry.expiresOn : undefined,
    });
    escalations.push({ issue: issue.number, owner, reason, comment });
    if (context.dryRun) {
      outcome.push(`Would escalate #${issue.number} to ${owner} (${reason}).`);
      continue;
    }
    // Assignment first: a failed comment is retried by the next run, which assigns again without effect.
    // oxlint-disable-next-line no-await-in-loop -- one issue at a time
    await github.send('POST', `${repo}/issues/${issue.number}/assignees`, {
      assignees: [owner],
    });
    // oxlint-disable-next-line no-await-in-loop -- one issue at a time
    await github.send('POST', `${repo}/issues/${issue.number}/comments`, {
      body: comment,
    });
    outcome.push(`Escalated #${issue.number} to ${owner} (${reason}).`);
  }
  if (issues.length === 0) {
    outcome.push('Nothing waits on the operator.');
  }
  return { escalations, outcome };
};

const main = async (args: readonly string[]): Promise<number> => {
  let values;
  try {
    ({ values } = parseArgs({
      args: [...args],
      options: {
        'dry-run': { type: 'boolean', default: false },
        root: { type: 'string', default: '.' },
        ledger: { type: 'string', default: 'scripts/src/flake-ledger.json' },
        today: { type: 'string', default: '' },
        max: { type: 'string', default: String(maximumEscalations) },
        summary: {
          type: 'string',
          default: process.env['GITHUB_STEP_SUMMARY'] ?? '',
        },
        'max-requests': { type: 'string', default: '400' },
      },
    }));
  } catch (error) {
    console.error(String(error));
    return 2;
  }
  const maximum = Number(values.max);
  const maxRequests = Number(values['max-requests']);
  const token = process.env['GITHUB_TOKEN'];
  if (!token || !Number.isInteger(maximum) || maximum < 0 || !Number.isInteger(maxRequests) || maxRequests <= 0) {
    console.error('Usage: GITHUB_TOKEN=... node scripts/src/ci-flake-escalation-cli.ts [--dry-run] [--max <n>]');
    return 2;
  }
  const root = resolve(values.root);
  const api = process.env['GITHUB_API_URL'] ?? 'https://api.github.com';
  const home = client({ api, token, repository: process.env['GITHUB_REPOSITORY'] ?? 'taucad/tau', maxRequests });
  const ledger = JSON.parse(await readFile(resolve(root, values.ledger), 'utf8')) as Ledger;
  const { quarantines } = await readWorkspace(root);
  // The owner issues live on the private tracker (ruling O4).
  const tracker = trackerRepository(process.env);
  const routing = trackerRouting(
    home,
    tracker === undefined
      ? undefined
      : client({ api, token: process.env['FLAKE_TRACKER_TOKEN'] ?? '', repository: tracker, maxRequests }),
    {
      entries: quarantines.flatMap((file) => parseQuarantine(file.text).entries),
      notes: ledger.entries.map((entry) => entry.note),
    },
  );
  const { outcome } = await routeEscalations(routing.client, {
    tracker: routing.tracker,
    quarantines,
    ledger,
    today: values.today || utcDay(new Date()),
    dryRun: values['dry-run'],
    maximum,
  });
  const markdown = ['## Flake escalations', '', ...outcome.map((line) => `- ${line}`), ''].join('\n');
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
