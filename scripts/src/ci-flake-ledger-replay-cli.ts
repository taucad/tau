#!/usr/bin/env node
/**
 * Replay the flake ledger's demotion rules over its own history (WP4 of the CI flake strategy reset, Brain
 * `research/ci-flake-strategy-reset-blueprint.md`): for each day of a window, the newest `ledger.json` the
 * `flake-ledger` branch held at the end of that day goes through today's quarantine entry plan
 * (`ci-flake-quarantine-entry.ts`, with the ejection rule) and the broken guard (`ci-flake-demotion.ts`), with no
 * quarantine on `main` and no cap, so each day shows what the rules would have done. Read-only: it reads the branch
 * from the local clone (`git fetch origin flake-ledger` first) and writes nothing.
 *
 * Usage: node scripts/src/ci-flake-ledger-replay-cli.ts --from 2026-11-24 --to 2026-12-09 [--ref origin/flake-ledger]
 *          [--match <substring>]...
 * Output: per day, the tests the ejection rule admits (or the refusal that holds them) and the broken tests; then, per
 * `--match`, the first day it was admitted under the ejection rule and the first day it was broken.
 * Exit codes: 0 done; 2 usage or a git failure.
 */
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { brokenTests } from '#ci-flake-demotion.js';
import { parseState } from '#ci-flake-ledger-state.js';
import type { LedgerState } from '#ci-flake-ledger-state.js';
import { readWorkspace } from '#ci-flake-quarantine-entry-cli.js';
import { planEntries } from '#ci-flake-quarantine-entry.js';
import type { WorkspaceProject } from '#ci-flake-quarantine-entry.js';
import { statePath } from '#ci-flake-ledger-store.js';

const dayMilliseconds = 24 * 60 * 60 * 1000;

/** What the rules did on one day. */
export type ReplayDay = {
  readonly day: string;
  readonly commit: string;
  /** Admitted by the ejection rule, with the pull requests it ejected. */
  readonly ejected: ReadonlyArray<{ readonly id: string; readonly pullRequests: readonly number[] }>;
  /** Met the ejection rule and was refused, with the refusal. */
  readonly held: ReadonlyArray<{ readonly id: string; readonly kind: string }>;
  readonly broken: ReadonlyArray<{ readonly id: string; readonly deadline: string; readonly count: number }>;
};

/** The rules on one state at the end of `day`, as the entry job would run them with no entry on `main`. */
export const replayDay = (
  state: LedgerState,
  context: { readonly day: string; readonly commit: string; readonly projects: ReadonlyMap<string, WorkspaceProject> },
): ReplayDay => {
  const now = new Date(`${context.day}T23:59:59.999Z`);
  const plan = planEntries({
    state,
    projects: context.projects,
    quarantines: [],
    pending: [],
    today: context.day,
    now,
  });
  return {
    day: context.day,
    commit: context.commit,
    ejected: plan.admitted.flatMap((planned) =>
      planned.ejections
        ? [{ id: planned.id, pullRequests: planned.ejections.map((ejection) => ejection.pullRequest) }]
        : [],
    ),
    held: plan.refused.flatMap((refusal) => (refusal.ejections ? [{ id: refusal.id, kind: refusal.kind }] : [])),
    broken: brokenTests(state, now).map((test) => ({
      id: test.id,
      deadline: test.deadline,
      count: test.firstAttemptFailures,
    })),
  };
};

const git = (args: readonly string[]): string =>
  execFileSync('git', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });

const days = (from: string, to: string): string[] => {
  const result: string[] = [];
  for (let at = Date.parse(`${from}T00:00:00Z`); at <= Date.parse(`${to}T00:00:00Z`); at += dayMilliseconds) {
    result.push(new Date(at).toISOString().slice(0, 10));
  }
  return result;
};

const short = (id: string): string => (id.length > 140 ? `${id.slice(0, 139)}…` : id);

const main = async (args: readonly string[]): Promise<number> => {
  const { values } = parseArgs({
    args: [...args],
    options: {
      from: { type: 'string' },
      to: { type: 'string' },
      ref: { type: 'string', default: 'origin/flake-ledger' },
      match: { type: 'string', multiple: true, default: [] },
    },
  });
  if (!values.from || !values.to) {
    console.error(
      'usage: ci-flake-ledger-replay-cli.ts --from YYYY-MM-DD --to YYYY-MM-DD [--ref <ref>] [--match <text>]',
    );
    return 2;
  }
  const { projects } = await readWorkspace(resolve(import.meta.dirname, '../..'));
  const results: ReplayDay[] = [];
  for (const day of days(values.from, values.to)) {
    const commit = git(['rev-list', '-1', `--before=${day}T23:59:59Z`, values.ref, '--', statePath]).trim();
    if (commit === '') {
      console.log(`${day}: no state yet`);
      continue;
    }
    const state = parseState(git(['show', `${commit}:${statePath}`]));
    const result = replayDay(state, { day, commit, projects });
    results.push(result);
    console.log(`\n${day} (${commit.slice(0, 10)}, state ${state.updatedAt})`);
    for (const entry of result.ejected) {
      console.log(
        `  quarantined by the ejection rule: ${short(entry.id)} (PRs ${entry.pullRequests.map((pr) => `#${pr}`).join(', ')})`,
      );
    }
    for (const entry of result.held) {
      console.log(`  ejection rule met, refused (${entry.kind}): ${short(entry.id)}`);
    }
    for (const entry of result.broken) {
      console.log(
        `  broken (${entry.count} first attempts failed running, deadline ${entry.deadline}): ${short(entry.id)}`,
      );
    }
  }
  if (values.match.length > 0) {
    console.log('\nFirst day per match:');
  }
  for (const match of values.match) {
    const quarantined = results.find((result) => result.ejected.some((entry) => entry.id.includes(match)))?.day;
    const broken = results.find((result) => result.broken.some((entry) => entry.id.includes(match)))?.day;
    console.log(`  ${match}: quarantined by the ejection rule ${quarantined ?? 'never'}; broken ${broken ?? 'never'}`);
  }
  return 0;
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  }
}
