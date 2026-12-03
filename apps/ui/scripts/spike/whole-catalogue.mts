/**
 * SPIKE (offline-first course review R3, ruling Q1 C). Not for merge.
 *
 * The enumerated whole-catalogue precache list: every file the client build emits, except source maps, `.data` files,
 * build metadata and packs (kernel wasm, its precompressed twins and the C# language bundle). Tool wasm (esbuild, the
 * OpenSCAD language service, draco, importers, codecs) is in. The list is made by enumerating `build/client`, never by
 * walking imports.
 *
 * The build has no kernel asset index yet (`tau-kernel-assets.json`, KA1 of the kernel asset delivery blueprint, is not
 * built), so packs are named by the rule the course review's catalogue used: `csharp-language/`, and wasm whose name
 * is a kernel's.
 *
 * Order: the boot closure of each shell (the list today's build writes, `build/service-worker-precache.json`), then the
 * rest of S1 (code), then S2 (static), S3 (example models), S4 (tool wasm).
 *
 * Usage: node apps/ui/scripts/spike/whole-catalogue.mts [build-dir] [out.json]
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import process from 'node:process';
import { brotliCompressSync, constants } from 'node:zlib';

export type CatalogueGroup = 'boot' | 'S1' | 'S2' | 'S3' | 'S4';
export type CatalogueRow = Readonly<{
  url: string;
  group: CatalogueGroup | 'pack' | 'excluded';
  kind: string;
  bytes: number;
  brotliBytes: number;
}>;

const kernelWasm =
  /^(opencascade_|replicad_|libcascade_kcl|kcl_wasm_lib|geospec_engine|smlibwasm|pico|openrscad|manifold|render_wasm|index_bg)/u;

/** Formats a CDN would not compress again. */
export const isCompressible = (path: string): boolean => !/\.(webp|png|woff2?|glb|gz|br|ico|jpg|jpeg|zip)$/u.test(path);

const classify = (path: string): Pick<CatalogueRow, 'group' | 'kind'> => {
  const name = path.split('/').pop() ?? path;
  if (name.endsWith('.map')) {
    return { group: 'excluded', kind: 'source-map' };
  }
  if (name.endsWith('.data')) {
    return { group: 'excluded', kind: 'data' };
  }
  if (path.startsWith('.vite/') || name === 'tau-asset-receipt.json') {
    return { group: 'excluded', kind: 'build-metadata' };
  }
  if (path === 'service-worker.js' || path === 'offline-shell-worker.js') {
    return { group: 'excluded', kind: 'service-worker-script' };
  }
  if (path.startsWith('csharp-language/')) {
    return { group: 'pack', kind: 'csharp-language' };
  }
  if (/\.wasm(\.br|\.gz)?$/u.test(name)) {
    if (kernelWasm.test(name)) {
      return { group: 'pack', kind: name.endsWith('.wasm') ? 'kernel-wasm' : 'kernel-wasm-twin' };
    }
    return { group: 'S4', kind: name.startsWith('esbuild') ? 'tool-wasm:esbuild' : 'tool-wasm' };
  }
  if (name.endsWith('.js') || name.endsWith('.mjs')) {
    if (name.startsWith('kernel-types')) {
      return { group: 'S2', kind: 'kernel-types' };
    }
    return { group: 'S1', kind: /\.worker-|worker\.entry|-worker-/u.test(name) ? 'worker-script' : 'script' };
  }
  if (name.endsWith('.css')) {
    return { group: 'S1', kind: 'style' };
  }
  if (name.endsWith('.html')) {
    return { group: 'S1', kind: 'document' };
  }
  if (/\.(ttf|woff2?|otf)$/u.test(name)) {
    return { group: 'S2', kind: 'font' };
  }
  if (/\.(webp|png|svg|ico|jpe?g|gif|avif)$/u.test(name)) {
    return { group: 'S2', kind: 'image' };
  }
  if (name.endsWith('.glb') || name.endsWith('.gltf')) {
    return { group: 'S3', kind: 'example-model' };
  }
  if (name.endsWith('.md')) {
    return { group: 'S2', kind: 'markdown' };
  }
  if (name.endsWith('.json') || name.endsWith('.webmanifest')) {
    return { group: 'S2', kind: 'json' };
  }
  return { group: 'S2', kind: 'other' };
};

const walk = (directory: string): string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? walk(join(directory, entry.name)) : [join(directory, entry.name)],
  );

const groupOrder: readonly CatalogueGroup[] = ['boot', 'S1', 'S2', 'S3', 'S4'];

/**
 * Enumerate a client build and order its catalogue.
 *
 * @param buildDirectory - The UI build directory (holding `client/` and `service-worker-precache.json`).
 * @param measureBrotli - Whether to compress each file to estimate its wire size (brotli quality 5).
 * @returns Every row (excluded and packs included, for the record) and the ordered list.
 */
export const enumerateCatalogue = (
  buildDirectory: string,
  measureBrotli = true,
): { rows: CatalogueRow[]; ordered: CatalogueRow[] } => {
  const client = join(buildDirectory, 'client');
  const boot = new Set(
    (JSON.parse(readFileSync(join(buildDirectory, 'service-worker-precache.json'), 'utf8')) as { url: string }[]).map(
      (entry) => entry.url,
    ),
  );
  const rows = walk(client).map((file): CatalogueRow => {
    const path = relative(client, file).split('\\').join('/');
    const url = `/${path}`;
    const classified = classify(path);
    const buffer = readFileSync(file);
    const group = boot.has(url) && classified.group !== 'excluded' ? 'boot' : classified.group;
    const brotliBytes =
      group === 'excluded' || !measureBrotli
        ? 0
        : isCompressible(path)
          ? brotliCompressSync(buffer, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } }).length
          : buffer.length;
    return { url, group, kind: classified.kind, bytes: buffer.length, brotliBytes };
  });
  const missingBoot = [...boot].filter((url) => !rows.some((row) => row.url === url));
  if (missingBoot.length > 0) {
    throw new Error(`Boot closure files missing from the output: ${missingBoot.join(', ')}`);
  }
  const ordered = groupOrder.flatMap((group) =>
    rows.filter((row) => row.group === group).toSorted((left, right) => left.url.localeCompare(right.url)),
  );
  return { rows, ordered };
};

export const summarise = (rows: readonly CatalogueRow[]): Record<string, { files: number; bytes: number; brotliBytes: number }> => {
  const out: Record<string, { files: number; bytes: number; brotliBytes: number }> = {};
  const add = (key: string, row: CatalogueRow): void => {
    const total = (out[key] ??= { files: 0, bytes: 0, brotliBytes: 0 });
    total.files += 1;
    total.bytes += row.bytes;
    total.brotliBytes += row.brotliBytes;
  };
  for (const row of rows) {
    add(`group:${row.group}`, row);
    add(`kind:${row.group}:${row.kind}`, row);
    if (groupOrder.includes(row.group as CatalogueGroup)) {
      add('list:total', row);
      if (row.group === 'boot' || row.group === 'S1') {
        add('list:boot+S1', row);
      }
      if (row.group !== 'S4') {
        add('list:boot+S1..S3', row);
      }
    }
  }
  return out;
};

if (import.meta.url === `file://${process.argv[1] ?? ''}`) {
  const buildDirectory = resolve(process.argv[2] ?? 'apps/ui/build');
  const out = resolve(process.argv[3] ?? join(buildDirectory, 'spike-whole-catalogue.json'));
  const { rows, ordered } = enumerateCatalogue(buildDirectory);
  const summary = summarise(rows);
  writeFileSync(
    out,
    `${JSON.stringify({ method: 'enumerated build/client; brotli quality 5 per compressible file; MB = 10^6 bytes', summary, ordered: ordered.map((row) => row.url), rows }, undefined, 1)}\n`,
  );
  console.log(JSON.stringify(summary, undefined, 1));
}
