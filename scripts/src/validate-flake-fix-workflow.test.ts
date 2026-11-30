/* eslint-disable @typescript-eslint/naming-convention -- Runner environment names and GitHub REST JSON. */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';

import { readLinkedFixes } from '#ci-flake-quarantine-release-cli.js';
import type { Client } from '#ci-github-client.js';
import { workflowPaths } from '#validate-workflows.js';

/*
 * The validate-flake-fix check (FQ-14) judges agent fixes, so the fix must not be able to change the judge: the workflow runs
 * from `main` (`pull_request_target`), executes nothing from the pull request, and writes nothing but its label.
 * It reports on every pull request and merge-queue group so it can be made a required check.
 */
const path = '.github/workflows/validate-flake-fix.yml';
const text = readFileSync(resolve(import.meta.dirname, '../..', path), 'utf8');

type Step = {
  readonly name: string;
  readonly id?: string;
  readonly if?: string;
  readonly uses?: string;
  readonly run?: string;
  readonly env?: Record<string, string>;
  readonly with?: Record<string, unknown>;
};
type Workflow = {
  readonly on: Record<string, { readonly types?: readonly string[] } | undefined>;
  readonly permissions: Record<string, string>;
  readonly jobs: Record<
    string,
    {
      readonly name: string;
      readonly permissions: Record<string, string>;
      readonly outputs: Record<string, string>;
      readonly steps: Step[];
    }
  >;
};
const workflow = load(text) as Workflow;
const job = workflow.jobs['validate-flake-fix']!;

/** Runs a job's scope step as the runner would, with the event's values in its `env`; returns its outputs. */
const scope = (
  steps: readonly Step[],
  event: {
    name: string;
    ref?: string;
    labels?: readonly string[];
    state?: string;
  },
): { outputs: Record<string, string>; summary: string } => {
  const step = steps.find((entry) => entry.id === 'scope');
  const directory = mkdtempSync(join(tmpdir(), 'flake-scope-'));
  try {
    const output = join(directory, 'output');
    const summary = join(directory, 'summary');
    writeFileSync(output, '');
    writeFileSync(summary, '');
    const result = spawnSync('bash', ['-e', '-c', step?.run ?? 'exit 9'], {
      encoding: 'utf8',
      env: {
        PATH: process.env['PATH'] ?? '',
        GITHUB_EVENT_NAME: event.name,
        GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: summary,
        HEAD_REF: event.ref ?? '',
        LABELS: JSON.stringify(event.labels ?? []),
        STATE: event.state ?? '',
      },
    });
    expect(result.status, result.stderr).toBe(0);
    const outputs = Object.fromEntries(
      readFileSync(output, 'utf8')
        .split('\n')
        .filter((line) => line.includes('='))
        .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
    );
    return { outputs, summary: readFileSync(summary, 'utf8') };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
};

describe('validate-flake-fix workflow', () => {
  it('should report under one stable check name on every pull request and merge-queue group', () => {
    expect(Object.keys(workflow.on).sort()).toEqual(['merge_group', 'pull_request_target']);
    expect(workflow.on['pull_request_target']?.types).toEqual(
      expect.arrayContaining(['opened', 'synchronize', 'edited', 'labeled']),
    );
    expect(Object.keys(workflow.jobs)).toEqual(['validate-flake-fix']);
    expect(job.name).toBe('validate-flake-fix');
  });

  it('should only read, apart from the label', () => {
    expect(workflow.permissions).toEqual({ contents: 'read' });
    expect(job.permissions).toEqual({
      contents: 'read',
      'pull-requests': 'write',
    });
    expect(text).not.toMatch(/secrets\./u);
  });

  it('should run the validator from main and never execute the pull request', () => {
    const checkout = job.steps.find((step) => step.uses?.startsWith('actions/checkout@'));
    expect(checkout?.with).toMatchObject({
      'persist-credentials': false,
      'sparse-checkout': 'scripts/src/validate-flake-fix.ts',
    });
    expect(checkout?.with).not.toHaveProperty('ref');
    expect(text).not.toMatch(/pnpm|npm (?:ci|install)|setup-nx/u);
    // Event values reach a script through `env`, never by expression interpolation.
    for (const step of job.steps.filter((entry) => entry.run !== undefined)) {
      expect(step.run).not.toMatch(/\$\{\{/u);
    }
    expect(job.steps.find((step) => step.id === 'validate')?.run).toContain('node scripts/src/validate-flake-fix.ts');
  });

  it('should skip everything but the scope step outside a flake fix, and label even a failed validation', () => {
    for (const step of job.steps.slice(1, -1)) {
      expect(step.if).toBe("steps.scope.outputs.applies == 'true'");
    }
    expect(job.steps.at(-1)?.if).toBe("always() && steps.validate.outputs.label != ''");
    expect(job.outputs['classification']).toBe(
      // oxlint-disable-next-line no-template-curly-in-string -- a GitHub expression, not a template
      "${{ steps.validate.outputs.classification || 'not-applicable' }}",
    );
  });

  it('should judge an open pull request from a flake/* branch or labelled flake', () => {
    expect(
      scope(job.steps, {
        name: 'pull_request_target',
        ref: 'flake/2980',
        state: 'open',
      }).outputs,
    ).toEqual({
      applies: 'true',
    });
    expect(
      scope(job.steps, {
        name: 'pull_request_target',
        ref: 'claude/x',
        labels: ['flake'],
        state: 'open',
      }).outputs,
    ).toEqual({ applies: 'true' });
    expect(
      scope(job.steps, {
        name: 'pull_request_target',
        ref: 'claude/x',
        state: 'open',
      }).outputs,
    ).toEqual({
      applies: 'false',
    });
    expect(scope(job.steps, { name: 'merge_group' }).outputs).toEqual({
      applies: 'false',
    });
  });

  // D8: a fix that landed in another pull request is linked by labelling that merged pull request `flake`.
  it('should leave a merged pull request labelled flake alone, which readLinkedFixes then links', async () => {
    for (const state of ['closed', 'merged']) {
      const result = scope(job.steps, {
        name: 'pull_request_target',
        ref: 'claude/fix-external-request',
        labels: ['flake'],
        state,
      });
      expect(result.outputs).toEqual({ applies: 'false' });
      expect(result.summary).toContain('nothing to validate');
    }

    const github = {
      repository: 'taucad/tau',
      get: async <T>(path: string): Promise<T> =>
        (path.includes('/timeline')
          ? [
              {
                event: 'cross-referenced',
                source: {
                  issue: {
                    number: 3018,
                    repository: { full_name: 'taucad/tau' },
                    pull_request: { merged_at: '2026-11-29T10:00:00Z' },
                    labels: [{ name: 'flake' }],
                  },
                },
              },
            ]
          : []) as T,
    } as unknown as Client;
    expect(await readLinkedFixes(github, 2980)).toEqual([{ pull: 3018, mergedAt: '2026-11-29T10:00:00Z' }]);
  });

  it('should pin every external action to a commit', () => {
    for (const step of job.steps.filter((entry) => entry.uses !== undefined)) {
      expect(step.uses).toMatch(/@[0-9a-f]{40}$/u);
    }
  });

  it('should be one of the workflows validate-workflows reads', () => {
    expect(workflowPaths).toContain(path);
  });
});
