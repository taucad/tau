/**
 * File or refresh one tracker issue per red ring 1 suite (`main-end-to-end-issues.ts`). `main-e2e.yml`'s
 * `Track red suites` job runs it after every run on `main`, red or green.
 *
 * Usage: node scripts/src/main-end-to-end-issues-cli.ts --run <id> [--attempt 1] --sha <commit> [--base <commit>]
 *          [--dry-run] [--summary <file>] [--max-requests 300]
 * Env: GITHUB_TOKEN (`actions: read` for the run's jobs and logs; `issues: write` on this repository, used only
 * without a tracker token), GITHUB_REPOSITORY (default taucad/tau), GITHUB_API_URL, GITHUB_SERVER_URL,
 * FLAKE_TRACKER_TOKEN (`issues: write` on the tracker), FLAKE_TRACKER_REPOSITORY (default taucad/tau-brain),
 * FLAKE_BOT_LOGIN.
 * Exit codes: 0 done (or nothing to do); 1 an API failure; 2 usage.
 */
import { appendFile } from 'node:fs/promises';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { client, markerAuthors } from '#ci-github-client.js';
import { trackerFollowUp, trackerRepository, trackerRouting } from '#ci-flake-tracker.js';
import { suitesOf, trackSuites } from '#main-end-to-end-issues.js';
import type { RunJob } from '#main-end-to-end-issues.js';

const main = async (args: readonly string[]): Promise<number> => {
  let values;
  try {
    ({ values } = parseArgs({
      args: [...args],
      options: {
        run: { type: 'string', default: '' },
        attempt: { type: 'string', default: '1' },
        sha: { type: 'string', default: '' },
        base: { type: 'string', default: '' },
        'dry-run': { type: 'boolean', default: false },
        summary: { type: 'string', default: '' },
        'max-requests': { type: 'string', default: '300' },
      },
    }));
  } catch (error) {
    console.error(String(error));
    return 2;
  }
  const token = process.env['GITHUB_TOKEN'] ?? '';
  const run = Number(values.run);
  const attempt = Number(values.attempt);
  const maxRequests = Number(values['max-requests']);
  if (
    token === '' ||
    !Number.isSafeInteger(run) ||
    run < 1 ||
    !Number.isSafeInteger(attempt) ||
    attempt < 1 ||
    !/^[0-9a-f]{40}$/u.test(values.sha) ||
    !Number.isSafeInteger(maxRequests)
  ) {
    console.error(
      'Usage: GITHUB_TOKEN=... node scripts/src/main-end-to-end-issues-cli.ts --run <id> [--attempt n] --sha <commit> [--base <commit>] [--dry-run]',
    );
    return 2;
  }
  // `nx-set-shas`' base is a commit, but anything else only loses the range link.
  const base = /^[0-9a-f]{40}$/u.test(values.base) ? values.base : '';
  const repository = process.env['GITHUB_REPOSITORY'] ?? 'taucad/tau';
  const api = process.env['GITHUB_API_URL'] ?? 'https://api.github.com';
  const server = process.env['GITHUB_SERVER_URL'] ?? 'https://github.com';
  const github = client({ api, token, repository, maxRequests });
  const tracker = trackerRepository(process.env);
  if (tracker === undefined && !values['dry-run']) {
    console.log(`::warning title=Flake tracker::${trackerFollowUp}`);
  }
  const routing = trackerRouting(
    github,
    tracker === undefined
      ? undefined
      : client({ api, token: process.env['FLAKE_TRACKER_TOKEN'] ?? '', repository: tracker, maxRequests }),
  );

  const jobs: RunJob[] = [];
  for (let page = 1; page <= 10; page += 1) {
    // oxlint-disable-next-line no-await-in-loop -- pages are read in order until a short one
    const batch = await github.get<{ jobs: RunJob[] }>(
      `/repos/${repository}/actions/runs/${run}/attempts/${attempt}/jobs?per_page=100&page=${page}`,
    );
    jobs.push(...batch.jobs);
    if (batch.jobs.length < 100) {
      break;
    }
  }
  const suites = suitesOf(jobs);
  const result = await trackSuites({
    github: routing.client,
    logOf: async (job) => github.getText(`/repos/${repository}/actions/jobs/${job}/logs`),
    suites,
    context: { repositoryUrl: `${server}/${repository}`, run, attempt, sha: values.sha, base },
    authors: markerAuthors(),
    dryRun: values['dry-run'],
  });

  const where = routing.tracker;
  const reference = (issue: number): string => (values['dry-run'] ? '(dry run)' : `${where}#${issue}`);
  const lines = [
    `Ring 1 run ${run}: ${suites.filter((suite) => suite.red).length} red and ${suites.filter((suite) => !suite.red).length} green suites; issues on ${where}.`,
    ...result.opened.map(({ suite, issue }) => `- Opened ${reference(issue)} for \`${suite}\`.`),
    ...result.commented.map(({ suite, issue }) => `- Commented on ${reference(issue)}: \`${suite}\` is still red.`),
    ...result.cleared.map(({ suite, issue }) => `- Commented on ${reference(issue)}: \`${suite}\` is green again.`),
    ...result.deferred.map((suite) => `- Deferred to the next run (write limit): \`${suite}\`.`),
  ];
  console.log(lines.join('\n'));
  if (values.summary) {
    await appendFile(values.summary, `## Ring 1 suite issues\n\n${lines.join('\n')}\n`);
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
