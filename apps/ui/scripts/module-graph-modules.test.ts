/**
 * The module records of a bundle's module graph (`tau-module-graph-*.json`), which the kernel asset index
 * (`kernel-asset-index.ts`, KA1) reads: each module's static and dynamic imports by index, and the emitted files its
 * rendered code names.
 */
import { describe, expect, it } from 'vitest';
import { moduleGraphModules } from '#scripts/module-graph-modules.js';

const root = '/repo/';
const normalize = (moduleId: string): string => (moduleId.startsWith(root) ? moduleId.slice(root.length) : moduleId);

const infos = new Map([
  [
    '/repo/packages/plugins/replicad/src/replicad.kernel.ts',
    { importedIds: ['/repo/packages/plugins/replicad/src/loader.ts'], dynamicallyImportedIds: ['/repo/lazy.ts'] },
  ],
  ['/repo/packages/plugins/replicad/src/loader.ts', { importedIds: ['external:node:fs'], dynamicallyImportedIds: [] }],
  ['/repo/lazy.ts', { importedIds: [], dynamicallyImportedIds: [] }],
]);

const build = (renderedCode: ReadonlyMap<string, string>) =>
  moduleGraphModules({
    moduleIds: [...infos.keys()].toReversed(),
    moduleInfo: (moduleId) => infos.get(moduleId),
    renderedCode,
    assetFileNames: ['assets/replicad_single-AbCd1234.wasm', 'assets/font-Zz9_yy00.ttf', 'assets/unused-QQQQQQQQ.bin'],
    resolveReference: (referenceId) => (referenceId === 'ref1' ? 'assets/font-Zz9_yy00.ttf' : undefined),
    normalize,
  });

describe('moduleGraphModules', () => {
  it('should list every module sorted by normalised id, with its imports as indices of that list', () => {
    const modules = build(new Map());
    expect(modules.map(({ id }) => id)).toEqual([
      'lazy.ts',
      'packages/plugins/replicad/src/loader.ts',
      'packages/plugins/replicad/src/replicad.kernel.ts',
    ]);
    expect(modules[2]).toMatchObject({ imports: [1], dynamicImports: [0] });
    // An import of a module outside the build (an external) has no index and is left out.
    expect(modules[1]).toMatchObject({ imports: [], dynamicImports: [] });
  });

  it('should name the emitted files a module renders, by literal name and by an unresolved asset placeholder', () => {
    const modules = build(
      new Map([
        [
          '/repo/packages/plugins/replicad/src/loader.ts',
          'const a = new URL("./replicad_single-AbCd1234.wasm", import.meta.url); const b = new URL("__TAUCAD_RUNTIME_ASSET__ref1__", import.meta.url);',
        ],
        ['/repo/lazy.ts', 'const c = "__VITE_ASSET__ref1__"; const d = "__VITE_ASSET__missing__";'],
      ]),
    );
    expect(modules.find(({ id }) => id.endsWith('loader.ts'))?.assets).toEqual([
      'assets/font-Zz9_yy00.ttf',
      'assets/replicad_single-AbCd1234.wasm',
    ]);
    expect(modules.find(({ id }) => id === 'lazy.ts')?.assets).toEqual(['assets/font-Zz9_yy00.ttf']);
    expect(modules.find(({ id }) => id.endsWith('kernel.ts'))?.assets).toEqual([]);
  });

  it('should resolve a placeholder whose reference id holds a double underscore or ends in an underscore', () => {
    const modules = moduleGraphModules({
      moduleIds: ['/repo/lazy.ts'],
      moduleInfo: () => ({ importedIds: [], dynamicallyImportedIds: [] }),
      renderedCode: new Map([
        ['/repo/lazy.ts', 'const a = "__VITE_ASSET__Ab__cd__"; const b = "__TAUCAD_RUNTIME_ASSET__ef___";'],
      ]),
      assetFileNames: ['assets/a-AAAAAAAA.wasm', 'assets/b-BBBBBBBB.wasm'],
      resolveReference: (referenceId) =>
        new Map([
          ['Ab__cd', 'assets/a-AAAAAAAA.wasm'],
          ['ef_', 'assets/b-BBBBBBBB.wasm'],
        ]).get(referenceId),
      normalize,
    });
    expect(modules[0]?.assets).toEqual(['assets/a-AAAAAAAA.wasm', 'assets/b-BBBBBBBB.wasm']);
  });

  it('should be stable whatever order the bundler lists its modules in', () => {
    const forward = moduleGraphModules({
      moduleIds: [...infos.keys()],
      moduleInfo: (moduleId) => infos.get(moduleId),
      renderedCode: new Map(),
      assetFileNames: [],
      resolveReference: () => undefined,
      normalize,
    });
    expect(JSON.stringify(forward)).toBe(JSON.stringify(build(new Map())));
  });
});
