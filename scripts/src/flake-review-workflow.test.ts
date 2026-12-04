import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';

/*
 * `flake-review.yml` writes the attestation `validate-flake-review` trusts (W5, D5), so its guardrails are pinned here:
 * the reviewer dispatches it with the blueprint's inputs, it holds only the workflow token's three scopes, runs its
 * script from its own commit with every module that script imports, executes nothing from the pull request, passes
 * inputs only through `env`, and stops with the shared kill switch.
 */
const workflows = resolve(import.meta.dirname, '../../.github/workflows');
const text = readFileSync(resolve(workflows, 'flake-review.yml'), 'utf8');

type Step = {
  readonly name: string;
  readonly uses?: string;
  readonly run?: string;
  readonly env?: Record<string, string>;
  readonly with?: Record<string, unknown>;
};
type Workflow = {
  readonly on: Record<string, { readonly inputs?: Record<string, { readonly options?: readonly string[] }> }>;
  readonly permissions: Record<string, string>;
  readonly jobs: Record<
    string,
    { readonly if?: string; readonly permissions?: Record<string, string>; readonly steps: Step[] }
  >;
};
const workflow = load(text) as Workflow;
const [job] = Object.values(workflow.jobs);
const steps = job?.steps ?? [];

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

describe('flake review workflow', () => {
  it('should be dispatched with the reviewer verdict and its evidence', () => {
    expect(Object.keys(workflow.on)).toEqual(['workflow_dispatch']);
    const inputs = workflow.on['workflow_dispatch']?.inputs ?? {};
    expect(Object.keys(inputs)).toEqual([
      'pull',
      'head_sha',
      'verdict',
      'session',
      'before_run',
      'after_run',
      'summary',
    ]);
    expect(inputs['verdict']?.options).toEqual(['approve', 'reject']);
  });

  it('should hold only the workflow token, for one comment and the reports', () => {
    expect(workflow.permissions).toEqual({});
    expect(job?.permissions).toEqual({ actions: 'read', contents: 'read', 'pull-requests': 'write' });
    expect(text).not.toMatch(/secrets\.|environment:/u);
  });

  it('should stop with the shared kill switch', () => {
    expect(job?.if).toBe("vars.FLAKE_AGENT_ENABLED != 'false'");
  });

  it('should run the script from its own commit with every module it imports, and nothing of the pull request', () => {
    const checkouts = steps.filter((step) => step.uses?.startsWith('actions/checkout@'));
    expect(checkouts).toHaveLength(1);
    // oxlint-disable-next-line no-template-curly-in-string -- a GitHub expression, not a template
    expect(checkouts[0]?.with).toMatchObject({ ref: '${{ github.sha }}', 'persist-credentials': false });
    const sparse = String(checkouts[0]?.with?.['sparse-checkout']).trim().split('\n');
    expect(sparse).toContain('scripts/package.json');
    for (const file of importsOf('flake-review.ts')) {
      expect(sparse).toContain(`scripts/src/${file}`);
    }
    expect(text).not.toMatch(/pnpm|npm (?:ci|install)|setup-nx|refs\/pull/u);
    for (const step of steps.filter((entry) => entry.run !== undefined)) {
      expect(step.run).not.toMatch(/\$\{\{/u);
    }
    expect(steps.at(-1)?.run).toContain('node scripts/src/flake-review.ts attest');
  });

  it('should pin every external action to a commit', () => {
    for (const step of steps.filter((entry) => entry.uses !== undefined)) {
      expect(step.uses).toMatch(/@[0-9a-f]{40}$/u);
    }
  });
});
