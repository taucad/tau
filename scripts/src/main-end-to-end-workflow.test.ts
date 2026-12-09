import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { load } from 'js-yaml';
import { afterAll, describe, expect, it } from 'vitest';

/*
 * Ring 1 (`main-e2e.yml`, CI flake strategy reset WP6, Brain research/ci-flake-strategy-reset-blueprint.md): the shadow
 * rows and the Windows unit rows after every push to `main`. These cases run the workflow's real plan and report
 * scripts (bash and jq) against a fixture graph; the shadow job's steps are pinned in `end-to-end-shadow-lane.test.ts`.
 */

const root = resolve(import.meta.dirname, '../..');
const read = (path: string): string => readFileSync(resolve(root, path), 'utf8');

type Step = {
  readonly id?: string;
  readonly name?: string;
  readonly run?: string;
  readonly env?: Record<string, string>;
};
type Job = {
  readonly needs?: readonly string[];
  readonly if?: string;
  readonly uses?: string;
  readonly with?: Record<string, string>;
  readonly steps?: readonly Step[];
};
type Workflow = { readonly jobs: Record<string, Job> };

const workflow = load(read('.github/workflows/main-e2e.yml')) as Workflow;
const ci = load(read('.github/workflows/ci.yml')) as Workflow;
const planScript = workflow.jobs['plan']?.steps?.find((step) => step.id === 'plan')?.run ?? '';
const reportScript = workflow.jobs['report']?.steps?.[0]?.run ?? '';
/** A GitHub Actions `${{ … }}` expression, built so the source holds no template-like string literal. */
const expression = (body: string): string => ['$', '{{ ', body, ' }}'].join('');

const directories: string[] = [];
afterAll(() => {
  for (const directory of directories) {
    rmSync(directory, { recursive: true, force: true });
  }
});

type Node = {
  readonly tags?: readonly string[];
  readonly targets?: Record<string, unknown>;
};

const nodes: Record<string, Node> = {
  'ui-e2e': {
    targets: {
      'test:e2e': { metadata: { shards: 12 } },
      'test:e2e:development': {},
      'test:e2e:journey-a': { metadata: { browsers: ['chromium', 'firefox'] } },
      'test:e2e:service-worker': {},
      'test:e2e:queue': {
        executor: 'nx:noop',
        dependsOn: ['test:e2e:development'],
      },
      'test:e2e:shadow': {
        executor: 'nx:noop',
        dependsOn: ['test:e2e:journey-a', 'test:e2e:service-worker'],
      },
    },
  },
  host: { tags: ['ci:windows-unit'], targets: { test: {} } },
  revisions: {
    tags: ['ci:windows-unit'],
    targets: { test: {}, 'test:shard-2': {}, 'test:shard-1': {} },
  },
  api: { targets: { test: {} } },
};

/** Run the plan step with `pnpm` answering the project lists and the graph; returns its outputs. */
const plan = (
  event: string,
  input: {
    readonly affected: readonly string[];
    readonly graphNodes?: Record<string, Node>;
  },
): {
  readonly status: number | undefined;
  readonly stderr: string;
  readonly outputs: Record<string, string>;
} => {
  const directory = mkdtempSync(join(tmpdir(), 'tau-main-e2e-'));
  directories.push(directory);
  const graphNodes = input.graphNodes ?? nodes;
  const graph = {
    graph: {
      nodes: Object.fromEntries(
        Object.entries(graphNodes).map(([name, node]) => [
          name,
          {
            name,
            data: { tags: node.tags ?? [], targets: node.targets ?? {} },
          },
        ]),
      ),
    },
  };
  writeFileSync(join(directory, 'fixture-graph.json'), JSON.stringify(graph));
  writeFileSync(join(directory, 'affected.json'), JSON.stringify(input.affected));
  writeFileSync(join(directory, 'all.json'), JSON.stringify(Object.keys(graphNodes)));
  writeFileSync(
    join(directory, 'pnpm'),
    [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      'case "$*" in',
      '  "nx show projects --affected --json") echo "NX log line"; cat "$FIXTURES/affected.json" ;;',
      '  "nx show projects --json") echo "NX log line"; cat "$FIXTURES/all.json" ;;',
      '  "nx graph --file="*) cp "$FIXTURES/fixture-graph.json" "$(cut -d= -f2- <<< "$3")" ;;',
      '  *) echo "unexpected pnpm $*" >&2; exit 1 ;;',
      'esac',
      '',
    ].join('\n'),
    { mode: 0o700 },
  );
  const output = join(directory, 'output');
  writeFileSync(output, '');
  const result = spawnSync('bash', ['-e', '-c', planScript], {
    cwd: directory,
    encoding: 'utf8',
    env: Object.fromEntries([
      ['PATH', `${directory}:${process.env['PATH'] ?? ''}`],
      ['FIXTURES', directory],
      ['RUNNER_TEMP', directory],
      ['GITHUB_EVENT_NAME', event],
      ['GITHUB_OUTPUT', output],
      ['NX_BASE', 'base-sha'],
    ]),
  });
  const outputs = Object.fromEntries(
    readFileSync(output, 'utf8')
      .split('\n')
      .filter((line) => line.includes('='))
      .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
  );
  return { status: result.status ?? undefined, stderr: result.stderr, outputs };
};

const shadowRows = [
  {
    project: 'ui-e2e',
    target: 'test:e2e:journey-a',
    label: 'ui-e2e test:e2e:journey-a',
    slug: 'ui-e2e-test-e2e-journey-a',
    browsers: 'chromium firefox',
  },
  {
    project: 'ui-e2e',
    target: 'test:e2e:service-worker',
    label: 'ui-e2e test:e2e:service-worker',
    slug: 'ui-e2e-test-e2e-service-worker',
    // A suite that names no browsers installs all three, as an e2e-queue row does.
    browsers: 'chromium firefox webkit',
  },
];
const windowsRows = [
  { task: 'host:test', label: 'host' },
  { task: 'revisions:test:shard-1', label: 'revisions 1/2' },
  { task: 'revisions:test:shard-2', label: 'revisions 2/2' },
];

describe('main-e2e.yml plan (ring 1)', { timeout: 30_000 }, () => {
  it('should run the shadow and Windows unit rows of the projects affected since the last green run', () => {
    const { status, stderr, outputs } = plan('push', {
      affected: ['ui-e2e', 'host', 'revisions'],
    });
    expect(status, stderr).toBe(0);
    expect(outputs['base']).toBe('base-sha');
    expect(outputs['e2e-shadow']).toBe('true');
    expect(JSON.parse(outputs['e2e-shadow-suites'] ?? '')).toEqual(shadowRows);
    expect(outputs['windows-unit']).toBe('true');
    expect(JSON.parse(outputs['windows-unit-rows'] ?? '')).toEqual(windowsRows);
    const unrelated = plan('push', { affected: ['api'] });
    expect(unrelated.status, unrelated.stderr).toBe(0);
    expect(unrelated.outputs['e2e-shadow']).toBe('false');
    expect(unrelated.outputs['e2e-shadow-suites']).toBe('[]');
    expect(unrelated.outputs['windows-unit']).toBe('false');
    expect(unrelated.outputs['windows-unit-rows']).toBe('[]');
  });

  it('should run every project’s rows on a dispatch', () => {
    const { status, stderr, outputs } = plan('workflow_dispatch', {
      affected: [],
    });
    expect(status, stderr).toBe(0);
    expect(JSON.parse(outputs['e2e-shadow-suites'] ?? '')).toEqual(shadowRows);
    expect(JSON.parse(outputs['windows-unit-rows'] ?? '')).toEqual(windowsRows);
  });

  it.each([
    [['test:e2e:missing'], 'ui-e2e:test:e2e:shadow depends on "test:e2e:missing", which is not a target of ui-e2e'],
    [['test:e2e'], 'ui-e2e:test:e2e declares shards; a shadow row runs a suite as one job'],
    // Ruling 7: a suite gates or is on probation, never both.
    [['test:e2e:development'], 'ui-e2e:test:e2e:development is in both test:e2e:shadow and test:e2e:queue'],
  ])('should fail the plan when the shadow rows list %j', (dependsOn, message) => {
    const endToEnd = nodes['ui-e2e'];
    const graphNodes = {
      ...nodes,
      'ui-e2e': {
        targets: { ...endToEnd?.targets, 'test:e2e:shadow': { dependsOn } },
      },
    };
    const { status, stderr } = plan('push', {
      affected: ['ui-e2e'],
      graphNodes,
    });
    expect(status).not.toBe(0);
    expect(stderr).toContain(message);
  });

  it('should deal the Windows rows with the filter ci.yml’s plan uses', () => {
    const filter = (script: string): string => {
      const start = script.indexOf('windows_unit_rows=$(jq -c --argjson projects');
      expect(start).toBeGreaterThan(-1);
      const body = script.indexOf('.graph.nodes as $nodes', start);
      return script.slice(body, script.indexOf("end]'", body));
    };
    const ciPlan = ci.jobs['plan']?.steps?.find((step) => step.id === 'plan')?.run ?? '';
    expect(filter(planScript)).toBe(filter(ciPlan));
  });

  it('should call the Windows unit workflow with the planned rows on the pushed commit', () => {
    const lane = workflow.jobs['windows-unit'];
    expect(lane?.uses).toBe('./.github/workflows/windows-unit.yml');
    expect(lane?.needs).toEqual(['plan']);
    expect(lane?.if).toBe(expression("needs.plan.outputs.windows-unit == 'true'"));
    expect(lane?.with).toEqual({
      ref: expression('github.sha'),
      rows: expression('needs.plan.outputs.windows-unit-rows'),
    });
  });
});

describe('main-e2e.yml report (ring 1)', () => {
  /* The report step's environment names. */
  const shadow = 'SHADOW';
  const windowsUnit = 'WINDOWS_UNIT';
  const report = (
    results: Record<string, string>,
  ): {
    readonly status: number | undefined;
    readonly stdout: string;
    readonly summary: string;
  } => {
    const directory = mkdtempSync(join(tmpdir(), 'tau-main-e2e-report-'));
    directories.push(directory);
    const summary = join(directory, 'summary');
    writeFileSync(summary, '');
    const result = spawnSync('bash', ['-e', '-c', reportScript], {
      encoding: 'utf8',
      env: Object.fromEntries([
        ['PATH', process.env['PATH'] ?? ''],
        ['GITHUB_STEP_SUMMARY', summary],
        ['GITHUB_SHA', 'c0ffee0000000000000000000000000000000000'],
        ['PLAN', 'success'],
        [shadow, 'success'],
        [windowsUnit, 'success'],
        ['BASE', 'base-sha'],
        ['SERVER', 'https://github.com'],
        ['REPOSITORY', 'taucad/tau'],
        ['RUN_ID', '7'],
        ...Object.entries(results),
      ]),
    });
    return {
      status: result.status ?? undefined,
      stdout: result.stdout,
      summary: readFileSync(summary, 'utf8'),
    };
  };

  it('should pass a green run and a lane with nothing to run', () => {
    expect(report({}).status).toBe(0);
    expect(report({ [windowsUnit]: 'skipped' }).status).toBe(0);
  });

  it('should annotate each red lane with the commit range since the last green run', () => {
    const { status, stdout, summary } = report({ [shadow]: 'failure' });
    expect(status).not.toBe(0);
    expect(stdout).toContain('::error title=Ring 1 red::Shadow end-to-end is red');
    expect(stdout).toContain('range base-sha...c0ffee');
    expect(summary).toContain('https://github.com/taucad/tau/compare/base-sha...c0ffee');
    expect(summary).toContain('flake-repro.yml');
  });
});
