import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

/* oxlint-disable no-restricted-imports -- the catalog the oracle covers, by path as the oracle reads it. */
// eslint-disable-next-line @nx/enforce-module-boundaries -- the catalog the oracle covers.
import { kernelConfigurations } from '../../libs/types/src/constants/kernel.constants.ts';
/* oxlint-enable no-restricted-imports */
import {
  createProject,
  deferredKernels,
  ecosystemKernels,
  fixturesDirectory,
  standaloneRows,
} from '#check-standalone-project.js';

describe('standalone-project oracle', () => {
  it('should have a row and a fixture for every template Tau creates, or name why it is deferred', () => {
    const kernels = kernelConfigurations.map(({ id }) => id).toSorted();
    const rows = Object.keys(standaloneRows).toSorted();

    expect([...rows, ...Object.keys(deferredKernels)].toSorted()).toEqual(kernels);
    expect(readdirSync(fixturesDirectory).toSorted()).toEqual(rows);
    for (const { id, mainFile } of kernelConfigurations.filter(({ id }) => rows.includes(id))) {
      expect(existsSync(join(fixturesDirectory, id, mainFile)), `${id}/${mainFile}`).toBe(true);
    }
  });

  it('should defer only a catalogue kernel without a row, with its reason', () => {
    expect(Object.keys(deferredKernels)).toEqual(['solidcraft', 'wgsl']);
    for (const [id, reason] of Object.entries(deferredKernels)) {
      expect(standaloneRows[id], id).toBeUndefined();
      expect(reason, id).toMatch(id === 'solidcraft' ? /beta/u : /exports no geometry/u);
    }
  });

  it('should install every row with its ecosystem tool only', () => {
    const tools: Record<string, readonly string[]> = {
      npm: ['npm'],
      pypi: ['uv'],
      nuget: ['dotnet'],
      none: [],
      kcl: [],
    };
    for (const { id, ecosystem } of kernelConfigurations.filter(({ id }) => !Object.hasOwn(deferredKernels, id))) {
      expect(
        standaloneRows[id]?.install.map(([tool]) => tool),
        id,
      ).toEqual(tools[ecosystem]);
    }
  });

  it('should group the catalog by ecosystem', () => {
    expect(ecosystemKernels('pypi')).toEqual(['build123d', 'smlibpy']);
    expect(ecosystemKernels('nuget')).toEqual(['picogk']);
    expect(ecosystemKernels('none')).toEqual(['openscad']);
    expect(ecosystemKernels('kcl')).toEqual(['zoo']);
    expect(ecosystemKernels('npm')).toEqual(
      expect.arrayContaining(['replicad', 'manifold', 'jscad', 'opencascadejs', 'picovoxel', 'smlib', 'tscircuit']),
    );
  });

  it('should declare native CAD runtimes and the exact circuit peers in created npm projects', () => {
    const directory = mkdtempSync(join(tmpdir(), 'tau-standalone-dependencies-'));
    try {
      const expected = {
        replicad: {
          replicad: 'npm:@taulabs/replicad@1.2.1-taulabs.2',
          'replicad-opencascadejs': 'npm:@taulabs/replicad-opencascadejs@1.2.1-taulabs.4',
        },
        opencascadejs: { libcascade: '3.1.0' },
        tscircuit: {
          '@tscircuit/core': '0.0.2509',
          '@tscircuit/capacity-autorouter': '0.0.1165',
          typescript: '5.9.3',
          '@tscircuit/soup-util': '0.0.41',
          earcut: '3.2.4',
        },
      };
      for (const [kernel, dependencies] of Object.entries(expected)) {
        const project = join(directory, kernel);
        createProject(kernel, project);
        const manifest = JSON.parse(readFileSync(join(project, 'package.json'), 'utf8')) as {
          dependencies: Record<string, string>;
        };
        expect(manifest.dependencies).toMatchObject(dependencies);
        for (const spec of Object.values(manifest.dependencies)) {
          expect(spec).toMatch(/^(?:npm:@[^@]+@)?\d+\.\d+\.\d+(?:-[\w.]+)?$/);
        }
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('should create the project with its ecosystem files, tau.json and the fixture model', () => {
    const directory = mkdtempSync(join(tmpdir(), 'tau-standalone-test-'));
    try {
      expect(createProject('build123d', join(directory, 'python'))).toBe('main.py');
      expect(readdirSync(join(directory, 'python')).toSorted()).toEqual([
        'main.py',
        'pylock.toml',
        'pyproject.toml',
        'tau.json',
        'uv.lock',
      ]);
      expect(createProject('picogk', join(directory, 'csharp'))).toBe('main.cs');
      expect(readdirSync(join(directory, 'csharp')).toSorted()).toEqual([
        'StandalonePicoGK.csproj',
        'main.cs',
        'packages.lock.json',
        'tau.json',
      ]);
      expect(createProject('jscad', join(directory, 'js'))).toBe('main.ts');
      expect(readdirSync(join(directory, 'js')).toSorted()).toEqual(['main.ts', 'package.json', 'run.mjs', 'tau.json']);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
