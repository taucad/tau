/**
 * SPIKE (offline-first course review R3). Not for merge.
 *
 * Rebuilds Tau's real service worker (`app/offline/service-worker.ts`) over an existing `ui:build` with the enumerated
 * whole-catalogue list (`whole-catalogue.mts`) in place of the boot-closure list, in several variants:
 *
 * - `whole-c<N>`: the install event fetches every entry in order, at most N at once (`c0`: all at once, as on main).
 * - `fallback-c<N>`: the install event fetches only the boot closure; the active worker fetches the rest in batches a
 *   page asks for (`tau-spike-fill` messages).
 *
 * Each variant is written to `build/spike-workers/<variant>.js`; `serve-spike.mts` serves the one a page's
 * `tau-spike-sw` cookie names at `/service-worker.js`. `build/client/service-worker.js` itself is left as main built
 * it, so the build checks still describe main's worker.
 *
 * Usage (from the Tau root, after `pnpm nx run ui:build`): node apps/ui/scripts/spike/build-spike-worker.mts
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { bundleServiceWorker, readDocumentBuildId } from '../build-service-worker.ts';
import { collectPrecacheFiles, precacheEntries } from '../precache-list.ts';
import type { ClientBuildView, ViteManifest } from '../precache-list.ts';
import { workerRouteClasses } from '../../app/lib/route-classes.ts';
import { enumerateCatalogue, summarise } from './whole-catalogue.mts';

const uiRoot = resolve(import.meta.dirname, '../..');
const buildDirectory = resolve(process.argv[2] ?? join(uiRoot, 'build'));
const clientDirectory = join(buildDirectory, 'client');
const resolvePath = (relativePath: string): string => join(clientDirectory, relativePath);

const build: ClientBuildView = {
  readText: (relativePath) =>
    existsSync(resolvePath(relativePath)) ? readFileSync(resolvePath(relativePath), 'utf8') : undefined,
  exists: (relativePath) => existsSync(resolvePath(relativePath)),
  manifest: JSON.parse(readFileSync(resolvePath('.vite/manifest.json'), 'utf8')) as ViteManifest,
};
const documents = workerRouteClasses().map((workerClass) => ({
  document: workerClass.document,
  roots: workerClass.routeClass.interactive ?? [],
}));
const closures = Object.fromEntries(
  documents.map((document) => [
    document.document,
    collectPrecacheFiles([document], build).filter((url) => url !== document.document),
  ]),
);
const buildId =
  documents.map(({ document }) => readDocumentBuildId(build.readText(document.slice(1)) ?? '')).find(Boolean) ?? 0;

const { rows, ordered } = enumerateCatalogue(buildDirectory);
const summary = summarise(rows);
writeFileSync(
  join(buildDirectory, 'spike-whole-catalogue.json'),
  `${JSON.stringify({ method: 'enumerated build/client; brotli quality 5 per compressible file', summary, ordered: ordered.map((row) => row.url), rows }, undefined, 1)}\n`,
);
const entries = precacheEntries(
  ordered.map((row) => row.url),
  (relativePath) => Uint8Array.from(readFileSync(resolvePath(relativePath))),
);
if (entries.length !== ordered.length || entries.some((entry, index) => entry.url !== ordered[index]?.url)) {
  throw new Error('precacheEntries changed the list order');
}
const groups: Array<{ name: string; count: number; bytes: number }> = [];
for (const row of ordered) {
  const last = groups.at(-1);
  if (last?.name === row.group) {
    last.count += 1;
    last.bytes += row.bytes;
  } else {
    groups.push({ name: row.group, count: 1, bytes: row.bytes });
  }
}

const source = join(uiRoot, 'app/offline/service-worker.ts');
const outDirectory = join(buildDirectory, 'spike-workers');
mkdirSync(outDirectory, { recursive: true });
const bundled = join(outDirectory, '.bundled.js');
await bundleServiceWorker(source, bundled);
const text = readFileSync(bundled, 'utf8');
const points = {
  manifest: 'globalThis.__WB_MANIFEST',
  classes: 'globalThis.__TAU_PRECACHE_CLASSES',
  buildId: 'globalThis.__TAU_BUILD_ID',
  spike: 'globalThis.__TAU_SPIKE',
};
for (const [name, point] of Object.entries(points)) {
  if (text.split(point).length !== 2) {
    throw new Error(`The bundled worker reads ${name} (${point}) other than once`);
  }
}
const variants = [
  ...[0, 4, 6, 8, 16].map((concurrency) => ({ mode: 'whole' as const, concurrency })),
  ...[4, 6, 8].map((concurrency) => ({ mode: 'fallback' as const, concurrency })),
];
const written: string[] = [];
for (const variant of variants) {
  const name = `${variant.mode}-c${String(variant.concurrency)}`;
  const worker = text
    .replace(points.manifest, () => JSON.stringify(entries))
    .replace(points.classes, () => JSON.stringify(closures))
    .replace(points.buildId, () => String(buildId))
    .replace(points.spike, () => JSON.stringify({ ...variant, groups }));
  writeFileSync(join(outDirectory, `${name}.js`), worker);
  written.push(name);
}
console.log(
  JSON.stringify(
    {
      buildId,
      variants: written,
      groups,
      list: summary['list:total'],
      bootClosureFiles: Object.fromEntries(Object.entries(closures).map(([document, files]) => [document, files.length])),
    },
    undefined,
    1,
  ),
);
