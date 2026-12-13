import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';

/*
 * The timing-budget lane (CI decomposition ruling D-DC17, operator Q3 option B): the nine timing-budget specs of
 * ui-e2e run only in `test:e2e:timing-budgets`, which `timing-budgets.yml` runs non-gating on `main` pushes that
 * affect it, one job per spec, under one concurrency group that cancels a superseded run, and reports to the
 * owner issues. The release gate does not require it until every spec is green.
 */

const root = resolve(import.meta.dirname, '../..');
const read = (path: string): string => readFileSync(resolve(root, path), 'utf8');
/** A GitHub Actions `${{ … }}` expression, built so the source holds no template-like string literal. */
const expression = (body: string): string => ['$', '{{ ', body, ' }}'].join('');

type Target = {
  readonly cache?: boolean;
  readonly metadata?: { readonly shards?: number; readonly owners?: Record<string, number> };
  readonly options?: {
    readonly command?: string;
    readonly commands?: ReadonlyArray<string | { readonly command: string; readonly forwardAllArgs?: boolean }>;
    readonly env?: Record<string, string>;
  };
  readonly configurations?: Record<string, { readonly env?: Record<string, string> }>;
};
type Step = {
  readonly name?: string;
  readonly id?: string;
  readonly if?: string;
  readonly run?: string;
  readonly uses?: string;
  readonly with?: Record<string, string>;
  readonly env?: Record<string, string>;
};
type Job = {
  readonly if?: string;
  readonly needs?: readonly string[];
  readonly permissions?: Record<string, string>;
  readonly steps?: readonly Step[];
  readonly strategy?: { readonly matrix?: Record<string, unknown> };
};
type Workflow = {
  readonly on: Record<string, unknown>;
  readonly concurrency?: { readonly group: string; readonly 'cancel-in-progress': boolean };
  readonly permissions?: Record<string, string>;
  readonly jobs: Record<string, Job>;
};

const project = JSON.parse(read('apps/ui-e2e/project.json')) as { readonly targets: Record<string, Target> };
const lane = project.targets['test:e2e:timing-budgets'];
const commandsOf = (target: Target | undefined): string[] =>
  (target?.options?.commands ?? [target?.options?.command ?? '']).map((entry) =>
    typeof entry === 'string' ? entry : entry.command,
  );
const vitestCommand = (target: Target | undefined): string =>
  commandsOf(target).find((command) => command.startsWith('vitest run')) ?? '';
const specFiles = (command: string): string[] => command.split(/\s+/u).filter((token) => token.endsWith('.spec.ts'));

/** The admission list in vitest.config.ts. */
const configSource = read('apps/ui-e2e/vitest.config.ts');
const admitted = [
  ...(/const timingBudgetSpecs = \[([^\]]*)\]/u.exec(configSource)?.[1] ?? '').matchAll(/'([^']+)'/gu),
].map(([, spec]) => spec ?? '');

/** The nine specs D-DC17 names (Brain research/ci-decomposition-blueprint.md, 2026-11-23 re-plan). */
const nine = [
  'src/glass-prism-loader.spec.ts',
  'src/headless-chat-image-capture.performance.spec.ts',
  'src/home-load-gate.spec.ts',
  'src/metal-morph-loader.spec.ts',
  'src/mobile-stability.spec.ts',
  'src/parameters-pane.performance.spec.ts',
  'src/project-load-frames.spec.ts',
  'src/revision-latency.spec.ts',
  'src/user-project-thumbnail-generation.spec.ts',
];

describe('ui-e2e test:e2e:timing-budgets (D-DC17)', () => {
  it('should run exactly the nine timing-budget specs, one per shard, each with an owner issue', () => {
    expect(specFiles(vitestCommand(lane))).toEqual(nine);
    expect(admitted).toEqual(nine);
    expect(Object.keys(lane?.metadata?.owners ?? {}).sort()).toEqual(nine);
    expect(new Set(Object.values(lane?.metadata?.owners ?? {}))).toEqual(new Set([2286, 2287, 2288]));
    // Vitest's --shard=<i>/<n> gives each of n jobs exactly one of n files.
    expect(lane?.metadata?.shards).toBe(nine.length);
    expect(lane?.cache).toBe(false);
    expect(vitestCommand(lane)).toContain('--project chromium');
    expect(vitestCommand(lane)).toContain('--outputFile.json=../../out/test-results/timing-budgets/report.json');
    expect(lane?.options?.commands?.[0]).toEqual({ command: 'pnpm exec nx run ui:build', forwardAllArgs: false });
    expect(lane?.options?.env?.['TAU_E2E_TIMING_BUDGET_SPECS']).toBe('true');
  });

  it('should keep them out of test:e2e, the nightly shards, and admit them only where a target names them', () => {
    expect(configSource).toContain(
      "const timingBudgetExcluded = process.env['TAU_E2E_TIMING_BUDGET_SPECS'] === 'true' ? [] : timingBudgetSpecs;",
    );
    expect(configSource).toContain('...timingBudgetExcluded,');
    const suite = project.targets['test:e2e'];
    expect(suite?.options?.env?.['TAU_E2E_TIMING_BUDGET_SPECS']).toBeUndefined();
    for (const [name, configuration] of Object.entries(suite?.configurations ?? {})) {
      expect(configuration.env?.['TAU_E2E_TIMING_BUDGET_SPECS'], name).toBeUndefined();
    }
    // A target that names one of them must admit it, and only the hardware WebGPU and cloud-load tiers do, for
    // their own purposes; no other target runs a timing-budget spec.
    const naming = Object.entries(project.targets)
      .filter(([, target]) =>
        commandsOf(target).some((command) => specFiles(command).some((spec) => nine.includes(spec))),
      )
      .map(([name]) => name);
    expect(naming).toEqual(['test:e2e:webgpu', 'test:e2e:timing-budgets', 'test:e2e:cloud-load']);
    for (const name of naming) {
      expect(project.targets[name]?.options?.env?.['TAU_E2E_TIMING_BUDGET_SPECS'], name).toBe('true');
    }
    const admitting = Object.entries(project.targets)
      .filter(([, target]) => target.options?.env?.['TAU_E2E_TIMING_BUDGET_SPECS'] !== undefined)
      .map(([name]) => name);
    expect(admitting).toEqual(naming);
  });
});

describe('the timing budgets in the e2e nightly (ring 2, WP5)', () => {
  const nightly = load(read('.github/workflows/e2e-nightly.yml')) as Workflow;
  const step = (job: string, name: string): Step | undefined =>
    nightly.jobs[job]?.steps?.find((entry) => entry.name === name);

  it('should leave timing-budgets.yml, its main-push lane that cancelled every run in flight', () => {
    expect(() => read('.github/workflows/timing-budgets.yml')).toThrow();
  });

  it('should run each spec as its own nightly job, several samples each, red only when most samples failed', () => {
    const nightlyTarget = project.targets['test:e2e:nightly'] as Target & {
      readonly dependsOn?: readonly string[];
    };
    expect(nightlyTarget.dependsOn).toContain('test:e2e:timing-budgets');
    expect((lane?.metadata as { readonly samples?: number } | undefined)?.samples).toBe(3);
    const run = step('e2e', 'Run the end-to-end suite');
    expect(run?.env?.['SAMPLES']).toBe(expression('matrix.suite.samples || 1'));
    expect(run?.run).toContain('for sample in $(seq 1 "$SAMPLES"); do');
    expect(run?.run).toContain(
      'mv out/test-results/timing-budgets/report.json "out/test-results/timing-budget-samples/sample-$sample.json"',
    );
    expect(run?.run).toContain('test $((failed * 2)) -lt "$SAMPLES"');
    expect(step('e2e', 'Upload the timing-budget samples')?.with?.['path']).toBe(
      'out/test-results/timing-budget-samples',
    );
  });

  it('should compare every spec with the rolling baseline once all jobs end, gating nothing', () => {
    const job = nightly.jobs['timing-budgets'];
    expect(job?.needs).toEqual(['plan', 'e2e']);
    expect(job?.if).toBe(
      "always() && needs.plan.result == 'success' && contains(needs.plan.outputs.suites, 'test:e2e:timing-budgets')",
    );
    // Reads runs and artifacts; writes no issue.
    expect(job?.permissions).toEqual({ contents: 'read', actions: 'read' });
    expect(step('timing-budgets', 'Download the timing-budget samples')?.with?.['pattern']).toBe(
      'timing-budget-samples-*',
    );
    expect(step('timing-budgets', 'Compare the samples with the baseline')?.run).toBe(
      'node scripts/src/timing-budget-report.ts --reports out/timing-budget-samples --out out/timing-budget-summary/summary.json --summary "$GITHUB_STEP_SUMMARY"',
    );
    // The next nights' baseline.
    expect(step('timing-budgets', 'Upload the timing-budget summary')?.with?.['name']).toBe('timing-budget-summary');
  });
});
