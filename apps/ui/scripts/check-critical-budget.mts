#!/usr/bin/env node
/**
 * Guard G3 of the progressive loading architecture (Brain `research/progressive-loading-architecture.md`,
 * Enforcement), and its shell invariant 7, "no early kernel", on the web client build.
 *
 * For each route class of `critical-path.mts` it measures the interactive tier on the real build output: the
 * chunks the class's roots load statically (`.vite/manifest.json`, the same walk as `staticChunkFiles`) and their
 * stylesheets. It reports brotli bytes, request count and the largest chunk against `critical-budget.json`, and
 * names every heavy module family (`critical-path.mts`) found among the closure's module ids, which come from the
 * module-id manifest the build writes (`@taucad/vite/module-id-manifest`). So it sees what the source guards
 * cannot: a package reached through another package, and a module the bundler merged into a shared chunk.
 *
 * The budget is a ratchet, on the one `adaptive` entry:
 * - growth past the tolerance fails;
 * - landing under the budget by more than the ratchet margin fails too, until the budget is lowered, so a gain is
 *   kept (`--write` rewrites the entry's numbers from this build);
 * - a heavy family found and not listed under the class's `knownHeavy` fails, and so does a listed one no longer
 *   found, so the list only shrinks.
 * Raising a budget is a one-line change to the budget file that names its reason in the commit.
 *
 * "No early kernel": no module the documents may preload (the React Router manifest's entry and route modules,
 * their imports and styles, and every link in a prerendered HTML file) is a wasm file, a worker or verbatim
 * runtime asset, or a chunk holding a kernel module.
 *
 * The warm manifest (PL8, `app/lib/warm-manifest.ts`): every file it lists for a class is in that class's measured
 * closure, and none is a wasm file, a worker or runtime asset, or a chunk holding any heavy module family, so warming
 * the next step never fetches a viewer, three.js, kernel, wasm or worker asset. It also reports what each warm-up
 * prefetches once idle, after the warming page's own interactive tier.
 *
 * The service worker's lists (PL7, shell invariant 8, `scripts/build-service-worker.ts`; offline PWA blueprint revision
 * 6, OW1). The precache list is the device store, not the first load, so the first-load rules above do not read it.
 * The install list (the boot tier) equals the list generated from the registry (each answered class's document, its
 * references, its interactive tier, the modules the worker holds beyond it, `workerHeldRoots`, and the file service's
 * workers, `bootWorkers`), so nothing was added by hand; it holds each guarded class's measured closure; every entry is
 * in the catalogue and none is a pack, a source map, a `.data` file or build metadata; editor-only code stays out of
 * it (SSR bundle policy rule 7): no entry is a chunk holding a heavy module family or its stylesheet, a wasm file, a
 * worker or a runtime asset, except the declared boot workers' own files and, for a family other than the editor, the
 * closure of an `offline` page's document, the one way a heavy family enters the boot tier (progressive loading rule
 * 12, offline PWA blueprint OW5), whose growth of the boot tier it prints; hashed `/assets/*` entries carry no
 * revision, every other entry carries one, and none carries an `integrity`. The written catalogue equals the one
 * enumerated from the build output, holds no pack, and stays within its recorded files, bytes and brotli bytes
 * (`critical-budget.json` `catalogue`, held by its own fractional `catalogueLimits`). It also reports both
 * sizes. A build with the kill switch (`TAU_SERVICE_WORKER_KILL_SWITCH=true`, read here as the build read it) must list
 * nothing.
 *
 * "No split route module" (React Router 8 migration B8, RR6): no route's client loader, action, middleware or hydrate
 * fallback is split into a chunk of its own ({@link findSplitRouteModules}).
 *
 * One build (adaptive app deployment mode charter W12, I11): every bundle is the adaptive app, measured against the
 * one `adaptive` entry with the usual tolerance and ratchet. The entry was first written from `main` with `--write`
 * (gate G1's record holds the proof that the adaptive increment stayed within its bounds).
 *
 * Usage (after `nx build ui`):
 *   node apps/ui/scripts/check-critical-budget.mts             # check the entry
 *   node apps/ui/scripts/check-critical-budget.mts --write     # rebaseline it
 *
 * Exit codes:
 *   0  Every class within budget, no early kernel and no split route module
 *   1  A budget, heavy-family, early-kernel, warm-manifest, precache or split-route-module violation, or a missing
 *      build output
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, constants } from 'node:zlib';
import type { ModuleIdManifest, ModuleIdManifestChunk } from '@taucad/vite/module-id-manifest';
import { criticalRouteClasses, heavyFamilyOfModuleId } from '#scripts/critical-path.mts';
import { rootKeys, staticClosure } from '#scripts/interactive-closure.ts';
import type { ViteManifest } from '#scripts/interactive-closure.ts';
/* oxlint-disable no-restricted-imports -- Native Node scripts read the registry without bundler aliases. */
import { bootWorkers, routeClasses, workerHeldRoots, workerRouteClasses } from '../app/lib/route-classes.ts';
import type { WorkerRouteClass } from '../app/lib/route-classes.ts';
import { resolveServiceWorkerKillSwitch, serviceWorkerKillSwitchVariable } from '../build-environment.ts';
import {
  bootWorkerFiles,
  catalogueExclusion,
  catalogueListFile,
  collectCatalogueFiles,
  collectPrecacheFiles,
  isHashedUrl,
  isPackUrl,
  listClientFiles,
  precacheListFile,
  readNamedFiles,
  readKernelAssetIndex,
  readPackSet,
  moduleGraphFile,
} from './precache-list.ts';
import type { CatalogueEntry, ClientBuildView, PackSet, PrecacheDocument } from './precache-list.ts';
import { checkPackRule } from './pack-rule.ts';
import type { ModuleGraphDocument } from './kernel-asset-index.ts';
import { isWarmableHref, parseWarmManifest, warmHrefs, warmManifestFile } from '../app/lib/warm-manifest.ts';
import type { WarmManifest } from '../app/lib/warm-manifest.ts';
/* oxlint-enable no-restricted-imports */

/** The ratcheted numbers of one route class. */
export type ClassBudget = {
  brotliBytes: number;
  requests: number;
  largestChunkBrotliBytes: number;
  /** Heavy families the class's interactive tier holds today, each with the work package that removes it. */
  knownHeavy: Record<string, string>;
};

/** The one budget entry (adaptive app deployment mode W12): every build is adaptive. */
export type BuildVariant = 'adaptive';

export type BudgetFile = {
  $comment?: string;
  /** Growth allowed before a check fails: a fraction of the budget for bytes, a count for requests. */
  tolerance: { bytes: number; requests: number };
  /** How far under budget a class may land before the budget must be lowered. */
  ratchetMargin: { bytes: number; requests: number };
  variants: Partial<Record<BuildVariant, Record<string, ClassBudget>>>;
  /**
   * The catalogue the service worker holds (offline PWA blueprint revision 6): the client output less maps, `.data`,
   * metadata, the worker scripts and packs. Brotli bytes at quality 5, the wire estimate the blueprint states.
   */
  catalogue?: CatalogueBudget;
  /** The catalogue's own limits, fractions of its files, bytes and brotli bytes (see {@link CatalogueLimits}). */
  catalogueLimits: CatalogueLimits;
};

/** The catalogue's recorded size. */
export type CatalogueBudget = { files: number; bytes: number; brotliBytes: number };

/**
 * The catalogue's tolerance and ratchet margin, each a fraction applied alike to its files, bytes and brotli bytes. The
 * catalogue holds thousands of files, so the class budgets' fixed request count would fail an ordinary docs or example
 * change; a fraction lets a few files through and still fails a whole family leaking in.
 */
export type CatalogueLimits = { tolerance: number; ratchetMargin: number };

/** What one route class's interactive tier measures. */
export type ClassMeasure = {
  brotliBytes: number;
  requests: number;
  largestChunkBrotliBytes: number;
  largestChunk: string;
  files: string[];
  /** Each heavy family found, with the closure's chunks holding it. */
  heavy: Map<string, string[]>;
  /** Rendered bytes per module id in the closure, before minification. */
  moduleBytes: Map<string, number>;
};

const scriptDirectory = fileURLToPath(new URL('.', import.meta.url));
const appDirectory = join(scriptDirectory, '..');
const budgetPath = join(appDirectory, 'critical-budget.json');

/** The paths of one web build under `apps/ui`. */
type BuildPaths = Readonly<{ root: string; client: string; moduleIds: string }>;

const buildPaths = (directory: string): BuildPaths => {
  const root = resolve(appDirectory, directory);
  return { root, client: join(root, 'client'), moduleIds: join(root, 'client-module-ids.json') };
};

/** The value of `--name <value>` in the arguments, if given. */
const argumentValue = (name: string): string | undefined => {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
};

/**
 * Measure one route class.
 *
 * @param input - The manifest, the module-id manifest's chunks by file, the roots, and a brotli size reader.
 * @returns The measure.
 */
export const measureClass = (input: {
  manifest: ViteManifest;
  chunksByFile: ReadonlyMap<string, ModuleIdManifestChunk>;
  roots: readonly string[];
  brotliSize: (file: string) => number;
}): ClassMeasure => {
  const { js, css } = staticClosure(input.manifest, rootKeys(input.manifest, input.roots));
  const files = [...js, ...css];
  let brotliBytes = 0;
  let largestChunkBrotliBytes = 0;
  let largestChunk = '';
  for (const file of files) {
    const size = input.brotliSize(file);
    brotliBytes += size;
    if (file.endsWith('.js') && size > largestChunkBrotliBytes) {
      largestChunkBrotliBytes = size;
      largestChunk = file;
    }
  }
  const heavy = new Map<string, string[]>();
  const moduleBytes = new Map<string, number>();
  for (const file of js) {
    const chunk = input.chunksByFile.get(file);
    if (chunk === undefined) {
      throw new Error(`check-critical-budget: the module-id manifest has no chunk ${file}`);
    }
    for (const module of chunk.modules) {
      moduleBytes.set(module.id, (moduleBytes.get(module.id) ?? 0) + module.renderedLength);
      const family = heavyFamilyOfModuleId(module.id)?.name;
      if (family !== undefined) {
        const holders = heavy.get(family) ?? [];
        if (!holders.includes(file)) {
          holders.push(file);
        }
        heavy.set(family, holders);
      }
    }
  }
  return { brotliBytes, requests: files.length, largestChunkBrotliBytes, largestChunk, files, heavy, moduleBytes };
};

/**
 * Compare a measure with its budget.
 *
 * @param input - The class's name in messages, what the build measured, the checked-in budget (undefined when the
 *   class has none yet) and the budget file's tolerance and ratchet margin.
 * @returns One message per violation; empty when the class passes.
 */
export const compareWithBudget = (input: {
  label: string;
  measure: ClassMeasure;
  budget: ClassBudget | undefined;
  limits: Pick<BudgetFile, 'tolerance' | 'ratchetMargin'>;
}): string[] => {
  const { label, measure, budget, limits } = input;
  if (budget === undefined) {
    return [`${label}: no budget for this class; run with --write to record one`];
  }
  const problems: string[] = [];
  const bytes = (name: string, measured: number, allowed: number): void => {
    if (measured > Math.round(allowed * (1 + limits.tolerance.bytes))) {
      problems.push(
        `${label}: ${name} ${measured} B exceeds the budget ${allowed} B by more than ${limits.tolerance.bytes * 100}%`,
      );
    } else if (measured < Math.round(allowed * (1 - limits.ratchetMargin.bytes))) {
      problems.push(
        `${label}: ${name} ${measured} B is more than ${limits.ratchetMargin.bytes * 100}% under the budget ${allowed} B; lower the budget (--write) to keep the gain`,
      );
    }
  };
  bytes('brotli bytes', measure.brotliBytes, budget.brotliBytes);
  bytes('largest chunk', measure.largestChunkBrotliBytes, budget.largestChunkBrotliBytes);
  if (measure.requests > budget.requests + limits.tolerance.requests) {
    problems.push(
      `${label}: ${measure.requests} requests exceed the budget ${budget.requests} by more than ${limits.tolerance.requests}`,
    );
  } else if (measure.requests < budget.requests - limits.ratchetMargin.requests) {
    problems.push(
      `${label}: ${measure.requests} requests are more than ${limits.ratchetMargin.requests} under the budget ${budget.requests}; lower the budget (--write)`,
    );
  }
  for (const [family, files] of measure.heavy) {
    if (!(family in budget.knownHeavy)) {
      problems.push(
        `${label}: the interactive tier holds the heavy family '${family}' (${files.join(', ')}); load it behind import()`,
      );
    }
  }
  for (const family of Object.keys(budget.knownHeavy)) {
    if (!measure.heavy.has(family)) {
      problems.push(`${label}: '${family}' is no longer in the interactive tier; remove it from knownHeavy`);
    }
  }
  return problems;
};

/** The modules route module splitting (`splitRouteModules`, on by default in React Router 8) can move out of a route's own chunk. */
const splitModuleFields = [
  'clientLoaderModule',
  'clientActionModule',
  'clientMiddlewareModule',
  'hydrateFallbackModule',
] as const;

/** The React Router browser manifest's preload-relevant fields, and the split modules of a route. */
export type RouterManifest = {
  entry: { module: string; imports: readonly string[] };
  routes: Record<
    string,
    { module: string; imports?: readonly string[]; css?: readonly string[] } & Partial<
      Record<(typeof splitModuleFields)[number], string>
    >
  >;
};

/**
 * The route modules split out of their route's chunk (React Router 8 migration B8, RR6). None exists today. A split
 * chunk loads outside the patched `loadRouteModule`, so a deploy that stops serving it gets no stale-build reload, and
 * this check's preload walk does not see it; when one first appears, that gap is reviewed and this list updated.
 *
 * @param router - The React Router browser manifest.
 * @returns One line per split module.
 */
export const findSplitRouteModules = (router: RouterManifest): string[] =>
  Object.entries(router.routes).flatMap(([id, route]) =>
    splitModuleFields.flatMap((field) => {
      const file = route[field];
      return file === undefined ? [] : [`${id} splits ${field} ${file}`];
    }),
  );

const linkPattern = /<link\b[^>]*\brel=["']?(?:modulepreload|preload|prefetch)["']?[^>]*>/giu;
const hrefPattern = /\bhref=["']?([^"'\s>]+)/iu;

/**
 * The hrefs a prerendered document preloads or prefetches.
 *
 * @param html - The document.
 * @returns The hrefs, in document order.
 */
export const preloadHrefs = (html: string): string[] =>
  [...html.matchAll(linkPattern)].flatMap((match) => {
    const href = hrefPattern.exec(match[0])?.[1];
    return href === undefined ? [] : [href];
  });

/**
 * Shell invariant 7: the preloadable files that are kernel, wasm or worker assets.
 *
 * @param input - Every file a document may preload, keyed by where it came from, and the module-id manifest.
 * @returns One message per offender; empty when the invariant holds.
 */
export const findEarlyKernelPreloads = (input: {
  preloads: ReadonlyMap<string, readonly string[]>;
  moduleIds: ModuleIdManifest;
}): string[] => {
  const chunks = new Map(input.moduleIds.chunks.map((chunk) => [chunk.fileName, chunk]));
  const scriptAssets = new Set(
    input.moduleIds.assets.filter((asset) => /\.[cm]?js$/u.test(asset.fileName)).map((asset) => asset.fileName),
  );
  const problems: string[] = [];
  for (const [origin, hrefs] of input.preloads) {
    for (const href of hrefs) {
      const file = href.replace(/^\//u, '').split(/[?#]/u, 1)[0] ?? '';
      if (file.endsWith('.wasm')) {
        problems.push(`${origin} preloads the wasm file ${href}`);
      } else if (scriptAssets.has(file)) {
        problems.push(`${origin} preloads ${href}, a worker or runtime asset`);
      } else {
        const kernel = chunks.get(file)?.modules.find((module) => heavyFamilyOfModuleId(module.id)?.kernel === true);
        if (kernel !== undefined) {
          problems.push(`${origin} preloads ${href}, a chunk holding the kernel module ${kernel.id}`);
        }
      }
    }
  }
  return problems;
};

/**
 * The warm manifest's violations: a class it lists that the guards do not measure or the reverse, and a listed file
 * outside its class's measured closure, not a warmable URL, a wasm file, a worker or runtime asset, or a chunk holding
 * any heavy module family.
 *
 * @param input - The parsed manifest (`undefined` when it is missing or malformed), each class's measured closure
 *   (build-relative files) and the module-id manifest.
 * @returns One message per violation; empty when the manifest holds.
 */
export const findWarmManifestProblems = (input: {
  warm: WarmManifest | undefined;
  closures: ReadonlyMap<string, readonly string[]>;
  manifest: ViteManifest;
  moduleIds: ModuleIdManifest;
}): string[] => {
  if (input.warm === undefined) {
    return [`warm manifest: build/client/${warmManifestFile} is missing or not version 1`];
  }
  const chunks = new Map(input.moduleIds.chunks.map((chunk) => [chunk.fileName, chunk]));
  const assets = new Set(input.moduleIds.assets.map((asset) => asset.fileName));
  const problems: string[] = [];
  for (const id of input.closures.keys()) {
    if (!(id in input.warm.classes)) {
      problems.push(`warm manifest: no list for the guarded class '${id}'`);
    }
  }
  for (const [id, hrefs] of Object.entries(input.warm.classes)) {
    const closure = input.closures.get(id);
    if (closure === undefined) {
      problems.push(`warm manifest: '${id}' is not a class the critical-path guards measure`);
      continue;
    }
    const inClosure = new Set(closure);
    for (const href of hrefs) {
      const file = href.replace(/^\//u, '');
      // A stylesheet is heavy with the chunks that import it: the viewer's styles go where the viewer goes.
      const owners = file.endsWith('.css')
        ? Object.values(input.manifest).flatMap((chunk) => (chunk.css?.includes(file) === true ? [chunk.file] : []))
        : [file];
      const heavy = owners
        .flatMap((owner) => chunks.get(owner)?.modules ?? [])
        .find((module) => heavyFamilyOfModuleId(module.id) !== undefined);
      if (!isWarmableHref(href) || file.endsWith('.wasm')) {
        problems.push(`warm manifest: ${id} lists ${href}, which is not a script or stylesheet of /assets`);
      } else if (!inClosure.has(file)) {
        problems.push(`warm manifest: ${id} lists ${href}, which is outside its interactive tier`);
      } else if (assets.has(file) && !file.endsWith('.css')) {
        problems.push(`warm manifest: ${id} lists ${href}, a worker or runtime asset`);
      } else if (heavy !== undefined) {
        problems.push(
          `warm manifest: ${id} lists ${href}, which belongs with the ${heavyFamilyOfModuleId(heavy.id)?.name ?? ''} module ${heavy.id}`,
        );
      }
    }
  }
  return problems;
};

/** One entry of the precache list as the build wrote it; anything beyond `url` and `revision` is a violation. */
export type WrittenPrecacheEntry = Readonly<{
  url: string;
  // oxlint-disable-next-line typescript/no-restricted-types -- Workbox's precache wire value for "no revision".
  revision?: string | null;
  integrity?: string;
}>;

/** What one install entry is checked against: the build manifests, the catalogue and the boot workers' files. */
type PrecacheEntryContext = Readonly<{
  manifest: ViteManifest;
  chunks: ReadonlyMap<string, ModuleIdManifestChunk>;
  assets: ReadonlySet<string>;
  catalogue: ReadonlySet<string> | undefined;
  bootWorkerFiles: ReadonlySet<string>;
  offlinePageFiles: ReadonlySet<string>;
  packs: PackSet | undefined;
}>;

/** The family the editor's modules form, which no `offline` page admits to the boot tier (SSR bundle policy rule 7). */
const editorFamily = 'editor';

/**
 * The modules a file holds: a chunk's own, or for a stylesheet those of the chunks that import it, since a stylesheet
 * is heavy with the chunks that import it.
 */
const modulesOfFile = (
  url: string,
  manifest: ViteManifest,
  chunks: ReadonlyMap<string, ModuleIdManifestChunk>,
): ModuleIdManifestChunk['modules'] => {
  const file = url.replace(/^\//u, '');
  const owners = file.endsWith('.css')
    ? Object.values(manifest).flatMap((chunk) => (chunk.css?.includes(file) === true ? [chunk.file] : []))
    : [file];
  return owners.flatMap((owner) => chunks.get(owner)?.modules ?? []);
};

/**
 * The heavy module that keeps a file out of the boot tier ({@link modulesOfFile}): none for a chunk or stylesheet an
 * `offline` page's document reaches, unless it holds an editor module, whatever else it holds (progressive loading
 * rule 12, SSR bundle policy rule 7).
 */
const refusedHeavyModule = (
  url: string,
  context: PrecacheEntryContext,
): ModuleIdManifestChunk['modules'][number] | undefined => {
  const heavy = modulesOfFile(url, context.manifest, context.chunks).filter(
    (module) => heavyFamilyOfModuleId(module.id) !== undefined,
  );
  const editor = heavy.find((module) => heavyFamilyOfModuleId(module.id)?.name === editorFamily);
  return editor ?? (context.offlinePageFiles.has(url) ? undefined : heavy[0]);
};

/**
 * The violations of one install entry. The install list is the boot tier, so editor-only code stays out of it (SSR
 * bundle policy rule 7): a chunk holding a heavy module family, or its stylesheet, and a wasm file, a worker or a
 * runtime asset are refused, except the declared boot workers' own files (`route-classes.ts` `bootWorkers`) and, for a
 * family other than the editor, a chunk or stylesheet an `offline` page's document reaches (progressive loading rule
 * 12, offline PWA blueprint OW5). A file outside the catalogue (a pack, a source map, a `.data` file, build metadata,
 * the worker scripts, or any file the catalogue does not hold) and a wrong revision are refused too.
 */
const precacheEntryProblems = (entry: WrittenPrecacheEntry, context: PrecacheEntryContext): string[] => {
  const problems: string[] = [];
  const excluded = catalogueExclusion(entry.url, context.packs);
  if (excluded === 'pack') {
    problems.push(`precache: ${entry.url} is a pack, which the kernel pack store keeps, never the precache`);
  } else if (excluded !== undefined) {
    problems.push(`precache: ${entry.url} is a ${excluded} file, which is never precached`);
  } else if (context.catalogue !== undefined && !context.catalogue.has(entry.url)) {
    problems.push(`precache: ${entry.url} is not in the catalogue`);
  } else if (!context.bootWorkerFiles.has(entry.url)) {
    const file = entry.url.replace(/^\//u, '');
    const heavy = refusedHeavyModule(entry.url, context);
    if (file.endsWith('.wasm') || (context.assets.has(file) && /\.[cm]?js$/u.test(file))) {
      problems.push(`precache: ${entry.url} is a wasm, worker or runtime asset outside the boot workers`);
    } else if (heavy !== undefined) {
      problems.push(
        `precache: ${entry.url} belongs with the ${heavyFamilyOfModuleId(heavy.id)?.name ?? ''} module ${heavy.id}, which stays out of the boot tier`,
      );
    }
  }
  const hashed = isHashedUrl(entry.url);
  if (hashed && entry.revision !== null) {
    problems.push(`precache: ${entry.url} is hashed by name but carries a revision`);
  } else if (!hashed && typeof entry.revision !== 'string') {
    problems.push(`precache: ${entry.url} carries no content revision`);
  }
  if (Object.keys(entry).some((key) => key !== 'url' && key !== 'revision')) {
    problems.push(`precache: ${entry.url} carries ${Object.keys(entry).join(', ')}; only url and revision are allowed`);
  }
  return problems;
};

/**
 * The heavy module families a set of files holds, sorted: what an `offline` page's document brings into the boot tier
 * (progressive loading rule 12, offline PWA blueprint OW5).
 *
 * @param files - Root-relative URLs, such as one document's closure.
 * @param manifest - The build manifest, for the chunks that import a stylesheet.
 * @param moduleIds - The module-id manifest the build writes.
 * @returns The families' names; empty when the files hold none.
 */
export const heavyFamiliesOfFiles = (
  files: readonly string[],
  manifest: ViteManifest,
  moduleIds: ModuleIdManifest,
): string[] => {
  const chunks = new Map(moduleIds.chunks.map((chunk) => [chunk.fileName, chunk]));
  const families = new Set<string>();
  for (const url of files) {
    for (const module of modulesOfFile(url, manifest, chunks)) {
      const family = heavyFamilyOfModuleId(module.id)?.name;
      if (family !== undefined) {
        families.add(family);
      }
    }
  }
  return [...families].toSorted();
};

/**
 * Files a worker document names that the precache may leave out: the icon sprites, which the sprite loader fetches after
 * first paint (`svg-sprite-loader.tsx`). A sprite that fails to load costs the icons, never the boot.
 */
export const isPrecacheExemptFile = (url: string): boolean => /^\/assets\/[\w-]*sprite[\w-]*\.svg$/u.test(url);

/**
 * The service worker precache list's violations (shell invariant 8).
 *
 * @param input - The written list (`undefined` when missing), the list the registry generates for this build, each
 *   guarded class's measured closure, the classes the worker answers, the build manifests, the boot workers' files and
 *   the catalogue.
 * @returns One message per violation; empty when the list holds.
 */
export const findPrecacheProblems = (input: {
  entries: readonly WrittenPrecacheEntry[] | undefined;
  expected: readonly string[];
  closures: ReadonlyMap<string, readonly string[]>;
  workerClassIds: readonly string[];
  manifest: ViteManifest;
  moduleIds: ModuleIdManifest;
  /**
   * The declared boot workers' files (`route-classes.ts` `bootWorkers`: each entry and its static imports), the one
   * place a worker, or a heavy family it imports, may enter the boot tier.
   */
  bootWorkerFiles?: ReadonlySet<string>;
  /**
   * The files the `offline` pages' documents reach (each document's closure), the one way a heavy family other than the
   * editor enters the boot tier (progressive loading rule 12, offline PWA blueprint OW5).
   */
  offlinePageFiles?: ReadonlySet<string>;
  /** The kill switch build (`TAU_SERVICE_WORKER_KILL_SWITCH=true`): its retiring worker precaches nothing. */
  killSwitch?: boolean;
  /**
   * Each worker document and every same-origin file it names, in markup or in script text (`readNamedFiles`): a
   * precached shell boots offline, or past asset retention, only if all of them are precached (D4).
   */
  named?: ReadonlyMap<string, readonly string[]>;
  /** The catalogue's URLs: every install entry must be one (offline PWA blueprint revision 6, OW1). */
  catalogue?: ReadonlySet<string>;
  /** The build's packs (`readPackSet`: the kernel asset index through the mapping). */
  packs?: PackSet;
}): string[] => {
  if (input.entries === undefined) {
    return [`precache: build/${precacheListFile} is missing`];
  }
  if (input.killSwitch === true) {
    return input.entries.map(
      (entry) => `precache: ${entry.url} is listed, but the kill switch worker precaches nothing`,
    );
  }
  const listed = new Set(input.entries.map((entry) => entry.url));
  const expected = new Set(input.expected);
  const problems = [
    ...[...expected]
      .filter((url) => !listed.has(url))
      .map((url) => `precache: ${url} is generated from the registry but not in the worker's list`),
    ...[...listed]
      .filter((url) => !expected.has(url))
      .map((url) => `precache: ${url} is in the worker's list but not generated from the registry`),
  ];
  for (const [document, named] of input.named ?? []) {
    problems.push(
      ...named
        .filter((url) => !listed.has(url) && !isPrecacheExemptFile(url))
        .map((url) => `precache: ${document} names ${url}, which the worker does not precache`),
    );
  }
  for (const [id, closure] of input.closures) {
    if (input.workerClassIds.includes(id)) {
      problems.push(
        ...closure
          .filter((file) => !listed.has(`/${file}`))
          .map((file) => `precache: ${id}'s interactive tier holds /${file}, which the worker does not precache`),
      );
    }
  }
  const context: PrecacheEntryContext = {
    manifest: input.manifest,
    chunks: new Map(input.moduleIds.chunks.map((chunk) => [chunk.fileName, chunk])),
    assets: new Set(input.moduleIds.assets.map((asset) => asset.fileName)),
    catalogue: input.catalogue,
    bootWorkerFiles: input.bootWorkerFiles ?? new Set(),
    offlinePageFiles: input.offlinePageFiles ?? new Set(),
    packs: input.packs,
  };
  return [...problems, ...input.entries.flatMap((entry) => precacheEntryProblems(entry, context))];
};

/**
 * The catalogue's violations (offline PWA blueprint revision 6, OW1): a written list that is not the one enumerated
 * from the build output, a pack in it, or a size outside its recorded budget (its own limits, `catalogueLimits`, a
 * ratchet: growth past the tolerance fails, and so does landing under by more than the margin, until `--write`).
 * Under `--write` only the size comparison is skipped, since the run records the new sizes; the list checks still run.
 *
 * @param input - The written catalogue (`undefined` when missing), the generated one, what the build measured, the
 *   recorded budget, the budget file's limits, whether the build ships the kill switch, and whether the run is
 *   `--write`.
 * @returns One message per violation; empty when the catalogue holds.
 */
export const findCatalogueProblems = (input: {
  written: readonly CatalogueEntry[] | undefined;
  expected: readonly CatalogueEntry[];
  measure: CatalogueBudget;
  budget: CatalogueBudget | undefined;
  limits: CatalogueLimits;
  killSwitch?: boolean;
  /** The build's packs (`readPackSet`). */
  packs?: PackSet;
  /** `--write`: the run records the measured sizes, so only they go unchecked. */
  write?: boolean;
}): string[] => {
  if (input.written === undefined) {
    return [`catalogue: build/${catalogueListFile} is missing`];
  }
  if (input.killSwitch === true) {
    return input.written.map((entry) => `catalogue: ${entry.url} is listed, but the kill switch worker holds nothing`);
  }
  const key = (entry: CatalogueEntry): string => `${entry.group} ${entry.url}`;
  const written = new Set(input.written.map((entry) => key(entry)));
  const expected = new Set(input.expected.map((entry) => key(entry)));
  const problems = [
    ...input.expected
      .filter((entry) => !written.has(key(entry)))
      .map((entry) => `catalogue: ${entry.url} is generated from the build output but not in the written catalogue`),
    ...input.written
      .filter((entry) => !expected.has(key(entry)))
      .map((entry) => `catalogue: ${entry.url} is in the written catalogue but not generated from the build output`),
    ...input.written
      .filter((entry) => isPackUrl(entry.url, input.packs))
      .map((entry) => `catalogue: ${entry.url} is a pack, which the kernel pack store keeps, never the catalogue`),
    ...input.written.flatMap((entry) => {
      const { bytes } = entry as { bytes?: unknown };
      const generated = input.expected.find((candidate) => candidate.url === entry.url)?.bytes;
      if (typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes < 0) {
        return [`catalogue: ${entry.url} records no size in bytes, which the worker's headroom rule sums`];
      }
      return generated !== undefined && generated !== bytes
        ? [`catalogue: ${entry.url} records ${String(bytes)} bytes, but the file has ${String(generated)}`]
        : [];
    }),
  ];
  const { budget, measure, limits } = input;
  if (input.write === true) {
    return problems;
  }
  if (budget === undefined) {
    return [...problems, 'catalogue: no budget recorded; run with --write to record one'];
  }
  const percent = (fraction: number): string => `${Math.round(fraction * 100)}%`;
  // Each row: the measured value as the message names it, its verbs (over, under), and the budget as named.
  for (const [measured, allowed, subject, [over, under], allowedText] of [
    [measure.files, budget.files, `${measure.files} files`, ['exceed', 'are'], `${budget.files}`],
    [measure.bytes, budget.bytes, `${measure.bytes} B`, ['exceeds', 'is'], `${budget.bytes} B`],
    [
      measure.brotliBytes,
      budget.brotliBytes,
      `brotli ${measure.brotliBytes} B`,
      ['exceeds', 'is'],
      `${budget.brotliBytes} B`,
    ],
  ] as const) {
    if (measured > Math.round(allowed * (1 + limits.tolerance))) {
      problems.push(
        `catalogue: ${subject} ${over} the budget ${allowedText} by more than ${percent(limits.tolerance)}`,
      );
    } else if (measured < Math.round(allowed * (1 - limits.ratchetMargin))) {
      problems.push(
        `catalogue: ${subject} ${under} more than ${percent(limits.ratchetMargin)} under the budget ${allowedText}; lower the budget (--write) to keep the gain`,
      );
    }
  }
  return problems;
};

function readJson<T>(path: string): T {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T;
  } catch (error) {
    throw new Error(`check-critical-budget: cannot read ${path}; run nx build ui first`, { cause: error });
  }
}

const readRouterManifest = (clientDirectory: string): RouterManifest => {
  const assets = join(clientDirectory, 'assets');
  const candidates = readdirSync(assets).filter((name) => /^manifest-[\w-]+\.js$/u.test(name));
  for (const name of candidates) {
    const text = readFileSync(join(assets, name), 'utf8');
    const prefix = 'window.__reactRouterManifest=';
    if (text.startsWith(prefix)) {
      return JSON.parse(text.slice(prefix.length).replace(/;\s*$/u, '')) as RouterManifest;
    }
  }
  throw new Error('check-critical-budget: no React Router manifest under build/client/assets');
};

const htmlFiles = (directory: string): string[] =>
  readdirSync(directory, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.html'))
    .map((entry) => join(entry.parentPath, entry.name));

/** Every file a document may preload, by origin. */
const documentPreloads = (clientDirectory: string): Map<string, string[]> => {
  const router = readRouterManifest(clientDirectory);
  const preloads = new Map<string, string[]>([['entry', [router.entry.module, ...router.entry.imports]]]);
  for (const [id, route] of Object.entries(router.routes)) {
    preloads.set(`route ${id}`, [route.module, ...(route.imports ?? []), ...(route.css ?? [])]);
  }
  for (const file of htmlFiles(clientDirectory)) {
    preloads.set(file.slice(clientDirectory.length + 1), preloadHrefs(readFileSync(file, 'utf8')));
  }
  return preloads;
};

const formatBytes = (bytes: number): string => `${(bytes / 1024).toFixed(1)} KiB`;

/** The package a module id belongs to, for the byte attribution report. */
const packageOf = (id: string): string => {
  const nodeModules = id.lastIndexOf('node_modules/');
  if (nodeModules !== -1) {
    const [scope = '', name = ''] = id.slice(nodeModules + 'node_modules/'.length).split('/');
    return scope.startsWith('@') ? `${scope}/${name}` : scope;
  }
  const [top = '', second = '', third = ''] = id.split('/');
  return top === 'packages' && second === 'plugins' ? `${top}/${second}/${third}` : `${top}/${second}`;
};

const topEntries = (bytes: ReadonlyMap<string, number>, count: number): string[] =>
  [...bytes]
    .toSorted((left, right) => right[1] - left[1])
    .slice(0, count)
    .map(([name, size]) => `    ${formatBytes(size).padStart(10)}  ${name}`);

const attribution = (measure: ClassMeasure): string[] => {
  const packages = new Map<string, number>();
  for (const [id, size] of measure.moduleBytes) {
    packages.set(packageOf(id), (packages.get(packageOf(id)) ?? 0) + size);
  }
  return [
    '  Largest packages (rendered bytes, before minification):',
    ...topEntries(packages, 15),
    '  Largest modules:',
    ...topEntries(measure.moduleBytes, 15),
  ];
};

/**
 * The `offline` pages' documents (progressive loading rule 12, offline PWA blueprint OW5): every file their closures
 * reach, the one way a heavy family enters the boot tier, and each page whose closure holds one, with its families.
 */
const readOfflinePages = (input: {
  workerClasses: readonly WorkerRouteClass[];
  precacheDocuments: readonly PrecacheDocument[];
  clientView: ClientBuildView;
  manifest: ViteManifest;
  moduleIds: ModuleIdManifest;
}): { files: Set<string>; heavyPages: Map<string, string[]> } => {
  const closures = input.workerClasses.flatMap((workerClass, index) => {
    const precacheDocument = input.precacheDocuments[index];
    const offlinePage =
      workerClass.delivery === 'offline-only' &&
      workerClass.routeClass.delivery !== 'static-shell' &&
      workerClass.routeClass.offline !== undefined;
    return offlinePage && precacheDocument !== undefined
      ? [[workerClass.document, collectPrecacheFiles([precacheDocument], input.clientView)] as const]
      : [];
  });
  const heavyPages = new Map<string, string[]>();
  for (const [document, files] of closures) {
    const families = heavyFamiliesOfFiles(files, input.manifest, input.moduleIds);
    if (families.length > 0) {
      heavyPages.set(document, families);
    }
  }
  return { files: new Set(closures.flatMap(([, files]) => files)), heavyPages };
};

/**
 * The line that prints what the heavy families the `offline` pages admit add to the boot tier (rule 12): the entries
 * the boot tier holds only because of those pages, in brotli and device bytes.
 */
const heavyOfflineGrowth = (input: {
  bootTier: readonly string[];
  heavyPages: ReadonlyMap<string, readonly string[]>;
  precacheDocuments: readonly PrecacheDocument[];
  clientView: ClientBuildView;
  sizeOf: (url: string) => number;
  brotliSize: (url: string) => number;
}): string => {
  const withoutHeavyPages = new Set(
    collectPrecacheFiles(
      input.precacheDocuments.filter(({ document }) => !input.heavyPages.has(document)),
      input.clientView,
      { heldRoots: workerHeldRoots, bootWorkers },
    ),
  );
  const grown = input.bootTier.filter((url) => !withoutHeavyPages.has(url));
  const bytes = grown.reduce((total, url) => total + input.sizeOf(url), 0);
  const brotliBytes = grown.reduce((total, url) => total + input.brotliSize(url), 0);
  const pages = [...input.heavyPages].map(([document, families]) => `${document} (${families.join(', ')})`);
  return `Heavy families admitted to the boot tier through offline pages (rule 12): ${pages.join(', ') || 'none'}; they grow it by ${formatBytes(brotliBytes)} brotli (${(brotliBytes / 1_000_000).toFixed(2)} MB; ${(bytes / 1_000_000).toFixed(2)} MB on the device) in ${grown.length} entries`;
};

/** One build read for measuring: its manifests and a brotli size reader. */
const readBuild = (paths: BuildPaths) => {
  const manifest = readJson<ViteManifest>(join(paths.client, '.vite', 'manifest.json'));
  const moduleIds = readJson<ModuleIdManifest>(paths.moduleIds);
  const chunksByFile = new Map(moduleIds.chunks.map((chunk) => [chunk.fileName, chunk]));
  const sizes = new Map<string, number>();
  const brotliSize = (file: string): number => {
    let size = sizes.get(file);
    if (size === undefined) {
      size = brotliCompressSync(readFileSync(join(paths.client, file)), {
        params: { [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY },
      }).length;
      sizes.set(file, size);
    }
    return size;
  };
  return { manifest, moduleIds, chunksByFile, brotliSize };
};

const main = (): void => {
  const write = process.argv.includes('--write');
  const paths = buildPaths(argumentValue('--build') ?? 'build');
  const clientDirectory = paths.client;
  const { manifest, moduleIds, chunksByFile, brotliSize } = readBuild(paths);
  const budgetFile = readJson<BudgetFile>(budgetPath);
  const variant: BuildVariant = 'adaptive';
  const problems: string[] = [];

  const budgets = budgetFile.variants[variant] ?? {};
  const measured: Record<string, ClassBudget> = {};
  const closures = new Map<string, readonly string[]>();
  for (const routeClass of criticalRouteClasses) {
    const measure = measureClass({ manifest, chunksByFile, roots: routeClass.roots, brotliSize });
    closures.set(routeClass.id, measure.files);
    const budget = budgets[routeClass.id];
    const { label } = routeClass;
    console.info(
      `${label}: ${formatBytes(measure.brotliBytes)} brotli in ${measure.requests} requests; largest chunk ${measure.largestChunk} ${formatBytes(measure.largestChunkBrotliBytes)}; heavy: ${[...measure.heavy.keys()].join(', ') || 'none'}`,
    );
    measured[routeClass.id] = {
      brotliBytes: measure.brotliBytes,
      requests: measure.requests,
      largestChunkBrotliBytes: measure.largestChunkBrotliBytes,
      knownHeavy: Object.fromEntries(
        [...measure.heavy.keys()]
          .toSorted()
          .map((family) => [family, budget?.knownHeavy[family] ?? 'unowned: name the work package that removes it']),
      ),
    };
    const classProblems = compareWithBudget({ label, measure, budget, limits: budgetFile });
    if (classProblems.length > 0 && !write) {
      problems.push(...classProblems, ...attribution(measure));
    }
  }

  problems.push(...findEarlyKernelPreloads({ preloads: documentPreloads(clientDirectory), moduleIds }));
  problems.push(...findSplitRouteModules(readRouterManifest(clientDirectory)));

  const precacheListPath = join(paths.root, precacheListFile);
  const killSwitch = resolveServiceWorkerKillSwitch(process.env[serviceWorkerKillSwitchVariable]);
  const precache = existsSync(precacheListPath) ? readJson<WrittenPrecacheEntry[]>(precacheListPath) : undefined;
  const workerClasses = workerRouteClasses();
  const clientView: ClientBuildView = {
    readText: (relativePath) =>
      existsSync(join(clientDirectory, relativePath))
        ? readFileSync(join(clientDirectory, relativePath), 'utf8')
        : undefined,
    exists: (relativePath) => existsSync(join(clientDirectory, relativePath)),
    manifest,
    files: listClientFiles(clientDirectory),
  };
  const precacheDocuments: PrecacheDocument[] = workerClasses.map((workerClass) => ({
    document: workerClass.document,
    roots: workerClass.routeClass.interactive ?? [],
  }));
  const bootTier = collectPrecacheFiles(precacheDocuments, clientView, { heldRoots: workerHeldRoots, bootWorkers });
  const offlinePages = readOfflinePages({ workerClasses, precacheDocuments, clientView, manifest, moduleIds });
  const packs = readPackSet(clientView);
  const catalogue = collectCatalogueFiles(clientView.files ?? [], bootTier, {
    packs,
    sizeOf: (relativePath) => readFileSync(join(clientDirectory, relativePath)).length,
  });
  // The pack rule (offline PWA blueprint revision 6, OW3): the index, read through the mapping, against the definition.
  if (!killSwitch) {
    const index = readKernelAssetIndex(clientView);
    if (index === undefined) {
      problems.push('pack rule: the build wrote no kernel asset index (tau-kernel-assets.json), so no wasm is a pack');
    }
    const packRule = checkPackRule({
      graphs: (clientView.files ?? [])
        .filter((file) => moduleGraphFile.test(file))
        .map((file) => JSON.parse(clientView.readText(file) ?? '{}') as ModuleGraphDocument),
      index,
      files: clientView.files ?? [],
      readText: clientView.readText,
      catalogue: new Set(catalogue.map((entry) => entry.url)),
    });
    problems.push(...packRule.problems);
    console.info(
      `Pack rule: ${String(packRule.sourcePacks.size)} packs by the index through the mapping; wasm packs ${[
        ...packRule.sourcePacks,
      ]
        .filter((url) => url.endsWith('.wasm'))
        .map((url) => url.replace(/^\/assets\//u, ''))
        .toSorted()
        .join(', ')}`,
    );
  }
  problems.push(
    ...findPrecacheProblems({
      entries: precache,
      expected: bootTier,
      catalogue: new Set(catalogue.map((entry) => entry.url)),
      packs,
      closures,
      workerClassIds: workerClasses.map((workerClass) => workerClass.routeClass.id),
      manifest,
      moduleIds,
      bootWorkerFiles: new Set(bootWorkerFiles(clientView, bootWorkers)),
      offlinePageFiles: offlinePages.files,
      killSwitch,
      named: new Map(
        precacheDocuments.map(({ document }) => [
          document,
          readNamedFiles(clientView.readText(document.slice(1)) ?? ''),
        ]),
      ),
    }),
  );
  const catalogueListPath = join(paths.root, catalogueListFile);
  const catalogueMeasure: CatalogueBudget = { files: catalogue.length, bytes: 0, brotliBytes: 0 };
  for (const { url } of catalogue) {
    const bytes = readFileSync(join(clientDirectory, url.slice(1)));
    catalogueMeasure.bytes += bytes.length;
    catalogueMeasure.brotliBytes += brotliCompressSync(bytes, {
      params: { [constants.BROTLI_PARAM_QUALITY]: 5 },
    }).length;
  }
  problems.push(
    ...findCatalogueProblems({
      written: existsSync(catalogueListPath) ? readJson<CatalogueEntry[]>(catalogueListPath) : undefined,
      expected: catalogue,
      measure: catalogueMeasure,
      budget: budgetFile.catalogue,
      limits: budgetFile.catalogueLimits,
      killSwitch,
      packs,
      write,
    }),
  );
  if (killSwitch) {
    console.info(`Service worker precache (${variant}): none, the build ships the kill switch`);
  } else if (precache !== undefined) {
    const bytes = precache.reduce((total, entry) => total + brotliSize(entry.url.slice(1)), 0);
    const withoutBootWorkers = new Set(
      collectPrecacheFiles(precacheDocuments, clientView, { heldRoots: workerHeldRoots }),
    );
    const added = bootTier.filter((url) => !withoutBootWorkers.has(url));
    const addedBytes = added.reduce((total, url) => total + brotliSize(url.slice(1)), 0);
    console.info(
      `Service worker install list, the boot tier (${variant}): ${formatBytes(bytes)} brotli in ${precache.length} entries, for ${workerClasses.map((workerClass) => workerClass.routeClass.id).join(', ')}; the boot workers (${bootWorkers.join(', ')}) add ${formatBytes(addedBytes)} in ${added.length} entries`,
    );
    console.info(
      heavyOfflineGrowth({
        bootTier,
        heavyPages: offlinePages.heavyPages,
        precacheDocuments,
        clientView,
        sizeOf: (url) => readFileSync(join(clientDirectory, url.slice(1))).length,
        brotliSize: (url) => brotliSize(url.slice(1)),
      }),
    );
  }
  const megabytes = (bytes: number): string => `${(bytes / 1_000_000).toFixed(1)} MB`;
  console.info(
    `Service worker catalogue (${variant}): ${catalogueMeasure.files} files, ${megabytes(catalogueMeasure.bytes)} on the device, ${megabytes(catalogueMeasure.brotliBytes)} brotli 5 over the wire; by group ${(
      ['boot', 'S1', 'S4', 'S2', 'S3'] as const
    )
      .map((group) => `${group} ${catalogue.filter((entry) => entry.group === group).length}`)
      .join(', ')}`,
  );

  const warm = parseWarmManifest(readJson<unknown>(join(clientDirectory, warmManifestFile)));
  problems.push(...findWarmManifestProblems({ warm, closures, manifest, moduleIds }));
  if (warm !== undefined) {
    const warmUps = [
      ...routeClasses.flatMap((routeClass) =>
        routeClass.warms === undefined
          ? []
          : [{ from: routeClass.label, target: routeClass.warms, loaded: routeClass.id }],
      ),
      { from: 'the marketing site', target: 'home', loaded: undefined },
    ];
    for (const { from, target, loaded } of warmUps) {
      const hrefs = warmHrefs(warm, target, loaded);
      const bytes = hrefs.reduce((total, href) => total + brotliSize(href.slice(1)), 0);
      console.info(
        `Warm-up from ${from}: ${target}'s interactive tier, ${formatBytes(bytes)} brotli in ${hrefs.length} prefetches once idle, after the page's own interactive tier`,
      );
    }
  }

  if (write) {
    /* The one build's entry replaces every pinned build's (W12). */
    budgetFile.variants = { [variant]: measured };
    budgetFile.catalogue = killSwitch ? budgetFile.catalogue : catalogueMeasure;
    writeFileSync(budgetPath, `${JSON.stringify(budgetFile, undefined, 2)}\n`);
    console.info(`Wrote the ${variant} budgets to ${budgetPath}`);
  }
  if (problems.length > 0) {
    console.error(problems.join('\n'));
    process.exit(1);
  }
  console.info(
    'Critical budget OK; no document preloads a kernel, wasm or worker asset; the install list is the boot tier and holds no pack; the catalogue is within its budget; no route module is split',
  );
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
