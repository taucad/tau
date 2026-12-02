import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { bundledDeclarationProjects } from '@taucad/nx/bundled-declarations';
import { workspace } from '@taucad/nx';
import { describe, expect, it } from 'vitest';

/*
 * A publishable package's build mirrors the declarations of every private library in its closure into its `dist`
 * (`assembleBundledDeclarations`), and skips one whose `dist` is missing, which leaves a `@taucad/<library>` specifier
 * that no consumer can resolve (pkgcheck's `tau-bundled-artifact` and `tau-strict-consumer-types`). The owner's `^build`
 * reaches only the libraries it lists, so each private library's build waits for the private libraries it depends on
 * (`tools/tsdown.plugin.ts`). This holds that, for every publishable package, the build task graph reaches the build of
 * each library in its declaration closure.
 */

const root = resolve(import.meta.dirname, '../..');

type TaskGraph = { readonly tasks: { readonly dependencies: Record<string, ReadonlyArray<{ readonly id: string }>> } };

/** The task graph of every project's build, as Nx computes it. */
const buildTaskGraph = (): TaskGraph => {
  const directory = mkdtempSync(join(tmpdir(), 'bundled-library-builds-'));
  try {
    const file = join(directory, 'graph.json');
    const environment: NodeJS.ProcessEnv = { ...process.env };
    environment['NX_DAEMON'] = 'false';
    const result = spawnSync('pnpm', ['nx', 'run-many', '-t', 'build', `--graph=${file}`], {
      cwd: root,
      encoding: 'utf8',
      env: environment,
    });
    expect(result.status, result.stderr).toBe(0);
    return JSON.parse(readFileSync(file, 'utf8')) as TaskGraph;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
};

/** The tasks `task` waits for, transitively. */
const reachedTasks = (graph: TaskGraph, task: string): Set<string> => {
  const seen = new Set<string>();
  const pending = [task];
  for (let current = pending.pop(); current !== undefined; current = pending.pop()) {
    for (const { id: next } of graph.tasks.dependencies[current] ?? []) {
      if (!seen.has(next)) {
        seen.add(next);
        pending.push(next);
      }
    }
  }
  return seen;
};

describe('bundled private-library builds', () => {
  it(
    'should build every private library a publishable package mirrors declarations from before the package',
    { timeout: 300_000 },
    async () => {
      const workspaceValue = await workspace({ fresh: true });
      const graph = buildTaskGraph();
      const missing = workspaceValue.projects
        .filter((project) => project.manifest?.private !== true && `${project.name}:build` in graph.tasks.dependencies)
        .flatMap((owner) => {
          const reached = reachedTasks(graph, `${owner.name}:build`);
          return bundledDeclarationProjects(workspaceValue, owner.name)
            .filter(({ project }) => existsSync(join(root, project.root, 'tsdown.config.ts')))
            .filter(({ project }) => !reached.has(`${project.name}:build`))
            .map(({ project }) => `${owner.name} does not wait for ${project.name}:build`);
        });
      expect(missing).toEqual([]);
    },
  );
});
