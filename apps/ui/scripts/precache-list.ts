/**
 * The service worker's lists (progressive loading PL7; offline PWA blueprint revision 6, OW1), generated from the
 * route-class registry and the client build: the install list (the boot tier: each answered class's closure, the held
 * roots and the boot workers), and the catalogue (every file of the client output less maps, `.data`, metadata
 * (`.vite/`, the asset receipt, the kernel asset index and the `tau-module-graph-*.json` module graphs), the worker
 * scripts, packs and precompressed twins), which `build-service-worker.ts` writes into the worker (offline PWA
 * blueprint revision 6, OW3: the boot tier is installed, the rest filled) and beside it. Packs are read from the kernel
 * asset index's membership through the mapping ({@link indexPackSet}).
 * `check-critical-budget.mts` holds the written lists equal to these (shell invariant 8). No build tooling here, so the
 * check loads it cheaply.
 *
 * Imports nothing app-aliased, so `react-router.config.ts`'s `buildEnd` and native Node checks can read it.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
/* oxlint-disable-next-line no-restricted-imports -- Called from react-router.config.ts before app aliases exist. */
import { rootKeys } from './interactive-closure.ts';

/** One entry of Vite's `.vite/manifest.json`. */
export type ViteManifestChunk = {
  readonly file: string;
  readonly css?: readonly string[];
  readonly assets?: readonly string[];
  readonly imports?: readonly string[];
  /**
   * Deliberately unused: dynamic imports are not followed; code loaded on demand enters the list only as a
   * `workerHeldRoots` root.
   */
  readonly dynamicImports?: readonly string[];
};

/** Vite build manifest, keyed by source path. */
export type ViteManifest = Readonly<Record<string, ViteManifestChunk>>;

/** Read side of a completed client build, so the collector can be tested on a fixture. */
export type ClientBuildView = {
  /** Text of a path relative to the client build root, or `undefined` when absent. */
  readonly readText: (relativePath: string) => string | undefined;
  /** Whether a path relative to the client build root exists. */
  readonly exists: (relativePath: string) => boolean;
  /** The parsed Vite build manifest. */
  readonly manifest: ViteManifest;
  /**
   * Every file of the client build, relative to its root: read only for the boot workers, whose bundles Vite's
   * manifest does not list.
   */
  readonly files?: readonly string[];
};

/** One document the worker answers, with the interactive roots its class loads on every open. */
export type PrecacheDocument = Readonly<{
  /** Root-relative URL of the document file, e.g. `/w/__shell/__shell/index.html`. */
  document: string;
  /** App-relative modules (`route-classes.ts` `interactive`); empty for a class the guards do not measure. */
  roots: readonly string[];
}>;

/** One precache entry as the worker receives it. */
// oxlint-disable-next-line typescript/no-restricted-types -- Workbox's precache wire value for "no revision".
export type PrecacheEntry = Readonly<{ url: string; revision: string | null }>;

/** Where the build writes the precache list beside the client output, relative to the build directory. */
export const precacheListFile = 'service-worker-precache.json';

/** Where the build writes the catalogue beside the client output, relative to the build directory. */
export const catalogueListFile = 'service-worker-catalogue.json';

/** Whether a precache URL is content-hashed by name, so it carries no revision. */
export const isHashedUrl = (url: string): boolean => url.startsWith('/assets/');

/** Files that never belong in the precache: kernel binaries and source maps. */
const excludedExtensions = ['.wasm', '.map'];

const isSameOriginPath = (reference: string): boolean => reference.startsWith('/') && !reference.startsWith('//');

const isExcluded = (reference: string): boolean =>
  excludedExtensions.some((extension) => reference.endsWith(extension));

/** Asset-bearing tags only: links to pages are navigation, not files required by this document. */
const readDocumentReferences = (html: string): readonly string[] => {
  const references: string[] = [];
  const assetLinkRelations = new Set(['stylesheet', 'preload', 'modulepreload', 'icon', 'manifest']);
  for (const tag of html.matchAll(/<(script|link|img|source|video|audio)\b([^>]*)>/giu)) {
    const name = tag[1]?.toLowerCase();
    const attributes = tag[2] ?? '';
    if (name === 'link') {
      const relation = /(?:^|\s)rel=["']([^"']+)["']/iu.exec(attributes)?.[1];
      if (
        !relation
          ?.toLowerCase()
          .split(/\s+/u)
          .some((value) => assetLinkRelations.has(value))
      ) {
        continue;
      }
    }
    for (const match of attributes.matchAll(/(?:^|\s)(src|href|poster)=["']([^"']+)["']/giu)) {
      const attribute = match[1]?.toLowerCase();
      const reference = match[2];
      if ((attribute === 'href') !== (name === 'link')) {
        continue;
      }
      if (reference !== undefined && isSameOriginPath(reference) && !isExcluded(reference)) {
        references.push(reference);
      }
    }
  }
  return references;
};

/** The text of each inline `<script>` (one with no `src`). */
const readInlineScripts = (html: string): readonly string[] =>
  [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/giu)]
    .filter((match) => !/(?:^|\s)src=/iu.test(match[1] ?? ''))
    .map((match) => match[2] ?? '');

/**
 * Module specifiers the document's inline scripts import, statically or dynamically: React Router names its route
 * manifest (`/assets/manifest-<version>.js`) only so, never in an attribute, and a shell that boots offline needs it.
 *
 * @param html - The document.
 * @returns Same-origin root-relative specifiers.
 */
export const readInlineModuleSpecifiers = (html: string): readonly string[] =>
  readInlineScripts(html).flatMap((script) =>
    [
      ...script.matchAll(/\bimport\s*(?:[\w$*{}\s,]+\bfrom\s*)?["']([^"']+)["']/gu),
      ...script.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/gu),
    ]
      .map((match) => match[1] ?? '')
      .filter((specifier) => isSameOriginPath(specifier) && !isExcluded(specifier)),
  );

/**
 * Every same-origin file a document names where a browser would load it: in a loading tag's attribute, or as a quoted
 * root-relative path with an extension in an inline script's text (an import, a `fetch`). What `check-critical-budget.mts`
 * holds against the precache list, so a file named in a way the collector does not read is caught at build time.
 *
 * @param html - The document.
 * @returns Same-origin root-relative paths, query and fragment removed, sorted and unique.
 */
export const readNamedFiles = (html: string): readonly string[] => {
  const inScripts = readInlineScripts(html).flatMap((script) =>
    [...script.matchAll(/["'`](\/(?!\/)[\w./@-]+\.[a-z\d]+)(?:[?#][^"'`]*)?["'`]/giu)].map((match) => match[1] ?? ''),
  );
  const named = [...readDocumentReferences(html), ...inScripts]
    .filter((reference) => isSameOriginPath(reference) && !isExcluded(reference))
    .map((reference) => new URL(reference, 'https://tau.invalid').pathname);
  return [...new Set(named)].toSorted((left, right) => left.localeCompare(right));
};

/** `url(/fonts/x.woff2)` references inside a stylesheet the document loads. */
const readStylesheetReferences = (css: string): readonly string[] => {
  const references: string[] = [];
  for (const match of css.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/gu)) {
    const reference = match[1];
    if (reference !== undefined && isSameOriginPath(reference) && !isExcluded(reference)) {
      references.push(reference);
    }
  }
  return references;
};

/**
 * Collect the files the worker precaches: each document, what it references, its class's interactive roots, the roots
 * the worker holds beyond them, and their static closure.
 *
 * Seeded from each document's own `src`/`href` references, the modules its inline scripts import (React Router's route
 * manifest, which no attribute names and Vite's build manifest does not list, so it is kept as a leaf) and its class's
 * interactive roots, then expanded through the
 * build manifest's **static** import graph (plus each chunk's stylesheets) because Vite does not emit a preload link
 * for every transitive chunk. Stylesheets contribute their `url()` references to the app's own unhashed files, which is
 * how the self-hosted fonts are reached. Hashed images and font fallbacks load when rendered and are cached on first use.
 *
 * @param documents - The documents the worker answers.
 * @param build - Read side of the completed client build.
 * @param beyond - What the worker holds beyond the documents' classes, omitted for one class's own closure:
 *   `heldRoots`, app-relative modules (`route-classes.ts` `workerHeldRoots`), expanded the same way; `bootWorkers`,
 *   worker bundles by entry stem (`route-classes.ts` `bootWorkers`), each with its static imports
 *   ({@link workerBootFiles}), read from the build's files since Vite's manifest does not list them.
 * @returns Sorted, same-origin root-relative URLs, documents included.
 * @throws When a document, a root, a boot worker or a referenced file is missing from the build output.
 */
export const collectPrecacheFiles = (
  documents: readonly PrecacheDocument[],
  build: ClientBuildView,
  beyond: Readonly<{ heldRoots?: readonly string[]; bootWorkers?: readonly string[] }> = {},
): string[] => {
  const { heldRoots = [], bootWorkers: bootWorkerStems = [] } = beyond;
  const localOrigin = 'https://tau.invalid';
  const fileToKey = new Map(Object.entries(build.manifest).map(([key, chunk]) => [`/${chunk.file}`, key]));
  const pending: string[] = [];
  const collected = new Set<string>();
  /** Files an inline script imports: a leaf when the build manifest does not list it. */
  const inlineImports = new Set<string>();
  for (const { document, roots } of documents) {
    const html = build.readText(document.slice(1));
    if (html === undefined) {
      throw new Error(`Service worker document ${document} was not prerendered`);
    }
    collected.add(document);
    pending.push(...readDocumentReferences(html));
    for (const specifier of readInlineModuleSpecifiers(html)) {
      inlineImports.add(new URL(specifier, localOrigin).pathname);
      pending.push(specifier);
    }
    pending.push(...rootKeys(build.manifest, roots).map((key) => `/${build.manifest[key]?.file ?? key}`));
  }
  pending.push(...rootKeys(build.manifest, heldRoots).map((key) => `/${build.manifest[key]?.file ?? key}`));

  while (pending.length > 0) {
    const queuedReference = pending.pop();
    if (queuedReference === undefined) {
      continue;
    }
    const parsedReference = new URL(queuedReference, localOrigin);
    if (parsedReference.origin !== localOrigin) {
      continue;
    }
    const reference = parsedReference.pathname;
    if (isExcluded(reference) || collected.has(reference)) {
      continue;
    }
    collected.add(reference);

    if (!build.exists(reference.slice(1))) {
      throw new Error(`Service worker precache references a missing build file: ${reference}`);
    }
    if (reference.endsWith('.css')) {
      // Only the app's own unhashed files (its fonts under `/fonts/`): a hashed `/assets/*` file a stylesheet names
      // (a font fallback, an image) is fetched when used and cached on first use.
      pending.push(
        ...readStylesheetReferences(build.readText(reference.slice(1)) ?? '').filter(
          (stylesheetReference) => !stylesheetReference.startsWith('/assets/'),
        ),
      );
    }
    const manifestKey = fileToKey.get(reference);
    // A file only an inline script imports and the build manifest does not list (the route manifest) is a leaf.
    if (manifestKey !== undefined || !inlineImports.has(reference)) {
      pending.push(...expandChunk(reference, manifestKey, build));
    }
  }

  for (const file of bootWorkerFiles(build, bootWorkerStems)) {
    collected.add(file);
  }

  return [...collected].toSorted((left, right) => left.localeCompare(right));
};

/**
 * The boot workers' files in a client build: each bundle's entry and its boot code ({@link workerBootClosure}).
 *
 * @param build - Read side of the completed client build.
 * @param stems - The boot workers' entry stems (`route-classes.ts` `bootWorkers`).
 * @returns Root-relative URLs, each worker's entry first.
 * @throws When a boot worker is not in the build output, so a renamed worker never leaves the install list silently.
 */
export const bootWorkerFiles = (build: ClientBuildView, stems: readonly string[]): string[] => {
  const names = (build.files ?? [])
    .filter((file) => file.startsWith('assets/') && !file.slice('assets/'.length).includes('/'))
    .map((file) => file.slice('assets/'.length));
  return stems.flatMap((stem) => {
    const boot = workerBootClosure({ names, readText: (file) => build.readText(`assets/${file}`) }, stem);
    if (boot === undefined) {
      throw new Error(`Service worker boot worker ${stem} is not in the build output`);
    }
    return [boot.entry, ...boot.files].map((file) => `/assets/${file}`);
  });
};

/** The relative module files a built chunk imports statically. */
const staticImportsOf = (code: string): string[] =>
  [...code.matchAll(/(?:from|import)\s*["'`]\.\/([\w.~-]+\.js)["'`]/gu)].map((match) => match[1] ?? '');

/** The relative module files a built chunk imports dynamically, by file stem. */
const dynamicImportsOf = (code: string, stems: readonly string[]): string[] =>
  [...code.matchAll(/import\(\s*["'`]\.\/([\w.~-]+\.js)["'`]\s*\)/gu)]
    .map((match) => match[1] ?? '')
    .filter((file) => stems.some((stem) => file.startsWith(`${stem}-`)));

/** The `assets` directory of a client build, as {@link workerBootClosure} reads it. */
export type AssetsView = Readonly<{
  /** Every file name directly in the directory. */
  names: readonly string[];
  /** Text of a file of the directory, or `undefined` when absent. */
  readText: (file: string) => string | undefined;
}>;

/**
 * A worker bundle's entry and the code it loads at boot: its entry's static imports, the module it imports to start
 * (its `impl`, by the entry's stem with `.impl` for `.worker`), and their static imports, transitively. Read from the
 * built files, since worker bundles are not in Vite's manifest.
 *
 * @param assets - The client build's `assets` directory.
 * @param workerStem - The entry's file stem, as `agent-host.worker`.
 * @returns The entry file and the boot files (entry left out, sorted), or `undefined` when the build has no such worker.
 */
export const workerBootClosure = (
  assets: AssetsView,
  workerStem: string,
): Readonly<{ entry: string; files: readonly string[] }> | undefined => {
  const entry = assets.names.find((file) => file.startsWith(`${workerStem}-`) && file.endsWith('.js'));
  if (entry === undefined) {
    return undefined;
  }
  const implStem = workerStem.replace(/\.worker$/u, '.impl');
  const seen = new Set<string>([entry]);
  const pending = [entry];
  while (pending.length > 0) {
    const file = pending.pop();
    const code = file === undefined ? undefined : assets.readText(file);
    if (code === undefined) {
      continue;
    }
    const next = [...staticImportsOf(code), ...(file === entry ? dynamicImportsOf(code, [implStem]) : [])];
    for (const imported of next) {
      if (imported !== '' && !seen.has(imported)) {
        seen.add(imported);
        pending.push(imported);
      }
    }
  }
  seen.delete(entry);
  return { entry, files: [...seen].toSorted() };
};

/**
 * The code a worker bundle loads at boot ({@link workerBootClosure}), read from a client build's `assets` directory.
 *
 * @param assetsDirectory - The client build's `assets` directory.
 * @param workerStem - The entry's file stem, as `agent-host.worker`.
 * @returns Files of the `assets` directory, sorted, the entry left out; empty when the build has no such worker.
 */
export const workerBootFiles = (assetsDirectory: string, workerStem: string): string[] => {
  if (!existsSync(assetsDirectory)) {
    return [];
  }
  const boot = workerBootClosure(
    {
      names: readdirSync(assetsDirectory),
      readText: (file) =>
        existsSync(join(assetsDirectory, file)) ? readFileSync(join(assetsDirectory, file), 'utf8') : undefined,
    },
    workerStem,
  );
  return boot === undefined ? [] : [...boot.files];
};

/**
 * The groups of the catalogue, in the order the fill takes them (offline PWA blueprint revision 6): the boot tier,
 * which the install holds, then the rest of the code (S1), the tool wasm (S4), static files (S2) and example models
 * (S3), so that a working editor arrives first.
 */
export const catalogueGroups = ['boot', 'S1', 'S4', 'S2', 'S3'] as const;

export type CatalogueGroup = (typeof catalogueGroups)[number];

/**
 * One file of the catalogue, as the build writes it: its URL, its group and its size in bytes on the device, which the
 * worker's headroom rule sums for a batch (offline PWA blueprint revision 6, Headroom and quota; OW3).
 */
export type CatalogueEntry = Readonly<{ url: string; group: CatalogueGroup; bytes: number }>;

/** Why a file of the client output is not in the catalogue. */
export type CatalogueExclusion =
  | 'source-map'
  | 'data'
  | 'metadata'
  | 'worker-script'
  | 'share-card'
  | 'well-known'
  | 'pack'
  | 'precompressed';

/** Where the kernel asset index sits in the client output (`kernel-asset-index.ts`, KA1), relative to its root. */
export const kernelAssetIndexPath = 'tau-kernel-assets.json';

/**
 * The client-build wasm files that are packs, by root-relative URL: what the kernel asset index's membership says,
 * read through the mapping ({@link indexPackSet}).
 */
export type PackSet = ReadonlySet<string>;

/** The fields of the kernel asset index (`tau-kernel-assets.json`) the mapping reads. */
export type KernelAssetIndexMembership = Readonly<{
  packs: Readonly<
    Record<string, Readonly<{ variants: ReadonlyArray<Readonly<{ files: ReadonlyArray<Readonly<{ url: string }>> }>> }>>
  >;
}>;

/** The kernel asset index's core pack id: what every kernel pack requires (`kernel-asset-index.ts` `corePackId`). */
export const indexCorePackId = 'core';

/** Every file the index lists in one pack, by root-relative URL. */
export const indexPackFiles = (index: KernelAssetIndexMembership, id: string): Set<string> =>
  new Set(index.packs[id]?.variants.flatMap(({ files }) => files.map(({ url }) => url)));

/**
 * The mapping (offline PWA blueprint revision 6, The pack rule; OW3): a pack is a client-build wasm file that the
 * kernel asset index lists in a kernel pack and not in the core pack. It has no other condition and does not restate
 * the definition: anything that would make it wrong is a check failure (`pack-rule.ts`), not a silent correction. The
 * kernel packs' JavaScript, workers, fonts and data, and every core-pack file, stay in the catalogue. Every
 * `csharp-language/` file is a pack whatever the index lists ({@link isPackUrl}), since the index never reaches the
 * editor's C# bundle.
 *
 * @param index - The kernel asset index, or `undefined` when the build wrote none (no packs: every wasm is S4).
 * @returns The packs' URLs.
 */
export const indexPackSet = (index: KernelAssetIndexMembership | undefined): Set<string> => {
  if (index === undefined) {
    return new Set();
  }
  const core = indexPackFiles(index, indexCorePackId);
  return new Set(
    Object.keys(index.packs)
      .filter((id) => id !== indexCorePackId)
      .flatMap((id) => [...indexPackFiles(index, id)])
      .filter((url) => url.startsWith('/assets/') && url.endsWith('.wasm') && !core.has(url)),
  );
};

/**
 * The kernel asset index a client build wrote beside its output, or `undefined` when it wrote none.
 *
 * @param build - The text of a file of the client build.
 * @returns The index's membership.
 */
export const readKernelAssetIndex = (
  build: Pick<ClientBuildView, 'readText'>,
): KernelAssetIndexMembership | undefined => {
  const text = build.readText(kernelAssetIndexPath);
  return text === undefined ? undefined : (JSON.parse(text) as KernelAssetIndexMembership);
};

/**
 * The packs of a client build: the kernel asset index's membership through the mapping ({@link indexPackSet}).
 *
 * @param build - The text of a file of the client build.
 * @returns The packs' URLs.
 */
export const readPackSet = (build: Pick<ClientBuildView, 'readText'>): Set<string> =>
  indexPackSet(readKernelAssetIndex(build));

/** Each wasm file of a client build by root-relative URL, with its source path ({@link readWasmSources}). */
export type WasmSources = ReadonlyMap<string, string>;

/** One emitted asset as `tau-module-graph.json` records it (`vite.config.ts`). */
type ModuleGraphAsset = Readonly<{ fileName?: string; sourcePath?: string }>;

/**
 * A module graph the build writes beside its bundles (`vite.config.ts`): build metadata no page loads, the same files
 * `retain-previous-assets.mts` never retains, which {@link readWasmSources} reads and {@link catalogueExclusion} keeps
 * out of the catalogue.
 */
export const moduleGraphFile = /^\/?assets\/tau-module-graph-[\w-]+\.json$/u;

/**
 * The source of each wasm file of a client build, read from the module graphs the build writes beside its bundles
 * (`assets/tau-module-graph-<hash>.json`, one per bundle, worker bundles included), since Vite's manifest does not list
 * the wasm a worker bundle loads: what the import-kernel guard of the pack rule's check reads (`pack-rule.ts`).
 *
 * @param build - Every file of the client build, relative to its root, and the text of one.
 * @returns Root-relative wasm URLs with their source paths; a wasm with no recorded source is left out.
 */
export const readWasmSources = (build: Pick<ClientBuildView, 'files' | 'readText'>): WasmSources => {
  const sources = new Map<string, string>();
  for (const file of build.files ?? []) {
    if (!moduleGraphFile.test(file)) {
      continue;
    }
    const graph = JSON.parse(build.readText(file) ?? '{}') as { assets?: readonly ModuleGraphAsset[] };
    for (const { fileName, sourcePath } of graph.assets ?? []) {
      if (fileName?.endsWith('.wasm') === true && sourcePath !== undefined && sourcePath !== '') {
        sources.set(`/${fileName}`, sourcePath);
      }
    }
  }
  return sources;
};

/**
 * Root files the build writes about itself: the asset receipt and the kernel asset index (`kernel-asset-index.ts`,
 * KA1), which the kernel pack store reads when it opens (KA4), never a shell.
 */
const buildMetadataFiles = new Set(['/tau-asset-receipt.json', '/tau-kernel-assets.json']);

/** A precompressed twin's suffix, as `compress-static-assets.mts` writes it. */
const precompressedTwin = /\.(?:br|gz)$/u;

/**
 * Whether a file of the client output is a pack: a wasm file the kernel asset index lists in a kernel pack and not in
 * core ({@link indexPackSet}), or one of its precompressed twins (`.br`, `.gz`), or any file of the C# language bundle
 * (`csharp-language/`). Every other wasm file is tool wasm (S4), so an unknown wasm fails safe: it enters the catalogue
 * and its budget shows the growth.
 *
 * @param url - A root-relative URL of the client output.
 * @param packs - The build's packs ({@link readPackSet}); without them, only the C# bundle is a pack.
 * @returns `true` for a pack.
 */
export const isPackUrl = (url: string, packs: PackSet = new Set()): boolean => {
  if (url.startsWith('/csharp-language/')) {
    return true;
  }
  return packs.has(url.replace(precompressedTwin, ''));
};

/**
 * One pack file as the worker carries it (offline PWA blueprint KA5a): its root-relative URL, its integrity (sha384) and
 * size as the asset receipt records them, and the content type a stored copy is replayed with.
 */
export type PackFileTuple = readonly [url: string, integrity: string, bytes: number, contentType: string];

/** Where the build writes the worker's pack list beside the client output, relative to the build directory. */
export const packFileListFile = 'service-worker-packs.json';

/** Where the asset receipt (`asset-integrity.vite-plugin.ts`) sits in the client output, relative to its root. */
export const assetReceiptPath = 'tau-asset-receipt.json';

/** The fields of the asset receipt the pack list reads: each emitted file's path, size and integrity. */
export type AssetReceiptView = Readonly<{
  assets: ReadonlyArray<Readonly<{ path: string; bytes: number; integrity: string; sourceMap?: true }>>;
}>;

/**
 * Content types by extension, as the kernel asset index gives them (`kernel-asset-index.ts` `contentTypeOf`), copied so
 * that a URL both the pack list and an index copy name carries one type whichever the worker reads first.
 */
const packContentTypes: Readonly<Record<string, string>> = {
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

/**
 * The content type a pack file is replayed with, by its extension; `application/octet-stream` for any other.
 *
 * @param url - The file's URL or path.
 * @returns The content type.
 */
export const packContentTypeOf = (url: string): string =>
  packContentTypes[url.split('.').at(-1)?.toLowerCase() ?? ''] ?? 'application/octet-stream';

/**
 * The asset receipt a client build wrote, or `undefined` when it wrote none.
 *
 * @param build - The text of a file of the client build.
 * @returns The receipt's assets.
 */
export const readAssetReceipt = (build: Pick<ClientBuildView, 'readText'>): AssetReceiptView | undefined => {
  const text = build.readText(assetReceiptPath);
  return text === undefined ? undefined : (JSON.parse(text) as AssetReceiptView);
};

/**
 * The worker's pack list (offline PWA blueprint KA5a): every asset receipt entry that {@link isPackUrl} names, with the
 * receipt's integrity and size and its content type by extension, sorted by URL. Read from the receipt, never from a
 * walk of the output, so a file the receipt never lists (the C# runtime's source map) has no tuple, and nothing is
 * filtered by the precompressed-twin pattern (the C# bundle's `references.bin.gz` is a pack file).
 *
 * @param receipt - The build's asset receipt, or `undefined` (no list).
 * @param packs - The build's packs ({@link readPackSet}).
 * @returns The tuples.
 */
export const collectPackFiles = (receipt: AssetReceiptView | undefined, packs: PackSet): PackFileTuple[] =>
  (receipt?.assets ?? [])
    .map((asset) => ({ ...asset, url: `/${asset.path}` }))
    .filter((asset) => isPackUrl(asset.url, packs))
    .map((asset): PackFileTuple => [asset.url, asset.integrity, asset.bytes, packContentTypeOf(asset.url)])
    .toSorted((left, right) => left[0].localeCompare(right[0]));

/** The worker scripts themselves: the worker, and the retiring worker at the retired `/usage` worker's URL. */
const workerScripts = new Set(['/service-worker.js', '/offline-shell-worker.js']);

/**
 * Why a file of the client output stays out of the catalogue: a source map, a `.data` file, build metadata
 * (`.vite/`, `tau-asset-receipt.json`, `tau-kernel-assets.json`, the `assets/tau-module-graph-*.json` module graphs,
 * which no page loads), the worker scripts, a pack ({@link isPackUrl}) or any precompressed twin (`.br`, `.gz`). The
 * build writes the catalogue at `buildEnd`, before `compress-static-assets.mts` writes the twins, while
 * `check-critical-budget.mts` enumerates the compressed output, so a twin is never a catalogue file: the server picks
 * it by content negotiation for its original's URL.
 *
 * @param url - A root-relative URL of the client output.
 * @param packs - The build's packs ({@link readPackSet}).
 * @returns The reason, or `undefined` for a catalogue file.
 */
export const catalogueExclusion = (url: string, packs?: PackSet): CatalogueExclusion | undefined => {
  if (url.endsWith('.map')) {
    return 'source-map';
  }
  if (url.endsWith('.data')) {
    return 'data';
  }
  if (url.startsWith('/.vite/') || buildMetadataFiles.has(url) || moduleGraphFile.test(url)) {
    return 'metadata';
  }
  if (workerScripts.has(url)) {
    return 'worker-script';
  }
  /* `write-share-cards.mts`: link previews, which only a chat app's server reads. */
  if (url.startsWith('/share-cards/')) {
    return 'share-card';
  }
  /* Read by an operating system or another server, never by a page: iOS reads which links Rev0 opens. */
  if (url.startsWith('/.well-known/')) {
    return 'well-known';
  }
  if (isPackUrl(url, packs)) {
    return 'pack';
  }
  return precompressedTwin.test(url) ? 'precompressed' : undefined;
};

/** Example models: the 3D files examples and fixtures load. */
const exampleModel = /\.(?:glb|gltf|stl|step|stp|3mf|obj)$/iu;

const groupOf = (url: string, boot: ReadonlySet<string>): CatalogueGroup => {
  if (boot.has(url)) {
    return 'boot';
  }
  if (/\.(?:[cm]?js|css|html)$/u.test(url)) {
    return 'S1';
  }
  if (url.endsWith('.wasm')) {
    return 'S4';
  }
  return exampleModel.test(url) ? 'S3' : 'S2';
};

/**
 * The catalogue (offline PWA blueprint revision 6, Q1 C): every file of the client output less what
 * {@link catalogueExclusion} names, enumerated from the output so no import graph, registry field or exclusion table
 * decides what is in. Each file is in one group, and the list is in fill order ({@link catalogueGroups}), each group
 * sorted by URL.
 *
 * @param files - Every file of the client output, relative to its root.
 * @param bootTier - The install list ({@link collectPrecacheFiles} with the held roots and the boot workers).
 * @param options - The build's packs ({@link readPackSet}), and a file's size in bytes by client-relative path (`0`
 *   when not given).
 * @returns The catalogue in fill order.
 */
export const collectCatalogueFiles = (
  files: readonly string[],
  bootTier: readonly string[],
  options: Readonly<{ packs?: PackSet; sizeOf?: (relativePath: string) => number }> = {},
): CatalogueEntry[] => {
  const { packs, sizeOf = () => 0 } = options;
  const boot = new Set(bootTier);
  const rank = (group: CatalogueGroup): number => catalogueGroups.indexOf(group);
  return files
    .map((file) => `/${file}`)
    .filter((url) => catalogueExclusion(url, packs) === undefined)
    .map((url) => ({ url, group: groupOf(url, boot), bytes: sizeOf(url.slice(1)) }))
    .toSorted((left, right) => rank(left.group) - rank(right.group) || left.url.localeCompare(right.url));
};

/**
 * Every file under a client build directory, relative to it, with `/` separators.
 *
 * @param clientDirectory - The client build directory.
 * @returns The files, sorted.
 */
export const listClientFiles = (clientDirectory: string): string[] =>
  readdirSync(clientDirectory, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      join(entry.parentPath, entry.name)
        .slice(clientDirectory.length + 1)
        .replaceAll('\\', '/'),
    )
    .toSorted((left, right) => left.localeCompare(right));

/**
 * Static imports and stylesheets of one built chunk. The files a chunk merely names (`assets`: images, font fallbacks)
 * load when something renders them, so they are cached on first use like any other hashed file, never precached.
 *
 * Dynamic imports are not followed; code loaded on demand enters the list only as a `workerHeldRoots` root. Following
 * them would drag in the editor, the viewer and kernel bundles.
 */
const expandChunk = (reference: string, manifestKey: string | undefined, build: ClientBuildView): readonly string[] => {
  if (manifestKey === undefined) {
    if (reference.startsWith('/assets/') && reference.endsWith('.js')) {
      throw new Error(`Service worker precache references a hashed asset absent from the build manifest: ${reference}`);
    }
    return [];
  }
  const chunk = build.manifest[manifestKey];
  const next: string[] = [];
  for (const imported of chunk?.imports ?? []) {
    const importedFile = build.manifest[imported]?.file;
    if (importedFile === undefined) {
      throw new Error(`Build manifest entry ${manifestKey} imports unknown chunk ${imported}`);
    }
    next.push(`/${importedFile}`);
  }
  for (const stylesheet of chunk?.css ?? []) {
    next.push(`/${stylesheet}`);
  }
  return next;
};

/**
 * The precache entries for a list of files: hashed files without a revision, every other file with its content
 * digest, so a deploy that changes a document makes the browser install a new worker.
 *
 * @param files - Root-relative URLs ({@link collectPrecacheFiles}).
 * @param readBytes - Bytes of a client-relative path.
 * @returns The entries, in the files' order.
 */
export const precacheEntries = (
  files: readonly string[],
  readBytes: (relativePath: string) => Uint8Array<ArrayBuffer>,
): PrecacheEntry[] =>
  files.map((url) => ({
    url,
    revision: isHashedUrl(url)
      ? null
      : createHash('sha256')
          .update(readBytes(url.slice(1)))
          .digest('hex')
          .slice(0, 32),
  }));
