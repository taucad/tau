/**
 * The kernel asset index (kernel asset delivery blueprint KA1): `tau-kernel-assets.json`, written beside the client
 * output at `buildEnd`, lists each browser kernel's pack (the files only that kernel needs, one closure per execution
 * mode) and the core pack (every other file the kernel host bundles hold: the runtime worker, the bundlers, transcoders
 * and format kernels every kernel depends on). It is a projection of facts the build already has: the module graphs
 * each bundle writes (`assets/tau-module-graph-*.json`, read with {@link moduleGraphFile} as `readWasmSources` reads
 * them, their module records from `module-graph-modules.ts`) and the asset receipt (`tau-asset-receipt.json`) for
 * sizes and digests. Nothing in it is authored.
 *
 * A kernel is a plugin package (`packages/plugins/<name>`) that ships an authoring surface, its agent skills
 * (`package.json` `tau.skills`), and whose modules a bundle holds; that bundle is a kernel host bundle (the runtime
 * worker and its debug build). In a host bundle each module is owned by every plugin whose modules reach it through
 * static or dynamic imports, and by the host when a module outside every plugin (an entry) reaches it without passing
 * through a plugin. A file belongs to kernel `k`'s pack when every module that holds it (a chunk) or names it (an
 * asset) is owned by `k` alone, in every host bundle, and no module of any other bundle names it. Every other file of a
 * host bundle is core. Source maps are in no pack.
 *
 * The digests are the receipt's: a compiled file's is its pre-injection digest until a deploy step seals the index
 * with the served digests (`sealed: false`; the seal is KA1's deferred deploy step). The index's `build` is a digest
 * of its packs, so two builds of one commit write the same bytes.
 *
 * Imports nothing app-aliased, so `react-router.config.ts`'s `buildEnd` can read it.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
/* oxlint-disable-next-line no-restricted-imports -- Called from react-router.config.ts before app aliases exist. */
import type { ModuleGraphModule } from './module-graph-modules.ts';
/* oxlint-disable-next-line no-restricted-imports -- Called from react-router.config.ts before app aliases exist. */
import { listClientFiles, moduleGraphFile } from './precache-list.ts';

/** Where the build writes the index, relative to the client output root. */
export const kernelAssetIndexFile = 'tau-kernel-assets.json';

/** The index's schema tag. */
export const kernelAssetIndexSchema = 'tau-kernel-assets-v1';

/** The core pack's id: what every kernel pack requires. */
export const corePackId = 'core';

/** A Subresource Integrity value. */
export type Integrity = string;

/** One file of a pack. */
export type KernelAssetFile = Readonly<{
  /** The root-relative URL the runtime requests, `/assets/<name>-<hash>.<ext>`. */
  url: string;
  /** The receipt's SHA-384 of the file (pre-injection for a compiled file until the index is sealed). */
  integrity: Integrity;
  byteLength: number;
  /** Replayed by a read path; `application/wasm` keeps streaming compilation. */
  contentType: string;
  kind: 'module' | 'wasm' | 'worker' | 'data';
}>;

/** The host an execution mode runs on; `threads` only where the kernel ships a threaded and an unthreaded build. */
export type KernelPackTarget = Readonly<{ runtime: 'browser'; threads?: boolean }>;

/** One closure of a pack, for one execution mode. */
export type KernelPackVariant = Readonly<{
  target: KernelPackTarget;
  byteLength: number;
  files: readonly KernelAssetFile[];
}>;

/** One pack: a kernel's, or the core pack. */
export type KernelPackEntry = Readonly<{
  /** SHA-256 over the pack's sorted `url<TAB>integrity` rows joined by newlines, as `closureIntegrity` is. */
  packIntegrity: Integrity;
  /** Other packs this one needs: `['core']` for a kernel, none for core. */
  requires: readonly string[];
  variants: readonly KernelPackVariant[];
}>;

/** `tau-kernel-assets.json`. Generated; never edited. */
export type KernelAssetIndex = Readonly<{
  schema: typeof kernelAssetIndexSchema;
  /** A digest of the packs, so the same build writes the same bytes and any pack change gives a new value. */
  build: Integrity;
  /** Whether the digests are the served bytes' (set by the deploy step that seals the index). */
  sealed: boolean;
  /** Kernel id (its plugin package's directory name), or `core`; sorted. */
  packs: Readonly<Record<string, KernelPackEntry>>;
}>;

/** A module graph as `vite.config.ts` writes it; `modules` is absent from a graph written before KA1. */
export type ModuleGraphDocument = Readonly<{
  /**
   * Each chunk with its modules and the chunks it imports statically (client-relative file names); `forwardingOnly`
   * when its code only imports and re-exports.
   */
  chunks: ReadonlyArray<
    Readonly<{ fileName: string; moduleIds: readonly string[]; imports?: readonly string[]; forwardingOnly?: boolean }>
  >;
  assets?: ReadonlyArray<Readonly<{ fileName: string }>>;
  modules?: readonly ModuleGraphModule[];
}>;

/** One file of the asset receipt (`asset-integrity.vite-plugin.ts`). */
export type ReceiptFile = Readonly<{ bytes: number; integrity: Integrity }>;

/** What {@link buildKernelAssetIndex} reads, so it can be tested on a fixture. */
export type KernelAssetIndexInput = Readonly<{
  /** Every module graph of the build. */
  graphs: readonly ModuleGraphDocument[];
  /** The kernel plugin packages, by directory name ({@link readKernelPlugins}). */
  kernelPlugins: ReadonlySet<string>;
  /** The receipt's files by client-relative path. */
  receipt: ReadonlyMap<string, ReceiptFile>;
  /**
   * A built JavaScript file's text, by client-relative path, or `undefined` when there is none. A worker a bundled
   * library starts (`new Worker(new URL('/assets/<name>-<hash>.js', import.meta.url))`) is emitted after the bundle
   * that starts it records its graph, so only the starting chunk's built text names the worker's entry.
   */
  readText?: (path: string) => string | undefined;
}>;

/**
 * The plugin package a module belongs to.
 *
 * @param moduleId - A workspace-relative module id.
 * @returns The plugin's directory name under `packages/plugins/`, or `undefined`.
 */
export const kernelPluginOf = (moduleId: string): string | undefined =>
  /^packages\/plugins\/([^/]+)\//u.exec(moduleId)?.[1];

/** The owner {@link moduleOwners} gives a module an entry outside every plugin reaches: the host. */
export const hostOwner = '\0host';

/**
 * Each module's owners: every plugin whose modules reach it, and the host when an entry reaches it outside plugins.
 * Read by the pack rule's check too (`pack-rule.ts`), to name why a wasm is not one modelling kernel's.
 */
export const moduleOwners = (modules: readonly ModuleGraphModule[]): Array<Set<string>> => {
  const owners = modules.map(() => new Set<string>());
  const next = (index: number): readonly number[] => [
    ...(modules[index]?.imports ?? []),
    ...(modules[index]?.dynamicImports ?? []),
  ];
  const reach = (roots: readonly number[], owner: string, enter: (index: number) => boolean): void => {
    const pending = [...roots];
    const seen = new Set(roots);
    while (pending.length > 0) {
      const index = pending.pop() ?? 0;
      owners[index]?.add(owner);
      for (const imported of next(index)) {
        if (!seen.has(imported) && enter(imported)) {
          seen.add(imported);
          pending.push(imported);
        }
      }
    }
  };
  const byPlugin = new Map<string, number[]>();
  const imported = new Set(modules.flatMap((_, index) => next(index)));
  const hostRoots: number[] = [];
  for (const [index, module] of modules.entries()) {
    const plugin = kernelPluginOf(module.id);
    if (plugin !== undefined) {
      byPlugin.set(plugin, [...(byPlugin.get(plugin) ?? []), index]);
    } else if (!imported.has(index)) {
      hostRoots.push(index);
    }
  }
  for (const [plugin, roots] of byPlugin) {
    reach(roots, plugin, () => true);
  }
  reach(hostRoots, hostOwner, (index) => kernelPluginOf(modules[index]?.id ?? '') === undefined);
  // A module nothing recorded reaches is the host's: unknown never makes a pack.
  for (const set of owners) {
    if (set.size === 0) {
      set.add(hostOwner);
    }
  }
  return owners;
};

/** The one kernel owning every module of a set, or `undefined` (core). */
const soleKernel = (
  sets: ReadonlyArray<ReadonlySet<string> | undefined>,
  kernelPlugins: ReadonlySet<string>,
): string | undefined => {
  let kernel: string | undefined;
  for (const set of sets) {
    const [only] = set ?? [];
    if (set?.size !== 1 || only === undefined || !kernelPlugins.has(only)) {
      return undefined;
    }
    if (kernel !== undefined && kernel !== only) {
      return undefined;
    }
    kernel = only;
  }
  return kernel;
};

const contentTypes: Readonly<Record<string, string>> = {
  js: 'text/javascript',
  mjs: 'text/javascript',
  wasm: 'application/wasm',
  json: 'application/json',
  css: 'text/css',
  ttf: 'font/ttf',
  otf: 'font/otf',
  woff: 'font/woff',
  woff2: 'font/woff2',
  svg: 'image/svg+xml',
  png: 'image/png',
  glb: 'model/gltf-binary',
};

const contentTypeOf = (path: string): string =>
  contentTypes[path.split('.').at(-1)?.toLowerCase() ?? ''] ?? 'application/octet-stream';

const kindOf = (path: string): KernelAssetFile['kind'] => {
  if (path.endsWith('.wasm')) {
    return 'wasm';
  }
  if (/\.worker-[\w-]{8}\.js$/u.test(path)) {
    return 'worker';
  }
  return /\.m?js$/u.test(path) ? 'module' : 'data';
};

/** A file's name without its directory. */
const baseName = (path: string): string => path.split('/').at(-1) ?? path;

/** A content-hashed script name as the bundler writes it, `<name>-<hash>.js`. */
const hashedScriptName = /[\w.-]+-[\w-]{8}\.m?js/gu;

const sumBytes = (files: readonly KernelAssetFile[]): number =>
  files.reduce((total, file) => total + file.byteLength, 0);

const byCodeUnit = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);

const sha256 = (text: string): Integrity => `sha256-${createHash('sha256').update(text).digest('base64')}`;

/** A wasm file's name stem, its content hash and extension removed: `replicad_multi-GGGGGGGG.wasm` → `replicad_multi`. */
const wasmStem = (url: string): string => (url.split('/').at(-1) ?? url).replace(/-[\w-]{8}\.wasm$/u, '');

/** A threaded build's stem names `multi` as a word: `replicad_multi`, `pico-multi`, `opencascade_multi`. */
const threadedWord = /(?:^|[-_.])multi(?=$|[-_.])/u;

/** The unthreaded twins a threaded stem may have: `multi` read as `single`, or dropped. */
const unthreadedStems = (stem: string): readonly string[] => [
  stem.replace(threadedWord, (word) => word.replace('multi', 'single')),
  stem.replace(threadedWord, ''),
];

/**
 * Kernels whose threaded mode loads the unthreaded wasm too, so their threaded variant keeps it. PicoVoxel serves its
 * fast lane from `pico-multi` and replays every export in the exact lane on the serial `pico.wasm`, and a failed multi
 * session retries there once (D21). Its one kernel module names both files, as replicad's either-or pair is named, so
 * the build graph cannot tell the two apart: this is a per-kernel rule.
 */
const threadedKeepsUnthreaded: ReadonlySet<string> = new Set(['picovoxel']);

/**
 * A pack's variants: one per execution mode where the pack ships a threaded wasm with an unthreaded twin. The
 * unthreaded variant omits the threaded wasm; the threaded variant omits the unthreaded twin, unless the kernel is in
 * {@link threadedKeepsUnthreaded}.
 */
const packVariants = (kernel: string, files: readonly KernelAssetFile[]): KernelPackVariant[] => {
  const stems = new Map(files.filter(({ kind }) => kind === 'wasm').map((file) => [wasmStem(file.url), file.url]));
  const threaded = new Set<string>();
  const unthreaded = new Set<string>();
  for (const [stem, url] of stems) {
    const twin = threadedWord.test(stem) ? unthreadedStems(stem).find((candidate) => stems.has(candidate)) : undefined;
    if (twin !== undefined) {
      threaded.add(url);
      unthreaded.add(stems.get(twin) ?? '');
    }
  }
  const variant = (target: KernelPackTarget, omit: ReadonlySet<string>): KernelPackVariant => {
    const kept = files.filter(({ url }) => !omit.has(url));
    return { target, byteLength: sumBytes(kept), files: kept };
  };
  return threaded.size === 0
    ? [variant({ runtime: 'browser' }, new Set())]
    : [
        variant({ runtime: 'browser', threads: false }, threaded),
        variant({ runtime: 'browser', threads: true }, threadedKeepsUnthreaded.has(kernel) ? new Set() : unthreaded),
      ];
};

/** A kernel's entry module: `packages/plugins/<name>/src/<entry>.kernel.ts`. */
const kernelEntry = /^packages\/plugins\/([^/]+)\/src\/[^/]+\.kernel\.ts$/u;

/** Per file: the kernel each holder or namer gives it (`undefined` for core); a file with none is core. */
type Verdicts = Map<string, Array<string | undefined>>;

const record = (verdicts: Verdicts, path: string, kernel: string | undefined): void => {
  verdicts.set(path, [...(verdicts.get(path) ?? []), kernel]);
};

type GraphChunk = ModuleGraphDocument['chunks'][number];

/**
 * A facade: a chunk the bundler emits for a dynamic import that only re-exports other chunks (no module, or code that
 * only imports and re-exports). It runs nothing of its own, so its modules' owners say nothing about who loads it.
 */
const isFacade = (chunk: GraphChunk): boolean => chunk.moduleIds.length === 0 || chunk.forwardingOnly === true;

/** Class every chunk a host bundle holds and every file its modules name, by the modules' owners; facades wait. */
const classHostGraph = (graph: ModuleGraphDocument, kernelPlugins: ReadonlySet<string>, verdicts: Verdicts): void => {
  const modules = graph.modules ?? [];
  const owners = moduleOwners(modules);
  const ownersById = new Map(modules.map((module, index) => [module.id, owners[index]]));
  for (const chunk of graph.chunks.filter((candidate) => !isFacade(candidate))) {
    record(
      verdicts,
      chunk.fileName,
      soleKernel(
        chunk.moduleIds.map((id) => ownersById.get(id)),
        kernelPlugins,
      ),
    );
  }
  const namers = new Map<string, Array<ReadonlySet<string> | undefined>>();
  for (const [index, module] of modules.entries()) {
    for (const asset of module.assets) {
      namers.set(asset, [...(namers.get(asset) ?? []), owners[index]]);
    }
  }
  for (const { fileName } of graph.assets ?? []) {
    const named = namers.get(fileName);
    if (fileName.endsWith('.map')) {
      continue;
    }
    if (named === undefined) {
      // Carried, not named: a nested worker's file, which that worker's own graph classes.
      verdicts.set(fileName, verdicts.get(fileName) ?? []);
    } else {
      record(verdicts, fileName, soleKernel(named, kernelPlugins));
    }
  }
};

/**
 * The pack a file's verdicts give: one kernel when every verdict names it and no other surface names the file.
 *
 * @returns The kernel id, or {@link corePackId}.
 */
const packOf = (verdicts: Verdicts, namedElsewhere: ReadonlySet<string>, path: string): string => {
  const kernels = verdicts.get(path) ?? [];
  const [first] = kernels;
  return first !== undefined && !namedElsewhere.has(path) && kernels.every((kernel) => kernel === first)
    ? first
    : corePackId;
};

/**
 * A facade takes the pack of the chunks it forwards to: a kernel's when they are all that kernel's, else core (a facade
 * forwarding to nothing, such as an emptied stylesheet's, is core). A facade that forwards to a facade waits for it; a
 * cycle of facades is core.
 */
const classFacades = (hosts: readonly ModuleGraphDocument[], verdicts: Verdicts): void => {
  const none = new Set<string>();
  let pending = hosts.flatMap(({ chunks }) => chunks.filter((chunk) => isFacade(chunk)));
  const waiting = (): ReadonlySet<string> => new Set(pending.map(({ fileName }) => fileName));
  for (let blocked = waiting(); pending.length > 0; blocked = waiting()) {
    const ready = pending.filter(({ imports = [] }) => imports.every((imported) => !blocked.has(imported)));
    const resolving = ready.length > 0 ? ready : pending;
    for (const { fileName, imports = [] } of resolving) {
      const packs = new Set(ready.length > 0 ? imports.map((imported) => packOf(verdicts, none, imported)) : []);
      const [only] = packs;
      record(verdicts, fileName, packs.size === 1 && only !== corePackId ? only : undefined);
    }
    pending = pending.filter((chunk) => !resolving.includes(chunk));
  }
};

/**
 * A chunk loads with every chunk that imports it statically, whatever its modules' owners: the bundler hoists a module
 * shared by a kernel's chunks into a chunk the host's entry imports when one of those modules is in the entry. So a
 * chunk that a chunk of another pack (core included) imports statically is core. The files its modules name keep
 * their owners' pack: loading a module names a URL, and only the owning kernel's code requests it. This repeats until
 * no chunk changes, since a demoted chunk demotes what it imports. A facade ({@link classFacades}) is classed by what
 * it forwards to, so it demotes only when a chunk of another pack imports it.
 */
const demoteStaticImports = (hosts: readonly ModuleGraphDocument[], verdicts: Verdicts): void => {
  const none = new Set<string>();
  const crossing = (): string[] =>
    hosts.flatMap(({ chunks }) =>
      chunks.flatMap((chunk) => {
        const pack = packOf(verdicts, none, chunk.fileName);
        return (chunk.imports ?? []).filter((imported) => {
          const importedPack = packOf(verdicts, none, imported);
          return importedPack !== corePackId && importedPack !== pack;
        });
      }),
    );
  for (let demoted = crossing(); demoted.length > 0; demoted = crossing()) {
    for (const imported of demoted) {
      record(verdicts, imported, undefined);
    }
  }
};

/**
 * Class the bundles a host bundle carries (a worker a kernel or its library starts, such as a pthread pool) where
 * their starters were classed: a carried bundle's chunks and the files its modules name take its starters' pack. A
 * starter is a classed file that carries the bundle's entry as an asset, or a classed chunk whose built text names one
 * of the bundle's chunks. Only the bundle's own chunks count: one whose name a host bundle's chunk shares (identical
 * output of two builds) starts nothing. A carried bundle's starters include the files other carried bundles class, so
 * each pass classes every bundle from the previous pass's classes and the passes repeat until none changes: a bundle
 * only moves from unclassed to a kernel to core, so this ends, and in the same place for any graph order. The bundles
 * left unclassed are surfaces, and the carried bundles are classed again with every chunk of a surface a core starter
 * by its built text, as the page's is of a worker it shares with a kernel; a surface stays a surface.
 *
 * @returns The bundles no host carries: other surfaces, whose named files are core.
 */
const classCarriedGraphs = (
  others: readonly ModuleGraphDocument[],
  classed: Readonly<{ verdicts: Verdicts; chunks: ReadonlySet<string> }>,
  readText: KernelAssetIndexInput['readText'],
): ModuleGraphDocument[] => {
  const { verdicts, chunks: hostChunks } = classed;
  const scriptNames = new Map<string, ReadonlySet<string>>();
  const namesIn = (path: string): ReadonlySet<string> => {
    let names = scriptNames.get(path);
    if (names === undefined) {
      const text = /\.m?js$/u.test(path) ? (readText?.(path) ?? '') : '';
      names = new Set(text.match(hashedScriptName));
      scriptNames.set(path, names);
    }
    return names;
  };
  const filesOf = (graph: ModuleGraphDocument): string[] => [
    ...graph.chunks.map(({ fileName }) => fileName),
    ...(graph.modules ?? []).flatMap((module) => module.assets),
  ];
  /** Every chunk of the surfaces other than the bundle: core starters, and never the bundle's own. */
  const surfaceChunksFor = (graph: ModuleGraphDocument, surfaces: ReadonlySet<ModuleGraphDocument>): Set<string> =>
    new Set(
      [...surfaces].filter((other) => other !== graph).flatMap(({ chunks }) => chunks.map(({ fileName }) => fileName)),
    );
  /** The host verdicts, the surfaces' chunks as core and every other carried bundle's class: a bundle's starters. */
  const viewFor = (
    graph: ModuleGraphDocument,
    classes: ReadonlyMap<ModuleGraphDocument, string | undefined>,
    surfaces: ReadonlySet<ModuleGraphDocument>,
  ): Verdicts => {
    const view: Verdicts = new Map([...verdicts].map(([path, kernels]) => [path, [...kernels]]));
    for (const path of surfaceChunksFor(graph, surfaces)) {
      record(view, path, undefined);
    }
    for (const [other, kernel] of classes) {
      if (other !== graph) {
        for (const path of filesOf(other)) {
          record(view, path, kernel);
        }
      }
    }
    return view;
  };
  /** The bundle's pack (`kernel` is `undefined` for core) from its starters in the view; none when nothing starts it. */
  const classOf = (
    graph: ModuleGraphDocument,
    view: Verdicts,
    surfaces: ReadonlySet<ModuleGraphDocument>,
  ): { kernel: string | undefined } | undefined => {
    const shared = surfaceChunksFor(graph, surfaces);
    const own = graph.chunks
      .map(({ fileName }) => fileName)
      .filter((fileName) => !hostChunks.has(fileName) && !shared.has(fileName));
    const names = own.map((fileName) => baseName(fileName));
    const carried = own.filter((fileName) => view.has(fileName));
    const naming = [...view.keys()].filter((path) => {
      const named = namesIn(path);
      return !own.includes(path) && names.some((name) => named.has(name));
    });
    const starters = [...carried, ...naming];
    if (starters.length === 0) {
      return undefined;
    }
    const packs = new Set(starters.map((path) => packOf(view, new Set(), path)));
    const [only] = packs;
    return { kernel: packs.size === 1 && only !== corePackId ? only : undefined };
  };
  /** One pass: every bundle classed from the surfaces and the previous pass's classes alone. */
  const passFrom = (
    classes: ReadonlyMap<ModuleGraphDocument, string | undefined>,
    surfaces: ReadonlySet<ModuleGraphDocument>,
  ): Map<ModuleGraphDocument, string | undefined> => {
    const next = new Map<ModuleGraphDocument, string | undefined>();
    for (const graph of others.filter((other) => !surfaces.has(other))) {
      const found = classOf(graph, viewFor(graph, classes, surfaces), surfaces);
      if (found !== undefined) {
        next.set(graph, found.kernel);
      }
    }
    return next;
  };
  const sameClasses = (
    left: ReadonlyMap<ModuleGraphDocument, string | undefined>,
    right: ReadonlyMap<ModuleGraphDocument, string | undefined>,
  ): boolean =>
    left.size === right.size && [...left].every(([graph, kernel]) => right.has(graph) && right.get(graph) === kernel);
  /** The classes the passes settle on with these surfaces. */
  const settle = (surfaces: ReadonlySet<ModuleGraphDocument>): Map<ModuleGraphDocument, string | undefined> => {
    let settled = new Map<ModuleGraphDocument, string | undefined>();
    for (let next = passFrom(settled, surfaces); !sameClasses(next, settled); next = passFrom(settled, surfaces)) {
      settled = next;
    }
    return settled;
  };
  const unseeded = settle(new Set());
  const surfaces = new Set(others.filter((graph) => !unseeded.has(graph)));
  const classes = settle(surfaces);
  for (const graph of others) {
    if (classes.has(graph)) {
      const kernel = classes.get(graph);
      for (const path of filesOf(graph)) {
        record(verdicts, path, kernel);
      }
    }
  }
  return others.filter((graph) => !classes.has(graph));
};

/** The files of each pack, sorted by URL, from the classed files and the receipt. */
const packMembers = (
  verdicts: Verdicts,
  namedElsewhere: ReadonlySet<string>,
  receipt: KernelAssetIndexInput['receipt'],
): Map<string, KernelAssetFile[]> => {
  const members = new Map<string, KernelAssetFile[]>();
  for (const path of [...verdicts.keys()].toSorted(byCodeUnit)) {
    const pack = packOf(verdicts, namedElsewhere, path);
    const file = receipt.get(path);
    if (file === undefined) {
      throw new Error(`Kernel asset index: ${path} is in a kernel host bundle but not in the asset receipt`);
    }
    members.set(pack, [
      ...(members.get(pack) ?? []),
      {
        url: `/${path}`,
        integrity: file.integrity,
        byteLength: file.bytes,
        contentType: contentTypeOf(path),
        kind: kindOf(path),
      },
    ]);
  }
  return members;
};

/**
 * The kernel asset index of a build ({@link KernelAssetIndex}). A host bundle is one that holds a kernel's entry
 * module (`packages/plugins/<kernel>/src/*.kernel.ts`): the runtime worker and its debug build. A bundle that holds
 * other plugin modules (the page, the agent host, the converter workers) is another surface.
 *
 * @param input - The build's module graphs, its kernel plugins, its receipt and its built text.
 * @returns The index; deterministic for the same input in any order.
 * @throws When a host bundle holds a file the receipt does not list.
 */
export const buildKernelAssetIndex = (input: KernelAssetIndexInput): KernelAssetIndex => {
  const isHost = (graph: ModuleGraphDocument): boolean =>
    (graph.modules ?? []).some(({ id }) => input.kernelPlugins.has(kernelEntry.exec(id)?.[1] ?? ''));
  const verdicts: Verdicts = new Map();
  const classedChunks = new Set<string>();
  const hosts = input.graphs.filter((candidate) => isHost(candidate));
  for (const graph of hosts) {
    classHostGraph(graph, input.kernelPlugins, verdicts);
    for (const { fileName } of graph.chunks) {
      classedChunks.add(fileName);
    }
  }
  classFacades(hosts, verdicts);
  demoteStaticImports(hosts, verdicts);
  const surfaces = classCarriedGraphs(
    input.graphs.filter((candidate) => !isHost(candidate)),
    { verdicts, chunks: classedChunks },
    input.readText,
  );
  const namedElsewhere = new Set(
    surfaces.flatMap((graph) => [
      ...graph.chunks.map(({ fileName }) => fileName),
      ...(graph.modules ?? []).flatMap((module) => module.assets),
    ]),
  );
  const members = packMembers(verdicts, namedElsewhere, input.receipt);
  const packs: Record<string, KernelPackEntry> = {};
  for (const id of [...members.keys()].toSorted(byCodeUnit)) {
    const files = members.get(id) ?? [];
    packs[id] = {
      packIntegrity: sha256(files.map(({ url, integrity }) => `${url}\t${integrity}`).join('\n')),
      requires: id === corePackId ? [] : [corePackId],
      // Core has one closure: its threaded and unthreaded tool builds are chosen by the bundler or transcoder.
      variants:
        id === corePackId
          ? [{ target: { runtime: 'browser' }, byteLength: sumBytes(files), files }]
          : packVariants(id, files),
    };
  }
  return {
    schema: kernelAssetIndexSchema,
    build: sha256(JSON.stringify(packs)),
    sealed: false,
    packs,
  };
};

/**
 * The kernel plugin packages: each `packages/plugins/<name>` whose `package.json` names agent skills (`tau.skills`),
 * the authoring surface every kernel ships and no bundler, transcoder or format kernel has.
 *
 * @param workspaceRoot - The workspace root.
 * @param plugins - The plugin directory names the build's modules belong to.
 * @returns The kernel plugins among them.
 */
export const readKernelPlugins = (workspaceRoot: string, plugins: Iterable<string>): Set<string> => {
  const kernels = new Set<string>();
  for (const plugin of plugins) {
    const manifest = join(workspaceRoot, 'packages', 'plugins', plugin, 'package.json');
    if (!existsSync(manifest)) {
      continue;
    }
    const { tau } = JSON.parse(readFileSync(manifest, 'utf8')) as { tau?: { skills?: unknown } };
    if (typeof tau?.skills === 'string') {
      kernels.add(plugin);
    }
  }
  return kernels;
};

/**
 * Write `tau-kernel-assets.json` beside a client build from its module graphs and asset receipt.
 *
 * @param options - The client output directory and the workspace root.
 * @returns The index written.
 */
export const writeKernelAssetIndex = (
  options: Readonly<{ clientDirectory: string; workspaceRoot: string }>,
): KernelAssetIndex => {
  const files = listClientFiles(options.clientDirectory);
  const graphs = files
    .filter((file) => moduleGraphFile.test(file))
    .map((file) => JSON.parse(readFileSync(join(options.clientDirectory, file), 'utf8')) as ModuleGraphDocument);
  const receiptPath = join(options.clientDirectory, 'tau-asset-receipt.json');
  const receipt = JSON.parse(readFileSync(receiptPath, 'utf8')) as {
    assets: ReadonlyArray<Readonly<{ path: string; bytes: number; integrity: string }>>;
  };
  const plugins = new Set(
    graphs
      .flatMap((graph) => (graph.modules ?? []).map(({ id }) => kernelPluginOf(id)))
      .filter((id) => id !== undefined),
  );
  const index = buildKernelAssetIndex({
    graphs,
    kernelPlugins: readKernelPlugins(options.workspaceRoot, plugins),
    receipt: new Map(receipt.assets.map(({ path, bytes, integrity }) => [path, { bytes, integrity }])),
    readText: (path) => {
      const file = join(options.clientDirectory, path);
      return existsSync(file) ? readFileSync(file, 'utf8') : undefined;
    },
  });
  writeFileSync(join(options.clientDirectory, kernelAssetIndexFile), `${JSON.stringify(index, undefined, 2)}\n`);
  return index;
};
