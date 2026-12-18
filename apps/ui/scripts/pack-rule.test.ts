/**
 * The Index pack rule row (offline PWA blueprint revision 6, OW3), on fixture graphs and fixture indexes: the check's
 * definition ("held only by modelling-kernel code") on the five shapes it covers, and each of its failures forced red
 * by a fixture index on a fixture graph that fires it. The real build's positive assertions are the e2e suite's
 * (`apps/ui-e2e/src/service-worker.test.ts`), which reads the build.
 */
import { describe, expect, it } from 'vitest';
import type { ModuleGraphDocument } from '#scripts/kernel-asset-index.js';
import type { ModuleGraphModule } from '#scripts/module-graph-modules.js';
import { checkPackRule, defaultPackMapping, importKernels } from '#scripts/pack-rule.js';
import type { PackMapping, PackRuleInput } from '#scripts/pack-rule.js';
import { indexPackFiles, indexPackSet, isPackUrl } from '#scripts/precache-list.js';
import type { KernelAssetIndexMembership } from '#scripts/precache-list.js';

/** A module record: id, static imports, dynamic imports and the files it names. */
const moduleOf = (
  id: string,
  options: Readonly<{ imports?: number[]; dynamicImports?: number[]; assets?: string[] }> = {},
): ModuleGraphModule => ({
  id,
  imports: options.imports ?? [],
  dynamicImports: options.dynamicImports ?? [],
  assets: options.assets ?? [],
});

/** A bundle's graph: one chunk per module (named by `chunkNames`), and the wasm assets with their sources. */
const graphOf = (
  modules: readonly ModuleGraphModule[],
  chunkNames: readonly string[],
  assets: ReadonlyArray<readonly [fileName: string, sourcePath: string]> = [],
): ModuleGraphDocument => ({
  chunks: modules.map((module, index) => ({
    fileName: chunkNames[index] ?? `assets/chunk${String(index)}-AAAAAAAA.js`,
    moduleIds: [module.id],
  })),
  // Every file a module names is an emitted asset of the bundle, with its recorded source where the fixture gives one.
  assets: [...new Set(modules.flatMap((module) => module.assets))].map((fileName) => ({
    fileName,
    sourcePath: assets.find(([named]) => named === fileName)?.[1] ?? '',
  })) as ModuleGraphDocument['assets'],
  modules,
});

/** An index whose packs list the given files. */
const indexOf = (packs: Readonly<Record<string, readonly string[]>>): KernelAssetIndexMembership => ({
  packs: Object.fromEntries(
    Object.entries(packs).map(([id, urls]) => [id, { variants: [{ files: urls.map((url) => ({ url })) }] }]),
  ),
});

const runtimeWorker = 'apps/ui/app/workers/runtime.worker.ts';
const occtCopy = 'packages/plugins/brep/src/wasm/occt-import-js.wasm';

/** The files of a fixture: every chunk, every named asset and every listed asset. */
const filesOf = (graphs: readonly ModuleGraphDocument[], extra: readonly string[] = []): string[] => [
  ...new Set([
    ...graphs.flatMap((graph) => [
      ...graph.chunks.map(({ fileName }) => fileName),
      ...(graph.assets ?? []).map(({ fileName }) => fileName),
      ...(graph.modules ?? []).flatMap((module) => module.assets),
    ]),
    ...extra,
  ]),
];

const check = (input: Omit<PackRuleInput, 'files'> & { files?: readonly string[] }) =>
  checkPackRule({ ...input, files: input.files ?? filesOf(input.graphs) });

/* The plugin names it: opencascade's, replicad's and picovoxel's shape. */
const pluginNamesIt = graphOf(
  [
    moduleOf(runtimeWorker, { dynamicImports: [1] }),
    moduleOf('packages/plugins/opencascade/src/opencascade.kernel.ts', {
      assets: ['assets/opencascade_single-AAAAAAAA.wasm'],
    }),
  ],
  ['assets/runtime.worker-AAAAAAAA.js', 'assets/opencascade-AAAAAAAA.js'],
);

/* A separate npm package names it: smlib's plugin module dynamically imports a package whose module names the wasm. */
const separatePackage = graphOf(
  [
    moduleOf(runtimeWorker, { dynamicImports: [1] }),
    moduleOf('packages/plugins/smlib/src/smlib.kernel.ts', { dynamicImports: [2] }),
    moduleOf('node_modules/@classcad/smlibwasm/index.js', { assets: ['assets/smlibwasm-AAAAAAAA.wasm'] }),
  ],
  ['assets/runtime.worker-AAAAAAAA.js', 'assets/smlib-AAAAAAAA.js', 'assets/smlibwasm-glue-AAAAAAAA.js'],
);

/*
 * A carried chain: the kernel's chunk's built text names a supervisor bundle, whose built text names a worker bundle
 * whose module names the wasm; no module record names either entry.
 */
const carriedHost = graphOf(
  [moduleOf(runtimeWorker, { dynamicImports: [1] }), moduleOf('packages/plugins/smlib/src/smlib.kernel.ts')],
  ['assets/runtime.worker-AAAAAAAA.js', 'assets/smlib-AAAAAAAA.js'],
);
const supervisor = graphOf([moduleOf('node_modules/@classcad/smlib/supervisor.js')], ['assets/supervisor-BBBBBBBB.js']);
const defeature = graphOf(
  [moduleOf('node_modules/@classcad/smlib/defeature.js', { assets: ['assets/smlibwasm-CCCCCCCC.wasm'] })],
  ['assets/defeature.worker-DDDDDDDD.js'],
);
const carriedText: Readonly<Record<string, string>> = {
  'assets/smlib-AAAAAAAA.js': 'new Worker(new URL("./supervisor-BBBBBBBB.js", import.meta.url))',
  'assets/supervisor-BBBBBBBB.js': 'new Worker(new URL("./defeature.worker-DDDDDDDD.js", import.meta.url))',
};
const carriedChain = [carriedHost, supervisor, defeature];

/* A bundle started from two packs: a worker both a kernel's chunk and a host chunk start. */
const twoStarterHost = graphOf(
  [moduleOf(runtimeWorker, { dynamicImports: [1] }), moduleOf('packages/plugins/smlib/src/smlib.kernel.ts')],
  ['assets/runtime.worker-AAAAAAAA.js', 'assets/smlib-AAAAAAAA.js'],
);
const sharedWorker = graphOf(
  [moduleOf('node_modules/shared-tool/worker.js', { assets: ['assets/shared_tool-EEEEEEEE.wasm'] })],
  ['assets/shared.worker-FFFFFFFF.js'],
);
const twoStarterText: Readonly<Record<string, string>> = {
  'assets/smlib-AAAAAAAA.js': 'new Worker("./shared.worker-FFFFFFFF.js")',
  'assets/runtime.worker-AAAAAAAA.js': 'new Worker("./shared.worker-FFFFFFFF.js")',
};

/* A surface: a page-like bundle with no kernel entry that nothing classed starts, whose module only zoo owns. */
const zooHost = graphOf(
  [
    moduleOf(runtimeWorker, { dynamicImports: [1] }),
    moduleOf('packages/plugins/zoo/src/zoo.kernel.ts', { assets: ['assets/kcl_wasm_lib_bg-GGGGGGGG.wasm'] }),
  ],
  ['assets/runtime.worker-AAAAAAAA.js', 'assets/zoo-AAAAAAAA.js'],
);
const languageService = graphOf(
  [moduleOf('packages/plugins/zoo/src/kcl-lsp.ts', { assets: ['assets/kcl_wasm_lib_bg-GGGGGGGG.wasm'] })],
  ['assets/kcl-lsp-worker-HHHHHHHH.js'],
);

describe('the pack rule: the definition on its five shapes (OW3)', () => {
  it('should make a pack of a wasm the plugin names', () => {
    const report = check({
      graphs: [pluginNamesIt],
      index: indexOf({ opencascade: ['/assets/opencascade_single-AAAAAAAA.wasm'] }),
    });
    expect([...report.definitionPacks]).toStrictEqual([['/assets/opencascade_single-AAAAAAAA.wasm', 'opencascade']]);
    expect(report.problems).toStrictEqual([]);
  });

  it('should make a pack of a wasm a separate npm package names, which only the kernel reaches', () => {
    const report = check({ graphs: [separatePackage], index: indexOf({ smlib: ['/assets/smlibwasm-AAAAAAAA.wasm'] }) });
    expect([...report.definitionPacks]).toStrictEqual([['/assets/smlibwasm-AAAAAAAA.wasm', 'smlib']]);
    expect(report.problems).toStrictEqual([]);
  });

  it('should make a pack of a wasm at the end of a carried chain, read through the built text', () => {
    const report = check({
      graphs: carriedChain,
      index: indexOf({ smlib: ['/assets/smlibwasm-CCCCCCCC.wasm'] }),
      readText: (path) => carriedText[path],
    });
    expect([...report.definitionPacks]).toStrictEqual([['/assets/smlibwasm-CCCCCCCC.wasm', 'smlib']]);
    expect(report.problems).toStrictEqual([]);
  });

  it('should make tool wasm (S4) of a wasm a bundle started from two packs names', () => {
    const report = check({
      graphs: [twoStarterHost, sharedWorker],
      index: indexOf({ core: ['/assets/shared_tool-EEEEEEEE.wasm'] }),
      readText: (path) => twoStarterText[path],
    });
    expect([...report.definitionPacks]).toStrictEqual([]);
    expect(report.problems).toStrictEqual([]);
    // The control: started from the kernel's chunk alone, the same worker's wasm is the kernel's.
    const kernelOnly = check({
      graphs: [twoStarterHost, sharedWorker],
      index: indexOf({ smlib: ['/assets/shared_tool-EEEEEEEE.wasm'] }),
      readText: (path) => (path === 'assets/smlib-AAAAAAAA.js' ? twoStarterText[path] : undefined),
    });
    expect([...kernelOnly.definitionPacks]).toStrictEqual([['/assets/shared_tool-EEEEEEEE.wasm', 'smlib']]);
  });

  it("should make tool wasm (S4) of a wasm a surface's module names, though only that kernel owns it", () => {
    const report = check({
      graphs: [zooHost, languageService],
      index: indexOf({ core: ['/assets/kcl_wasm_lib_bg-GGGGGGGG.wasm'] }),
    });
    expect([...report.definitionPacks]).toStrictEqual([]);
    expect(report.problems).toStrictEqual([]);
    // The control: without the surface, zoo's own naming makes it zoo's pack.
    expect([
      ...check({ graphs: [zooHost], index: indexOf({ zoo: ['/assets/kcl_wasm_lib_bg-GGGGGGGG.wasm'] }) })
        .definitionPacks,
    ]).toStrictEqual([['/assets/kcl_wasm_lib_bg-GGGGGGGG.wasm', 'zoo']]);
  });
});

describe('the pack rule: each failure forced red (OW3)', () => {
  it("should fail an import kernel's pack: the pack name, the false pack and the import-kernel guard", () => {
    const brepHost = graphOf(
      [
        moduleOf(runtimeWorker, { dynamicImports: [1] }),
        moduleOf('packages/plugins/brep/src/brep.kernel.ts', { assets: ['assets/occt-import-js-IIIIIIII.wasm'] }),
      ],
      ['assets/runtime.worker-AAAAAAAA.js', 'assets/brep-AAAAAAAA.js'],
      [['assets/occt-import-js-IIIIIIII.wasm', occtCopy]],
    );
    expect(
      check({ graphs: [brepHost], index: indexOf({ brep: ['/assets/occt-import-js-IIIIIIII.wasm'] }) }).problems,
    ).toStrictEqual([
      expect.stringContaining(
        'occt-import-js-IIIIIIII.wasm is a pack by the index, but it is not held only by modelling-kernel code',
      ),
      "pack rule: /assets/occt-import-js-IIIIIIII.wasm is occt-import, an import kernel's wasm, but the index makes it a pack (import-kernel guard)",
      'pack rule: the index names a pack brep, which is not a modelling kernel',
    ]);
  });

  it('should fail a non-disjoint index', () => {
    const gltfHost = graphOf(
      [
        moduleOf(runtimeWorker, { dynamicImports: [1, 2] }),
        moduleOf('packages/plugins/gltf/src/gltf.kernel.ts', { assets: ['assets/draco_decoder-JJJJJJJJ.wasm'] }),
        moduleOf('packages/plugins/opencascade/src/opencascade.kernel.ts'),
      ],
      ['assets/runtime.worker-AAAAAAAA.js', 'assets/gltf-AAAAAAAA.js', 'assets/opencascade-AAAAAAAA.js'],
    );
    expect(
      check({
        graphs: [gltfHost],
        index: indexOf({
          core: ['/assets/draco_decoder-JJJJJJJJ.wasm'],
          opencascade: ['/assets/draco_decoder-JJJJJJJJ.wasm'],
        }),
      }).problems,
    ).toStrictEqual([
      'pack rule: /assets/draco_decoder-JJJJJJJJ.wasm is listed in more than one pack (core, opencascade)',
    ]);
  });

  it("should fail another surface's naming missed: the KCL wasm in zoo's pack while a language service names it", () => {
    expect(
      check({ graphs: [zooHost, languageService], index: indexOf({ zoo: ['/assets/kcl_wasm_lib_bg-GGGGGGGG.wasm'] }) })
        .problems,
    ).toStrictEqual([
      expect.stringMatching(/kcl_wasm_lib_bg-GGGGGGGG\.wasm is a pack by the index, but .*\(false pack\)$/u),
    ]);
  });

  it('should fire the import-kernel guard alone when ownership calls occt-import a modelling kernel’s', () => {
    const occtHost = graphOf(
      [
        moduleOf(runtimeWorker, { dynamicImports: [1] }),
        moduleOf('packages/plugins/opencascade/src/opencascade.kernel.ts', {
          assets: ['assets/occt-import-js-IIIIIIII.wasm'],
        }),
      ],
      ['assets/runtime.worker-AAAAAAAA.js', 'assets/opencascade-AAAAAAAA.js'],
      [['assets/occt-import-js-IIIIIIII.wasm', occtCopy]],
    );
    const { problems } = check({
      graphs: [occtHost],
      index: indexOf({ opencascade: ['/assets/occt-import-js-IIIIIIII.wasm'] }),
    });
    expect(problems.length).toBeGreaterThan(0);
    expect(problems.every((problem) => problem.endsWith('(import-kernel guard)'))).toBe(true);
  });

  it('should fail a carried wasm the index missed, as a generator blind to the built text would', () => {
    expect(
      check({ graphs: carriedChain, index: indexOf({ smlib: [] }), readText: (path) => carriedText[path] }).problems,
    ).toStrictEqual([
      "pack rule: /assets/smlibwasm-CCCCCCCC.wasm is held only by smlib's code, a modelling kernel, but the index does not make it a pack (missed pack)",
    ]);
  });

  it('should fail a non-wasm pack: a mapping without its wasm restriction', () => {
    const allFiles: PackMapping = (index, files) =>
      new Set([
        ...Object.keys(index?.packs ?? {})
          .filter((id) => id !== 'core')
          .flatMap((id) => (index === undefined ? [] : [...indexPackFiles(index, id)])),
        ...defaultPackMapping(index, files),
      ]);
    expect(
      check({
        graphs: [pluginNamesIt],
        index: indexOf({
          opencascade: ['/assets/opencascade_single-AAAAAAAA.wasm', '/assets/opencascade-AAAAAAAA.js'],
        }),
        mapping: allFiles,
      }).problems,
    ).toStrictEqual(['pack rule: /assets/opencascade-AAAAAAAA.js is not wasm, but the mapping makes it a pack']);
  });

  it('should name the reason "no modelling kernel\'s code names it"', () => {
    const unreached = graphOf(
      [
        moduleOf(runtimeWorker, { dynamicImports: [1] }),
        moduleOf('packages/plugins/smlib/src/smlib.kernel.ts'),
        moduleOf('node_modules/@classcad/smlibwasm/index.js', { assets: ['assets/smlibwasm-AAAAAAAA.wasm'] }),
      ],
      ['assets/runtime.worker-AAAAAAAA.js', 'assets/smlib-AAAAAAAA.js', 'assets/smlibwasm-glue-AAAAAAAA.js'],
    );
    expect(
      check({ graphs: [unreached], index: indexOf({ smlib: ['/assets/smlibwasm-AAAAAAAA.wasm'] }) }).problems,
    ).toStrictEqual([
      "pack rule: /assets/smlibwasm-AAAAAAAA.wasm is a pack by the index, but it is not held only by modelling-kernel code: no modelling kernel's code names it (false pack)",
    ]);
  });

  it('should name the reason "the code of two modelling kernels names it"', () => {
    const shared = graphOf(
      [
        moduleOf(runtimeWorker, { dynamicImports: [1, 2] }),
        moduleOf('packages/plugins/replicad/src/replicad.kernel.ts', { imports: [3] }),
        moduleOf('packages/plugins/opencascade/src/opencascade.kernel.ts', { imports: [3] }),
        moduleOf('node_modules/shared-occt/index.js', { assets: ['assets/shared_occt-KKKKKKKK.wasm'] }),
      ],
      [
        'assets/runtime.worker-AAAAAAAA.js',
        'assets/replicad-AAAAAAAA.js',
        'assets/opencascade-AAAAAAAA.js',
        'assets/shared-occt-AAAAAAAA.js',
      ],
    );
    expect(
      check({ graphs: [shared], index: indexOf({ replicad: ['/assets/shared_occt-KKKKKKKK.wasm'] }) }).problems,
    ).toStrictEqual([
      'pack rule: /assets/shared_occt-KKKKKKKK.wasm is a pack by the index, but it is not held only by modelling-kernel code: the code of two modelling kernels names it (opencascade, replicad) (false pack)',
    ]);
  });

  it("should fail when the check's built-text reader is withheld: the carried wasm is then S4", () => {
    expect(
      check({ graphs: carriedChain, index: indexOf({ smlib: ['/assets/smlibwasm-CCCCCCCC.wasm'] }) }).problems,
    ).toStrictEqual([
      "pack rule: /assets/smlibwasm-CCCCCCCC.wasm is a pack by the index, but it is not held only by modelling-kernel code: no modelling kernel's code names it (false pack)",
    ]);
  });

  it('should fire the Draco matcher alone on a wasm recorded under draco3dgltf in a modelling kernel’s pack', () => {
    const dracoHost = graphOf(
      [
        moduleOf(runtimeWorker, { dynamicImports: [1] }),
        moduleOf('packages/plugins/opencascade/src/opencascade.kernel.ts', {
          assets: ['assets/draco_decoder-JJJJJJJJ.wasm'],
        }),
      ],
      ['assets/runtime.worker-AAAAAAAA.js', 'assets/opencascade-AAAAAAAA.js'],
      [
        [
          'assets/draco_decoder-JJJJJJJJ.wasm',
          'node_modules/.pnpm/draco3dgltf@1.5.7/node_modules/draco3dgltf/draco_decoder_gltf.wasm',
        ],
      ],
    );
    const { problems } = check({
      graphs: [dracoHost],
      index: indexOf({ opencascade: ['/assets/draco_decoder-JJJJJJJJ.wasm'] }),
    });
    expect(problems.length).toBeGreaterThan(0);
    expect(
      problems.every(
        (problem) => problem.includes('is Draco, an import kernel') && problem.endsWith('(import-kernel guard)'),
      ),
    ).toBe(true);
  });

  it('should fire the guard when the import-kernel list leaves out assimp', () => {
    const assimpHost = graphOf(
      [
        moduleOf(runtimeWorker, { dynamicImports: [1] }),
        moduleOf('packages/plugins/assimp/src/assimp.kernel.ts', { assets: ['assets/libassimp-LLLLLLLL.wasm'] }),
      ],
      ['assets/runtime.worker-AAAAAAAA.js', 'assets/assimp-AAAAAAAA.js'],
      [
        [
          'assets/libassimp-LLLLLLLL.wasm',
          'node_modules/.pnpm/libassimp@0.5.0/node_modules/libassimp/dist/libassimp.wasm',
        ],
      ],
    );
    const { problems } = check({
      graphs: [assimpHost],
      index: indexOf({ assimp: ['/assets/libassimp-LLLLLLLL.wasm'] }),
      importKernels: importKernels.filter((kernel) => kernel !== 'assimp'),
    });
    expect(problems.length).toBeGreaterThan(0);
    expect(
      problems.every((problem) => problem.includes('is libassimp') && problem.endsWith('(import-kernel guard)')),
    ).toBe(true);
  });

  it('should fail the C# guard: a mapping that applies the index to csharp-language files', () => {
    const indexOnly: PackMapping = (index) => indexPackSet(index);
    const csharp = 'csharp-language/abc/_framework/dotnet.native.wasm';
    expect(
      check({
        graphs: [pluginNamesIt],
        index: indexOf({ opencascade: ['/assets/opencascade_single-AAAAAAAA.wasm'] }),
        files: [...filesOf([pluginNamesIt]), csharp],
        mapping: indexOnly,
        catalogue: new Set([`/${csharp}`]),
      }).problems,
    ).toStrictEqual([
      `pack rule: /${csharp} is a file of the C# bundle, which is a pack, but the mapping does not make it one`,
      `pack rule: /${csharp} is a file of the C# bundle, which is a pack, but the catalogue holds it`,
    ]);
    expect(isPackUrl(`/${csharp}`)).toBe(true);
  });
});
