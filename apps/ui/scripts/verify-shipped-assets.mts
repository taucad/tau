/* oxlint-disable no-await-in-loop -- Hash one file at a time to bound memory on large WASM runtimes. */
/**
 * Prove that every file the UI build copied verbatim ships with the bytes it was built with.
 *
 * The build writes `tau-asset-receipt.json`, which lists every emitted file with its integrity and marks the files
 * it compiled with a source map. Deploy steps after the build may rewrite compiled files (Sentry and PostHog add
 * debug ids). They must not change any other file: WASM modules are fetched with Subresource Integrity, and the
 * PicoGK and C# hosts check every runtime file against their own manifests, so a changed byte reaches users as
 * "PicoGK runtime resource integrity mismatch". Run this after the last step that can rewrite `build/client`.
 *
 * It also re-checks the service worker's precache list (progressive loading PL7, shell invariant 8,
 * `build/service-worker-precache.json`): every entry with a content revision (the shell documents, fonts and other
 * unhashed files) must still match its file, or installed workers would replay a document the deploy no longer
 * serves. Hashed `/assets/*` entries carry no revision, so a debug-id rewrite of a compiled chunk is allowed.
 *
 * And it holds the worker's pack list (offline PWA blueprint KA5a, `build/service-worker-packs.json`) to what ships:
 * each tuple equals its receipt entry, no listed file's entry carries a source map (such a file is left in place while
 * debug ids are injected and is not re-hashed), and every shipped file `isPackUrl` names has a tuple, source maps and
 * the `.br`/`.gz` twins of listed URLs aside. OW6a drops what the list does not name, so the list must be complete on
 * what ships. A kill-switch build (`TAU_SERVICE_WORKER_KILL_SWITCH=true`) ships its packs beside a retiring worker that
 * lists none: it is held to an empty list instead.
 *
 * Usage: node apps/ui/scripts/verify-shipped-assets.mts <client-dir>
 * Exit codes: 0 verified, 1 a file changed or is missing, 2 usage.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { z } from 'zod';
/* oxlint-disable no-restricted-imports -- Native Node deploy step reads the build's helpers without bundler aliases. */
import { resolveServiceWorkerKillSwitch, serviceWorkerKillSwitchVariable } from '../build-environment.ts';
import {
  isPackUrl,
  listClientFiles,
  packContentTypeOf,
  packFileListFile,
  precacheEntries,
  precacheListFile,
  readPackSet,
} from './precache-list.ts';
/* oxlint-enable no-restricted-imports */

const receiptName = 'tau-asset-receipt.json';
const receiptSchema = z.object({
  schema: z.literal('tau-ui-asset-receipt-v1'),
  algorithm: z.literal('sha384'),
  assets: z.array(
    z.object({
      path: z.string().min(1),
      bytes: z.number().int().nonnegative(),
      integrity: z.string().startsWith('sha384-'),
      sourceMap: z.literal(true).optional(),
    }),
  ),
});

const readOptional = async (file: string): Promise<Uint8Array<ArrayBuffer> | undefined> => {
  try {
    return Uint8Array.from(await readFile(file));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    throw error;
  }
};

/**
 * Re-hash every receipt entry without a source map.
 * @param client - The built client directory, such as `apps/ui/build/client`.
 * @returns How many files were checked, and one line per file that changed or is missing, sorted.
 */
export const verifyShippedAssets = async (
  client: string,
): Promise<{ readonly checked: number; readonly problems: readonly string[] }> => {
  const receiptBytes = await readOptional(path.join(client, receiptName));
  if (!receiptBytes) {
    return { checked: 0, problems: [`${receiptName}: missing, so nothing the build copied verbatim can be checked`] };
  }
  const receipt = receiptSchema.parse(JSON.parse(new TextDecoder().decode(receiptBytes)));
  const problems: string[] = [];
  let checked = 0;
  for (const entry of receipt.assets) {
    if (entry.sourceMap) {
      continue;
    }
    checked += 1;
    const bytes = await readOptional(path.join(client, entry.path));
    if (!bytes) {
      // React Router removes Vite's build manifest after the build; it is never served.
      if (!entry.path.startsWith('.vite/')) {
        problems.push(`${entry.path}: missing`);
      }
      continue;
    }
    const integrity = `sha384-${createHash('sha384').update(bytes).digest('base64')}`;
    if (integrity !== entry.integrity) {
      problems.push(
        `${entry.path}: ${String(bytes.byteLength)} bytes with ${integrity}, ` +
          `but the build wrote ${String(entry.bytes)} bytes with ${entry.integrity}`,
      );
    }
  }
  return { checked, problems: problems.toSorted() };
};

const precacheSchema = z.array(z.object({ url: z.string().startsWith('/'), revision: z.string().nullable() }));

/**
 * Re-check every revisioned precache entry against the file the deploy ships.
 *
 * @param client - The built client directory; the list sits beside it.
 * @returns How many entries were checked, and one line per entry that changed or is missing, sorted.
 */
export const verifyPrecacheRevisions = async (
  client: string,
): Promise<{ readonly checked: number; readonly problems: readonly string[] }> => {
  const listBytes = await readOptional(path.join(client, '..', precacheListFile));
  if (!listBytes) {
    const worker = await readOptional(path.join(client, 'service-worker.js'));
    return { checked: 0, problems: worker ? [`${precacheListFile}: missing beside a built service worker`] : [] };
  }
  const entries = precacheSchema.parse(JSON.parse(new TextDecoder().decode(listBytes)));
  const problems: string[] = [];
  let checked = 0;
  for (const entry of entries) {
    if (entry.revision === null) {
      continue;
    }
    checked += 1;
    const bytes = await readOptional(path.join(client, entry.url.slice(1)));
    if (!bytes) {
      problems.push(`${entry.url}: precached, but missing`);
      continue;
    }
    const [current] = precacheEntries([entry.url], () => bytes);
    if (current?.revision !== entry.revision) {
      problems.push(
        `${entry.url}: precached with revision ${entry.revision}, but the file now has ${String(current?.revision)}`,
      );
    }
  }
  return { checked, problems: problems.toSorted() };
};

const packListSchema = z.array(z.tuple([z.string().startsWith('/'), z.string(), z.number(), z.string()]));

/**
 * Hold the worker's pack list (offline PWA blueprint KA5a) to the receipt and to the files that ship.
 *
 * @param client - The built client directory; the list sits beside it.
 * @param options - Whether this is a kill-switch build, which must list nothing.
 * @returns How many tuples were checked, and one line per problem, sorted.
 */
export const verifyPackFiles = async (
  client: string,
  options: Readonly<{ killSwitch: boolean }>,
): Promise<{ readonly checked: number; readonly problems: readonly string[] }> => {
  const listBytes = await readOptional(path.join(client, '..', packFileListFile));
  if (!listBytes) {
    const worker = await readOptional(path.join(client, 'service-worker.js'));
    return { checked: 0, problems: worker ? [`${packFileListFile}: missing beside a built service worker`] : [] };
  }
  const tuples = packListSchema.parse(JSON.parse(new TextDecoder().decode(listBytes)));
  if (options.killSwitch) {
    return {
      checked: 0,
      problems:
        tuples.length === 0
          ? []
          : [
              `${packFileListFile}: ${String(tuples.length)} tuple(s) in a kill switch build, whose retiring worker lists none`,
            ],
    };
  }
  const receiptBytes = await readOptional(path.join(client, receiptName));
  const receipt = receiptBytes
    ? receiptSchema.parse(JSON.parse(new TextDecoder().decode(receiptBytes)))
    : { assets: [] as z.infer<typeof receiptSchema>['assets'] };
  const byUrl = new Map(receipt.assets.map((asset) => [`/${asset.path}`, asset]));
  const problems: string[] = [];
  const listed = new Set<string>();
  for (const [url, integrity, bytes, contentType] of tuples) {
    listed.add(url);
    const entry = byUrl.get(url);
    if (entry === undefined) {
      problems.push(`${url}: listed, but the asset receipt has no entry for it`);
      continue;
    }
    if (entry.integrity !== integrity || entry.bytes !== bytes || packContentTypeOf(url) !== contentType) {
      problems.push(
        `${url}: listed with ${String(bytes)} bytes, ${integrity} and ${contentType}, ` +
          `but the receipt has ${String(entry.bytes)} bytes, ${entry.integrity} and ${packContentTypeOf(url)}`,
      );
    }
    if (entry.sourceMap) {
      problems.push(`${url}: listed, but compiled with a source map, so the deploy may rewrite it after its tuple`);
    }
  }
  const packs = readPackSet({
    readText: (relativePath) => {
      try {
        return readFileSync(path.join(client, relativePath), 'utf8');
      } catch {
        return undefined;
      }
    },
  });
  /** A precompressed twin: a listed URL followed by `.br` or `.gz`, never any other name with that ending. */
  const isTwinOfListed = (url: string): boolean =>
    (url.endsWith('.br') || url.endsWith('.gz')) && listed.has(url.slice(0, -'.br'.length));
  for (const file of listClientFiles(client)) {
    const url = `/${file}`;
    if (isPackUrl(url, packs) && !listed.has(url) && !url.endsWith('.map') && !isTwinOfListed(url)) {
      problems.push(`${url}: shipped as a pack file, but not listed in ${packFileListFile}`);
    }
  }
  return { checked: tuples.length, problems: problems.toSorted() };
};

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const [client, ...extra] = process.argv.slice(2);
  if (!client || extra.length > 0) {
    console.error('Usage: node apps/ui/scripts/verify-shipped-assets.mts <client-dir>');
    process.exit(2);
  }
  const { checked, problems } = await verifyShippedAssets(client);
  for (const problem of problems) {
    console.error(`::error::A file the UI build copied verbatim changed after the build: ${problem}`);
  }
  const precache = await verifyPrecacheRevisions(client);
  for (const problem of precache.problems) {
    console.error(`::error::A file the service worker precaches changed after the build: ${problem}`);
  }
  const packList = await verifyPackFiles(client, {
    killSwitch: resolveServiceWorkerKillSwitch(process.env[serviceWorkerKillSwitchVariable]),
  });
  for (const problem of packList.problems) {
    console.error(`::error::The service worker's pack list does not match what ships: ${problem}`);
  }
  if (problems.length > 0 || precache.problems.length > 0 || packList.problems.length > 0) {
    process.exit(1);
  }
  console.log(`Verified ${String(checked)} file(s) the UI build copied verbatim under ${client}.`);
  console.log(`Verified ${String(precache.checked)} revisioned service worker precache entr(ies) under ${client}.`);
  console.log(`Verified ${String(packList.checked)} service worker pack list entr(ies) under ${client}.`);
}
