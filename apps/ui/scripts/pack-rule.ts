/**
 * The pack rule's check (offline PWA blueprint revision 6, The pack rule; OW3): the kernel asset index, read through
 * the mapping (`precache-list.ts` `indexPackSet`), is held to the one definition, computed from the module graphs'
 * per-module records and the built text: a wasm is a pack when it is held only by modelling-kernel code, and tool wasm
 * (S4) otherwise.
 *
 * - **The definition** is the kernel asset index's own ownership rules (`kernel-asset-index.ts`
 *   `buildKernelAssetIndex`: module owners through static and dynamic imports, facades, static-import demotion, carried
 *   bundles classed by their starters through the built text, other surfaces' namings) run over the **modelling
 *   kernels**: the registry's kernels (each plugin whose `src/*.kernel.ts` entry a bundle holds) less the import
 *   kernels ({@link importKernels}), which open a file made elsewhere. Only its wasm files are read.
 * - **Missed pack**: a wasm the definition makes a pack that the source does not. **False pack**: the converse, with its
 *   reason (no modelling kernel's code names it; a module that is not one kernel's code names it; the code of two
 *   modelling kernels names it). The false pack is the unsafe direction, the one every misclassification so far took.
 * - **The import-kernel guard**, separate from ownership, so it holds when ownership is what went wrong: no source may
 *   make a pack of a wasm whose recorded source path matches libassimp, Draco or brep's occt-import copy
 *   ({@link importKernelGuard}).
 * - A `csharp-language/` file that is not a pack, or that the catalogue holds (the C# guard); a pack named for anything
 *   but a modelling kernel; a file in more than one pack; and a non-wasm client-build file outside `csharp-language/`
 *   that the mapping classes a pack.
 *
 * Imports nothing app-aliased, so the native Node check (`check-critical-budget.mts`) can load it.
 */
/* oxlint-disable no-restricted-imports -- Native Node scripts read the build helpers without bundler aliases. */
import { buildKernelAssetIndex, corePackId, hostOwner, moduleOwners } from './kernel-asset-index.ts';
import type { KernelAssetIndex, ModuleGraphDocument, ReceiptFile } from './kernel-asset-index.ts';
import { indexPackFiles, indexPackSet, isPackUrl } from './precache-list.ts';
import type { KernelAssetIndexMembership, PackSet } from './precache-list.ts';
/* oxlint-enable no-restricted-imports */

/**
 * The import kernels, by plugin directory: kernels the web runtime registers that open a file made elsewhere, so their
 * wasm is tool wasm (Q1 C) and never a pack: `@taucad/brep` (occt-import), `@taucad/cadmpeg` (which meshes with brep's
 * occt-import), `@taucad/assimp` (libassimp) and `@taucad/gltf` (Draco).
 */
export const importKernels = ['brep', 'cadmpeg', 'assimp', 'gltf'] as const;

/** One matcher of the import-kernel guard: a name, and whether a wasm's recorded source path is that importer's. */
export type ImportKernelMatcher = Readonly<{ name: string; matches: (sourcePath: string) => boolean }>;

/**
 * The import-kernel guard's matchers, over a wasm's source path as the module graphs record it (workspace-relative):
 * libassimp names its own wasm in its package; Draco's decoder and encoder resolve through `draco3dgltf`; brep copies
 * the occt-import wasm out of `occt-import-js` and names the copy.
 */
export const importKernelGuard: readonly ImportKernelMatcher[] = [
  { name: 'libassimp', matches: (sourcePath) => `/${sourcePath}`.includes('/node_modules/libassimp/') },
  { name: 'Draco', matches: (sourcePath) => `/${sourcePath}`.includes('/node_modules/draco3dgltf/') },
  { name: 'occt-import', matches: (sourcePath) => sourcePath === 'packages/plugins/brep/src/wasm/occt-import-js.wasm' },
];

/** A kernel's entry module: `packages/plugins/<name>/src/<entry>.kernel.ts`. */
const kernelEntry = /^packages\/plugins\/([^/]+)\/src\/[^/]+\.kernel\.ts$/u;

/**
 * The registry's kernels a build holds: each plugin whose kernel entry module a bundle's module records hold.
 *
 * @param graphs - The build's module graphs.
 * @returns The plugins' directory names.
 */
export const registryKernelsOf = (graphs: readonly ModuleGraphDocument[]): Set<string> =>
  new Set(
    graphs.flatMap((graph) =>
      (graph.modules ?? []).flatMap(({ id }) => {
        const plugin = kernelEntry.exec(id)?.[1];
        return plugin === undefined ? [] : [plugin];
      }),
    ),
  );

/** A receipt that has every file: the definition reads no digest or size. */
const anyReceipt = new (class extends Map<string, ReceiptFile> {
  public override get(): ReceiptFile {
    return { bytes: 0, integrity: '' };
  }
})();

/** The mapping as the check applies it: the index's membership to the client build's pack URLs. */
export type PackMapping = (index: KernelAssetIndexMembership | undefined, files: readonly string[]) => PackSet;

/** The production mapping: `indexPackSet`, with every `csharp-language/` file a pack. */
export const defaultPackMapping: PackMapping = (index, files) =>
  new Set([...indexPackSet(index), ...files.map((file) => `/${file}`).filter((url) => isPackUrl(url))]);

/** What the check reads. */
export type PackRuleInput = Readonly<{
  /** The build's module graphs. */
  graphs: readonly ModuleGraphDocument[];
  /** The kernel asset index the build wrote, or `undefined` when it wrote none. */
  index: KernelAssetIndexMembership | undefined;
  /** Every file of the client output, relative to its root. */
  files: readonly string[];
  /** A built JavaScript file's text, by client-relative path; without it no carried bundle is classed. */
  readText?: (path: string) => string | undefined;
  /** The catalogue's URLs, for the C# guard. */
  catalogue?: ReadonlySet<string>;
  /** The registry's kernels; read from the graphs when not given ({@link registryKernelsOf}). */
  registryKernels?: ReadonlySet<string>;
  /** The import kernels; {@link importKernels} when not given. */
  importKernels?: readonly string[];
  /** The mapping; {@link defaultPackMapping} when not given. */
  mapping?: PackMapping;
}>;

/** The check's verdict: the packs the source and the definition give, and one message per failure. */
export type PackRuleReport = Readonly<{
  /** The packs the mapping gives (client-build URLs). */
  sourcePacks: PackSet;
  /** The wasm packs the definition gives (client-build URLs), each with its kernel. */
  definitionPacks: ReadonlyMap<string, string>;
  problems: readonly string[];
}>;

/** Why a wasm is not held only by one modelling kernel's code, from the owners of every module that names it. */
const falsePackReason = (
  url: string,
  graphs: readonly ModuleGraphDocument[],
  modelling: ReadonlySet<string>,
): string => {
  const file = url.slice(1);
  const owners = new Set<string>();
  for (const graph of graphs) {
    const modules = graph.modules ?? [];
    const moduleOwnerSets = moduleOwners(modules);
    for (const [index, module] of modules.entries()) {
      if (module.assets.includes(file)) {
        for (const owner of moduleOwnerSets[index] ?? []) {
          owners.add(owner);
        }
      }
    }
  }
  const kernels = [...owners].filter((owner) => modelling.has(owner));
  if (kernels.length === 0) {
    return "no modelling kernel's code names it";
  }
  if (kernels.length > 1) {
    return `the code of two modelling kernels names it (${kernels.toSorted().join(', ')})`;
  }
  const others = [...owners]
    .filter((owner) => !modelling.has(owner))
    .map((owner) => (owner === hostOwner ? 'the host' : owner));
  return `a module that is not one kernel's code names it (an import kernel, a language service, a transcoder, a tool worker, a surface or a bundle started from more than one pack${others.length === 0 ? '' : `: ${others.toSorted().join(', ')}`})`;
};

/**
 * Hold the index, read through the mapping, to the definition ({@link PackRuleReport}).
 *
 * @param input - The build's graphs, index, files and built text, and the lists the check names.
 * @returns The packs both sides give and every failure.
 */
export const checkPackRule = (input: PackRuleInput): PackRuleReport => {
  const registry = input.registryKernels ?? registryKernelsOf(input.graphs);
  const imports = new Set(input.importKernels ?? importKernels);
  const modelling = new Set([...registry].filter((kernel) => !imports.has(kernel)));
  const mapping = input.mapping ?? defaultPackMapping;
  const sourcePacks = mapping(input.index, input.files);
  const clientUrls = new Set(input.files.map((file) => `/${file}`));
  // The index lists bundled assets only (`/assets/*`); every `csharp-language/` file is a pack unconditionally.
  const clientWasm = [...clientUrls].filter((url) => url.startsWith('/assets/') && url.endsWith('.wasm'));

  const definition: KernelAssetIndex = buildKernelAssetIndex({
    graphs: input.graphs,
    kernelPlugins: modelling,
    receipt: anyReceipt,
    readText: input.readText,
  });
  const definitionPacks = new Map<string, string>();
  for (const id of Object.keys(definition.packs)) {
    if (id === corePackId) {
      continue;
    }
    for (const url of indexPackFiles(definition, id)) {
      if (url.endsWith('.wasm') && clientUrls.has(url)) {
        definitionPacks.set(url, id);
      }
    }
  }

  const problems: string[] = [];
  for (const url of clientWasm.toSorted()) {
    const kernel = definitionPacks.get(url);
    if (kernel !== undefined && !sourcePacks.has(url)) {
      problems.push(
        `pack rule: ${url} is held only by ${kernel}'s code, a modelling kernel, but the index does not make it a pack (missed pack)`,
      );
    }
    if (kernel === undefined && sourcePacks.has(url)) {
      problems.push(
        `pack rule: ${url} is a pack by the index, but it is not held only by modelling-kernel code: ${falsePackReason(url, input.graphs, modelling)} (false pack)`,
      );
    }
  }

  const sources = new Map<string, string>();
  for (const graph of input.graphs) {
    for (const asset of graph.assets ?? []) {
      const { sourcePath } = asset as { sourcePath?: string };
      if (asset.fileName.endsWith('.wasm') && sourcePath !== undefined && sourcePath !== '') {
        sources.set(`/${asset.fileName}`, sourcePath);
      }
    }
  }
  const sourceSets: ReadonlyArray<readonly [string, ReadonlySet<string>]> = [
    ['the index', sourcePacks],
    ['the definition', new Set(definitionPacks.keys())],
  ];
  for (const [name, packs] of sourceSets) {
    for (const url of [...packs].toSorted()) {
      const sourcePath = sources.get(url);
      const matcher =
        sourcePath === undefined ? undefined : importKernelGuard.find(({ matches }) => matches(sourcePath));
      if (matcher !== undefined) {
        problems.push(
          `pack rule: ${url} is ${matcher.name}, an import kernel's wasm, but ${name} makes it a pack (import-kernel guard)`,
        );
      }
    }
  }

  for (const url of [...clientUrls].filter((candidate) => candidate.startsWith('/csharp-language/')).toSorted()) {
    if (!sourcePacks.has(url)) {
      problems.push(
        `pack rule: ${url} is a file of the C# bundle, which is a pack, but the mapping does not make it one`,
      );
    }
    if (input.catalogue?.has(url) === true) {
      problems.push(`pack rule: ${url} is a file of the C# bundle, which is a pack, but the catalogue holds it`);
    }
  }

  if (input.index !== undefined) {
    const owners = new Map<string, string[]>();
    for (const id of Object.keys(input.index.packs).toSorted()) {
      if (id !== corePackId && !modelling.has(id)) {
        problems.push(`pack rule: the index names a pack ${id}, which is not a modelling kernel`);
      }
      for (const url of indexPackFiles(input.index, id)) {
        owners.set(url, [...(owners.get(url) ?? []), id]);
      }
    }
    for (const [url, ids] of [...owners].toSorted(([left], [right]) => left.localeCompare(right))) {
      if (ids.length > 1) {
        problems.push(`pack rule: ${url} is listed in more than one pack (${ids.join(', ')})`);
      }
    }
  }

  for (const url of [...sourcePacks].toSorted()) {
    if (clientUrls.has(url) && !url.endsWith('.wasm') && !url.startsWith('/csharp-language/')) {
      problems.push(`pack rule: ${url} is not wasm, but the mapping makes it a pack`);
    }
  }

  return { sourcePacks, definitionPacks, problems };
};
