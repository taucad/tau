/**
 * The kernel asset index (kernel asset delivery blueprint KA1, `tau-kernel-assets.json`) is a projection of the
 * build's module graphs and asset receipt: each browser kernel's pack is the files only that kernel's modules reach,
 * and the core pack is every other file the kernel host bundles hold.
 */
import { describe, expect, it } from 'vitest';
import {
  buildKernelAssetIndex,
  kernelAssetIndexFile,
  kernelAssetIndexSchema,
  kernelPluginOf,
} from '#scripts/kernel-asset-index.js';
import type { KernelAssetIndexInput, ModuleGraphDocument } from '#scripts/kernel-asset-index.js';

type ModuleSpec = Readonly<{ id: string; imports?: string[]; dynamicImports?: string[]; assets?: string[] }>;

/** A module graph from readable module specs: imports by id, turned into the indices the graph records. */
const graph = (
  chunks: ReadonlyArray<Readonly<{ fileName: string; moduleIds: string[] }>>,
  modules: readonly ModuleSpec[],
  assets: readonly string[],
): ModuleGraphDocument => {
  const ids = modules.map(({ id }) => id);
  const index = (id: string): number => {
    const found = ids.indexOf(id);
    if (found === -1) {
      throw new Error(`unknown module ${id}`);
    }
    return found;
  };
  return {
    chunks: chunks.map((chunk) => ({ ...chunk, imports: [] })),
    assets: assets.map((fileName) => ({ fileName, sourcePath: '' })),
    modules: modules.map((module) => ({
      id: module.id,
      imports: (module.imports ?? []).map((id) => index(id)),
      dynamicImports: (module.dynamicImports ?? []).map((id) => index(id)),
      assets: module.assets ?? [],
    })),
  };
};

/*
 * The runtime worker bundle: its entry statically imports every plugin, as `ui-runtime.definition.ts` does. Replicad
 * loads a threaded and an unthreaded wasm through its own chunk and reaches its npm library dynamically; manifold and
 * the slicer transcoder share `manifold-3d` and its wasm; esbuild is a bundler, so its wasm is core.
 */
const runtimeGraph = graph(
  [
    {
      fileName: 'assets/runtime.worker-AAAAAAAA.js',
      moduleIds: [
        'apps/ui/app/workers/runtime.worker.ts',
        'packages/runtime/src/worker.ts',
        'packages/plugins/replicad/src/replicad.kernel.ts',
        'packages/plugins/manifold/src/manifold.kernel.ts',
        'packages/plugins/slicer/src/index.ts',
        'packages/plugins/esbuild/src/index.ts',
      ],
    },
    { fileName: 'assets/replicad-BBBBBBBB.js', moduleIds: ['node_modules/replicad/dist/replicad.js'] },
    {
      fileName: 'assets/init.multi-CCCCCCCC.js',
      moduleIds: ['packages/plugins/replicad/src/replicad-wasm-multi-loader.ts'],
    },
    { fileName: 'assets/manifold-DDDDDDDD.js', moduleIds: ['node_modules/manifold-3d/manifold.js'] },
    { fileName: 'assets/shared-EEEEEEEE.js', moduleIds: ['libs/utils/src/index.ts'] },
  ],
  [
    {
      id: 'apps/ui/app/workers/runtime.worker.ts',
      imports: [
        'packages/runtime/src/worker.ts',
        'packages/plugins/replicad/src/replicad.kernel.ts',
        'packages/plugins/manifold/src/manifold.kernel.ts',
        'packages/plugins/slicer/src/index.ts',
        'packages/plugins/esbuild/src/index.ts',
      ],
    },
    { id: 'packages/runtime/src/worker.ts', imports: ['libs/utils/src/index.ts'] },
    { id: 'libs/utils/src/index.ts' },
    {
      id: 'packages/plugins/replicad/src/replicad.kernel.ts',
      imports: ['libs/utils/src/index.ts'],
      dynamicImports: [
        'packages/plugins/replicad/src/replicad-wasm-multi-loader.ts',
        'node_modules/replicad/dist/replicad.js',
      ],
      assets: ['assets/replicad_single-FFFFFFFF.wasm'],
    },
    {
      id: 'packages/plugins/replicad/src/replicad-wasm-multi-loader.ts',
      assets: ['assets/replicad_multi-GGGGGGGG.wasm'],
    },
    { id: 'node_modules/replicad/dist/replicad.js', assets: ['assets/font-HHHHHHHH.ttf'] },
    {
      id: 'packages/plugins/manifold/src/manifold.kernel.ts',
      dynamicImports: ['node_modules/manifold-3d/manifold.js'],
    },
    { id: 'packages/plugins/slicer/src/index.ts', dynamicImports: ['node_modules/manifold-3d/manifold.js'] },
    { id: 'node_modules/manifold-3d/manifold.js', assets: ['assets/manifold-IIIIIIII.wasm'] },
    { id: 'packages/plugins/esbuild/src/index.ts', assets: ['assets/esbuild-JJJJJJJJ.wasm'] },
  ],
  [
    'assets/replicad_single-FFFFFFFF.wasm',
    'assets/replicad_multi-GGGGGGGG.wasm',
    'assets/font-HHHHHHHH.ttf',
    'assets/manifold-IIIIIIII.wasm',
    'assets/esbuild-JJJJJJJJ.wasm',
    'assets/replicad-BBBBBBBB.js.map',
  ],
);

/** A tool worker that loads replicad's font too: a file any non-kernel module names is core. */
const toolGraph = graph(
  [{ fileName: 'assets/tool.worker-KKKKKKKK.js', moduleIds: ['apps/ui/app/workers/tool.worker.ts'] }],
  [{ id: 'apps/ui/app/workers/tool.worker.ts', assets: ['assets/font-HHHHHHHH.ttf'] }],
  ['assets/font-HHHHHHHH.ttf'],
);

const receiptFiles = [
  'assets/runtime.worker-AAAAAAAA.js',
  'assets/replicad-BBBBBBBB.js',
  'assets/init.multi-CCCCCCCC.js',
  'assets/manifold-DDDDDDDD.js',
  'assets/shared-EEEEEEEE.js',
  'assets/replicad_single-FFFFFFFF.wasm',
  'assets/replicad_multi-GGGGGGGG.wasm',
  'assets/font-HHHHHHHH.ttf',
  'assets/manifold-IIIIIIII.wasm',
  'assets/esbuild-JJJJJJJJ.wasm',
  'assets/tool.worker-KKKKKKKK.js',
];

const input = (graphs: KernelAssetIndexInput['graphs'] = [runtimeGraph, toolGraph]): KernelAssetIndexInput => ({
  graphs,
  kernelPlugins: new Set(['replicad', 'manifold']),
  receipt: new Map(
    receiptFiles.map((path, index) => [path, { bytes: (index + 1) * 100, integrity: `sha384-${String(index)}` }]),
  ),
});

const urlsOf = (files: ReadonlyArray<{ url: string }>): string[] => files.map(({ url }) => url);

describe('kernelPluginOf', () => {
  it('should name the plugin package a module belongs to', () => {
    expect(kernelPluginOf('packages/plugins/replicad/src/replicad.kernel.ts')).toBe('replicad');
    expect(kernelPluginOf('node_modules/replicad/dist/replicad.js')).toBeUndefined();
  });
});

describe('buildKernelAssetIndex', () => {
  const index = buildKernelAssetIndex(input());

  it('should write the v1 schema with one pack per kernel and the core pack', () => {
    expect(kernelAssetIndexFile).toBe('tau-kernel-assets.json');
    expect(index.schema).toBe(kernelAssetIndexSchema);
    expect(Object.keys(index.packs)).toEqual(['core', 'replicad']);
  });

  it('should put in a kernel pack only the files that kernel alone reaches, dynamic imports included', () => {
    const files = index.packs['replicad']?.variants.flatMap((variant) => urlsOf(variant.files));
    expect(new Set(files)).toEqual(
      new Set([
        '/assets/replicad-BBBBBBBB.js',
        '/assets/init.multi-CCCCCCCC.js',
        '/assets/replicad_single-FFFFFFFF.wasm',
        '/assets/replicad_multi-GGGGGGGG.wasm',
      ]),
    );
    expect(index.packs['replicad']?.requires).toEqual(['core']);
  });

  it('should keep in core what a bundler, a transcoder, the host or another bundle also reaches', () => {
    const core = urlsOf(index.packs['core']?.variants[0]?.files ?? []);
    expect(core).toEqual([
      '/assets/esbuild-JJJJJJJJ.wasm',
      '/assets/font-HHHHHHHH.ttf',
      '/assets/manifold-DDDDDDDD.js',
      '/assets/manifold-IIIIIIII.wasm',
      '/assets/runtime.worker-AAAAAAAA.js',
      '/assets/shared-EEEEEEEE.js',
    ]);
    // A kernel with no file of its own has no pack; a source map and a non-host bundle's own chunk are in no pack.
    expect(index.packs['manifold']).toBeUndefined();
    expect(JSON.stringify(index)).not.toMatch(/\.map"|tool\.worker/u);
  });

  it('should give a kernel with a threaded and an unthreaded wasm one variant per execution mode', () => {
    const variants = index.packs['replicad']?.variants ?? [];
    expect(variants.map(({ target }) => target)).toEqual([
      { runtime: 'browser', threads: false },
      { runtime: 'browser', threads: true },
    ]);
    expect(urlsOf(variants[0]?.files ?? []).filter((url) => url.endsWith('.wasm'))).toEqual([
      '/assets/replicad_single-FFFFFFFF.wasm',
    ]);
    expect(urlsOf(variants[1]?.files ?? []).filter((url) => url.endsWith('.wasm'))).toEqual([
      '/assets/replicad_multi-GGGGGGGG.wasm',
    ]);
    expect(variants[0]?.byteLength).toBe(
      (variants[0]?.files ?? []).reduce((total, file) => total + file.byteLength, 0),
    );
  });

  /*
   * PicoVoxel's threaded mode serves the fast lane from `pico-multi` and still loads the serial `pico.wasm`: every
   * export replays the exact lane on the serial build, and a failed multi session retries there once (D21). One module
   * names both files, so the graph cannot tell this from replicad's either-or pair.
   */
  it('should keep the serial wasm in the threaded variant of a kernel that exports and falls back on it', () => {
    const files = [
      'assets/runtime.worker-AAAAAAAA.js',
      'assets/picovoxel-BBBBBBBB.js',
      'assets/pico-CCCCCCCC.wasm',
      'assets/pico-multi-DDDDDDDD.wasm',
      'assets/pico-multi-EEEEEEEE.js',
    ];
    const host = graph(
      [
        { fileName: 'assets/runtime.worker-AAAAAAAA.js', moduleIds: ['apps/ui/app/workers/runtime.worker.ts'] },
        { fileName: 'assets/picovoxel-BBBBBBBB.js', moduleIds: ['packages/plugins/picovoxel/src/picovoxel.kernel.ts'] },
      ],
      [
        {
          id: 'apps/ui/app/workers/runtime.worker.ts',
          dynamicImports: ['packages/plugins/picovoxel/src/picovoxel.kernel.ts'],
        },
        {
          id: 'packages/plugins/picovoxel/src/picovoxel.kernel.ts',
          assets: ['assets/pico-CCCCCCCC.wasm', 'assets/pico-multi-DDDDDDDD.wasm', 'assets/pico-multi-EEEEEEEE.js'],
        },
      ],
      ['assets/pico-CCCCCCCC.wasm', 'assets/pico-multi-DDDDDDDD.wasm', 'assets/pico-multi-EEEEEEEE.js'],
    );
    const variants =
      buildKernelAssetIndex({
        graphs: [host],
        kernelPlugins: new Set(['picovoxel']),
        receipt: new Map(files.map((path) => [path, { bytes: 1, integrity: `sha384-${path}` }])),
      }).packs['picovoxel']?.variants ?? [];
    const wasmOf = (threads: boolean): string[] =>
      urlsOf(variants.find(({ target }) => target.threads === threads)?.files ?? []).filter((url) =>
        url.endsWith('.wasm'),
      );
    expect(variants.map(({ target }) => target)).toEqual([
      { runtime: 'browser', threads: false },
      { runtime: 'browser', threads: true },
    ]);
    expect(wasmOf(false)).toEqual(['/assets/pico-CCCCCCCC.wasm']);
    expect(wasmOf(true)).toEqual(['/assets/pico-CCCCCCCC.wasm', '/assets/pico-multi-DDDDDDDD.wasm']);
    expect(variants[1]?.byteLength).toBe(4);
  });

  it('should describe each file by its receipt integrity, size, content type and kind', () => {
    const files = index.packs['core']?.variants[0]?.files ?? [];
    expect(files.find(({ url }) => url.endsWith('.wasm'))).toEqual({
      url: '/assets/esbuild-JJJJJJJJ.wasm',
      integrity: 'sha384-9',
      byteLength: 1000,
      contentType: 'application/wasm',
      kind: 'wasm',
    });
    expect(files.find(({ url }) => url.includes('runtime.worker'))).toMatchObject({
      contentType: 'text/javascript',
      kind: 'worker',
    });
    expect(files.find(({ url }) => url.endsWith('.ttf'))).toMatchObject({ contentType: 'font/ttf', kind: 'data' });
    expect(index.packs['core']?.packIntegrity).toMatch(/^sha256-[\w+/]+=*$/u);
  });

  it('should be byte-stable: the same build in any graph or receipt order gives the same bytes', () => {
    const shuffled = input([toolGraph, runtimeGraph]);
    const reversedReceipt = { ...shuffled, receipt: new Map([...shuffled.receipt].toReversed()) };
    expect(JSON.stringify(buildKernelAssetIndex(reversedReceipt))).toBe(JSON.stringify(index));
    expect(index.build).toMatch(/^sha256-/u);
  });

  it('should change the build digest when a pack changes', () => {
    const changed = input();
    const receipt = new Map(changed.receipt);
    receipt.set('assets/replicad_multi-GGGGGGGG.wasm', { bytes: 1, integrity: 'sha384-changed' });
    expect(buildKernelAssetIndex({ ...changed, receipt }).build).not.toBe(index.build);
  });

  it('should refuse a host bundle file the receipt does not list', () => {
    const missing = input();
    const receipt = new Map(missing.receipt);
    receipt.delete('assets/replicad_multi-GGGGGGGG.wasm');
    expect(() => buildKernelAssetIndex({ ...missing, receipt })).toThrow(/replicad_multi-GGGGGGGG\.wasm/u);
  });
});

describe('host bundles', () => {
  /*
   * The page and the agent host hold plugin modules too (configuration, skills), but no kernel's entry module: they
   * are other surfaces, so what they name is core and their own chunks are in no pack. A page chunk that the runtime
   * worker's bundle also emits under the same name (identical output) carries nothing.
   */
  const page = graph(
    [
      {
        fileName: 'assets/root-QQQQQQQQ.js',
        moduleIds: ['apps/ui/app/root.tsx', 'packages/plugins/replicad/src/config.ts'],
      },
      { fileName: 'assets/shared-EEEEEEEE.js', moduleIds: ['libs/utils/src/index.ts'] },
    ],
    [
      {
        id: 'apps/ui/app/root.tsx',
        imports: ['packages/plugins/replicad/src/config.ts', 'libs/utils/src/index.ts'],
      },
      { id: 'packages/plugins/replicad/src/config.ts', assets: ['assets/replicad-icon-RRRRRRRR.svg'] },
      { id: 'libs/utils/src/index.ts' },
    ],
    ['assets/replicad-icon-RRRRRRRR.svg'],
  );

  it('should class only a bundle holding a kernel entry module as a host, whatever plugin modules others hold', () => {
    const withPage: KernelAssetIndexInput = {
      ...input([runtimeGraph, toolGraph, page]),
      readText: (path) => (path === 'assets/runtime.worker-AAAAAAAA.js' ? 'import "./shared-EEEEEEEE.js"' : undefined),
    };
    const index = buildKernelAssetIndex(withPage);
    expect(JSON.stringify(index)).not.toMatch(/root-QQQQQQQQ|replicad-icon/u);
    expect(index).toEqual(buildKernelAssetIndex(input()));
  });
});

describe('static chunk imports', () => {
  /*
   * The bundler hoists a module only replicad's modules import into its own chunk, which the entry chunk imports
   * statically because the entry holds replicad's kernel module: every kernel's start loads it, so it is core.
   */
  it('should make core a chunk that a chunk of another pack imports statically, keeping the files it names', () => {
    const hoisted = graph(
      [
        {
          fileName: 'assets/runtime.worker-AAAAAAAA.js',
          moduleIds: ['apps/ui/app/workers/runtime.worker.ts', 'packages/plugins/replicad/src/replicad.kernel.ts'],
        },
        { fileName: 'assets/replicad-session-SSSSSSSS.js', moduleIds: ['node_modules/replicad/session.js'] },
      ],
      [
        {
          id: 'apps/ui/app/workers/runtime.worker.ts',
          imports: ['packages/plugins/replicad/src/replicad.kernel.ts'],
        },
        { id: 'packages/plugins/replicad/src/replicad.kernel.ts', imports: ['node_modules/replicad/session.js'] },
        { id: 'node_modules/replicad/session.js', assets: ['assets/replicad_single-FFFFFFFF.wasm'] },
      ],
      ['assets/replicad_single-FFFFFFFF.wasm'],
    );
    const withImports: ModuleGraphDocument = {
      ...hoisted,
      chunks: hoisted.chunks.map((chunk) =>
        chunk.fileName.startsWith('assets/runtime.worker')
          ? { ...chunk, imports: ['assets/replicad-session-SSSSSSSS.js'] }
          : chunk,
      ),
    };
    const files = [
      'assets/runtime.worker-AAAAAAAA.js',
      'assets/replicad-session-SSSSSSSS.js',
      'assets/replicad_single-FFFFFFFF.wasm',
    ];
    const index = buildKernelAssetIndex({
      graphs: [withImports],
      kernelPlugins: new Set(['replicad']),
      receipt: new Map(files.map((path) => [path, { bytes: 1, integrity: `sha384-${path}` }])),
    });
    expect(urlsOf(index.packs['core']?.variants[0]?.files ?? [])).toEqual([
      '/assets/replicad-session-SSSSSSSS.js',
      '/assets/runtime.worker-AAAAAAAA.js',
    ]);
    expect(urlsOf(index.packs['replicad']?.variants[0]?.files ?? [])).toEqual([
      '/assets/replicad_single-FFFFFFFF.wasm',
    ]);
  });

  /*
   * The bundler emits a module-less facade for a dynamic import that only re-exports another chunk. The facade holds
   * no module of the host, so it loads nothing the host needs: it must not pull what it forwards to into core.
   */
  it('should keep in its kernel pack a chunk that only a module-less facade imports statically', () => {
    const facaded = graph(
      [
        {
          fileName: 'assets/runtime.worker-AAAAAAAA.js',
          moduleIds: ['apps/ui/app/workers/runtime.worker.ts', 'packages/plugins/smlib/src/smlib.kernel.ts'],
        },
        { fileName: 'assets/kernel-FFFFFFFF.js', moduleIds: [] },
        { fileName: 'assets/kernel-KKKKKKKK.js', moduleIds: ['node_modules/smlibwasm/kernel.js'] },
      ],
      [
        { id: 'apps/ui/app/workers/runtime.worker.ts', imports: ['packages/plugins/smlib/src/smlib.kernel.ts'] },
        {
          id: 'packages/plugins/smlib/src/smlib.kernel.ts',
          dynamicImports: ['node_modules/smlibwasm/kernel.js'],
        },
        { id: 'node_modules/smlibwasm/kernel.js' },
      ],
      [],
    );
    const withFacade: ModuleGraphDocument = {
      ...facaded,
      chunks: facaded.chunks.map((chunk) =>
        chunk.fileName === 'assets/kernel-FFFFFFFF.js' ? { ...chunk, imports: ['assets/kernel-KKKKKKKK.js'] } : chunk,
      ),
    };
    const files = ['assets/runtime.worker-AAAAAAAA.js', 'assets/kernel-FFFFFFFF.js', 'assets/kernel-KKKKKKKK.js'];
    const index = buildKernelAssetIndex({
      graphs: [withFacade],
      kernelPlugins: new Set(['smlib']),
      receipt: new Map(files.map((path) => [path, { bytes: 1, integrity: `sha384-${path}` }])),
    });
    // The facade takes the pack of what it forwards to.
    expect(urlsOf(index.packs['smlib']?.variants[0]?.files ?? [])).toEqual([
      '/assets/kernel-FFFFFFFF.js',
      '/assets/kernel-KKKKKKKK.js',
    ]);
    expect(urlsOf(index.packs['core']?.variants[0]?.files ?? [])).toEqual(['/assets/runtime.worker-AAAAAAAA.js']);
  });
});

describe('nested workers', () => {
  /*
   * Picovoxel's threaded build starts a worker of its own, a separate bundle whose entry chunk the runtime worker's
   * bundle carries as an asset: the files that worker names belong to the kernel that starts it.
   */
  const nestedHost = graph(
    [
      {
        fileName: 'assets/runtime.worker-AAAAAAAA.js',
        moduleIds: ['apps/ui/app/workers/runtime.worker.ts', 'packages/plugins/replicad/src/replicad.kernel.ts'],
      },
    ],
    [
      { id: 'apps/ui/app/workers/runtime.worker.ts', imports: ['packages/plugins/replicad/src/replicad.kernel.ts'] },
      { id: 'packages/plugins/replicad/src/replicad.kernel.ts', assets: ['assets/pthread.worker-LLLLLLLL.js'] },
    ],
    ['assets/pthread.worker-LLLLLLLL.js', 'assets/replicad_multi-GGGGGGGG.wasm'],
  );
  const nested = graph(
    [{ fileName: 'assets/pthread.worker-LLLLLLLL.js', moduleIds: ['node_modules/replicad/pthread.js'] }],
    [{ id: 'node_modules/replicad/pthread.js', assets: ['assets/replicad_multi-GGGGGGGG.wasm'] }],
    ['assets/replicad_multi-GGGGGGGG.wasm'],
  );

  it('should give a nested worker, and every file it names, to the kernel whose modules start it', () => {
    const nestedInput: KernelAssetIndexInput = {
      ...input([nested, nestedHost]),
      receipt: new Map([
        ...input().receipt,
        ['assets/pthread.worker-LLLLLLLL.js', { bytes: 7, integrity: 'sha384-pthread' }],
      ]),
    };
    const index = buildKernelAssetIndex(nestedInput);
    expect(index.packs['replicad']?.variants.flatMap(({ files }) => files.map(({ url }) => url))).toEqual([
      '/assets/pthread.worker-LLLLLLLL.js',
      '/assets/replicad_multi-GGGGGGGG.wasm',
    ]);
  });

  /*
   * On the real build a library's worker (picovoxel's `pico-multi`, smlib's defeature supervisor) is emitted after the
   * bundle that starts it records its graph, so no module names its entry: only the starting chunk's built text does.
   */
  it('should give a nested worker that only a chunk’s built text names to that chunk’s kernel, chains included', () => {
    const host = graph(
      [
        {
          fileName: 'assets/runtime.worker-AAAAAAAA.js',
          moduleIds: ['apps/ui/app/workers/runtime.worker.ts', 'libs/utils/src/index.ts'],
        },
        { fileName: 'assets/smlib-MMMMMMMM.js', moduleIds: ['packages/plugins/smlib/src/smlib.kernel.ts'] },
      ],
      [
        {
          id: 'apps/ui/app/workers/runtime.worker.ts',
          imports: ['libs/utils/src/index.ts'],
          dynamicImports: ['packages/plugins/smlib/src/smlib.kernel.ts'],
        },
        { id: 'libs/utils/src/index.ts' },
        { id: 'packages/plugins/smlib/src/smlib.kernel.ts' },
      ],
      [],
    );
    const supervisor = graph(
      [{ fileName: 'assets/supervisor-NNNNNNNN.js', moduleIds: ['node_modules/smlib/supervisor.js'] }],
      [{ id: 'node_modules/smlib/supervisor.js' }],
      [],
    );
    const worker = graph(
      [{ fileName: 'assets/defeature-OOOOOOOO.js', moduleIds: ['node_modules/smlib/defeature.js'] }],
      [{ id: 'node_modules/smlib/defeature.js', assets: ['assets/smlibwasm-PPPPPPPP.wasm'] }],
      ['assets/smlibwasm-PPPPPPPP.wasm'],
    );
    const texts: Readonly<Record<string, string>> = {
      'assets/smlib-MMMMMMMM.js': 'new Worker(new URL(`/assets/supervisor-NNNNNNNN.js`, import.meta.url))',
      'assets/supervisor-NNNNNNNN.js': 'new Worker(new URL(`/assets/defeature-OOOOOOOO.js`, import.meta.url))',
      'assets/runtime.worker-AAAAAAAA.js': 'import("./smlib-MMMMMMMM.js")',
    };
    const files = [
      'assets/runtime.worker-AAAAAAAA.js',
      'assets/smlib-MMMMMMMM.js',
      'assets/supervisor-NNNNNNNN.js',
      'assets/defeature-OOOOOOOO.js',
      'assets/smlibwasm-PPPPPPPP.wasm',
    ];
    const chained: KernelAssetIndexInput = {
      graphs: [worker, supervisor, host],
      kernelPlugins: new Set(['smlib']),
      receipt: new Map(files.map((path) => [path, { bytes: 1, integrity: `sha384-${path}` }])),
      readText: (path) => texts[path],
    };
    const index = buildKernelAssetIndex(chained);
    expect(urlsOf(index.packs['smlib']?.variants[0]?.files ?? [])).toEqual([
      '/assets/defeature-OOOOOOOO.js',
      '/assets/smlib-MMMMMMMM.js',
      '/assets/smlibwasm-PPPPPPPP.wasm',
      '/assets/supervisor-NNNNNNNN.js',
    ]);
    // Without the built text the chain is no host's: the wasm its worker names is in no kernel's pack.
    const blind = buildKernelAssetIndex({ ...chained, readText: undefined });
    expect(urlsOf(blind.packs['smlib']?.variants[0]?.files ?? [])).toEqual(['/assets/smlib-MMMMMMMM.js']);
  });

  /*
   * The page and smlib both start the supervisor: a starter in a surface bundle (one no host carries) is core, so the
   * supervisor is too, though no module of the page names it and only its built text does.
   */
  it('should make core a carried bundle that a surface bundle’s built text also starts', () => {
    const host = graph(
      [
        { fileName: 'assets/runtime.worker-AAAAAAAA.js', moduleIds: ['apps/ui/app/workers/runtime.worker.ts'] },
        { fileName: 'assets/smlib-MMMMMMMM.js', moduleIds: ['packages/plugins/smlib/src/smlib.kernel.ts'] },
      ],
      [
        {
          id: 'apps/ui/app/workers/runtime.worker.ts',
          dynamicImports: ['packages/plugins/smlib/src/smlib.kernel.ts'],
        },
        { id: 'packages/plugins/smlib/src/smlib.kernel.ts' },
      ],
      [],
    );
    const page = graph(
      [{ fileName: 'assets/root-QQQQQQQQ.js', moduleIds: ['apps/ui/app/root.tsx'] }],
      [{ id: 'apps/ui/app/root.tsx' }],
      [],
    );
    const supervisor = graph(
      [{ fileName: 'assets/supervisor-NNNNNNNN.js', moduleIds: ['node_modules/smlib/supervisor.js'] }],
      [{ id: 'node_modules/smlib/supervisor.js' }],
      [],
    );
    const starts = 'new Worker(new URL(`/assets/supervisor-NNNNNNNN.js`, import.meta.url))';
    const texts: Readonly<Record<string, string>> = {
      'assets/runtime.worker-AAAAAAAA.js': 'import("./smlib-MMMMMMMM.js")',
      'assets/smlib-MMMMMMMM.js': starts,
      'assets/root-QQQQQQQQ.js': starts,
    };
    const files = [
      'assets/runtime.worker-AAAAAAAA.js',
      'assets/smlib-MMMMMMMM.js',
      'assets/root-QQQQQQQQ.js',
      'assets/supervisor-NNNNNNNN.js',
    ];
    const shared = (graphs: KernelAssetIndexInput['graphs']): KernelAssetIndexInput => ({
      graphs,
      kernelPlugins: new Set(['smlib']),
      receipt: new Map(files.map((path) => [path, { bytes: 1, integrity: `sha384-${path}` }])),
      readText: (path) => texts[path],
    });
    const index = buildKernelAssetIndex(shared([host, page, supervisor]));
    expect(buildKernelAssetIndex(shared([supervisor, page, host]))).toEqual(index);
    expect(urlsOf(index.packs['smlib']?.variants[0]?.files ?? [])).toEqual(['/assets/smlib-MMMMMMMM.js']);
    expect(urlsOf(index.packs['core']?.variants[0]?.files ?? [])).toContain('/assets/supervisor-NNNNNNNN.js');
  });

  /*
   * Two carried bundles where one starts the other: the started bundle's verdict takes every starter, so it does not
   * depend on which bundle the build lists first.
   */
  it('should class a carried bundle by all its starters, carried ones included, in any graph order', () => {
    const host = graph(
      [
        { fileName: 'assets/runtime.worker-AAAAAAAA.js', moduleIds: ['apps/ui/app/workers/runtime.worker.ts'] },
        { fileName: 'assets/smlib-MMMMMMMM.js', moduleIds: ['packages/plugins/smlib/src/smlib.kernel.ts'] },
      ],
      [
        {
          id: 'apps/ui/app/workers/runtime.worker.ts',
          dynamicImports: ['packages/plugins/smlib/src/smlib.kernel.ts'],
        },
        { id: 'packages/plugins/smlib/src/smlib.kernel.ts' },
      ],
      [],
    );
    const g1 = graph(
      [{ fileName: 'assets/w1-11111111.js', moduleIds: ['node_modules/w1.js'] }],
      [{ id: 'node_modules/w1.js' }],
      [],
    );
    const g2 = graph(
      [{ fileName: 'assets/w2-22222222.js', moduleIds: ['node_modules/w2.js'] }],
      [{ id: 'node_modules/w2.js' }],
      [],
    );
    const texts: Readonly<Record<string, string>> = {
      'assets/runtime.worker-AAAAAAAA.js': 'new Worker(new URL(`/assets/w1-11111111.js`, import.meta.url))',
      'assets/smlib-MMMMMMMM.js': 'new Worker(new URL(`/assets/w2-22222222.js`, import.meta.url))',
      'assets/w1-11111111.js': 'new Worker(new URL(`/assets/w2-22222222.js`, import.meta.url))',
    };
    const files = [
      'assets/runtime.worker-AAAAAAAA.js',
      'assets/smlib-MMMMMMMM.js',
      'assets/w1-11111111.js',
      'assets/w2-22222222.js',
    ];
    const carried = (graphs: KernelAssetIndexInput['graphs']): KernelAssetIndexInput => ({
      graphs,
      kernelPlugins: new Set(['smlib']),
      receipt: new Map(files.map((path) => [path, { bytes: 1, integrity: `sha384-${path}` }])),
      readText: (path) => texts[path],
    });
    const index = buildKernelAssetIndex(carried([host, g1, g2]));
    expect(buildKernelAssetIndex(carried([host, g2, g1]))).toEqual(index);
    // A core bundle (w1, started by the core runtime worker) and smlib both start w2: it is core.
    expect(urlsOf(index.packs['smlib']?.variants[0]?.files ?? [])).toEqual(['/assets/smlib-MMMMMMMM.js']);
    expect(urlsOf(index.packs['core']?.variants[0]?.files ?? [])).toEqual([
      '/assets/runtime.worker-AAAAAAAA.js',
      '/assets/w1-11111111.js',
      '/assets/w2-22222222.js',
    ]);
  });
});
