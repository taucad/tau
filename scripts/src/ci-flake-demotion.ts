/**
 * Demotion and the masked-failure guard of the flake ledger (WP4 of the CI flake strategy reset, Brain
 * `research/ci-flake-strategy-reset-blueprint.md`, "Automatic demotion" and "Masked failures are not flakes"; testing
 * policy § 16.3). The pure half: `ci-flake-quarantine-entry.ts` applies both rules, the metrics and the inbox report
 * them, and `ci-flake-ledger-replay-cli.ts` replays them over the ledger's history.
 *
 * **The ejection rule.** A gating test that ejected two different pull requests from the merge queue inside seven days,
 * each of which then passed it on the same inputs, is quarantined at once, whatever its class: the entry rule's count
 * of events per executions (two in 80, three in 230) is slow for a test that fails only now and then but fails both
 * attempts, and the "flaky regression" refusal left such a test gating (`S19.save`, four ejections in six days). An
 * ejection here is a flake event whose failure is a merge-queue run's (`pr-<n>`), a final failure (every attempt
 * failed), and whose pass is on the same Nx task hash (`same-hash`: the same inputs) or the next run of the same pull
 * request with an identical diff (`lineage`: put back unchanged). A `retry` event never ejected anything, and a
 * shadow row's failure gates nothing.
 *
 * **The broken guard.** A test whose first attempt failed in 20 consecutive executions is not a flake: it fails, and
 * the recorded retry or a quarantine entry hides it (#3156 retried on every one of 166 executions, #3244 failed 179
 * of 211). It is reported as broken with a deadline seven days after the ledger first saw it so, stops counting as a
 * flake, and is never quarantined as one; a clean first-attempt pass ends it.
 */
import type { FlakeEvent, IdentityState, LedgerState } from '#ci-flake-ledger-state.js';

/** The ejection rule: this many different pull requests ejected inside this many days. */
export const ejectionRule = { pullRequests: 2, days: 7 } as const;

/** The broken guard: this many consecutive failed first attempts, and the days the owner has to fix it. */
export const brokenRule = { firstAttempts: 20, deadlineDays: 7 } as const;

const dayMilliseconds = 24 * 60 * 60 * 1000;
const queueLineage = /^pr-(\d+)$/u;

/** One ejection: a pull request the test removed from the merge queue, by its failing run. */
export type Ejection = {
  readonly pullRequest: number;
  /** The failing merge-group run. */
  readonly run: number;
  /** When the pass that proved the failure unrelated completed. */
  readonly at: string;
  readonly kind: FlakeEvent['kind'];
};

/**
 * The lineage of each ingested run, for events recorded before {@link FlakeEvent.failedLineage}: the state keeps 14
 * days of ingested runs, which covers the rule's seven.
 */
export const runLineages = (state: Pick<LedgerState, 'ingested'>): ReadonlyMap<number, string> =>
  new Map(
    state.ingested.flatMap((entry) =>
      entry.event === 'merge_group' && entry.lineage ? [[entry.run, entry.lineage] as const] : [],
    ),
  );

/** The pull request a gating event's failure ejected, or undefined when it ejected none. */
export const ejectionOf = (event: FlakeEvent, lineages: ReadonlyMap<number, string>): Ejection | undefined => {
  if (event.kind === 'retry' || event.shadow === true) {
    return undefined;
  }
  const lineage = event.failedLineage ?? lineages.get(event.failedRun);
  const match = queueLineage.exec(lineage ?? '');
  return match?.[1]
    ? { pullRequest: Number(match[1]), run: event.failedRun, at: event.at, kind: event.kind }
    : undefined;
};

/**
 * The ejections of an identity whose pass completed in the seven days up to `now`, one per pull request (its newest):
 * a pull request ejected twice by the test counts once.
 */
export const recentEjections = (
  identity: Pick<IdentityState, 'events'>,
  lineages: ReadonlyMap<number, string>,
  now: Date,
): Ejection[] => {
  const from = now.getTime() - ejectionRule.days * dayMilliseconds;
  const byPullRequest = new Map<number, Ejection>();
  for (const event of identity.events) {
    const at = Date.parse(event.at);
    const ejection = at >= from && at <= now.getTime() ? ejectionOf(event, lineages) : undefined;
    if (ejection) {
      byPullRequest.set(ejection.pullRequest, ejection);
    }
  }
  return [...byPullRequest.values()].sort((a, b) => a.at.localeCompare(b.at));
};

/** Whether an identity meets the ejection rule at `now`. */
export const meetsEjectionRule = (
  identity: Pick<IdentityState, 'events'>,
  lineages: ReadonlyMap<number, string>,
  now: Date,
): boolean => recentEjections(identity, lineages, now).length >= ejectionRule.pullRequests;

/**
 * Consecutive failed first attempts up to the identity's newest execution. The ingestion keeps the count
 * ({@link IdentityState.firstAttemptFailures}); a state written before it is read from the executions its events and
 * open failures still name (each a failed first attempt), which can only undercount.
 */
export const firstAttemptFailures = (
  identity: Pick<IdentityState, 'executions' | 'events' | 'openFailures' | 'passStreak'> & {
    readonly firstAttemptFailures?: number | undefined;
  },
): number => {
  if (identity.firstAttemptFailures !== undefined) {
    return identity.firstAttemptFailures;
  }
  if (identity.passStreak > 0) {
    return 0;
  }
  const failed = new Set([
    ...identity.events.map((event) => event.execution),
    ...identity.openFailures.map((failure) => failure.execution),
  ]);
  let count = 0;
  while (count < identity.executions && failed.has(identity.executions - count)) {
    count += 1;
  }
  return count;
};

/** Whether an identity is broken: its first attempt failed in the last 20 executions running. */
export const isBroken = (identity: Parameters<typeof firstAttemptFailures>[0]): boolean =>
  firstAttemptFailures(identity) >= brokenRule.firstAttempts;

/** `YYYY-MM-DD` plus the deadline days. */
export const brokenDeadline = (since: string): string =>
  new Date(Date.parse(since) + brokenRule.deadlineDays * dayMilliseconds).toISOString().slice(0, 10);

/** One broken test, as the reports list it. */
export type BrokenTest = {
  readonly id: string;
  readonly identity: IdentityState;
  readonly firstAttemptFailures: number;
  /** When the ledger first saw it broken (`brokenSince`), else its newest execution. */
  readonly since: string;
  /** `YYYY-MM-DD`: seven days after {@link BrokenTest.since}. */
  readonly deadline: string;
  readonly overdue: boolean;
  /** It fails only in a non-gating shadow row (DC-25): it blocks nothing, and its row is not promoted while it fails. */
  readonly shadow: boolean;
};

/** Whether a broken identity fails only where nothing gates: a shadow target, or shadow rows alone. */
const isShadowOnly = (identity: IdentityState, shadowTargets: ReadonlySet<string>): boolean =>
  shadowTargets.has(`${identity.project}:${identity.targetKey}`) ||
  (identity.openFailures.length > 0 && identity.openFailures.every((failure) => failure.shadow === true));

/** Every broken identity, the longest-broken first; `shadowTargets` (`<project>:<target>`) marks the non-gating ones. */
export const brokenTests = (
  state: Pick<LedgerState, 'identities'>,
  now: Date,
  shadowTargets: ReadonlySet<string> = new Set(),
): BrokenTest[] =>
  Object.entries(state.identities)
    .filter(([, identity]) => isBroken(identity))
    .map(([id, identity]) => {
      const since = identity.brokenSince ?? identity.lastSeen;
      const deadline = brokenDeadline(since);
      return {
        id,
        identity,
        firstAttemptFailures: firstAttemptFailures(identity),
        since,
        deadline,
        overdue: deadline < now.toISOString().slice(0, 10),
        shadow: isShadowOnly(identity, shadowTargets),
      };
    })
    .sort((a, b) => a.since.localeCompare(b.since) || a.id.localeCompare(b.id));

const inert = (content: string, limit = 200): string => {
  const line = content
    .replaceAll(/\s+/gu, ' ')
    .replaceAll('`', "'")
    .replaceAll('|', String.raw`\|`)
    .trim();
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line;
};

/** The broken tests as a Markdown section: the entry job's summary and `INBOX.md`. */
export const renderBrokenMarkdown = (tests: readonly BrokenTest[]): string => {
  const lines = [
    '## Broken, not flaky',
    '',
    `A test whose first attempt failed in its last ${brokenRule.firstAttempts} executions running fails; the retry or a quarantine entry hides it. Fix it or delete it by the deadline (${brokenRule.deadlineDays} days); it is never quarantined as a flake.`,
    '',
  ];
  const table = (rows: readonly BrokenTest[]): string[] => [
    '| Test | First attempts failed running | Broken since | Deadline |',
    '| --- | ---: | --- | --- |',
    ...rows.map(
      (test) =>
        `| \`${inert(test.id)}\` | ${test.firstAttemptFailures} | ${test.since.slice(0, 10)} | ${test.deadline}${test.overdue ? ' (overdue)' : ''} |`,
    ),
  ];
  const gating = tests.filter((test) => !test.shadow);
  const shadow = tests.filter((test) => test.shadow);
  lines.push(...(gating.length === 0 ? ['None in a gating row.'] : table(gating)), '');
  if (shadow.length > 0) {
    lines.push(
      '<details>',
      `<summary>${shadow.length} more fail only in non-gating shadow rows: they block nothing, and keep their row from promotion</summary>`,
      '',
      ...table(shadow),
      '',
      '</details>',
      '',
    );
  }
  return lines.join('\n');
};
