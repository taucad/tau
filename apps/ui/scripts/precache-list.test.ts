/**
 * The precache list is generated, never hand-maintained (progressive loading PL7): it must resolve to real build
 * output and fail the build when it cannot.
 */
import { describe, expect, it } from 'vitest';
import {
  catalogueExclusion,
  catalogueGroups,
  collectCatalogueFiles,
  collectPrecacheFiles,
  isPackUrl,
  precacheEntries,
  readInlineModuleSpecifiers,
  readNamedFiles,
  readPackSet,
  readWasmSources,
  workerBootClosure,
} from '#scripts/precache-list.js';
import type { ClientBuildView, PrecacheDocument, ViteManifest } from '#scripts/precache-list.js';

const usage: PrecacheDocument = { document: '/usage/index.html', roots: [] };
const collect = (build: ClientBuildView, documents: readonly PrecacheDocument[] = [usage]): string[] =>
  collectPrecacheFiles(documents, build);

const manifest: ViteManifest = {
  'app/entry.client.tsx': {
    file: 'assets/entry-aaa.js',
    imports: ['_shared-ddd.js'],
    css: ['assets/app-bbb.css'],
  },
  '_shared-ddd.js': { file: 'assets/shared-ddd.js', dynamicImports: ['app/kernel.ts'] },
  'app/kernel.ts': { file: 'assets/kernel-eee.js', assets: ['assets/kernel-fff.wasm'] },
  'app/styles/global.css': { file: 'assets/app-bbb.css' },
  'app/routes/w.$workspace.$project/route.tsx?__react-router-build-client-route': {
    file: 'assets/route-ggg.js',
    imports: ['_shared-ddd.js'],
    css: ['assets/route-hhh.css'],
    assets: ['assets/thumbnail-iii.webp'],
    dynamicImports: ['app/kernel.ts'],
  },
};

const files = new Map<string, string>([
  [
    'usage/index.html',
    `<!DOCTYPE html><html><head>
      <link rel="stylesheet" href="/assets/app-bbb.css"/>
      <link rel="preload" as="font" href="/fonts/Geist-Variable.woff2"/>
      <link rel="icon" href="/favicon.svg"/>
      <link rel="modulepreload" href="/assets/entry-aaa.js"/>
      <script src="/assets/entry-aaa.js"></script>
      <a href="https://docs.tau.new/">docs</a>
    </head><body></body></html>`,
  ],
  ['assets/app-bbb.css', "@font-face{src:url('/fonts/GeistMono-Variable.woff2') format('woff2')}"],
  ['assets/entry-aaa.js', 'entry'],
  ['assets/shared-ddd.js', 'shared'],
  ['fonts/Geist-Variable.woff2', 'font'],
  ['fonts/GeistMono-Variable.woff2', 'mono font'],
  ['favicon.svg', '<svg/>'],
  ['w/__shell/__shell/index.html', '<link rel="modulepreload" href="/assets/entry-aaa.js"/>'],
  ['assets/route-ggg.js', 'route'],
  ['assets/route-hhh.css', "@font-face{src:url('/assets/KaTeX_Main-jjj.woff') format('woff')}"],
  ['assets/thumbnail-iii.webp', 'image'],
  ['assets/KaTeX_Main-jjj.woff', 'font fallback'],
]);

const build: ClientBuildView = {
  readText: (relativePath) => files.get(relativePath),
  exists: (relativePath) => files.has(relativePath),
  manifest,
};

it('resolves every entry the prerendered document needs to an existing build asset', () => {
  const assets = collect(build);

  expect(assets).toStrictEqual([
    '/assets/app-bbb.css',
    '/assets/entry-aaa.js',
    '/assets/shared-ddd.js',
    '/favicon.svg',
    '/fonts/Geist-Variable.woff2',
    '/fonts/GeistMono-Variable.woff2',
    '/usage/index.html',
  ]);
});

it('adds a class’s interactive roots and their static closure, never a dynamic import', () => {
  const files = collect(build, [
    { document: '/w/__shell/__shell/index.html', roots: ['routes/w.$workspace.$project/route.tsx'] },
  ]);

  // The chunk's image and the stylesheet's hashed font fallback load when rendered, so they are cached on first use.
  expect(files).toStrictEqual([
    '/assets/app-bbb.css',
    '/assets/entry-aaa.js',
    '/assets/route-ggg.js',
    '/assets/route-hhh.css',
    '/assets/shared-ddd.js',
    '/fonts/GeistMono-Variable.woff2',
    '/w/__shell/__shell/index.html',
  ]);
});

it('adds a held root and its static closure beside the documents, never a dynamic import', () => {
  const files = collectPrecacheFiles([usage], build, { heldRoots: ['routes/w.$workspace.$project/route.tsx'] });

  expect(files).toStrictEqual([
    '/assets/app-bbb.css',
    '/assets/entry-aaa.js',
    '/assets/route-ggg.js',
    '/assets/route-hhh.css',
    '/assets/shared-ddd.js',
    '/favicon.svg',
    '/fonts/Geist-Variable.woff2',
    '/fonts/GeistMono-Variable.woff2',
    '/usage/index.html',
  ]);
});

it('fails when a held root is missing from the build manifest', () => {
  expect(() => collectPrecacheFiles([usage], build, { heldRoots: ['components/settings/renamed.tsx'] })).toThrow(
    /no entry for app\/components\/settings\/renamed.tsx/u,
  );
});

it('fails when a class names a root the build manifest does not have', () => {
  expect(() => collect(build, [{ document: '/usage/index.html', roots: ['routes/renamed/route.tsx'] }])).toThrow(
    /no entry for app\/routes\/renamed\/route.tsx/u,
  );
});

it('revisions documents and other unhashed files by content and leaves hashed files unrevisioned', () => {
  const bytes = (path: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(files.get(path) ?? '');
  const entries = precacheEntries(['/assets/entry-aaa.js', '/usage/index.html', '/favicon.svg'], bytes);

  expect(entries.map((entry) => entry.revision === null)).toStrictEqual([true, false, false]);
  expect(entries[1]?.revision).toMatch(/^[\da-f]{32}$/u);
  expect(Object.keys(entries[0] ?? {}).toSorted()).toStrictEqual(['revision', 'url']);

  const changed = new Map(files);
  changed.set('usage/index.html', `${files.get('usage/index.html') ?? ''}<!-- redeploy -->`);
  const redeployed = precacheEntries(['/usage/index.html'], (path) =>
    new TextEncoder().encode(changed.get(path) ?? ''),
  );
  expect(redeployed[0]?.revision).not.toBe(entries[1]?.revision);
});

it('ignores query strings and fragments when resolving same-origin assets', () => {
  const decoratedFiles = new Map(files);
  decoratedFiles.set(
    'usage/index.html',
    '<link rel="stylesheet" href="/assets/app-bbb.css?v=1#theme"><script src="/assets/entry-aaa.js?module=1#boot"></script>',
  );
  const decoratedBuild: ClientBuildView = {
    ...build,
    readText: (relativePath) => decoratedFiles.get(relativePath),
    exists: (relativePath) => decoratedFiles.has(relativePath),
  };

  expect(collect(decoratedBuild)).toStrictEqual([
    '/assets/app-bbb.css',
    '/assets/entry-aaa.js',
    '/assets/shared-ddd.js',
    '/fonts/GeistMono-Variable.woff2',
    '/usage/index.html',
  ]);
});

it.each(['/assets/kernel.wasm?v=1#x', '/assets/kernel.js.map?debug=1#x', String.raw`/\other.invalid/assets/entry.js`])(
  'excludes %s after URL normalization',
  (reference) => {
    const referenceBuild: ClientBuildView = {
      readText: (relativePath) =>
        relativePath === 'usage/index.html' ? `<script src="${reference}"></script>` : undefined,
      exists: () => false,
      manifest: {},
    };

    expect(collect(referenceBuild)).toStrictEqual(['/usage/index.html']);
  },
);

it('excludes cross-origin references, dynamic imports and kernel binaries', () => {
  const assets = collect(build);

  expect(assets).not.toContain('https://docs.tau.new/');
  expect(assets).not.toContain('/assets/kernel-eee.js');
  expect(assets.some((asset) => asset.endsWith('.wasm'))).toBe(false);
});

it('fails when a referenced asset is missing from the build output', () => {
  const withoutShared: ClientBuildView = {
    ...build,
    exists: (relativePath) => relativePath !== 'assets/shared-ddd.js' && files.has(relativePath),
  };

  expect(() => collect(withoutShared)).toThrow(/missing build file/u);
});

it('collects a directly linked hashed stylesheet absent from the build manifest', () => {
  const directCssFiles = new Map(files);
  directCssFiles.set('usage/index.html', '<link rel="stylesheet" href="/assets/app-bbb.css">');
  const directCssBuild: ClientBuildView = {
    readText: (relativePath) => directCssFiles.get(relativePath),
    exists: (relativePath) => directCssFiles.has(relativePath),
    manifest: {},
  };

  expect(collect(directCssBuild)).toStrictEqual([
    '/assets/app-bbb.css',
    '/fonts/GeistMono-Variable.woff2',
    '/usage/index.html',
  ]);
});

it('fails when a hashed asset is absent from the build manifest', () => {
  const unlistedFiles = new Map(files);
  unlistedFiles.set('usage/index.html', '<script src="/assets/orphan-zzz.js"></script>');
  unlistedFiles.set('assets/orphan-zzz.js', 'orphan');
  const unlisted: ClientBuildView = {
    readText: (relativePath) => unlistedFiles.get(relativePath),
    exists: (relativePath) => unlistedFiles.has(relativePath),
    manifest,
  };

  expect(() => collect(unlisted)).toThrow(/absent from the build manifest/u);
});

it('fails when the shell document was not prerendered', () => {
  expect(() => collect(build, [{ document: '/nowhere/index.html', roots: [] }])).toThrow(/was not prerendered/u);
});

it('ignores navigation links in the useful server-rendered shell', () => {
  const linkedFiles = new Map(files);
  linkedFiles.set(
    'usage/index.html',
    `${files.get('usage/index.html')}<a href="/projects">Projects</a><link rel="canonical" href="/usage"><a download href="/private/export">Export</a>`,
  );
  expect(collect({ ...build, readText: (path) => linkedFiles.get(path) })).toEqual(collect(build));
});

it('collects the route manifest a shell imports only from an inline script, as a leaf (D4)', () => {
  const shell = `<!DOCTYPE html><html><head>
      <link rel="modulepreload" href="/assets/entry-aaa.js"/>
      <script>window.__reactRouterContext = {};</script>
      <script type="module" async="">import "/assets/manifest-0123abcd.js";
import * as route0 from "/assets/entry-aaa.js";
import("/assets/shared-ddd.js");</script>
      <script>Promise.all(["/assets/sprite-kkk.svg"].map((u)=>fetch(u)))</script>
    </head><body><meta rel="icon" href="/favicon.ico"/></body></html>`;
  const withManifest: ClientBuildView = {
    ...build,
    readText: (relativePath) => (relativePath === 'w/__shell/__shell/index.html' ? shell : files.get(relativePath)),
    exists: (relativePath) => relativePath === 'assets/manifest-0123abcd.js' || files.has(relativePath),
  };

  expect(readInlineModuleSpecifiers(shell)).toStrictEqual([
    '/assets/manifest-0123abcd.js',
    '/assets/entry-aaa.js',
    '/assets/shared-ddd.js',
  ]);
  expect(collect(withManifest, [{ document: '/w/__shell/__shell/index.html', roots: [] }])).toContain(
    '/assets/manifest-0123abcd.js',
  );
  // What a browser would load from the document: loading tags and script text, never a `<meta>` or a page link.
  expect(readNamedFiles(shell)).toStrictEqual([
    '/assets/entry-aaa.js',
    '/assets/manifest-0123abcd.js',
    '/assets/shared-ddd.js',
    '/assets/sprite-kkk.svg',
  ]);
});

/*
 * Offline PWA blueprint revision 6, OW1: the catalogue is every file of the client output less maps, `.data`, build
 * metadata, the worker scripts and packs, enumerated from the output; the install list (the boot tier) is today's list
 * plus the file service's two workers and their static imports.
 */
describe('the catalogue and the boot tier (offline PWA blueprint revision 6, OW1)', () => {
  /** A client output: what each fixture file is, by its path. */
  const output: Readonly<Record<string, string>> = {
    'usage/index.html': files.get('usage/index.html') ?? '',
    'w/__shell/__shell/index.html': files.get('w/__shell/__shell/index.html') ?? '',
    'assets/app-bbb.css': files.get('assets/app-bbb.css') ?? '',
    'assets/entry-aaa.js': 'entry',
    'assets/entry-aaa.js.map': '{}',
    'assets/entry-aaa.js.br': 'entry twin',
    'assets/entry-aaa.js.gz': 'entry twin',
    'assets/shared-ddd.js': 'shared',
    'assets/kernel-eee.js': 'kernel glue',
    'assets/route-ggg.js': 'route',
    'assets/route-hhh.css': 'route styles',
    'assets/thumbnail-iii.webp': 'image',
    'assets/KaTeX_Main-jjj.woff': 'font fallback',
    'assets/README-kkk.md': '# docs',
    'assets/bracket-lll.glb': 'model',
    'assets/opencascade_multi-mmm.wasm': 'kernel',
    'assets/opencascade_multi-mmm.wasm.br': 'kernel twin',
    'assets/kcl_wasm_lib_bg-nnn.wasm': 'KCL kernel and language service',
    'assets/kcl_wasm_lib_bg-nnn.wasm.br': 'tool twin',
    'assets/kcl_wasm_lib_bg-nnn.wasm.gz': 'tool twin',
    'assets/manifold-xxx.wasm': 'tscircuit kernel',
    'assets/manifold-xxx.wasm.br': 'kernel twin',
    'assets/manifold-yyy.wasm': 'slicer transcoder',
    'assets/tau-module-graph-zzz.json': JSON.stringify({
      chunks: [],
      assets: [
        {
          fileName: 'assets/manifold-xxx.wasm',
          sourcePath:
            'node_modules/.pnpm/@tscircuit+manifold-2d@0.0.6/node_modules/@tscircuit/manifold-2d/vendor/manifold.wasm',
        },
        {
          fileName: 'assets/manifold-yyy.wasm',
          sourcePath: 'node_modules/.pnpm/manifold-3d@3.4.1/node_modules/manifold-3d/manifold.wasm',
        },
        { fileName: 'assets/esbuild-ooo.wasm', sourcePath: '' },
      ],
    }),
    'assets/esbuild-ooo.wasm': 'tool',
    'assets/ghostty-vt-ppp.wasm': 'tool',
    'assets/file-manager.worker-qqq.js': 'import { a } from "./fs-chunk-rrr.js"; import("./lazy-sss.js");',
    'assets/fs-chunk-rrr.js': 'import "./fs-leaf-ttt.js";',
    'assets/fs-leaf-ttt.js': 'leaf',
    'assets/lazy-sss.js': 'on demand',
    'assets/object-store.worker-uuu.js': 'object store',
    'assets/runtime.worker-vvv.js': 'kernel host',
    'csharp-language/_framework/dotnet.native.wasm': 'C#',
    'csharp-language/_framework/blazor.boot.json': '{}',
    'fonts/Geist-Variable.woff2': 'font',
    'fonts/GeistMono-Variable.woff2': 'mono font',
    'favicon.svg': '<svg/>',
    'usage.data': 'data',
    '_root.data': 'data',
    '.vite/manifest.json': '{}',
    'tau-asset-receipt.json': '{}',
    // The kernel asset index (KA1): a kernel pack's wasm is a pack; its JavaScript and every core file stay code.
    'tau-kernel-assets.json': JSON.stringify({
      packs: {
        core: {
          variants: [
            {
              files: [
                { url: '/assets/kcl_wasm_lib_bg-nnn.wasm' },
                { url: '/assets/manifold-yyy.wasm' },
                { url: '/assets/esbuild-ooo.wasm' },
                { url: '/assets/runtime.worker-vvv.js' },
              ],
            },
          ],
        },
        opencascade: {
          variants: [{ files: [{ url: '/assets/opencascade_multi-mmm.wasm' }, { url: '/assets/kernel-eee.js' }] }],
        },
        tscircuit: { variants: [{ files: [{ url: '/assets/manifold-xxx.wasm' }] }] },
      },
    }),
    'service-worker.js': 'worker',
    'offline-shell-worker.js': 'retiring worker',
  };
  const outputBuild: ClientBuildView = {
    readText: (relativePath) => output[relativePath],
    exists: (relativePath) => relativePath in output,
    manifest,
    files: Object.keys(output).toSorted(),
  };
  const projectShell: PrecacheDocument = {
    document: '/w/__shell/__shell/index.html',
    roots: ['routes/w.$workspace.$project/route.tsx'],
  };
  const fileService = ['file-manager.worker', 'object-store.worker'];

  const wasmSources = readWasmSources(outputBuild);
  const packs = readPackSet(outputBuild);

  it('should hold every file of the output less maps, .data, metadata, the worker scripts, packs and twins', () => {
    const catalogue = collectCatalogueFiles(outputBuild.files ?? [], [], { packs });

    expect(catalogue.map((entry) => entry.url).toSorted()).toStrictEqual(
      [
        '/assets/KaTeX_Main-jjj.woff',
        '/assets/README-kkk.md',
        '/assets/app-bbb.css',
        '/assets/bracket-lll.glb',
        '/assets/entry-aaa.js',
        '/assets/esbuild-ooo.wasm',
        '/assets/file-manager.worker-qqq.js',
        '/assets/fs-chunk-rrr.js',
        '/assets/fs-leaf-ttt.js',
        '/assets/ghostty-vt-ppp.wasm',
        '/assets/kcl_wasm_lib_bg-nnn.wasm',
        '/assets/kernel-eee.js',
        '/assets/lazy-sss.js',
        '/assets/manifold-yyy.wasm',
        '/assets/object-store.worker-uuu.js',
        '/assets/route-ggg.js',
        '/assets/route-hhh.css',
        '/assets/runtime.worker-vvv.js',
        '/assets/shared-ddd.js',
        '/assets/thumbnail-iii.webp',
        '/favicon.svg',
        '/fonts/Geist-Variable.woff2',
        '/fonts/GeistMono-Variable.woff2',
        '/usage/index.html',
        '/w/__shell/__shell/index.html',
      ].toSorted(),
    );
    expect(
      Object.keys(output)
        .map((file) => [file, catalogueExclusion(`/${file}`, packs)])
        .filter(([, reason]) => reason !== undefined),
    ).toStrictEqual([
      ['assets/entry-aaa.js.map', 'source-map'],
      ['assets/entry-aaa.js.br', 'precompressed'],
      ['assets/entry-aaa.js.gz', 'precompressed'],
      ['assets/opencascade_multi-mmm.wasm', 'pack'],
      ['assets/opencascade_multi-mmm.wasm.br', 'pack'],
      ['assets/kcl_wasm_lib_bg-nnn.wasm.br', 'precompressed'],
      ['assets/kcl_wasm_lib_bg-nnn.wasm.gz', 'precompressed'],
      ['assets/manifold-xxx.wasm', 'pack'],
      ['assets/manifold-xxx.wasm.br', 'pack'],
      ['assets/tau-module-graph-zzz.json', 'metadata'],
      ['csharp-language/_framework/dotnet.native.wasm', 'pack'],
      ['csharp-language/_framework/blazor.boot.json', 'pack'],
      ['usage.data', 'data'],
      ['_root.data', 'data'],
      ['.vite/manifest.json', 'metadata'],
      ['tau-asset-receipt.json', 'metadata'],
      ['tau-kernel-assets.json', 'metadata'],
      ['service-worker.js', 'worker-script'],
      ['offline-shell-worker.js', 'worker-script'],
    ]);
  });

  it('should leave out the link preview cards', () => {
    expect(catalogueExclusion('/share-cards/replicad/turbofan.jpg')).toBe('share-card');
    expect(catalogueExclusion('/.well-known/apple-app-site-association')).toBe('well-known');
  });

  it("should make a kernel's wasm, its twins and the C# bundle packs, and tool wasm S4", () => {
    for (const pack of [
      '/assets/opencascade_multi-mmm.wasm',
      '/assets/opencascade_multi-mmm.wasm.br',
      '/assets/manifold-xxx.wasm',
      '/assets/manifold-xxx.wasm.br',
      '/csharp-language/_framework/dotnet.native.wasm',
    ]) {
      expect(isPackUrl(pack, packs), pack).toBe(true);
    }
    // The kernels' JavaScript is code, in the catalogue; only the wasm is a pack.
    expect(isPackUrl('/assets/runtime.worker-vvv.js', packs)).toBe(false);
    expect(isPackUrl('/assets/kernel-eee.js', packs)).toBe(false);
    const groups = new Map(
      collectCatalogueFiles(outputBuild.files ?? [], [], { packs }).map((entry) => [entry.url, entry.group]),
    );
    expect(groups.get('/assets/esbuild-ooo.wasm')).toBe('S4');
    expect(groups.get('/assets/ghostty-vt-ppp.wasm')).toBe('S4');
    // The image plugin's codecs (resvg's `index_bg`, nanoraster's `render_wasm_bg`), the GeoSpec engine, which only
    // the exact measurement worker and the GeoSpec runner load, KCL's wasm, which the KCL language-service worker loads
    // as well as the kernel, and the slicer's `manifold-3d`, which shares tscircuit's `manifold-` stem, are tool wasm.
    const toolWasm = [
      'assets/index_bg-qqq.wasm',
      'assets/render_wasm_bg-rrr.wasm',
      'assets/geospec_engine_native-sss.wasm',
      'assets/kcl_wasm_lib_bg-nnn.wasm',
      'assets/manifold-yyy.wasm',
    ];
    for (const file of toolWasm) {
      expect(isPackUrl(`/${file}`, packs), file).toBe(false);
    }
    expect(collectCatalogueFiles(toolWasm, [], { packs }).map((entry) => entry.group)).toStrictEqual([
      'S4',
      'S4',
      'S4',
      'S4',
      'S4',
    ]);
  });

  /*
   * The build writes the catalogue at `buildEnd`, before `compress-static-assets.mts` writes the twins, and the check
   * enumerates the compressed output: a twin of any file, code or tool wasm as much as a pack, is never in the catalogue.
   */
  it("should drop every precompressed twin, not only a pack's", () => {
    const twins = [
      '/assets/entry-aaa.js.br',
      '/assets/entry-aaa.js.gz',
      '/assets/app-bbb.css.br',
      '/assets/esbuild-ooo.wasm.gz',
      '/assets/kcl_wasm_lib_bg-nnn.wasm.br',
      '/usage/index.html.gz',
    ];
    expect(twins.map((url) => catalogueExclusion(url, packs))).toStrictEqual(twins.map(() => 'precompressed'));
    expect(catalogueExclusion('/assets/opencascade_multi-mmm.wasm.gz', packs)).toBe('pack');
    const compressed = [...(outputBuild.files ?? []), ...twins.map((url) => url.slice(1))];
    expect(collectCatalogueFiles(compressed, [], { packs })).toStrictEqual(
      collectCatalogueFiles(outputBuild.files?.filter((file) => !/\.(?:br|gz)$/u.test(file)) ?? [], [], { packs }),
    );
  });

  it("should read each wasm file's source from the build's module graphs, leaving out a wasm with none", () => {
    expect(wasmSources).toStrictEqual(
      new Map([
        [
          '/assets/manifold-xxx.wasm',
          'node_modules/.pnpm/@tscircuit+manifold-2d@0.0.6/node_modules/@tscircuit/manifold-2d/vendor/manifold.wasm',
        ],
        ['/assets/manifold-yyy.wasm', 'node_modules/.pnpm/manifold-3d@3.4.1/node_modules/manifold-3d/manifold.wasm'],
      ]),
    );
  });

  it('should list the groups in fill order: the boot tier, code, tool wasm, static files, example models', () => {
    const bootTier = collectPrecacheFiles([projectShell], outputBuild, { bootWorkers: fileService });
    const catalogue = collectCatalogueFiles(outputBuild.files ?? [], bootTier, { packs });

    expect(catalogueGroups).toStrictEqual(['boot', 'S1', 'S4', 'S2', 'S3']);
    const order = catalogue.map((entry) => entry.group);
    expect(order).toStrictEqual(
      order.toSorted((left, right) => catalogueGroups.indexOf(left) - catalogueGroups.indexOf(right)),
    );
    expect(catalogue.filter((entry) => entry.group === 'boot').map((entry) => entry.url)).toStrictEqual(bootTier);
    expect(Object.fromEntries(catalogue.map((entry) => [entry.url, entry.group]))).toMatchObject({
      '/assets/kernel-eee.js': 'S1',
      '/assets/lazy-sss.js': 'S1',
      '/assets/runtime.worker-vvv.js': 'S1',
      '/usage/index.html': 'S1',
      '/assets/esbuild-ooo.wasm': 'S4',
      '/assets/README-kkk.md': 'S2',
      '/assets/thumbnail-iii.webp': 'S2',
      '/favicon.svg': 'S2',
      '/assets/bracket-lll.glb': 'S3',
    });
  });

  it("should install today's list plus the file service's two workers and their static imports, never in a class's closure", () => {
    const today = collectPrecacheFiles([projectShell], outputBuild);
    const bootTier = collectPrecacheFiles([projectShell], outputBuild, { bootWorkers: fileService });

    expect(bootTier.filter((url) => !today.includes(url))).toStrictEqual([
      '/assets/file-manager.worker-qqq.js',
      '/assets/fs-chunk-rrr.js',
      '/assets/fs-leaf-ttt.js',
      '/assets/object-store.worker-uuu.js',
    ]);
    expect(today.every((url) => bootTier.includes(url))).toBe(true);
    expect(() => collectPrecacheFiles([projectShell], outputBuild, { bootWorkers: ['renamed.worker'] })).toThrow(
      /boot worker renamed\.worker is not in the build output/u,
    );
  });

  it("should read a worker's boot code from the built files: static imports and its impl, never another dynamic import", () => {
    const assets: Readonly<Record<string, string>> = {
      'agent-host.worker-a1.js': 'import "./shared-b2.js"; import("./agent-host.impl-c3.js"); import("./other-d4.js");',
      'shared-b2.js': 'shared',
      'agent-host.impl-c3.js': 'import "./impl-dep-e5.js";',
      'impl-dep-e5.js': 'dep',
      'other-d4.js': 'other',
    };
    const view = { names: Object.keys(assets), readText: (file: string) => assets[file] };

    expect(workerBootClosure(view, 'agent-host.worker')).toStrictEqual({
      entry: 'agent-host.worker-a1.js',
      files: ['agent-host.impl-c3.js', 'impl-dep-e5.js', 'shared-b2.js'],
    });
    expect(workerBootClosure(view, 'missing.worker')).toBeUndefined();
  });
});
