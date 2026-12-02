/* eslint-disable @typescript-eslint/naming-convention -- GitHub REST JSON fields. */
/**
 * The flake inbox (autonomous flake resolution blueprint, "Inbox states" and "Claim protocol"; D1, D12, D15): the
 * open issues labelled `flake`, one processing-state label each, and the markers the fixer, the reviewer and the
 * ledger write on them. The escalation step of the ledger job, the nightly watchdog and the metrics read the inbox
 * through this module; nothing here writes.
 *
 * Labels are processing state only: quarantine state stays in `quarantine.json` (testing policy § 16.3).
 *
 * Only `node:` modules and workspace-local `#` imports, so the ledger job runs it from its sparse checkout.
 */
import type { Client } from '#ci-github-client.js';
import { readPages } from '#ci-flake-quarantine-entry-cli.js';

/** The label of every owner issue: the inbox. */
export const inboxLabel = 'flake';

/** The processing states, one per open issue at most; an issue with none is new and unclaimed. */
export const stateLabels = {
  inProgress: 'flake:in-progress',
  attemptTwo: 'flake:attempt-2',
  awaitingReview: 'flake:awaiting-review',
  verifying: 'flake:verifying',
  needsOperator: 'flake:needs-operator',
  releasing: 'flake:releasing',
} as const;

/** Labels that record what happened rather than where the issue is. */
export const modifierLabels = {
  reviewed: 'flake:reviewed',
  retracted: 'flake:retracted',
  regression: 'flake:regression',
  testOnly: 'flake:test-only',
  released: 'flake:released',
} as const;

/** An inbox state: a state label's key, or `new` for an issue that carries none. */
export type InboxState = keyof typeof stateLabels | 'new';

/** A claim older than this has expired, and another session may take it over (D15). */
export const claimExpiryHours = 6;

const hourMilliseconds = 60 * 60 * 1000;

/** An issue comment as the inbox reads it. */
export type InboxComment = {
  readonly body: string;
  /** The author's login; absent for a deleted account. */
  readonly author?: string | undefined;
  /** `created_at`. */
  readonly at: string;
  readonly url?: string | undefined;
};

/** An owner issue with its labels and every comment. */
export type InboxIssue = {
  readonly number: number;
  readonly title?: string | undefined;
  readonly url?: string | undefined;
  readonly state: 'open' | 'closed';
  readonly createdAt: string;
  readonly closedAt?: string | undefined;
  readonly labels: readonly string[];
  readonly body: string;
  readonly comments: readonly InboxComment[];
  /** When its current state label was last added, from its events; read only when asked for. */
  readonly stateSince?: string | undefined;
};

/** One `<!-- flake-claim: session=<url> at=<ISO> attempt=<n> -->` marker. */
export type Claim = {
  readonly session: string;
  readonly at: string;
  readonly attempt: number;
  /** The session a takeover names, when its marker carries `replaces=<url>`. */
  readonly replaces?: string | undefined;
};

const markerPattern = /<!-- flake-claim:([^>]*?)-->/gu;

/** The `key=value` fields of a marker's text. */
const fieldsOf = (text: string): Map<string, string> =>
  new Map(
    text
      .trim()
      .split(/\s+/u)
      .flatMap((pair) => {
        const at = pair.indexOf('=');
        return at > 0 ? [[pair.slice(0, at), pair.slice(at + 1)] as [string, string]] : [];
      }),
  );

/** The claim markers of a set of comments, oldest first; a marker without a session, time or attempt is ignored. */
export const parseClaims = (comments: readonly InboxComment[]): Claim[] =>
  comments
    .flatMap((comment) =>
      [...comment.body.matchAll(markerPattern)].flatMap((match): Claim[] => {
        const fields = fieldsOf(match[1] ?? '');
        const session = fields.get('session');
        const at = fields.get('at');
        const attempt = Number(fields.get('attempt'));
        if (!session || !at || Number.isNaN(Date.parse(at)) || !Number.isInteger(attempt) || attempt < 1) {
          return [];
        }
        const replaces = fields.get('replaces');
        return [{ session, at, attempt, ...(replaces ? { replaces } : {}) }];
      }),
    )
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));

/**
 * The claims that took over another session's expired claim (a dead-session signal): the fix-flake skill marks each
 * with `replaces=<url>`, the session it replaces.
 */
export const takeovers = (claims: readonly Claim[]): Claim[] => claims.filter((claim) => claim.replaces !== undefined);

/**
 * One `<!-- flake-run: id=<run> minutes=<n> ref=<sha> purpose=<before|after|explore> valid=<true|false> -->` marker:
 * a `flake-repro.yml` dispatch the fixer recorded on the issue, and when the comment was written.
 */
export type RunMarker = {
  readonly id: number;
  readonly minutes: number;
  readonly ref?: string | undefined;
  readonly purpose?: string | undefined;
  readonly valid: boolean;
  readonly at: string;
};

/** The run markers of an issue's comments, one per run id (the newest wins); a marker without an id is ignored. */
export const parseRunMarkers = (comments: readonly InboxComment[]): RunMarker[] => {
  const runs = new Map<number, RunMarker>();
  for (const comment of comments) {
    for (const match of comment.body.matchAll(/<!-- flake-run:([^>]*?)-->/gu)) {
      const fields = fieldsOf(match[1] ?? '');
      const id = Number(fields.get('id'));
      const minutes = Number(fields.get('minutes'));
      if (!Number.isInteger(id) || id <= 0) {
        continue;
      }
      runs.set(id, {
        id,
        minutes: Number.isFinite(minutes) && minutes >= 0 ? minutes : 0,
        ref: fields.get('ref'),
        purpose: fields.get('purpose'),
        valid: fields.get('valid') !== 'false',
        at: comment.at,
      });
    }
  }
  return [...runs.values()];
};

/** The reviewer's verdicts (`flake-review.yml`'s attestation, D5). */
export const reviewVerdicts = ['approve', 'reject'] as const;
export type ReviewVerdict = (typeof reviewVerdicts)[number];

/** One `<!-- flake-review: verdict=<v> sha=<head_sha> session=<url> -->` marker and when it was written. */
export type ReviewMarker = { readonly verdict: ReviewVerdict; readonly at: string };

/** The review markers of a pull request's comments; only `github-actions[bot]`, which `flake-review.yml` writes as, counts. */
export const parseReviewMarkers = (comments: readonly InboxComment[]): ReviewMarker[] =>
  comments
    .filter((comment) => comment.author === 'github-actions[bot]')
    .flatMap((comment) =>
      [...comment.body.matchAll(/<!-- flake-review:([^>]*?)-->/gu)].flatMap((match): ReviewMarker[] => {
        const verdict = fieldsOf(match[1] ?? '').get('verdict');
        return verdict === 'approve' || verdict === 'reject' ? [{ verdict, at: comment.at }] : [];
      }),
    );

/** Whether a claim is younger than {@link claimExpiryHours} at `now`. */
export const claimLive = (claim: Claim, now: Date): boolean =>
  now.getTime() - Date.parse(claim.at) < claimExpiryHours * hourMilliseconds;

/** The issue's state: the first state label it carries, in the order an issue moves out of the inbox. */
export const inboxState = (issue: Pick<InboxIssue, 'labels'>): InboxState => {
  const order: ReadonlyArray<keyof typeof stateLabels> = [
    'needsOperator',
    'releasing',
    'verifying',
    'awaitingReview',
    'inProgress',
    'attemptTwo',
  ];
  return order.find((key) => issue.labels.includes(stateLabels[key])) ?? 'new';
};

/**
 * Whether the fixer may claim the issue: open, labelled `flake`, and new, at attempt 2, or in progress under a claim
 * that has expired ("Inbox states", eligibility).
 */
export const isEligible = (issue: InboxIssue, now: Date): boolean => {
  if (issue.state !== 'open' || !issue.labels.includes(inboxLabel)) {
    return false;
  }
  const state = inboxState(issue);
  if (state === 'new' || state === 'attemptTwo') {
    return true;
  }
  if (state !== 'inProgress') {
    return false;
  }
  const claim = parseClaims(issue.comments).at(-1);
  return claim === undefined || !claimLive(claim, now);
};

/**
 * Since when an eligible issue has waited for a claim, as an ISO time: its opening when it was never claimed; the
 * expiry of its newest claim when that claim lapsed in progress; otherwise (a failed attempt) the newest comment at or
 * after that claim, which is the fixer's report as it routed the issue back. `undefined` when it is not eligible.
 */
export const unclaimedSince = (issue: InboxIssue, now: Date): string | undefined => {
  if (!isEligible(issue, now)) {
    return undefined;
  }
  const claim = parseClaims(issue.comments).at(-1);
  if (claim === undefined) {
    return issue.createdAt;
  }
  if (inboxState(issue) === 'inProgress') {
    return new Date(Date.parse(claim.at) + claimExpiryHours * hourMilliseconds).toISOString();
  }
  const after = issue.comments
    .map((comment) => comment.at)
    .filter((at) => Date.parse(at) >= Date.parse(claim.at))
    .sort()
    .at(-1);
  return after ?? claim.at;
};

/** Hours from `from` to `now`. */
export const hoursSince = (from: string, now: Date): number => (now.getTime() - Date.parse(from)) / hourMilliseconds;

/** The marker of the one escalation comment the ledger job writes per labelling (D12). */
export const escalationMarker = '<!-- flake-escalation -->';

/**
 * Why an issue went to the operator, as the escalation records it: the human-only cases of the blueprint, an entry
 * that expired unfixed, two failed attempts, and `unstated` when nothing names one.
 */
export const escalationReasons = [
  'expiry',
  'attempts',
  'review-rejected',
  'renewal',
  'sensitive-area',
  'judge-change',
  'test-meaning',
  'unstated',
] as const;
export type EscalationReason = (typeof escalationReasons)[number];

const isReason = (value: string | undefined): value is EscalationReason =>
  (escalationReasons as readonly string[]).includes(value ?? '');

/** The marker that records an escalation's reason beside {@link escalationMarker}. */
export const escalationReasonMarker = (reason: EscalationReason): string =>
  `<!-- flake-escalation-reason: ${reason} -->`;

/** The reason an escalation comment records, or `undefined` when the text is not one. */
export const escalationReasonOf = (body: string): EscalationReason | undefined => {
  if (!body.includes(escalationMarker)) {
    return undefined;
  }
  const reason = /<!-- flake-escalation-reason: ([\w-]+) -->/u.exec(body)?.[1];
  return isReason(reason) ? reason : 'unstated';
};

/**
 * The reason a fixer or reviewer names when it sets `flake:needs-operator`: `<!-- flake-escalate: reason=<code> -->`
 * in its comment, one of {@link escalationReasons}. The newest valid one counts.
 */
export const requestedReason = (comments: readonly InboxComment[]): EscalationReason | undefined =>
  comments
    .flatMap((comment) => [...comment.body.matchAll(/<!-- flake-escalate: reason=([\w-]+) -->/gu)].map((m) => m[1]))
    .findLast((reason) => isReason(reason));

type ListedIssue = {
  readonly number: number;
  readonly title?: string;
  readonly html_url?: string;
  readonly state?: string;
  readonly created_at: string;
  readonly closed_at?: string | undefined;
  readonly body?: string | undefined;
  readonly labels?: ReadonlyArray<{ readonly name?: string } | string>;
  readonly pull_request?: unknown;
};

type ListedComment = {
  readonly body?: string;
  readonly user?: { readonly login?: string } | undefined;
  readonly created_at: string;
  readonly html_url?: string;
};

/** A label list as names. */
export const labelNames = (labels: ListedIssue['labels']): string[] =>
  (labels ?? []).flatMap((label) => {
    const name = typeof label === 'string' ? label : label.name;
    return name === undefined ? [] : [name];
  });

/** An issue's comments, every author, oldest first. */
export const readComments = async (github: Client, issue: number): Promise<InboxComment[]> => {
  const comments = await readPages<ListedComment>(github, `/repos/${github.repository}/issues/${issue}/comments`);
  return comments.map((comment) => ({
    body: comment.body ?? '',
    author: comment.user?.login,
    at: comment.created_at,
    url: comment.html_url,
  }));
};
type IssueEvent = {
  readonly event: string;
  readonly created_at: string;
  readonly label?: { readonly name?: string };
};

/** When `label` was last added to the issue, from its events; `undefined` when it never was. */
export const readLabelledAt = async (github: Client, issue: number, label: string): Promise<string | undefined> => {
  const events = await readPages<IssueEvent>(github, `/repos/${github.repository}/issues/${issue}/events`);
  return events
    .filter((event) => event.event === 'labeled' && event.label?.name === label)
    .map((event) => event.created_at)
    .sort()
    .at(-1);
};

/**
 * The issues (not pull requests) of a listing query, such as `state=open&labels=flake`, each with every comment.
 * `since` (ISO) keeps to issues updated since then; `stateSince` also reads, for each open issue in a state, when its
 * state label was last added (one more request an issue).
 */
export const readInbox = async (
  github: Client,
  query: {
    readonly state: 'open' | 'all';
    readonly label: string;
    readonly since?: string | undefined;
    readonly stateSince?: boolean | undefined;
  },
): Promise<InboxIssue[]> => {
  const listed = await readPages<ListedIssue>(
    github,
    `/repos/${github.repository}/issues?state=${query.state}&labels=${encodeURIComponent(query.label)}` +
      (query.since ? `&since=${query.since}` : ''),
  );
  const issues: InboxIssue[] = [];
  for (const issue of listed.filter((entry) => entry.pull_request === undefined)) {
    const labels = labelNames(issue.labels);
    const state = inboxState({ labels });
    const since =
      query.stateSince === true && issue.state !== 'closed' && state !== 'new'
        ? // oxlint-disable-next-line no-await-in-loop -- one issue's events at a time
          await readLabelledAt(github, issue.number, stateLabels[state])
        : undefined;
    issues.push({
      ...(since ? { stateSince: since } : {}),
      number: issue.number,
      title: issue.title,
      url: issue.html_url,
      state: issue.state === 'closed' ? 'closed' : 'open',
      createdAt: issue.created_at,
      closedAt: issue.closed_at ?? undefined,
      labels,
      body: issue.body ?? '',
      // oxlint-disable-next-line no-await-in-loop -- one issue's comments at a time
      comments: await readComments(github, issue.number),
    });
  }
  return issues.sort((a, b) => a.number - b.number);
};
