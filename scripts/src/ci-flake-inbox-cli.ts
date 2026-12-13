/**
 * Render `INBOX.md` (`ci-flake-inbox.ts`) and commit it to the `flake-ledger` branch when it changed.
 * `flake-ledger.yml` runs it last, after the entry, release and escalation steps, with the workflow token
 * (`contents: write` on the state branch).
 *
 * Usage: node scripts/src/ci-flake-inbox-cli.ts [--dry-run] [--offline --state-file <path>] [--root .]
 *          [--ledger scripts/src/flake-ledger.json] [--state-branch flake-ledger] [--today YYYY-MM-DD] [--out <file>]
 *          [--summary <file>]
 * Env: GITHUB_TOKEN (`contents: write`; read-only for a dry run), GITHUB_REPOSITORY (default taucad/tau),
 * GITHUB_API_URL.
 * Exit codes: 0 written, unchanged or nothing to render; 1 API failure; 2 usage.
 */
import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { dayNumber, utcDay } from '@taucad/vitest-ci/quarantine';

import { client } from '#ci-github-client.js';
import { brokenTests } from '#ci-flake-demotion.js';
import { inboxPath, renderInbox } from '#ci-flake-inbox.js';
import type { Ledger } from '#ci-flake-ledger.js';
import { branchStore, fileStore, stateBranch, writeBranchFile } from '#ci-flake-ledger-store.js';
import { planEntries } from '#ci-flake-quarantine-entry.js';
import { readWorkspace } from '#ci-flake-quarantine-entry-cli.js';
import { readShadowRegistry } from '#ci-shadow-rows.js';

const main = async (args: readonly string[]): Promise<number> => {
  let values;
  try {
    ({ values } = parseArgs({
      args: [...args],
      options: {
        'dry-run': { type: 'boolean', default: false },
        offline: { type: 'boolean', default: false },
        'state-file': { type: 'string', default: '' },
        'state-branch': { type: 'string', default: stateBranch },
        ledger: { type: 'string', default: 'scripts/src/flake-ledger.json' },
        today: { type: 'string', default: utcDay() },
        root: { type: 'string', default: '.' },
        out: { type: 'string', default: '' },
        summary: { type: 'string', default: process.env['GITHUB_STEP_SUMMARY'] ?? '' },
      },
    }));
  } catch (error) {
    console.error(String(error));
    return 2;
  }
  const token = process.env['GITHUB_TOKEN'] ?? '';
  const { offline } = values;
  if ((!offline && token === '') || (offline && values['state-file'] === '') || dayNumber(values.today) === undefined) {
    console.error(
      'Usage: GITHUB_TOKEN=... node scripts/src/ci-flake-inbox-cli.ts [--dry-run] [--offline --state-file <path>] [--today YYYY-MM-DD] [--out <file>]',
    );
    return 2;
  }
  const root = resolve(values.root);
  const repository = process.env['GITHUB_REPOSITORY'] ?? 'taucad/tau';
  const github = client({
    api: process.env['GITHUB_API_URL'] ?? 'https://api.github.com',
    token,
    repository,
    maxRequests: 50,
  });
  const store = values['state-file']
    ? fileStore(resolve(values['state-file']))
    : branchStore(github, values['state-branch']);
  const state = await store.read();
  if (!state) {
    console.error('No ledger state yet; no inbox to render.');
    return 0;
  }
  const ledger = JSON.parse(await readFile(resolve(root, values.ledger), 'utf8')) as Ledger;
  const workspace = await readWorkspace(root);
  const registry = await readShadowRegistry(root);
  const shadowTargets = new Set(registry.rows.map((row) => `${row.project}:${row.target}`));
  const now = new Date(`${values.today}T23:59:59.999Z`);
  const plan = planEntries({
    state,
    projects: workspace.projects,
    quarantines: workspace.quarantines,
    pending: [],
    owners: ledger,
    today: values.today,
    shadowTargets,
    now,
  });
  const inbox = renderInbox({
    repository,
    today: values.today,
    generated: state.updatedAt,
    quarantines: workspace.quarantines,
    refused: plan.refused,
    broken: brokenTests(state, now, shadowTargets),
  });
  if (values.out) {
    await writeFile(resolve(values.out), inbox);
  }
  let outcome: string;
  if (offline || values['dry-run']) {
    outcome = `Dry run: \`${inboxPath}\` not written.`;
  } else {
    const commit = await writeBranchFile(github, {
      branch: values['state-branch'],
      path: inboxPath,
      content: inbox,
      message: `Render ${inboxPath} for ${values.today}`,
    });
    outcome =
      commit === undefined
        ? `\`${inboxPath}\` is unchanged.`
        : `Wrote \`${inboxPath}\` on \`${values['state-branch']}\` (${commit.slice(0, 12)}).`;
  }
  console.log(outcome);
  if (values.summary) {
    await appendFile(values.summary, `## Flake inbox\n\n${outcome}\n\n`);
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
