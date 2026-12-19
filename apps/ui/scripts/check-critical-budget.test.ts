// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { ModuleIdManifest, ModuleIdManifestChunk } from '@taucad/vite/module-id-manifest';
import {
  compareWithBudget,
  findCatalogueProblems,
  findEarlyKernelPreloads,
  findPrecacheProblems,
  findSplitRouteModules,
  findWarmManifestProblems,
  heavyFamiliesOfFiles,
  measureClass,
  preloadHrefs,
} from '#scripts/check-critical-budget.mts';
import { rootKeys, staticClosure } from '#scripts/interactive-closure.ts';
import type {
  ClassBudget,
  ClassMeasure,
  RouterManifest,
  WrittenPrecacheEntry,
} from '#scripts/check-critical-budget.mts';

const manifest = {
  'app/entry.client.tsx': { file: 'assets/entry.client-a.js', imports: ['_react-b.js'] },
  'app/root.tsx?__react-router-build-client-route': {
    file: 'assets/root-c.js',
    imports: ['_react-b.js'],
    css: ['assets/root-c.css'],
  },
  'app/routes/_index/route.tsx?__react-router-build-client-route': {
    file: 'assets/route-d.js',
    imports: ['_three-e.js'],
  },
  'app/components/viewer.tsx': { file: 'assets/viewer-f.js', imports: ['_three-e.js'] },
  '_react-b.js': { file: 'assets/react-b.js' },
  '_three-e.js': { file: 'assets/three-e.js', css: ['assets/three-e.css'] },
};

const chunk = (fileName: string, ids: readonly string[]): ModuleIdManifestChunk => ({
  fileName,
  isEntry: false,
  isDynamicEntry: false,
  facadeModuleId: undefined,
  imports: [],
  dynamicImports: [],
  modules: ids.map((id) => ({ id, renderedLength: 100 })),
});

const chunks = [
  chunk('assets/entry.client-a.js', ['apps/ui/app/entry.client.tsx']),
  chunk('assets/root-c.js', ['apps/ui/app/root.tsx', 'apps/ui/app/cloud/commercial-features.cloud.ts']),
  chunk('assets/route-d.js', ['apps/ui/app/routes/_index/route.tsx']),
  chunk('assets/viewer-f.js', ['apps/ui/app/components/viewer.tsx']),
  chunk('assets/react-b.js', ['node_modules/.pnpm/react@19.2.0/node_modules/react/index.js']),
  chunk('assets/three-e.js', ['node_modules/.pnpm/three@0.184.0/node_modules/three/build/three.module.js']),
  chunk('assets/kernel-g.js', ['packages/plugins/replicad/src/replicad.kernel.ts']),
];

const moduleIds: ModuleIdManifest = {
  schema: 'tau-module-id-manifest-v1',
  chunks,
  assets: [
    { fileName: 'assets/kernel.worker-h.js', sources: ['apps/ui/app/workers/kernel.worker.ts'] },
    { fileName: 'assets/opencascade-i.wasm', sources: [] },
  ],
};

const measure = (overrides: Partial<ClassMeasure> = {}): ClassMeasure => ({
  brotliBytes: 100_000,
  requests: 40,
  largestChunkBrotliBytes: 20_000,
  largestChunk: 'assets/three-e.js',
  files: [],
  heavy: new Map([['three', ['assets/three-e.js']]]),
  moduleBytes: new Map(),
  ...overrides,
});

const budget: ClassBudget = {
  brotliBytes: 100_000,
  requests: 40,
  largestChunkBrotliBytes: 20_000,
  knownHeavy: { three: 'PL5' },
};
const limits = { tolerance: { bytes: 0.01, requests: 2 }, ratchetMargin: { bytes: 0.05, requests: 5 } };
const catalogueLimits = { tolerance: 0.03, ratchetMargin: 0.1 };

describe('staticClosure', () => {
  it('should collect the static chunks and their stylesheets, and leave a dynamic chunk out', () => {
    expect(
      staticClosure(manifest, rootKeys(manifest, ['entry.client.tsx', 'root.tsx', 'routes/_index/route.tsx'])),
    ).toEqual({
      js: [
        'assets/entry.client-a.js',
        'assets/react-b.js',
        'assets/root-c.js',
        'assets/route-d.js',
        'assets/three-e.js',
      ],
      css: ['assets/root-c.css', 'assets/three-e.css'],
    });
  });

  it('should refuse a root the manifest does not hold, so a rename never passes by matching nothing', () => {
    expect(() => rootKeys(manifest, ['routes/renamed/route.tsx'])).toThrow(/no entry for app\/routes\/renamed/u);
  });
});

describe('measureClass', () => {
  it('should sum brotli bytes and requests, find the largest chunk and name the heavy families inside', () => {
    const result = measureClass({
      manifest,
      chunksByFile: new Map(chunks.map((entry) => [entry.fileName, entry])),
      roots: ['entry.client.tsx', 'routes/_index/route.tsx'],
      brotliSize: (file) => (file === 'assets/three-e.js' ? 500 : 10),
    });
    expect(result).toMatchObject({
      brotliBytes: 500 + 10 * 4,
      requests: 5,
      largestChunk: 'assets/three-e.js',
      largestChunkBrotliBytes: 500,
    });
    expect(result.heavy).toEqual(new Map([['three', ['assets/three-e.js']]]));
  });
});

describe('compareWithBudget', () => {
  it('should pass within the tolerance', () => {
    expect(
      compareWithBudget({ label: 'Home', measure: measure({ brotliBytes: 100_900, requests: 42 }), budget, limits }),
    ).toEqual([]);
  });

  it('should fail on growth past the tolerance', () => {
    expect(
      compareWithBudget({ label: 'Home', measure: measure({ brotliBytes: 101_100, requests: 43 }), budget, limits }),
    ).toEqual([
      'Home: brotli bytes 101100 B exceeds the budget 100000 B by more than 1%',
      'Home: 43 requests exceed the budget 40 by more than 2',
    ]);
  });

  it('should fail a gain past the ratchet margin until the budget is lowered', () => {
    expect(compareWithBudget({ label: 'Home', measure: measure({ brotliBytes: 94_000 }), budget, limits })).toEqual([
      'Home: brotli bytes 94000 B is more than 5% under the budget 100000 B; lower the budget (--write) to keep the gain',
    ]);
  });

  it('should fail a heavy family that is not known, and a known one that is gone', () => {
    expect(
      compareWithBudget({
        label: 'Home',
        measure: measure({ heavy: new Map([['ai', ['assets/root-c.js']]]) }),
        budget,
        limits,
      }),
    ).toEqual([
      "Home: the interactive tier holds the heavy family 'ai' (assets/root-c.js); load it behind import()",
      "Home: 'three' is no longer in the interactive tier; remove it from knownHeavy",
    ]);
  });

  it('should fail a class with no budget', () => {
    expect(compareWithBudget({ label: 'Home', measure: measure(), budget: undefined, limits })).toEqual([
      'Home: no budget for this class; run with --write to record one',
    ]);
  });
});

describe('findEarlyKernelPreloads', () => {
  it('should accept preloads of ordinary chunks', () => {
    expect(
      findEarlyKernelPreloads({
        preloads: new Map([['entry', ['/assets/entry.client-a.js', '/assets/three-e.js']]]),
        moduleIds,
      }),
    ).toEqual([]);
  });

  it('should name a preloaded wasm file, worker and kernel chunk', () => {
    expect(
      findEarlyKernelPreloads({
        preloads: new Map([
          ['route root', ['/assets/kernel-g.js', '/assets/kernel.worker-h.js']],
          ['usage/index.html', ['/assets/opencascade-i.wasm']],
        ]),
        moduleIds,
      }),
    ).toEqual([
      'route root preloads /assets/kernel-g.js, a chunk holding the kernel module packages/plugins/replicad/src/replicad.kernel.ts',
      'route root preloads /assets/kernel.worker-h.js, a worker or runtime asset',
      'usage/index.html preloads the wasm file /assets/opencascade-i.wasm',
    ]);
  });
});

describe('preloadHrefs', () => {
  it('should read modulepreload, preload and prefetch links and skip stylesheets', () => {
    const html = [
      '<link rel="modulepreload" href="/assets/entry.client-a.js"/>',
      "<link rel='preload' as='fetch' href='/assets/opencascade-i.wasm' crossorigin>",
      '<link href="/assets/later-j.js" rel="prefetch">',
      '<link rel="stylesheet" href="/assets/root-c.css"/>',
    ].join('');
    expect(preloadHrefs(html)).toEqual([
      '/assets/entry.client-a.js',
      '/assets/opencascade-i.wasm',
      '/assets/later-j.js',
    ]);
  });
});

describe('findWarmManifestProblems (PL8)', () => {
  const closures = new Map([
    ['home', ['assets/entry.client-a.js', 'assets/react-b.js', 'assets/root-c.js', 'assets/root-c.css']],
    ['project', ['assets/entry.client-a.js', 'assets/three-e.js', 'assets/three-e.css', 'assets/kernel-g.js']],
  ]);
  const check = (classes: Record<string, readonly string[]>): string[] =>
    findWarmManifestProblems({ warm: { version: 1, classes }, closures, manifest, moduleIds });

  it('should accept light files of each class closure', () => {
    expect(check({ home: ['/assets/entry.client-a.js', '/assets/root-c.css'], project: [] })).toEqual([]);
  });

  it('should refuse a heavy chunk, its stylesheet and a kernel chunk even inside the closure', () => {
    expect(check({ home: [], project: ['/assets/three-e.js', '/assets/three-e.css', '/assets/kernel-g.js'] })).toEqual([
      expect.stringMatching(/project lists \/assets\/three-e\.js, which belongs with the three module/u),
      expect.stringMatching(/project lists \/assets\/three-e\.css, which belongs with the three module/u),
      expect.stringMatching(/project lists \/assets\/kernel-g\.js, which belongs with the kernels module/u),
    ]);
  });

  it('should refuse a worker, a wasm file and a file outside the interactive tier', () => {
    expect(
      check({
        home: ['/assets/kernel.worker-h.js', '/assets/opencascade-i.wasm', '/assets/viewer-f.js'],
        project: [],
      }),
    ).toEqual([
      expect.stringMatching(/home lists \/assets\/kernel\.worker-h\.js, which is not a script or stylesheet/u),
      expect.stringMatching(/home lists \/assets\/opencascade-i\.wasm, which is not a script or stylesheet/u),
      expect.stringMatching(/home lists \/assets\/viewer-f\.js, which is outside its interactive tier/u),
    ]);
  });

  it('should require exactly the guarded classes, and a readable manifest', () => {
    expect(check({ home: [], publication: [] })).toEqual([
      "warm manifest: no list for the guarded class 'project'",
      "warm manifest: 'publication' is not a class the critical-path guards measure",
    ]);
    expect(findWarmManifestProblems({ warm: undefined, closures, manifest, moduleIds })).toEqual([
      expect.stringMatching(/__shell\/warm\.json is missing/u),
    ]);
  });
});

describe('findSplitRouteModules (React Router 8 migration B8, RR6)', () => {
  const manifest = (routes: RouterManifest['routes']): RouterManifest => ({
    entry: { module: '/assets/entry.client-a.js', imports: [] },
    routes,
  });

  it('should pass a manifest whose routes load one module each, as today', () => {
    expect(
      findSplitRouteModules(
        manifest({
          root: { module: '/assets/root-a.js' },
          'routes/import.$': { module: '/assets/route-b.js', imports: ['/assets/chunk-c.js'] },
        }),
      ),
    ).toStrictEqual([]);
  });

  it('should name every split module, which loads outside the patched stale-build fallback', () => {
    expect(
      findSplitRouteModules(
        manifest({
          'routes/import.$': {
            module: '/assets/route-b.js',
            clientLoaderModule: '/assets/route-b-client-loader.js',
          },
          'routes/projects_': { module: '/assets/route-d.js', hydrateFallbackModule: '/assets/route-d-fallback.js' },
        }),
      ),
    ).toStrictEqual([
      'routes/import.$ splits clientLoaderModule /assets/route-b-client-loader.js',
      'routes/projects_ splits hydrateFallbackModule /assets/route-d-fallback.js',
    ]);
  });
});

describe('findPrecacheProblems (PL7, shell invariant 8)', () => {
  const closures = new Map([
    ['home', ['assets/entry.client-a.js', 'assets/react-b.js', 'assets/root-c.js', 'assets/root-c.css']],
  ]);
  const documents = ['/__shell/home/index.html'];
  const expected = [...documents, ...(closures.get('home') ?? []).map((file) => `/${file}`), '/fonts/Geist.woff2'];
  const entry = (url: string): WrittenPrecacheEntry => ({
    url,
    revision: url.startsWith('/assets/') ? null : 'a1b2',
  });
  const check = (
    entries: readonly WrittenPrecacheEntry[] | undefined,
    generated: readonly string[] = expected,
  ): string[] =>
    findPrecacheProblems({ entries, expected: generated, closures, workerClassIds: ['home'], manifest, moduleIds });

  it('should accept the generated list: documents and fonts revisioned, hashed files not', () => {
    expect(check(expected.map((url) => entry(url)))).toEqual([]);
  });

  it('should refuse an entry added by hand and one the registry generates but the list lacks', () => {
    expect(
      check([...expected.filter((url) => url !== '/fonts/Geist.woff2'), '/robots.txt'].map((url) => entry(url))),
    ).toEqual([
      "precache: /fonts/Geist.woff2 is generated from the registry but not in the worker's list",
      "precache: /robots.txt is in the worker's list but not generated from the registry",
    ]);
  });

  /*
   * Offline PWA blueprint revision 6, OW1: the install list is the boot tier, so editor-only code stays out of it (SSR
   * bundle policy rule 7): a heavy family's chunk or stylesheet, a wasm file or a worker is refused, the declared boot
   * workers' files aside (`route-classes.ts` `bootWorkers`). A pack, a map, `.data`, metadata or a file outside the
   * catalogue is refused too.
   */
  it('should refuse a heavy chunk, its stylesheet, a wasm file, an undeclared worker, a pack, a map, data, metadata or a file outside the catalogue, and allow the boot workers', () => {
    const bootWorker = '/assets/file-manager.worker-k.js';
    const bootWorkerImport = '/assets/three-e-worker.js';
    const refused = [
      '/assets/three-e.js',
      '/assets/three-e.css',
      '/assets/kernel-g.js',
      '/assets/kernel.worker-h.js',
      '/assets/esbuild-o.wasm',
      '/assets/opencascade_single-i.wasm',
      '/csharp-language/_framework/dotnet.native.wasm',
      '/assets/entry.client-a.js.map',
      '/usage.data',
      '/.vite/manifest.json',
      '/assets/elsewhere-j.js',
    ];
    const listed = [...expected, bootWorker, bootWorkerImport, ...refused];
    expect(
      findPrecacheProblems({
        entries: listed.map((url) => entry(url)),
        expected: listed,
        closures,
        workerClassIds: ['home'],
        manifest,
        moduleIds: {
          ...moduleIds,
          chunks: [
            ...moduleIds.chunks,
            chunk('assets/three-e-worker.js', [
              'node_modules/.pnpm/three@0.184.0/node_modules/three/build/three.module.js',
            ]),
          ],
          assets: [
            ...moduleIds.assets,
            { fileName: 'assets/file-manager.worker-k.js', sources: ['apps/ui/app/workers/file-manager.worker.ts'] },
          ],
        },
        bootWorkerFiles: new Set([bootWorker, bootWorkerImport]),
        catalogue: new Set([...expected, bootWorker, bootWorkerImport, ...refused.slice(0, 5)]),
        packs: new Set(['/assets/opencascade_single-i.wasm']),
      }),
    ).toEqual([
      'precache: /assets/three-e.js belongs with the three module node_modules/.pnpm/three@0.184.0/node_modules/three/build/three.module.js, which stays out of the boot tier',
      'precache: /assets/three-e.css belongs with the three module node_modules/.pnpm/three@0.184.0/node_modules/three/build/three.module.js, which stays out of the boot tier',
      'precache: /assets/kernel-g.js belongs with the kernels module packages/plugins/replicad/src/replicad.kernel.ts, which stays out of the boot tier',
      'precache: /assets/kernel.worker-h.js is a wasm, worker or runtime asset outside the boot workers',
      'precache: /assets/esbuild-o.wasm is a wasm, worker or runtime asset outside the boot workers',
      'precache: /assets/opencascade_single-i.wasm is a pack, which the kernel pack store keeps, never the precache',
      'precache: /csharp-language/_framework/dotnet.native.wasm is a pack, which the kernel pack store keeps, never the precache',
      'precache: /assets/entry.client-a.js.map is a source-map file, which is never precached',
      'precache: /usage.data is a data file, which is never precached',
      'precache: /.vite/manifest.json is a metadata file, which is never precached',
      'precache: /assets/elsewhere-j.js is not in the catalogue',
    ]);
  });

  /*
   * Progressive loading rule 12, offline PWA blueprint OW5: a heavy family enters the boot tier only through an
   * `offline` page, so a heavy chunk or stylesheet its document reaches is admitted; the editor's never is (SSR bundle
   * policy rule 7), and a wasm file or worker stays refused.
   */
  it('should admit a heavy chunk and its stylesheet an offline page reaches, but never the editor (alone or beside another family), a wasm file or a worker', () => {
    const offlinePage = [
      '/assets/three-e.js',
      '/assets/three-e.css',
      '/assets/editor-m.js',
      '/assets/mixed-n.js',
      '/assets/kernel.worker-h.js',
    ];
    const listed = [...expected, ...offlinePage];
    expect(
      findPrecacheProblems({
        entries: listed.map((url) => entry(url)),
        expected: listed,
        closures,
        workerClassIds: ['home'],
        manifest,
        moduleIds: {
          ...moduleIds,
          chunks: [
            ...moduleIds.chunks,
            chunk('assets/editor-m.js', [
              'node_modules/.pnpm/@codemirror+view@6.38.0/node_modules/@codemirror/view/dist/index.js',
            ]),
            chunk('assets/mixed-n.js', [
              'node_modules/.pnpm/three@0.180.0/node_modules/three/build/three.module.js',
              'node_modules/.pnpm/@codemirror+view@6.38.0/node_modules/@codemirror/view/dist/index.js',
            ]),
          ],
        },
        offlinePageFiles: new Set(offlinePage),
      }),
    ).toEqual([
      'precache: /assets/editor-m.js belongs with the editor module node_modules/.pnpm/@codemirror+view@6.38.0/node_modules/@codemirror/view/dist/index.js, which stays out of the boot tier',
      'precache: /assets/mixed-n.js belongs with the editor module node_modules/.pnpm/@codemirror+view@6.38.0/node_modules/@codemirror/view/dist/index.js, which stays out of the boot tier',
      'precache: /assets/kernel.worker-h.js is a wasm, worker or runtime asset outside the boot workers',
    ]);
  });

  it('should refuse a revision on a hashed file, none on a document, and any integrity', () => {
    expect(
      check([
        { url: '/__shell/home/index.html', revision: null },
        { url: '/assets/entry.client-a.js', revision: 'a1b2' },
        { url: '/assets/react-b.js', revision: null, integrity: 'sha384-x' },
        ...expected.slice(3).map((url) => entry(url)),
      ]),
    ).toEqual([
      'precache: /__shell/home/index.html carries no content revision',
      'precache: /assets/entry.client-a.js is hashed by name but carries a revision',
      'precache: /assets/react-b.js carries url, revision, integrity; only url and revision are allowed',
    ]);
  });

  it('should require each answered class’s interactive tier, and a written list', () => {
    const withoutRoot = expected.filter((url) => url !== '/assets/root-c.js');
    expect(
      check(
        withoutRoot.map((url) => entry(url)),
        withoutRoot,
      ),
    ).toEqual(["precache: home's interactive tier holds /assets/root-c.js, which the worker does not precache"]);
    expect(check(undefined)).toEqual(['precache: build/service-worker-precache.json is missing']);
  });

  it('should require an empty written list from a kill switch build', () => {
    const killSwitch = (entries: readonly WrittenPrecacheEntry[] | undefined): string[] =>
      findPrecacheProblems({
        entries,
        expected,
        closures,
        workerClassIds: ['home'],
        manifest,
        moduleIds,
        killSwitch: true,
      });
    expect(killSwitch([])).toEqual([]);
    expect(killSwitch([entry('/__shell/home/index.html')])).toEqual([
      'precache: /__shell/home/index.html is listed, but the kill switch worker precaches nothing',
    ]);
    expect(killSwitch(undefined)).toEqual(['precache: build/service-worker-precache.json is missing']);
  });

  it('should require every file a shell names in markup or script text, the icon sprites aside (D4)', () => {
    const named = new Map([
      [
        '/__shell/home/index.html',
        ['/assets/entry.client-a.js', '/assets/manifest-db2a97cf.js', '/assets/sprite-BWGdUwqw.svg'],
      ],
    ]);
    expect(
      findPrecacheProblems({
        entries: expected.map((url) => entry(url)),
        expected,
        closures,
        workerClassIds: ['home'],
        manifest,
        moduleIds,
        named,
      }),
    ).toEqual([
      'precache: /__shell/home/index.html names /assets/manifest-db2a97cf.js, which the worker does not precache',
    ]);
  });
});

describe('heavyFamiliesOfFiles (progressive loading rule 12, offline PWA blueprint OW5)', () => {
  it('should name the heavy families a closure holds, a stylesheet by the chunks that import it', () => {
    expect(heavyFamiliesOfFiles(['/assets/entry.client-a.js', '/assets/react-b.js'], manifest, moduleIds)).toEqual([]);
    expect(heavyFamiliesOfFiles(['/assets/three-e.css'], manifest, moduleIds)).toEqual(['three']);
    expect(heavyFamiliesOfFiles(['/assets/kernel-g.js', '/assets/three-e.js'], manifest, moduleIds)).toEqual([
      'kernels',
      'three',
    ]);
  });
});

describe('findCatalogueProblems (offline PWA blueprint revision 6, OW1)', () => {
  const written = [
    { url: '/__shell/home/index.html', group: 'boot', bytes: 1000 },
    { url: '/assets/viewer-f.js', group: 'S1', bytes: 2000 },
    { url: '/assets/esbuild-a.wasm', group: 'S4', bytes: 3000 },
  ] as const;
  const packs = new Set(['/assets/replicad_single-b.wasm']);
  const recorded = { files: 3, bytes: 1_000_000, brotliBytes: 300_000 };
  const check = (overrides: Partial<Parameters<typeof findCatalogueProblems>[0]> = {}): string[] =>
    findCatalogueProblems({
      written,
      expected: written,
      measure: recorded,
      budget: recorded,
      limits: catalogueLimits,
      packs,
      ...overrides,
    });

  it('should accept the generated catalogue within its recorded budget', () => {
    expect(check()).toEqual([]);
  });

  it('should refuse a pack in the catalogue, and a list that is not the generated one', () => {
    const withPack = [...written, { url: '/assets/replicad_single-b.wasm', group: 'S4', bytes: 4000 } as const];
    expect(check({ written: withPack })).toEqual([
      'catalogue: /assets/replicad_single-b.wasm is in the written catalogue but not generated from the build output',
      'catalogue: /assets/replicad_single-b.wasm is a pack, which the kernel pack store keeps, never the catalogue',
    ]);
    expect(check({ written: written.slice(1) })).toEqual([
      'catalogue: /__shell/home/index.html is generated from the build output but not in the written catalogue',
    ]);
    expect(check({ written: undefined })).toEqual(['catalogue: build/service-worker-catalogue.json is missing']);
  });

  it("should refuse a catalogue entry without its size, or with a size other than its file's (OW3)", () => {
    const [first, ...rest] = written;
    expect(
      check({ written: [{ url: first.url, group: first.group, bytes: undefined as unknown as number }, ...rest] }),
    ).toEqual(["catalogue: /__shell/home/index.html records no size in bytes, which the worker's headroom rule sums"]);
    expect(check({ written: [{ ...first, bytes: 999 }, ...rest] })).toEqual([
      'catalogue: /__shell/home/index.html records 999 bytes, but the file has 1000',
    ]);
  });

  it('should fail a catalogue over its recorded budget, one far under it, and one with no budget', () => {
    expect(check({ measure: { files: 9, bytes: 1_200_000, brotliBytes: 300_000 } })).toEqual([
      'catalogue: 9 files exceed the budget 3 by more than 3%',
      'catalogue: 1200000 B exceeds the budget 1000000 B by more than 3%',
    ]);
    expect(check({ measure: { files: 3, bytes: 1_000_000, brotliBytes: 200_000 } })).toEqual([
      'catalogue: brotli 200000 B is more than 10% under the budget 300000 B; lower the budget (--write) to keep the gain',
    ]);
    expect(check({ budget: undefined })).toEqual(['catalogue: no budget recorded; run with --write to record one']);
  });

  /*
   * The catalogue has its own tolerance, a fraction of files and bytes: an ordinary docs or example change (a few files)
   * passes, and a whole family leaking in (hundreds of files, or megabytes) fails.
   */
  it('should pass three added docs and fail a family of files leaking in, at the catalogue’s scale', () => {
    const budget = { files: 2425, bytes: 173_079_814, brotliBytes: 48_872_961 };
    const atScale = (files: number, bytes: number, brotliBytes: number): string[] =>
      check({ budget, measure: { files, bytes, brotliBytes } });
    expect(atScale(2428, 173_079_814 + 3 * 4000, 48_872_961 + 3 * 1500)).toEqual([]);
    expect(atScale(2425 + 200, 173_079_814 + 200 * 4000, 48_872_961 + 200 * 1500)).toEqual([
      'catalogue: 2625 files exceed the budget 2425 by more than 3%',
    ]);
    expect(atScale(2425 + 10, 173_079_814 + 8_000_000, 48_872_961 + 2_000_000)).toEqual([
      'catalogue: 181079814 B exceeds the budget 173079814 B by more than 3%',
      'catalogue: brotli 50872961 B exceeds the budget 48872961 B by more than 3%',
    ]);
  });

  /* `--write` rebaselines the sizes only: the list checks still run, so a pack or a stale list cannot be rebaselined. */
  it('should still fail a pack, a stale list and a missing list under --write, skipping only the size comparison', () => {
    const withPack = [...written, { url: '/assets/replicad_single-b.wasm', group: 'S4', bytes: 4000 } as const];
    const grown = { files: 9, bytes: 1_200_000, brotliBytes: 300_000 };
    expect(check({ write: true, written: withPack, measure: grown })).toEqual([
      'catalogue: /assets/replicad_single-b.wasm is in the written catalogue but not generated from the build output',
      'catalogue: /assets/replicad_single-b.wasm is a pack, which the kernel pack store keeps, never the catalogue',
    ]);
    expect(check({ write: true, written: undefined })).toEqual([
      'catalogue: build/service-worker-catalogue.json is missing',
    ]);
    expect(check({ write: true, measure: grown, budget: undefined })).toEqual([]);
  });

  it('should require an empty catalogue from a kill switch build', () => {
    expect(check({ killSwitch: true, written: [] })).toEqual([]);
    expect(check({ killSwitch: true })).toEqual([
      'catalogue: /__shell/home/index.html is listed, but the kill switch worker holds nothing',
      'catalogue: /assets/viewer-f.js is listed, but the kill switch worker holds nothing',
      'catalogue: /assets/esbuild-a.wasm is listed, but the kill switch worker holds nothing',
    ]);
  });
});
