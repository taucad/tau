/* eslint-disable @typescript-eslint/naming-convention -- Registry fixture surfaces use package export keys. */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';
import {
  collectModuleExportNames,
  collectArtifactImportRequirements,
  findOverrideIssues,
  findRegistryDependencyIssues,
  findUnavailableDependencies,
} from '#check-registry-dependencies.js';

const fixtureRoot = fileURLToPath(new URL('fixtures/registry-gate/', import.meta.url));
const repositoryRoot = fileURLToPath(new URL('../..', import.meta.url));

describe('Replicad registry aliases', () => {
  it('pins both forks through catalog aliases and catalog-routed overrides', async () => {
    const workspace = load(await readFile(join(repositoryRoot, 'pnpm-workspace.yaml'), 'utf8')) as {
      catalog?: Record<string, string>;
      overrides?: Record<string, string>;
    };
    const rootManifest = JSON.parse(await readFile(join(repositoryRoot, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
    };
    const replicadPluginManifest = JSON.parse(
      await readFile(join(repositoryRoot, 'packages/plugins/replicad/package.json'), 'utf8'),
    ) as { dependencies?: Record<string, string> };

    expect(workspace.catalog?.['replicad']).toBe('npm:@taulabs/replicad@1.2.1-taulabs.0');
    expect(workspace.catalog?.['replicad-opencascadejs']).toBe('npm:@taulabs/replicad-opencascadejs@1.2.1-taulabs.0');
    expect(workspace.overrides?.['replicad']).toBe('catalog:');
    expect(workspace.overrides?.['replicad-opencascadejs']).toBe('catalog:');
    expect(rootManifest.dependencies?.['replicad']).toBe('catalog:');
    expect(rootManifest.dependencies?.['replicad-opencascadejs']).toBe('catalog:');
    expect(replicadPluginManifest.dependencies?.['replicad']).toBe('catalog:');
    expect(replicadPluginManifest.dependencies?.['replicad-opencascadejs']).toBe('catalog:');
  });
});

describe('findOverrideIssues', () => {
  it('accepts every override the workspace pins today', async () => {
    const workspace = load(await readFile(join(repositoryRoot, 'pnpm-workspace.yaml'), 'utf8')) as {
      catalog?: Record<string, string>;
      overrides?: Record<string, string>;
    };

    expect(findOverrideIssues(workspace.overrides ?? {}, workspace.catalog ?? {})).toEqual([]);
  });

  it('resolves a parent-selector catalog override through the overridden package', () => {
    expect(findOverrideIssues({ 'parent>@scope/child': 'catalog:' }, { '@scope/child': '1.0.0' })).toEqual([]);
    expect(findOverrideIssues({ 'parent@1.0.0>child@>=1 <2': 'catalog:' }, { child: '1.2.0' })).toEqual([]);
    expect(findOverrideIssues({ 'child@>=1 <2': 'catalog:' }, { child: '1.2.0' })).toEqual([]);
  });

  it('rejects a link override and a catalog override that routes to a non-registry range', () => {
    expect(
      findOverrideIssues(
        { alias: 'npm:@fork/alias@1.2.3', linked: 'link:../linked', vendored: 'catalog:', zod: '^4.0.0' },
        { vendored: 'file:./vendor/vendored.tgz' },
      ),
    ).toEqual([
      'linked: link:../linked is not a registry specifier',
      'vendored: file:./vendor/vendored.tgz is not a registry specifier',
    ]);
  });

  it('rejects an override whose catalog entry is missing', () => {
    expect(findOverrideIssues({ absent: 'catalog:' }, {})).toEqual([
      'absent: catalog: does not resolve through the workspace catalog',
    ]);
  });
});

describe('findUnavailableDependencies', () => {
  it('reports every unavailable dependency without an allowlist', async () => {
    const unavailable = new Set([
      '@fixture/unavailable@0.1.0',
      'replicad@0.23.4-beta.2',
      'replicad-opencascadejs@0.23.0-beta.0',
    ]);
    const dependencies = Object.fromEntries([
      ['@fixture/unavailable', '0.1.0'],
      ['zod', '^4.0.0'],
      ['replicad', '0.23.4-beta.2'],
      ['replicad-opencascadejs', '0.23.0-beta.0'],
    ]);

    await expect(
      findUnavailableDependencies(dependencies, async (specifier) => !unavailable.has(specifier)),
    ).resolves.toEqual([...unavailable]);
  });

  it('catches missing subpaths, missing named exports, and private workspace transitives', async () => {
    const manifest = JSON.parse(await readFile(join(fixtureRoot, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>;
    };
    const privateTransitive = JSON.parse(
      await readFile(join(fixtureRoot, 'workspaces/private-transitive/package.json'), 'utf8'),
    ) as {
      name: string;
      private: boolean;
      dependencies: Record<string, string>;
    };
    const privateLeaf = JSON.parse(
      await readFile(join(fixtureRoot, 'workspaces/private-leaf/package.json'), 'utf8'),
    ) as { name: string; private: boolean; version: string };
    const requirements = collectArtifactImportRequirements(
      join(fixtureRoot, '../registry-gate-artifact'),
      Object.keys(manifest.dependencies),
    );
    const workspaceManifests = new Map<
      string,
      { dependencies?: Record<string, string>; private?: boolean; version?: string }
    >();
    workspaceManifests.set(privateTransitive.name, privateTransitive);
    workspaceManifests.set(privateLeaf.name, privateLeaf);

    await expect(findUnavailableDependencies(manifest.dependencies, async () => true)).resolves.toEqual([]);
    await expect(
      findRegistryDependencyIssues({
        dependencies: manifest.dependencies,
        requirements,
        workspaceManifests,
        exists: async () => true,
        inspect: async (specifier) => {
          if (specifier.startsWith('@fixture/missing-subpath@')) {
            return { subpaths: { '.': ['rootExport'] } };
          }
          if (specifier.startsWith('@fixture/missing-export@')) {
            return { subpaths: { '.': ['differentExport'] } };
          }
          return { subpaths: { '.': ['publicEntry'] } };
        },
      }),
    ).resolves.toEqual([
      '@fixture/missing-export@1.0.0: @fixture/missing-export is missing named export requiredExport',
      '@fixture/missing-subpath@1.0.0: @fixture/missing-subpath/bridge is not exported',
      '@fixture/private-transitive@1.0.0: dependency @fixture/private-leaf@1.0.0 is a private workspace package',
    ]);
  });

  describe('siblings provided by this release train', () => {
    const sibling = { private: false, version: '0.2.0' };
    const privateSibling = { private: true, version: '0.2.0' };
    const workspaceManifests = new Map([
      ['@fixture/sibling', sibling],
      ['@fixture/private-sibling', privateSibling],
    ]);
    const absentFromRegistry = { exists: async (): Promise<boolean> => false };
    const inspect = async (): Promise<{ subpaths: Record<string, readonly string[]> }> => {
      throw new Error('the registry copy of a train sibling must not be inspected');
    };

    it('accepts a publishable sibling pinned at the version this run publishes', async () => {
      await expect(
        findRegistryDependencyIssues({
          dependencies: { '@fixture/sibling': '0.2.0' },
          requirements: [
            { dependency: '@fixture/sibling', specifier: '@fixture/sibling', subpath: '.', names: ['anything'] },
          ],
          workspaceManifests,
          inspect,
          ...absentFromRegistry,
        }),
      ).resolves.toEqual([]);
    });

    it('blocks a publishable sibling pinned at a version the registry does not have', async () => {
      await expect(
        findRegistryDependencyIssues({
          dependencies: { '@fixture/sibling': '0.1.0' },
          requirements: [],
          workspaceManifests,
          inspect,
          ...absentFromRegistry,
        }),
      ).resolves.toEqual(['@fixture/sibling@0.1.0']);
    });

    it('blocks a private sibling even at its workspace version', async () => {
      await expect(
        findRegistryDependencyIssues({
          dependencies: { '@fixture/private-sibling': '0.2.0' },
          requirements: [],
          workspaceManifests,
          inspect,
          ...absentFromRegistry,
        }),
      ).resolves.toEqual(['@fixture/private-sibling@0.2.0']);
    });
  });
});

describe('collectModuleExportNames', () => {
  it('reads CommonJS object-literal exports and relative module.exports re-exports', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'tau-cjs-exports-'));
    try {
      await mkdir(join(directory, 'cjs'));
      await writeFile(
        join(directory, 'index.js'),
        "if (process.env.NODE_ENV === 'production') {\n  module.exports = require('./cjs/prod.js');\n} else {\n  module.exports = require('./cjs/prod');\n}\n",
      );
      await writeFile(
        join(directory, 'cjs/prod.js'),
        'exports.useState = () => {};\nexports.createElement = () => {};\n',
      );
      await writeFile(
        join(directory, 'semver.js'),
        "const satisfies = () => true;\nmodule.exports = { satisfies, 'valid': satisfies, parse: () => {} };\n",
      );

      expect(collectModuleExportNames(join(directory, 'index.js'))).toEqual(['createElement', 'useState']);
      expect(collectModuleExportNames(join(directory, 'semver.js'))).toEqual(['parse', 'satisfies', 'valid']);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('should report the packages a module re-exports with export *, beside its own names', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'tau-star-exports-'));
    try {
      await writeFile(join(directory, 'index.mjs'), "export * from 'dockview';\nexport * from './own.mjs';\n");
      await writeFile(
        join(directory, 'own.mjs'),
        "export * from '@scope/core/sub';\nexport const PaneviewReact = 1;\n",
      );
      const packageStars = new Set<string>();

      expect(collectModuleExportNames(join(directory, 'index.mjs'), new Set(), packageStars)).toEqual([
        'PaneviewReact',
      ]);
      expect([...packageStars].sort()).toEqual(['@scope/core/sub', 'dockview']);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
