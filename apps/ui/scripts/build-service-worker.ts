/**
 * Builds the web app's one service worker (progressive loading PL7, `app/offline/service-worker.ts`) from real build
 * output.
 *
 * Called from `react-router.config.ts`'s `buildEnd`, the only hook that runs after prerendering, so every shell
 * document exists. The precache list is generated, never hand-maintained: for each class of the route-class registry
 * the worker answers (`workerRouteClasses`), its document, every same-origin file the document references, the class's
 * interactive roots, and the modules the worker holds beyond them (`workerHeldRoots`: Settings), all expanded through
 * the Vite build manifest's static import graph and the stylesheets' `url()` references (fonts), and the file
 * service's two worker bundles with their static imports (`bootWorkers`, offline PWA blueprint revision 6, OW1). That
 * list is the boot tier the install holds. The catalogue (every file of the client output less maps, `.data`,
 * metadata, the worker scripts, twins and packs, in fill order, each with its size in bytes; packs read from the kernel
 * asset index through the mapping) is the worker's list (OW3): Workbox's manifest carries every catalogue entry with
 * its revision, and `__TAU_CATALOGUE` each entry's group and size, so the worker installs the boot tier and fills the
 * rest. Both are written beside the output (`build/service-worker-precache.json`, the boot tier;
 * `build/service-worker-catalogue.json`). The pack list (offline PWA blueprint KA5a: every asset receipt entry
 * `isPackUrl` names, with its integrity, size and content type) goes into the worker at `__TAU_PACK_FILES` and beside
 * the output (`build/service-worker-packs.json`), which `verify-shipped-assets.mts` holds to what ships. `check-critical-budget.mts` holds both on the output (shell invariant 8).
 *
 * The worker source is bundled with Workbox's runtime modules (esbuild), and Google Workbox's `injectManifest`
 * (`workbox-build`) writes the list into it, and each answered class's closure beside it
 * ({@link precacheClassesInjectionPoint}): documents and other unhashed files with a content revision, hashed
 * `/assets/*` files with none, so a later deploy step that rewrites a compiled chunk (Sentry debug ids) cannot make an
 * entry stale; no entry carries an `integrity`. The list is also written beside the client output
 * (`build/service-worker-precache.json`, never served) for the build checks and `verify-shipped-assets.mts`.
 *
 * With the kill switch on (`TAU_SERVICE_WORKER_KILL_SWITCH=true`, `build-environment.ts`) it writes the retiring worker
 * (`app/offline/service-worker-kill-switch.ts`) at the same URL instead, and an empty precache list.
 *
 * PL11 (`@vite-pwa/react-router`'s `buildSW`) would replace only this file: the worker source and its tests stay.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build as bundle } from 'esbuild';
import { injectManifest } from 'workbox-build';
/* oxlint-disable no-restricted-imports -- Called from react-router.config.ts before app aliases exist. */
import {
  catalogueListFile,
  collectCatalogueFiles,
  collectPackFiles,
  collectPrecacheFiles,
  listClientFiles,
  packFileListFile,
  precacheEntries,
  precacheListFile,
  readAssetReceipt,
  readPackSet,
} from './precache-list.ts';
import type {
  CatalogueEntry,
  ClientBuildView,
  PackFileTuple,
  PrecacheDocument,
  PrecacheEntry,
  ViteManifest,
} from './precache-list.ts';
import type { WorkerRouteClass } from '../app/lib/route-classes.ts';
/* oxlint-enable no-restricted-imports */

/** The expression `app/offline/service-worker.ts` reads its precache list from, replaced by the list. */
export const serviceWorkerInjectionPoint = 'globalThis.__WB_MANIFEST';

/**
 * The expression the worker reads each answered class's closure from, replaced by `{ document: [file, …] }`: the
 * worker serves a class's document from its cache only while every file of that closure is stored (FP1).
 */
export const precacheClassesInjectionPoint = 'globalThis.__TAU_PRECACHE_CLASSES';

/**
 * The expression the worker reads the catalogue's groups and sizes from, replaced by `[[url, group, bytes], …]` in fill
 * order (offline PWA blueprint revision 6, OW3): the worker installs the `boot` group and fills the rest, and its
 * headroom rule sums the sizes.
 */
export const catalogueInjectionPoint = 'globalThis.__TAU_CATALOGUE';

/**
 * The expression the worker reads its pack list from (offline PWA blueprint KA5a), replaced by
 * `[[url, integrity, bytes, contentType], …]`: every asset receipt entry `isPackUrl` names. The worker's kernel route
 * and first use read it, so no page, pin or index copy is needed to know a pack file.
 */
export const packFilesInjectionPoint = 'globalThis.__TAU_PACK_FILES';

/**
 * The expression the worker reads its deploy's build id from, replaced by the number its prerendered documents publish
 * (`TAU_BUILD_ID`), or `0` when none does: a page on that build activates the worker at once (FP3).
 */
export const buildIdInjectionPoint = 'globalThis.__TAU_BUILD_ID';

/**
 * The build id a prerendered document publishes (`window.ENV.TAU_BUILD_ID`, JSON inside an inline script).
 *
 * @param html - The document.
 * @returns The build id, or `0` when it publishes none.
 */
export const readDocumentBuildId = (html: string): number => {
  const match = /TAU_BUILD_ID\\?":\\?"(\d+)/u.exec(html);
  return match?.[1] === undefined ? 0 : Number(match[1]);
};

/** Where the worker is served from, relative to the client output. */
export const serviceWorkerFile = 'service-worker.js';

/**
 * Where the retired `/usage` worker was served from (B5, up to ui@0.3.0, scope `/`). Every build writes the retiring
 * worker (`app/offline/service-worker-kill-switch.ts`) here, so a browser still holding that worker retires it and its
 * caches on its next update check, including under the kill switch, whose pages only `update()` a registration.
 */
export const retiredServiceWorkerFile = 'offline-shell-worker.js';

/**
 * Bundle a worker source into one classic script with the modules it imports (Workbox's runtime modules for the web
 * app's worker).
 *
 * @param source - The worker source.
 * @param outfile - Where the script is written.
 */
export const bundleServiceWorker = async (source: string, outfile: string): Promise<void> => {
  await bundle({
    entryPoints: [source],
    bundle: true,
    // A classic worker script: module service workers are still not universal.
    format: 'iife',
    target: 'es2022',
    minify: true,
    legalComments: 'none',
    // Workbox's development logging and assertions are compiled out.
    define: { 'process.env.NODE_ENV': '"production"' },
    outfile,
    logLevel: 'warning',
  });
};

/** What the worker is built with: its install list, each answered class's closure, and the catalogue. */
export type ServiceWorkerLists = Readonly<{
  /** The install list (the boot tier): what `__WB_MANIFEST` carries. */
  files: readonly string[];
  /** Each answered class's document and closure: what `__TAU_PRECACHE_CLASSES` carries. */
  closures: Readonly<Record<string, readonly string[]>>;
  /** The catalogue in fill order, written beside the client output ({@link catalogueListFile}). */
  catalogue: readonly CatalogueEntry[];
  /** The pack list (KA5a): what `__TAU_PACK_FILES` carries, written beside the client output ({@link packFileListFile}). */
  packFiles: readonly PackFileTuple[];
}>;

/**
 * The worker's lists for a build. The held roots and the boot workers join the install list and never a class's
 * closure, so a file of theirs that fails at install never stops the worker answering a shell (FP1): the worker serves
 * a class's document from its cache only while that closure is stored (`completeDocuments`).
 *
 * @param input - The answered documents, the client build (with its files), the held roots and the boot workers.
 * @returns The lists.
 */
export const serviceWorkerLists = (input: {
  readonly documents: readonly PrecacheDocument[];
  readonly build: ClientBuildView;
  readonly heldRoots?: readonly string[];
  readonly bootWorkers?: readonly string[];
  /** A file's size in bytes, by client-relative path. */
  readonly sizeOf?: (relativePath: string) => number;
}): ServiceWorkerLists => {
  const files = collectPrecacheFiles(input.documents, input.build, {
    heldRoots: input.heldRoots,
    bootWorkers: input.bootWorkers,
  });
  const closures = Object.fromEntries(
    input.documents.map((document) => [
      document.document,
      collectPrecacheFiles([document], input.build).filter((url) => url !== document.document),
    ]),
  );
  const packs = readPackSet(input.build);
  return {
    files,
    closures,
    catalogue: collectCatalogueFiles(input.build.files ?? [], files, { packs, sizeOf: input.sizeOf }),
    packFiles: collectPackFiles(readAssetReceipt(input.build), packs),
  };
};

/**
 * Build the service worker into the client output.
 *
 * @param options - The build directory (`build`, holding `client/`), the worker source, the retiring worker's source
 *   and the classes it answers.
 * @returns The precache list and its size, for build logging.
 */
export const buildServiceWorker = async (options: {
  readonly buildDirectory: string;
  readonly workerSourcePath: string;
  /** The retiring worker (`app/offline/service-worker-kill-switch.ts`), written at {@link retiredServiceWorkerFile}. */
  readonly retiringWorkerSourcePath: string;
  readonly classes: readonly WorkerRouteClass[];
  /**
   * Modules the worker holds beyond the classes' interactive tiers (`route-classes.ts` `workerHeldRoots`): their static
   * closures join the precache list, never a class's closure, so a missing one never stops a shell being answered.
   */
  readonly heldRoots?: readonly string[];
  /**
   * Worker bundles the worker installs beyond the classes, by entry stem (`route-classes.ts` `bootWorkers`): each and
   * its static imports join the precache list, never a class's closure.
   */
  readonly bootWorkers?: readonly string[];
  /**
   * The kill switch (`TAU_SERVICE_WORKER_KILL_SWITCH`, `build-environment.ts`): `workerSourcePath` is the retiring
   * worker (`app/offline/service-worker-kill-switch.ts`), bundled as it is, and the precache list is empty.
   */
  readonly killSwitch?: boolean;
}): Promise<{ readonly entries: readonly PrecacheEntry[]; readonly bytes: number }> => {
  const clientDirectory = join(options.buildDirectory, 'client');
  const resolvePath = (relativePath: string): string => join(clientDirectory, relativePath);
  await bundleServiceWorker(options.retiringWorkerSourcePath, resolvePath(retiredServiceWorkerFile));
  if (options.killSwitch === true) {
    await bundleServiceWorker(options.workerSourcePath, resolvePath(serviceWorkerFile));
    writeFileSync(join(options.buildDirectory, precacheListFile), '[]\n');
    writeFileSync(join(options.buildDirectory, catalogueListFile), '[]\n');
    // The retiring worker carries no pack list (KA5a): `verify-shipped-assets.mts` holds this build to an empty one.
    writeFileSync(join(options.buildDirectory, packFileListFile), '[]\n');
    return { entries: [], bytes: 0 };
  }
  const manifestPath = resolvePath('.vite/manifest.json');
  if (!existsSync(manifestPath)) {
    throw new Error(
      `The service worker needs the Vite build manifest at ${manifestPath} (build.manifest in vite.config)`,
    );
  }
  const build: ClientBuildView = {
    readText: (relativePath) =>
      existsSync(resolvePath(relativePath)) ? readFileSync(resolvePath(relativePath), 'utf8') : undefined,
    exists: (relativePath) => existsSync(resolvePath(relativePath)),
    manifest: JSON.parse(readFileSync(manifestPath, 'utf8')) as ViteManifest,
    files: listClientFiles(clientDirectory),
  };
  const documents = options.classes.map((workerClass) => ({
    document: workerClass.document,
    roots: workerClass.routeClass.interactive ?? [],
  }));
  const { files, closures, catalogue, packFiles } = serviceWorkerLists({
    documents,
    build,
    heldRoots: options.heldRoots,
    bootWorkers: options.bootWorkers,
    sizeOf: (relativePath) => statSync(resolvePath(relativePath)).size,
  });
  const readBytes = (relativePath: string): Uint8Array<ArrayBuffer> =>
    Uint8Array.from(readFileSync(resolvePath(relativePath)));
  // The install list (the boot tier) is written beside the output for the checks; the worker's list is the catalogue.
  const entries = precacheEntries(files, readBytes);
  const catalogueEntries = precacheEntries(
    catalogue.map((entry) => entry.url),
    readBytes,
  );

  const staging = mkdtempSync(join(tmpdir(), 'tau-service-worker-'));
  try {
    const bundled = join(staging, serviceWorkerFile);
    await bundleServiceWorker(options.workerSourcePath, bundled);
    const { count, warnings } = await injectManifest({
      swSrc: bundled,
      swDest: resolvePath(serviceWorkerFile),
      globDirectory: clientDirectory,
      globPatterns: [],
      injectionPoint: serviceWorkerInjectionPoint,
      additionalManifestEntries: catalogueEntries.map((entry) => ({ ...entry })),
    });
    // `workbox-build` warns about an entry with no revision, which is the point for a hashed file.
    const unexpected = warnings.filter((warning) => !/revision/iu.test(warning));
    if (unexpected.length > 0 || count !== catalogueEntries.length) {
      throw new Error(`Service worker manifest injection: ${unexpected.join('; ') || `${String(count)} entries`}`);
    }
    const injected = readFileSync(resolvePath(serviceWorkerFile), 'utf8');
    for (const point of [
      precacheClassesInjectionPoint,
      buildIdInjectionPoint,
      catalogueInjectionPoint,
      packFilesInjectionPoint,
    ]) {
      if (injected.split(point).length !== 2) {
        throw new Error(`The service worker reads ${point} other than once`);
      }
    }
    const buildId =
      documents.map(({ document }) => readDocumentBuildId(build.readText(document.slice(1)) ?? '')).find(Boolean) ?? 0;
    writeFileSync(
      resolvePath(serviceWorkerFile),
      injected
        .replace(precacheClassesInjectionPoint, () => JSON.stringify(closures))
        .replace(buildIdInjectionPoint, () => String(buildId))
        .replace(catalogueInjectionPoint, () =>
          JSON.stringify(catalogue.map((entry) => [entry.url, entry.group, entry.bytes])),
        )
        .replace(packFilesInjectionPoint, () => JSON.stringify(packFiles)),
    );
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
  writeFileSync(join(options.buildDirectory, precacheListFile), `${JSON.stringify(entries, undefined, 2)}\n`);
  writeFileSync(join(options.buildDirectory, catalogueListFile), `${JSON.stringify(catalogue, undefined, 2)}\n`);
  writeFileSync(join(options.buildDirectory, packFileListFile), `${JSON.stringify(packFiles, undefined, 2)}\n`);
  const bytes = files.reduce((total, url) => total + statSync(resolvePath(url.slice(1))).size, 0);
  return { entries, bytes };
};
