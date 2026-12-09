import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { load } from 'js-yaml';
import { afterEach, describe, expect, it } from 'vitest';

/*
 * A quarantine-only change selects nothing in `nx affected` (CI flake strategy reset WP4): `setup-nx`'s step moves
 * NX_BASE to NX_HEAD when the change touches only `quarantine.json` files. The step's script runs here against a
 * throwaway repository.
 */
type Step = { readonly name: string; readonly if?: string; readonly run?: string };
const action = load(
  readFileSync(resolve(import.meta.dirname, '../../.github/actions/setup-nx/action.yml'), 'utf8'),
) as { readonly runs: { readonly steps: readonly Step[] } };
const step = action.runs.steps.find((entry) => entry.name === 'Select nothing for a quarantine-only change');

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

/** A commit identity for the throwaway repository, as Git's environment names it. */
const gitIdentity: Record<string, string> = Object.fromEntries(
  ['GIT_AUTHOR_NAME', 'GIT_COMMITTER_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_EMAIL'].map((name) => [
    name,
    name.endsWith('EMAIL') ? 'ci@example.com' : 'ci',
  ]),
);

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, ...gitIdentity },
  }).trim();

/** A repository with a base commit and a change of `files`; the step's GITHUB_ENV after it ran. */
const runStep = (files: readonly string[]): { env: string; base: string; head: string } => {
  const cwd = mkdtempSync(join(tmpdir(), 'quarantine-only-'));
  directories.push(cwd);
  git(cwd, 'init', '-q', '-b', 'main');
  writeFileSync(join(cwd, 'README.md'), 'base\n');
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-qm', 'base');
  const base = git(cwd, 'rev-parse', 'HEAD');
  for (const file of files) {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    writeFileSync(join(cwd, file), '{"entries": []}\n');
  }
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-qm', 'change');
  const head = git(cwd, 'rev-parse', 'HEAD');
  const envFile = join(cwd, 'github-env');
  writeFileSync(envFile, '');
  execFileSync('bash', ['-c', step?.run ?? 'exit 1'], {
    cwd,
    env: {
      ...process.env,
      ...Object.fromEntries([
        ['NX_BASE', base],
        ['NX_HEAD', head],
        ['GITHUB_ENV', envFile],
      ]),
    },
  });
  return { env: readFileSync(envFile, 'utf8'), base, head };
};

describe('the quarantine-only selection in setup-nx', () => {
  it('should run on pull requests and in the merge queue only', () => {
    expect(step?.if).toBe("github.event_name == 'pull_request' || github.event_name == 'merge_group'");
  });

  it('should move NX_BASE to NX_HEAD when only quarantine.json files change', () => {
    const { env, head } = runStep(['apps/ui-e2e/quarantine.json', 'packages/host/quarantine.json']);

    expect(env).toBe(`NX_BASE=${head}\nNX_HEAD=${head}\n`);
  });

  it('should leave NX_BASE when anything else changes', () => {
    expect(runStep(['apps/ui-e2e/quarantine.json', 'apps/ui-e2e/src/a.spec.ts']).env).toBe('');
    expect(runStep(['apps/ui-e2e/quarantine.json.bak']).env).toBe('');
  });
});
