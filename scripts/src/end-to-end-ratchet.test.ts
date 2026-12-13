import { spawnSync } from 'node:child_process';
import { globSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';
import { consumers } from '#consumer-parity-summary.js';

/*
 * The end-to-end ratchet (operator ruling 2026-11-15): an end-to-end suite that passed five consecutive e2e-nightly
 * runs (two before 2026-11-17, merge-queue defect MQ-3) is listed in its project's `test:e2e:queue` `dependsOn`, runs in ci.yml's `e2e-queue` lane (one row per suite,
 * in the merge queue, when its project is affected) and leaves the nightly matrix for good. The plan's own rows and
 * failures are pinned with the other lanes in `ci-affected-lanes.test.ts`.
 */

const root = resolve(import.meta.dirname, '../..');
const read = (path: string): string => readFileSync(resolve(root, path), 'utf8');

type Step = {
  readonly id?: string;
  readonly if?: string;
  readonly name?: string;
  readonly run?: string;
  readonly uses?: string;
  readonly env?: Record<string, string>;
  readonly with?: Record<string, string>;
  readonly 'timeout-minutes'?: number;
};
type Job = {
  readonly if?: string;
  readonly name?: string;
  readonly needs?: string | readonly string[];
  readonly outputs?: Record<string, string>;
  readonly steps?: readonly Step[];
  readonly env?: Record<string, string>;
  readonly strategy?: { readonly matrix?: Record<string, unknown> };
  readonly 'timeout-minutes'?: number;
};
type Workflow = { readonly env?: Record<string, string>; readonly jobs: Record<string, Job> };

const ci = load(read('.github/workflows/ci.yml')) as Workflow;
/** A GitHub Actions `${{ … }}` expression, built so the source holds no template-like string literal. */
const expression = (body: string): string => ['$', '{{ ', body, ' }}'].join('');
const planStep = ci.jobs['plan']?.steps?.find((step) => step.id === 'plan');
const planScript = planStep?.run ?? '';
const laneSelectors = JSON.parse(planStep?.env?.['LANE_SELECTORS'] ?? '{}') as Record<string, unknown>;

describe('ci.yml end-to-end ratchet lane (operator ruling 2026-11-15)', () => {
  const nightly = load(read('.github/workflows/e2e-nightly.yml')) as Workflow;
  const lane = ci.jobs['e2e-queue'];
  const steps = lane?.steps ?? [];
  const nightlySteps = nightly.jobs['e2e']?.steps ?? [];
  const step = (list: readonly Step[], name: string): Step | undefined => list.find((entry) => entry.name === name);
  // The nightly runs the retry wrapper from its trusted `.tau-ci` checkout; the merge queue from its own.
  const queueRun = (name: string): string | undefined =>
    step(nightlySteps, name)?.run?.replaceAll('./.tau-ci/.github/', './.github/');
  it('should run the nightly on its schedule again, and on dispatch (ruling O2 reverses Q4-B)', () => {
    const { on } = nightly as Workflow & { readonly on: Record<string, unknown> };
    expect(Object.keys(on)).toEqual(['schedule', 'workflow_dispatch']);
  });

  /** The first batch, green on nightlies 43698158501 and 43752242587. A suite never moves back to the nightly. */
  const firstBatch = [
    'agent-host:test:e2e',
    'agent-observability:test:e2e',
    'agent-plugin:test:e2e',
    'runtime-e2e:test:e2e',
    'react-e2e:test:e2e',
    'react-e2e:test:e2e:development',
    'scripts:test:e2e',
    'ui-e2e:test:e2e:daemon-host',
    'ui-e2e:test:e2e:deploy-skew',
    'ui-e2e:test:e2e:development',
    'ui-e2e:test:e2e:filesystem-scenarios',
    'ui-e2e:test:e2e:non-isolated',
  ];
  /**
   * Suites admitted after the first batch, each on five consecutive green nightlies. The adaptive web tier ran as its
   * own nightly job, not a matrix row, so its admission deleted that job (global review 2026-11-24, ruling 11). `ui`'s
   * Chromium suites are admitted as one row, the `test:e2e` aggregate, not one per config (DC-24, nightlies M to Q).
   */
  const laterAdmissions = ['ui:test:e2e:attachment-image-engines', 'ui-e2e:test:e2e:adaptive', 'ui:test:e2e'];

  it('should plan the lane from test:e2e:queue, in the merge queue and for a pull request that touches the project', () => {
    expect(laneSelectors['e2e-queue']).toEqual({ targets: ['test:e2e:queue'], pr: 'touched' });
    // The lane runs when a row is planned, not merely when a project with the target is selected (an empty matrix fails).
    expect(planScript).toContain(
      `e2e_queue=$(jq -r 'if length > 0 then "true" else "false" end' <<< "$e2e_queue_suites")`,
    );
    expect(planScript).toContain('echo "e2e-queue-suites=$e2e_queue_suites"');
    expect(ci.jobs['plan']?.outputs?.['e2e-queue-suites']).toBe(expression('steps.plan.outputs.e2e-queue-suites'));
    expect(lane?.needs).toEqual(['plan', 'queue-builds']);
    expect(lane?.if).toBe(
      expression("!cancelled() && needs.plan.result == 'success' && needs.plan.outputs.e2e-queue == 'true'"),
    );
    expect(lane?.strategy?.matrix?.['suite']).toBe(expression('fromJSON(needs.plan.outputs.e2e-queue-suites)'));
    // The rows carry the nightly's job names, so a suite keeps its name when it moves.
    expect(lane?.name).toBe(nightly.jobs['e2e']?.name);
  });

  it('should build each UI bundle the rows restore once per merge-queue run (global review 2026-11-24, ruling 6)', () => {
    const builds = ci.jobs['queue-builds'];
    // No `needs`: it starts with the run, and only the queue writes what it builds.
    expect(builds?.needs).toBeUndefined();
    expect(builds?.if).toBe(expression("github.event_name == 'merge_group'"));
    expect(builds?.strategy?.matrix?.['target']).toEqual(['queue-build', 'queue-build:serve']);
    expect(builds?.steps?.at(-1)?.run).toBe('pnpm nx run-many -t "$TARGET" --parallel=1');
    // The rows wait for it but never for its result: a row whose bundle it did not write builds it, as before.
    expect(lane?.if).not.toContain('queue-builds');
    // Each target names the one bundle the ui-e2e queue suites build, and nothing else.
    const uiEndToEndProject = JSON.parse(read('apps/ui-e2e/project.json')) as {
      readonly targets: Record<string, { readonly executor?: string; readonly dependsOn?: readonly unknown[] }>;
    };
    expect(uiEndToEndProject.targets['queue-build']).toMatchObject({
      executor: 'nx:noop',
      dependsOn: [{ projects: ['ui'], target: 'build' }],
    });
    expect(uiEndToEndProject.targets['queue-build:serve']).toMatchObject({
      executor: 'nx:noop',
      dependsOn: [{ projects: ['ui'], target: 'build:serve' }],
    });
  });

  it('should require every row in the required check when the plan selected the lane', () => {
    const gate = ci.jobs['affected']?.steps?.[0];
    expect(gate?.env?.['E2E_QUEUE_REQUIRED']).toBe(expression('needs.plan.outputs.e2e-queue'));
    expect(gate?.env?.['E2E_QUEUE_RESULT']).toBe(expression('needs.e2e-queue.result'));
    const check = gate?.run ?? '';
    const rule = 'if [ "$E2E_QUEUE_REQUIRED" = true ]; then test "$E2E_QUEUE_RESULT" = success; fi';
    expect(check).toContain(rule);
    expect(check.indexOf(rule)).toBeGreaterThan(check.indexOf('if [ -n "$REUSED" ]; then'));
  });

  describe('rows that restore no queue build start when the plan ends', () => {
    const early = ci.jobs['e2e-queue-early'];
    type Dependency =
      | string
      | {
          readonly projects?: string | readonly string[];
          readonly dependencies?: boolean;
          readonly target?: string;
        };
    type Target = {
      readonly command?: string;
      readonly options?: {
        readonly command?: string;
        readonly commands?: ReadonlyArray<string | { readonly command?: string }>;
      };
      readonly dependsOn?: readonly Dependency[];
      readonly metadata?: { readonly queueBuild?: boolean };
    };
    const projects = new Map(
      globSync('**/project.json', {
        cwd: root,
        exclude: (name) => name === 'node_modules' || name === '.nx' || name === 'out' || name === 'repos',
      }).map((path) => {
        const project = JSON.parse(read(path)) as { readonly name: string; readonly targets?: Record<string, Target> };
        return [project.name, project.targets ?? {}] as const;
      }),
    );
    const queueSuites = [...projects].flatMap(([project, targets]) =>
      // Every entry is a target name of the project (the plan fails otherwise, and a test above pins it).
      (targets['test:e2e:queue']?.dependsOn ?? [])
        .filter((suite): suite is string => typeof suite === 'string')
        .map((suite) => `${project}:${suite}`),
    );
    const earlySuites = queueSuites.filter((suite) => {
      const [project = '', ...target] = suite.split(':');
      return projects.get(project)?.[target.join(':')]?.metadata?.queueBuild === false;
    });

    it('should name the suites that start early, every one a ratcheted suite', () => {
      // Rows that run neither `ui:build` nor `ui:build:serve`, read from their task graphs on 2026-12-01.
      expect(earlySuites.toSorted()).toEqual([
        'agent-host:test:e2e',
        'agent-observability:test:e2e',
        'agent-plugin:test:e2e',
        'react-e2e:test:e2e',
        'react-e2e:test:e2e:development',
        'runtime-e2e:test:e2e',
        'scripts:test:e2e',
        'ui-e2e:test:e2e:development',
        'ui-e2e:test:e2e:filesystem-scenarios',
        'ui:test:e2e',
        'ui:test:e2e:attachment-image-engines',
      ]);
      // A shadow row restores a bundle (every one runs `nx run ui:build`), and no suite outside the ratchet is marked.
      for (const [project, targets] of projects) {
        for (const [name, target] of Object.entries(targets)) {
          if (target.metadata?.queueBuild !== undefined) {
            expect(queueSuites, `${project}:${name}`).toContain(`${project}:${name}`);
            expect(target.metadata.queueBuild, `${project}:${name}`).toBe(false);
          }
        }
      }
    });

    it(
      'should mark no suite early whose tasks build a bundle queue-builds writes (global review ruling 6)',
      { timeout: 60_000 },
      async () => {
        const { createProjectGraphAsync, readCachedProjectGraph } = await import('@nx/devkit');
        const graph = await (async () => {
          try {
            return readCachedProjectGraph();
          } catch {
            return createProjectGraphAsync();
          }
        })();
        const targetsOf = (project: string): Record<string, Target> =>
          (graph.nodes[project]?.data.targets ?? {}) as Record<string, Target>;
        const dependenciesOf = (project: string): string[] =>
          (graph.dependencies[project] ?? []).map((edge) => edge.target).filter((name) => name in graph.nodes);
        /** Every task a task's `dependsOn` reaches (the graph's merged targets, `^` through project dependencies). */
        const closure = (project: string, target: string): Set<string> => {
          const seen = new Set<string>();
          const pending: Array<readonly [string, string]> = [[project, target]];
          while (pending.length > 0) {
            const [owner = '', name = ''] = pending.pop() ?? [];
            const key = `${owner}:${name}`;
            const config = targetsOf(owner)[name];
            if (seen.has(key) || config === undefined) {
              continue;
            }
            seen.add(key);
            for (const dependency of config.dependsOn ?? []) {
              if (typeof dependency === 'string') {
                if (dependency.startsWith('^')) {
                  pending.push(...dependenciesOf(owner).map((other) => [other, dependency.slice(1)] as const));
                } else {
                  pending.push([owner, dependency]);
                }
              } else if (dependency.target !== undefined) {
                const named = [dependency.projects ?? []].flat();
                const others = dependency.dependencies === true ? dependenciesOf(owner) : named;
                const owners = others.length > 0 ? others : [owner];
                pending.push(...owners.map((other) => [other, dependency.target ?? ''] as const));
              }
            }
          }
          return seen;
        };
        const commandsOf = (key: string): string[] => {
          const [owner = '', ...rest] = key.split(':');
          const config = targetsOf(owner)[rest.join(':')] ?? {};
          return [
            config.command,
            config.options?.command,
            ...(config.options?.commands ?? []).map((entry) => (typeof entry === 'string' ? entry : entry.command)),
          ].filter((command): command is string => command !== undefined);
        };
        const bundles = new Set(['ui:build', 'ui:build:serve']);
        for (const suite of earlySuites) {
          const [project = '', ...rest] = suite.split(':');
          for (const task of closure(project, rest.join(':'))) {
            expect(bundles.has(task), `${suite} reaches ${task}`).toBe(false);
            for (const command of commandsOf(task)) {
              expect(command, `${suite} > ${task}`).not.toMatch(/\bui:build\b/u);
            }
          }
        }
        // The check sees a bundle where one is: every ui-e2e suite that waits for queue-builds reaches one.
        for (const suite of [
          'test:e2e:daemon-host',
          'test:e2e:deploy-skew',
          'test:e2e:non-isolated',
          'test:e2e:adaptive',
        ]) {
          const tasks = [...closure('ui-e2e', suite)];
          expect(
            tasks.some(
              (task) => bundles.has(task) || commandsOf(task).some((command) => /\bui:build\b/u.test(command)),
            ),
            suite,
          ).toBe(true);
        }
      },
    );

    it('should run an early row as an e2e-queue row, under its name, after the plan alone', () => {
      expect(early?.name).toBe(lane?.name);
      expect(early?.needs).toEqual(['plan']);
      expect(early?.if).toBe(
        expression("!cancelled() && needs.plan.result == 'success' && needs.plan.outputs.e2e-queue-early == 'true'"),
      );
      expect(early?.strategy?.matrix?.['suite']).toBe(
        expression('fromJSON(needs.plan.outputs.e2e-queue-early-suites)'),
      );
      expect(early?.steps).toEqual(lane?.steps);
      expect(early?.env).toEqual(lane?.env);
      expect(early?.['timeout-minutes']).toBe(lane?.['timeout-minutes']);
      expect(ci.jobs['plan']?.outputs?.['e2e-queue-early-suites']).toBe(
        expression('steps.plan.outputs.e2e-queue-early-suites'),
      );
      expect(planScript).toContain(
        `e2e_queue_early=$(jq -r 'if length > 0 then "true" else "false" end' <<< "$e2e_queue_early_suites")`,
      );
    });

    it('should require every early row in the required check when the plan selected one', () => {
      expect(ci.jobs['affected']?.needs).toContain('e2e-queue-early');
      const gate = ci.jobs['affected']?.steps?.[0];
      expect(gate?.env?.['E2E_QUEUE_EARLY_REQUIRED']).toBe(expression('needs.plan.outputs.e2e-queue-early'));
      expect(gate?.env?.['E2E_QUEUE_EARLY_RESULT']).toBe(expression('needs.e2e-queue-early.result'));
      const check = gate?.run ?? '';
      const rule = 'if [ "$E2E_QUEUE_EARLY_REQUIRED" = true ]; then test "$E2E_QUEUE_EARLY_RESULT" = success; fi';
      expect(check).toContain(rule);
      expect(check.indexOf(rule)).toBeGreaterThan(check.indexOf('if [ -n "$REUSED" ]; then'));
    });
  });

  it("should run each row as the nightly runs that suite, within the nightly's bounds", () => {
    for (const name of [
      'Install browsers for Vitest Browser',
      'Install Pandoc for reference conversion',
      'Install a software Vulkan driver for native rendering',
      'Prepare API env file',
      'Validate captured chat logs',
    ]) {
      expect(step(steps, name)?.run, name).toBe(queueRun(name));
    }
    expect(step(steps, 'Setup Linux sandbox prerequisites')?.uses).toBe('./.github/actions/setup-linux-sandbox');
    expect(step(steps, 'Setup formal toolchains')?.with).toEqual({ tools: 'tlc' });
    // The suites that open no chat are the nightly's; every other suite's chat logs are validated, failed or not.
    expect(lane?.env?.['SUITES_WITHOUT_CHAT']).toBe(nightly.env?.['SUITES_WITHOUT_CHAT']);
    for (const name of ['Setup formal toolchains', 'Validate captured chat logs']) {
      expect(step(steps, name)?.if, name).toBe(
        expression('!cancelled() && !contains(fromJSON(env.SUITES_WITHOUT_CHAT), matrix.suite.target)'),
      );
    }
    const run = step(steps, 'Run the end-to-end suite');
    expect(run?.run).toBe(
      'xvfb-run --auto-servernum pnpm nx run-many -t "$TARGET" --projects "$PROJECT" --parallel=1 --outputStyle=stream',
    );
    expect(Object.entries(run?.env ?? {})).toEqual([
      ['TAU_E2E_WEBGPU_PROFILE', 'software'],
      ['PROJECT', expression('matrix.suite.project')],
      ['TARGET', expression('matrix.suite.target')],
    ]);
    // No bound above the nightly's for the same suites.
    expect(run?.['timeout-minutes']).toBeLessThanOrEqual(
      step(nightlySteps, 'Run the end-to-end suite')?.['timeout-minutes'] ?? 0,
    );
    expect(lane?.['timeout-minutes']).toBeLessThanOrEqual(nightly.jobs['e2e']?.['timeout-minutes'] ?? 0);
  });

  it('should keep every first-batch suite in its project test:e2e:queue target', () => {
    const ratcheted: string[] = [];
    for (const path of globSync('**/project.json', {
      cwd: root,
      exclude: (name) => name === 'node_modules' || name === '.nx' || name === 'out' || name === 'repos',
    })) {
      const project = JSON.parse(read(path)) as {
        readonly name: string;
        readonly targets?: Record<string, { readonly dependsOn?: readonly unknown[] }>;
      };
      for (const dependency of project.targets?.['test:e2e:queue']?.dependsOn ?? []) {
        // Each entry is a target of the same project, which the nightly lists among its suites.
        expect(typeof dependency, `${project.name}:test:e2e:queue`).toBe('string');
        expect(project.targets?.[String(dependency)], `${project.name}:${String(dependency)}`).toBeDefined();
        ratcheted.push(`${project.name}:${String(dependency)}`);
      }
    }
    expect(ratcheted).toEqual(expect.arrayContaining([...firstBatch, ...laterAdmissions]));
  });

  it('should name the same suites that open no chat in every workflow that validates chat logs, each a target of a project', () => {
    const gate = load(read('.github/workflows/release-gate.yml')) as Workflow;
    const without = nightly.env?.['SUITES_WITHOUT_CHAT'] ?? '';
    expect(gate.jobs['e2e']?.env?.['SUITES_WITHOUT_CHAT']).toBe(without);
    expect(lane?.env?.['SUITES_WITHOUT_CHAT']).toBe(without);
    // The list is matched by target name alone, so a name no project has would hide a typo in an entry.
    const targets = new Set(
      globSync('{apps,packages,libs}/**/project.json', {
        cwd: root,
        exclude: (name) => name === 'node_modules' || name === '.nx' || name === 'out',
      }).flatMap((path) =>
        Object.keys((JSON.parse(read(path)) as { targets?: Record<string, unknown> }).targets ?? {}),
      ),
    );
    for (const suite of JSON.parse(without) as string[]) {
      expect(targets.has(suite), suite).toBe(true);
    }
    // The shadow rows that captured no chat log in any e2e-shadow run, verified before their promotion (§ 16.6).
    expect(JSON.parse(without)).toEqual(
      expect.arrayContaining([
        'test:e2e:journey-project-5',
        'test:e2e:journey-project-6',
        'test:e2e:journey-viewer-6',
        'test:e2e:journey-viewer-7',
        'test:e2e:journey-viewer-8',
        'test:e2e:onboarding',
        'test:e2e:project-quit',
        'test:e2e:sync-refusals',
      ]),
    );
    // The print row sends prompts, so its chat logs are validated.
    expect(JSON.parse(without)).not.toContain('test:e2e:print');
  });

  it('should run the adaptive web tier only in the merge queue, as a suite that opens no chat (ruling 11)', () => {
    expect(Object.keys(nightly.jobs)).not.toContain('adaptive-web');
    const runs = Object.values(nightly.jobs).flatMap((job) => (job.steps ?? []).map((entry) => entry.run ?? ''));
    expect(runs.filter((run) => run.includes('test:e2e:adaptive'))).toEqual([]);
    // It captures no chat log, so the row skips the chat log validation the empty-capture rule would fail.
    expect(JSON.parse(lane?.env?.['SUITES_WITHOUT_CHAT'] ?? '[]')).toContain('test:e2e:adaptive');
  });

  it('should read a ratcheted suite consumer parity oracle from its merge-queue row on a main commit, never the nightly', () => {
    const oracles = consumers.flatMap(({ oracles: list }) => list).filter((oracle) => oracle.kind === 'job');
    for (const suite of [...firstBatch, ...laterAdmissions]) {
      const name = `Browser end-to-end (${suite.replace(':', ' ')})`;
      for (const oracle of oracles.filter(({ job }) => job === name)) {
        // `main` scope follows a reused push to the merge-queue run on the same commit (#2296).
        expect(oracle, name).toMatchObject({ workflow: 'ci.yml', match: 'exact', scope: 'main' });
        expect(oracle, name).not.toHaveProperty('event');
      }
    }
    expect(oracles.map(({ job }) => job)).toContain('Browser end-to-end (agent-plugin test:e2e)');
  });

  const target = (config: Record<string, unknown> = {}): Record<string, unknown> => config;

  /** Runs the nightly plan's suite listing against a stub Nx whose graph holds `nodes`. */
  const planNightly = (
    nodes: Record<string, unknown>,
  ): {
    readonly status: ReturnType<typeof spawnSync>['status'];
    readonly stderr: string;
    readonly labels: readonly string[];
  } => {
    const script = nightly.jobs['plan']?.steps?.find((candidate) => candidate.id === 'suites')?.run ?? '';
    const directory = mkdtempSync(join(tmpdir(), 'tau-e2e-nightly-plan-'));
    try {
      writeFileSync(join(directory, 'graph-fixture.json'), JSON.stringify({ graph: { nodes } }));
      writeFileSync(
        join(directory, 'pnpm'),
        [
          '#!/usr/bin/env bash',
          'set -euo pipefail',
          'case "$1 $2 $3" in',
          '  "nx graph --file="*) cp "$FIXTURES/graph-fixture.json" "$(cut -d= -f2- <<< "$3")" ;;',
          `  "nx show projects") echo "NX log line"; jq -c --arg t "$5" '[.graph.nodes[] | select(.data.targets | has($t)) | .name]' "$FIXTURES/graph-fixture.json" ;;`,
          `  "nx show project") echo "NX log line"; jq -c --arg p "$4" '.graph.nodes[$p].data' "$FIXTURES/graph-fixture.json" ;;`,
          '  *) echo "unexpected pnpm $*" >&2; exit 1 ;;',
          'esac',
          '',
        ].join('\n'),
        { mode: 0o700 },
      );
      const output = join(directory, 'output');
      writeFileSync(output, '');
      const result = spawnSync('bash', ['-e', '-c', script], {
        cwd: directory,
        encoding: 'utf8',
        env: Object.fromEntries([
          ['PATH', `${directory}:${process.env['PATH'] ?? ''}`],
          ['FIXTURES', directory],
          ['RUNNER_TEMP', directory],
          ['GITHUB_OUTPUT', output],
          ['SUITES_WITHOUT_CHAT', nightly.env?.['SUITES_WITHOUT_CHAT'] ?? '[]'],
        ]),
      });
      const suites = /^suites=(.*)$/mu.exec(readFileSync(output, 'utf8'))?.[1] ?? '[]';
      return {
        status: result.status,
        stderr: result.stderr,
        labels: (JSON.parse(suites) as ReadonlyArray<{ readonly label: string }>).map(({ label }) => label),
      };
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  };

  it('should leave every ratcheted suite out of the nightly matrix', () => {
    const { status, stderr, labels } = planNightly({
      'ui-e2e': {
        name: 'ui-e2e',
        data: {
          targets: {
            'test:e2e': target({ metadata: { shards: 2 } }),
            'test:e2e:development': target(),
            'test:e2e:daemon-host': target(),
            'test:e2e:browser-host': target(),
            'test:e2e:queue': target({ dependsOn: ['test:e2e:development', 'test:e2e:daemon-host'] }),
          },
        },
      },
      'agent-host': {
        name: 'agent-host',
        data: { targets: { 'test:e2e': target(), 'test:e2e:queue': target({ dependsOn: ['test:e2e'] }) } },
      },
      viewer: {
        name: 'viewer',
        data: {
          targets: {
            'test:e2e': target({
              dependsOn: ['test:e2e:resize', 'test:e2e:antialias', 'test:e2e:batches'],
              metadata: { jobPerDependency: true },
            }),
            'test:e2e:resize': target(),
            'test:e2e:antialias': target({ metadata: { shards: 2 } }),
            'test:e2e:batches': target(),
            'test:e2e:queue': target({ dependsOn: ['test:e2e:batches'] }),
          },
        },
      },
      ui: { name: 'ui', data: { targets: { 'test:e2e': target({ dependsOn: ['test:e2e:chat-viewer'] }) } } },
    });
    expect(status, stderr).toBe(0);
    expect(labels).toEqual([
      'ui-e2e test:e2e 1/2',
      'ui-e2e test:e2e 2/2',
      // A jobPerDependency aggregate: one job per dependsOn target with its own shards, less the ratcheted ones (#2279).
      'viewer test:e2e:resize',
      'viewer test:e2e:antialias 1/2',
      'viewer test:e2e:antialias 2/2',
      // Without it, an aggregate stays one job.
      'ui test:e2e',
      'ui-e2e test:e2e:browser-host',
    ]);
  });

  it('should leave every shadow row out of the nightly matrix, since its shadow row runs it (ruling 8)', () => {
    const { status, stderr, labels } = planNightly({
      'ui-e2e': {
        name: 'ui-e2e',
        data: {
          targets: {
            'test:e2e:development': target(),
            'test:e2e:service-worker': target(),
            'test:e2e:browser-host': target(),
            'test:e2e:queue': target({ dependsOn: ['test:e2e:development'] }),
            'test:e2e:shadow': target({ dependsOn: ['test:e2e:service-worker'] }),
          },
        },
      },
    });
    expect(status, stderr).toBe(0);
    expect(labels).toEqual(['ui-e2e test:e2e:browser-host']);
  });

  it('should keep desktop-e2e test:e2e and ui-e2e browser-host whole in the nightly, with only the ring-2 DC-27 rows', () => {
    const targetsOf = (file: string): Record<string, unknown> =>
      (JSON.parse(read(file)) as { readonly targets: Record<string, unknown> }).targets;
    const { status, stderr, labels } = planNightly({
      'desktop-e2e': { name: 'desktop-e2e', data: { targets: targetsOf('apps/desktop-e2e/project.json') } },
      'ui-e2e': { name: 'ui-e2e', data: { targets: targetsOf('apps/ui-e2e/project.json') } },
    });
    expect(status, stderr).toBe(0);
    // The split rows run their files in the shadow lane; the whole suites still run every file, red ones included,
    // for an owner who dispatches the nightly to prove a fix.
    expect(labels).toContain('desktop-e2e test:e2e');
    expect(labels).toContain('ui-e2e test:e2e:browser-host');
    for (const row of [
      'desktop-e2e test:e2e:onboarding',
      'desktop-e2e test:e2e:project-quit',
      'desktop-e2e test:e2e:shared-folder',
      'ui-e2e test:e2e:browser-host-isolated-workspace',
      'ui-e2e test:e2e:browser-agent-host-1',
      'ui-e2e test:e2e:browser-agent-host-2',
      'ui-e2e test:e2e:browser-agent-host-3',
    ]) {
      expect(labels, row).not.toContain(row);
    }
    // Ring 2 (WP5): the red and slow DC-27 rows run here, each as its own job, out of the shadow lane.
    for (const row of [
      'desktop-e2e test:e2e:chat',
      'desktop-e2e test:e2e:project-recovery',
      'desktop-e2e test:e2e:project-workbench',
      'desktop-e2e test:e2e:print',
      'desktop-e2e test:e2e:reattach',
      'desktop-e2e test:e2e:two-client-live',
      'desktop-e2e test:e2e:two-client-continue',
      'desktop-e2e test:e2e:two-client-browser',
      'desktop-e2e test:e2e:sync-refusals',
      'ui-e2e test:e2e:browser-host-chat',
    ]) {
      expect(labels, row).toContain(row);
    }
  });

  it('should run ui test:e2e in one place, its merge-queue row, never the nightly (global review ruling 7)', () => {
    const uiProject = JSON.parse(read('apps/ui/project.json')) as {
      readonly targets: Record<string, { readonly metadata?: { readonly shards?: number } }>;
    };
    // One unsharded row: the e2e-queue plan refuses a suite that declares shards.
    expect(uiProject.targets['test:e2e']?.metadata?.shards).toBeUndefined();
    const { status, stderr, labels } = planNightly({ ui: { name: 'ui', data: { targets: uiProject.targets } } });
    expect(status, stderr).toBe(0);
    expect(labels).not.toContain('ui test:e2e');
  });

  it('should fail the plan when a job-per-dependency aggregate names no target of its project', () => {
    for (const dependsOn of [[], ['test:e2e:missing'], [{ projects: ['ui'], target: 'build' }]]) {
      const { status, stderr } = planNightly({
        viewer: {
          name: 'viewer',
          data: { targets: { 'test:e2e': target({ dependsOn, metadata: { jobPerDependency: true } }) } },
        },
      });
      expect(status, JSON.stringify(dependsOn)).not.toBe(0);
      expect(stderr).toContain('viewer:test:e2e runs a job per dependency');
    }
  });

  it('should run the timing-budget specs only as the ring-2 nightly row, never in the test:e2e shards (D-DC17)', () => {
    const script = nightly.jobs['plan']?.steps?.find((candidate) => candidate.id === 'suites')?.run ?? '';
    const listed = /for target in ([^;]+); do/u.exec(script)?.[1]?.split(/\s+/u) ?? [];
    expect(listed).toContain('test:e2e');
    expect(listed).toContain('test:e2e:nightly');
    expect(listed).not.toContain('test:e2e:timing-budgets');
    // `test:e2e` (the nightly's sharded suite) admits none of them: only TAU_E2E_TIMING_BUDGET_SPECS=true does.
    const config = read('apps/ui-e2e/vitest.config.ts');
    expect(config).toMatch(/TAU_E2E_TIMING_BUDGET_SPECS'\] === 'true' \? \[\] : timingBudgetSpecs/u);
    const suite = (
      JSON.parse(read('apps/ui-e2e/project.json')) as {
        readonly targets: Record<string, { readonly options?: { readonly env?: Record<string, string> } }>;
      }
    ).targets['test:e2e'];
    expect(suite?.options?.env?.['TAU_E2E_TIMING_BUDGET_SPECS']).toBeUndefined();
  });

  it('should run a test:e2e:nightly suite even when a queue or shadow list names it, once, with its shards and samples', () => {
    const { status, stderr, labels } = planNightly({
      'ui-e2e': {
        name: 'ui-e2e',
        data: {
          targets: {
            'test:e2e:nightly': target({
              dependsOn: ['test:e2e:fs', 'test:e2e:timing'],
              metadata: { jobPerDependency: true },
            }),
            'test:e2e:fs': target(),
            'test:e2e:timing': target({ metadata: { shards: 2, samples: 3 } }),
            'test:e2e:filesystem-scenarios': target(),
            'test:e2e:queue': target({
              dependsOn: ['test:e2e:fs', 'test:e2e:filesystem-scenarios'],
            }),
          },
        },
      },
    });
    expect(status, stderr).toBe(0);
    // `test:e2e:fs` is a queue suite, run here on purpose; `test:e2e:filesystem-scenarios` is left to the queue.
    expect(labels).toEqual(['ui-e2e test:e2e:fs', 'ui-e2e test:e2e:timing 1/2', 'ui-e2e test:e2e:timing 2/2']);
    const script = nightly.jobs['plan']?.steps?.find((candidate) => candidate.id === 'suites')?.run ?? '';
    expect(script).toContain('samples: ($targets[.].metadata.samples // 1)');
  });

  it('should run no outside-state row nightly, whose home is the release gate (global review 2026-11-24, ruling 12)', () => {
    const jobs = Object.entries(nightly.jobs);
    const removed = new Set(['webgpu-hardware', 'desktop-e2e-live', 'live-github']);
    expect(jobs.map(([id]) => id).filter((id) => removed.has(id))).toEqual([]);
    const runs = jobs.flatMap(([, job]) => (job.steps ?? []).map((entry) => entry.run ?? ''));
    for (const target of ['test:e2e:webgpu', 'test:e2e:desktop:live', 'test:e2e:live:github']) {
      expect(
        runs.filter((run) => run.includes(target)),
        target,
      ).toEqual([]);
    }
  });
});
