import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';

/*
 * The daily ejection report (CI flake strategy reset WP11) only reads, ends inside five minutes, needs no install, and
 * turns red at the alert so the nightly watchdog pages.
 */
const workflows = resolve(import.meta.dirname, '../../.github/workflows');
const text = readFileSync(resolve(workflows, 'ci-ejection-report.yml'), 'utf8');

type Step = {
  readonly name?: string;
  readonly uses?: string;
  readonly run?: string;
  readonly with?: Record<string, string>;
};
type Workflow = {
  readonly on: { readonly schedule?: ReadonlyArray<{ readonly cron: string }>; readonly workflow_dispatch?: unknown };
  readonly permissions: Record<string, string>;
  readonly jobs: Record<
    string,
    { readonly environment?: unknown; readonly 'timeout-minutes': number; readonly steps: Step[] }
  >;
};
const workflow = load(text) as Workflow;
const jobs = Object.values(workflow.jobs);
const steps = jobs.flatMap((job) => job.steps);

/** `#name.js` value imports of a module under `scripts/src`, followed transitively. */
const importsOf = (entry: string): Set<string> => {
  const seen = new Set<string>();
  const visit = (file: string): void => {
    if (seen.has(file)) {
      return;
    }
    seen.add(file);
    const source = readFileSync(resolve(import.meta.dirname, file), 'utf8');
    for (const match of source.matchAll(/^import (?!type )[^;]*from '#([\w-]+)\.js'/gmu)) {
      visit(`${match[1]}.ts`);
    }
  };
  visit(entry);
  return seen;
};

describe('ci ejection report workflow', () => {
  it('should run daily and on dispatch, replacing the weekly queue-health report', () => {
    expect(workflow.on.schedule).toEqual([{ cron: '17 5 * * *' }]);
    expect(workflow.on.workflow_dispatch).toBeDefined();
    expect(() => readFileSync(resolve(workflows, 'ci-queue-health.yml'))).toThrow();
  });

  it('should only read, with no environment or secret, inside five minutes', () => {
    expect(workflow.permissions).toEqual({
      actions: 'read',
      contents: 'read',
      issues: 'read',
      'pull-requests': 'read',
    });
    for (const job of jobs) {
      expect(job.environment).toBeUndefined();
      expect(job['timeout-minutes']).toBeLessThanOrEqual(5);
    }
    expect(text).not.toMatch(/secrets\./u);
  });

  it('should pin every action, alert through a red run, and check out every module the CLI imports', () => {
    for (const step of steps.filter((entry) => entry.uses && !entry.uses.startsWith('./'))) {
      expect(step.uses).toMatch(/@[0-9a-f]{40}$/u);
    }
    const run = steps.find((step) => step.run?.includes('ci-ejection-report-cli.ts'))?.run ?? '';
    expect(run).toContain('--alert');
    const sparse = steps
      .find((step) => step.name === 'Checkout the report scripts')
      ?.with?.['sparse-checkout']?.split('\n')
      .filter((line) => line !== '');
    expect(sparse).toContain('scripts/package.json');
    for (const file of importsOf('ci-ejection-report-cli.ts')) {
      expect(sparse).toContain(`scripts/src/${file}`);
    }
  });
});
