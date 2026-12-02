/* eslint-disable @typescript-eslint/naming-convention -- Runner environment names and GitHub REST JSON. */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';

import { readLinkedFixes } from '#ci-flake-quarantine-release-cli.js';
import type { Client } from '#ci-github-client.js';
import { labels } from '#validate-flake-fix.js';
import { workflowPaths } from '#validate-workflows.js';

/*
 * The validate-flake-fix check (FQ-14) judges agent fixes, so the fix must not be able to change the judge: the workflow runs
 * from `main` (`pull_request_target`), executes nothing from the pull request, and writes nothing but its label.
 * Its validate-flake-review job (W5) passes a delegated fix only on an approval of its head by `flake-review.yml`.
 * Both report on every pull request and merge-queue group so they can be made required checks.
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
      readonly needs?: string;
      readonly if?: string;
      readonly permissions: Record<string, string>;
      readonly outputs?: Record<string, string>;
      readonly steps: Step[];
    }
  >;
};
const workflow = load(text) as Workflow;
const job = workflow.jobs['validate-flake-fix']!;
const review = workflow.jobs['validate-flake-review']!;

/** `#name.js` imports of a module under `scripts/src`, followed transitively. */
const importsOf = (entry: string): Set<string> => {
  const seen = new Set<string>();
  const visit = (file: string): void => {
    if (seen.has(file)) {
      return;
    }
    seen.add(file);
    const source = readFileSync(resolve(import.meta.dirname, file), 'utf8');
    for (const match of source.matchAll(/from '#([\w-]+)\.js'/gu)) {
      visit(`${match[1]}.ts`);
    }
  };
  visit(entry);
  return seen;
};

/**
 * Runs a job's scope step as the runner would. `labels` and `state` are the pull request's live values, which the step
 * reads through a fake `gh api`; the event payload carries no labels, as an `opened` event's does not. Returns the
 * step's outputs, its summary and the API paths it read.
 */
const scope = (
  steps: readonly Step[],
  event: {
    name: string;
    ref?: string;
    labels?: readonly string[];
    state?: string;
    classification?: string;
    fixResult?: string;
  },
): { outputs: Record<string, string>; summary: string; requests: string[] } => {
  const step = steps.find((entry) => entry.id === 'scope');
  const directory = mkdtempSync(join(tmpdir(), 'flake-scope-'));
  try {
    const output = join(directory, 'output');
    const summary = join(directory, 'summary');
    const requests = join(directory, 'requests');
    writeFileSync(output, '');
    writeFileSync(summary, '');
    writeFileSync(requests, '');
    writeFileSync(
      join(directory, 'gh'),
      ['#!/usr/bin/env bash', 'echo "$2" >> "$FAKE_REQUESTS"', 'echo "$FAKE_PULL"', ''].join('\n'),
    );
    chmodSync(join(directory, 'gh'), 0o755);
    const pull = {
      number: 3200,
      state: event.state ?? 'open',
      labels: (event.labels ?? []).map((name) => ({ name })),
    };
    const result = spawnSync('bash', ['-e', '-c', step?.run ?? 'exit 9'], {
      encoding: 'utf8',
      env: {
        PATH: `${directory}:${process.env['PATH'] ?? ''}`,
        GITHUB_EVENT_NAME: event.name,
        GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: summary,
        GITHUB_REPOSITORY: 'taucad/tau',
        NUMBER: event.name === 'merge_group' ? '' : '3200',
        HEAD_REF: event.ref ?? '',
        CLASSIFICATION: event.classification ?? '',
        FIX_RESULT: event.fixResult ?? '',
        FAKE_PULL: JSON.stringify(pull),
        FAKE_REQUESTS: requests,
      },
    });
    expect(result.status, result.stderr).toBe(0);
    const outputs = Object.fromEntries(
      readFileSync(output, 'utf8')
        .split('\n')
        .filter((line) => line.includes('='))
        .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
    );
    return {
      outputs,
      summary: readFileSync(summary, 'utf8'),
      requests: readFileSync(requests, 'utf8').split('\n').filter(Boolean),
    };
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
    expect(Object.keys(workflow.jobs)).toEqual(['validate-flake-fix', 'validate-flake-review']);
    expect(job.name).toBe('validate-flake-fix');
    expect(review.name).toBe('validate-flake-review');
    // It reports after a forbidden fix failed the validator too, but not on a cancelled run.
    expect(review.needs).toBe('validate-flake-fix');
    // oxlint-disable-next-line no-template-curly-in-string -- a GitHub expression, not a template
    expect(review.if).toBe('${{ !cancelled() }}');
  });

  it('should only read, apart from the label', () => {
    expect(workflow.permissions).toEqual({ contents: 'read' });
    expect(job.permissions).toEqual({
      contents: 'read',
      'pull-requests': 'write',
    });
    expect(review.permissions).toEqual({ contents: 'read', 'pull-requests': 'read' });
    expect(text).not.toMatch(/secrets\./u);
  });

  it('should keep exactly one routing label on the pull request', () => {
    expect(job.steps.at(-1)?.run).toContain(`for other in ${labels.join(' ')}; do`);
  });

  it('should run the validator from main and never execute the pull request', () => {
    const checkout = job.steps.find((step) => step.uses?.startsWith('actions/checkout@'));
    expect(checkout?.with).toMatchObject({ 'persist-credentials': false });
    // The validator imports the never-quarantine areas by a relative path, so the sparse checkout carries that file.
    expect(String(checkout?.with?.['sparse-checkout']).trim().split('\n')).toEqual([
      'scripts/src/validate-flake-fix.ts',
      'tools/vitest-ci/src/quarantine.ts',
    ]);
    expect(readFileSync(resolve(import.meta.dirname, 'validate-flake-fix.ts'), 'utf8')).toContain(
      "from '../../tools/vitest-ci/src/quarantine.ts'",
    );
    expect(checkout?.with).not.toHaveProperty('ref');
    expect(text).not.toMatch(/pnpm|npm (?:ci|install)|setup-nx/u);
    // Event values reach a script through `env`, never by expression interpolation.
    for (const step of [...job.steps, ...review.steps].filter((entry) => entry.run !== undefined)) {
      expect(step.run).not.toMatch(/\$\{\{/u);
    }
    expect(job.steps.find((step) => step.id === 'validate')?.run).toContain('node scripts/src/validate-flake-fix.ts');
  });

  it('should run the review gate from main with every module it imports', () => {
    const checkout = review.steps.find((step) => step.uses?.startsWith('actions/checkout@'));
    expect(checkout?.with).toMatchObject({ 'persist-credentials': false });
    expect(checkout?.with).not.toHaveProperty('ref');
    const sparse = String(checkout?.with?.['sparse-checkout']).trim().split('\n');
    expect(sparse).toContain('scripts/package.json');
    for (const file of importsOf('flake-review.ts')) {
      expect(sparse).toContain(`scripts/src/${file}`);
    }
    expect(review.steps.at(-1)?.run).toBe('node scripts/src/flake-review.ts check --pull "$NUMBER" --head "$HEAD_SHA"');
    // The gate checks the event's head, so a push re-runs it against the new head.
    expect(review.steps.at(-1)?.env?.['HEAD_SHA']).toBe(
      // oxlint-disable-next-line no-template-curly-in-string -- a GitHub expression, not a template
      '${{ github.event.pull_request.head.sha }}',
    );
    for (const step of review.steps.slice(1)) {
      expect(step.if).toBe("steps.scope.outputs.applies == 'true'");
    }
  });

  it('should require a review of an open delegated fix or retraction, and of a forbidden one', () => {
    const open = { name: 'pull_request_target', state: 'open', fixResult: 'success' };
    const applies = (event: { ref: string; labels?: string[]; classification: string; fixResult?: string }): string =>
      scope(review.steps, { ...open, ...event }).outputs['applies'] ?? '';
    expect(applies({ ref: 'flake/2980', classification: 'product' })).toBe('true');
    expect(applies({ ref: 'claude/x', labels: ['flake'], classification: 'tolerance' })).toBe('true');
    // A retraction changes the ledger, which no fix may; the review alone gates it.
    expect(applies({ ref: 'flake-retraction/2999', classification: 'not-applicable' })).toBe('true');
    expect(applies({ ref: 'flake/2980', classification: 'forbidden', fixResult: 'failure' })).toBe('true');
    // A test-only classification the validator did not stand behind is not trusted.
    expect(applies({ ref: 'flake/2980', classification: 'test-only', fixResult: 'failure' })).toBe('true');
  });

  it('should pass at once outside a flake fix, in a merge group, after a merge and for a test-only fix', () => {
    const open = { name: 'pull_request_target', state: 'open', fixResult: 'success' };
    expect(scope(review.steps, { name: 'merge_group' }).outputs).toEqual({ applies: 'false' });
    expect(scope(review.steps, { ...open, ref: 'claude/x', classification: 'not-applicable' }).outputs).toEqual({
      applies: 'false',
    });
    expect(
      scope(review.steps, { ...open, state: 'closed', ref: 'flake/2980', classification: 'not-applicable' }).outputs,
    ).toEqual({ applies: 'false' });
    const testOnly = scope(review.steps, { ...open, ref: 'flake/2980', classification: 'test-only' });
    expect(testOnly.outputs).toEqual({ applies: 'false' });
    expect(testOnly.summary).toContain('test-only');
  });

  it('should skip everything but the scope step outside a flake fix, and label even a failed validation', () => {
    for (const step of job.steps.slice(1, -1)) {
      expect(step.if).toBe("steps.scope.outputs.applies == 'true'");
    }
    expect(job.steps.at(-1)?.if).toBe("always() && steps.validate.outputs.label != ''");
    expect(job.outputs?.['classification']).toBe(
      // oxlint-disable-next-line no-template-curly-in-string -- a GitHub expression, not a template
      "${{ steps.validate.outputs.classification || 'not-applicable' }}",
    );
  });

  // `opened` and `labeled` arrive together and the concurrency group can leave only the `opened` run, whose payload
  // has no labels: both scope steps read the pull request live, so its `flake` label still counts.
  it('should read the labels live, so a pull request in scope only by its flake label is judged and reviewed', () => {
    const labelled = { name: 'pull_request_target', ref: 'claude/x', labels: ['flake'], state: 'open' };
    for (const step of [job.steps, review.steps]) {
      expect(step.find((entry) => entry.id === 'scope')?.env).not.toHaveProperty('LABELS');
      const result = scope(step, { ...labelled, classification: 'product', fixResult: 'success' });
      expect(result.outputs).toEqual({ applies: 'true' });
      expect(result.requests).toEqual(['repos/taucad/tau/pulls/3200']);
      expect(scope(step, { ...labelled, labels: [] }).outputs).toEqual({ applies: 'false' });
      // A merge group has no pull request to read.
      expect(scope(step, { name: 'merge_group' }).requests).toEqual([]);
    }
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
    for (const step of [...job.steps, ...review.steps].filter((entry) => entry.uses !== undefined)) {
      expect(step.uses).toMatch(/@[0-9a-f]{40}$/u);
    }
  });

  it('should be one of the workflows validate-workflows reads', () => {
    expect(workflowPaths).toContain(path);
  });
});
