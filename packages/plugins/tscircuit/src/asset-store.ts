/**
 * The project asset store: part assets downloaded from tscircuit's hosts, kept in the project by content (blueprint
 * R2, R3, R17, R18).
 *
 * It sits in the project filesystem at `node_modules/.tau-tscircuit/`, beside the bundler's `node_modules/.tau-bundler/`
 * and like it a per-project cache, never project source, so vendor bytes stay out of what a project shares:
 *
 * - `objects/<sha256>`: an asset's bytes, named by their SHA-256.
 * - `requests/<sha256 of the URL>.json`: `{ schemaVersion, kind, url, sha256, size, mediaType }` for one canonical URL.
 *
 * The record is written after its object, so a record always names complete bytes, and a read checks the size and
 * digest and takes a mismatch as a miss. A record's path follows from its URL alone, so the kernel's `resolve` lists it
 * as a build dependency before anything is downloaded, and the board renders again when it appears.
 *
 * A download goes only to an admitted host over HTTPS, with no credentials and no referrer; it refuses redirects, is
 * bounded by a timeout and a size cap, runs at most `concurrency` at a time per project, is shared by every render that
 * needs the same URL, and stops when every render waiting on it is cancelled. Assets are 3D models (`model`) and KiCad
 * footprints (`kicad-footprint`). A KiCad footprint host is mutable, so the stored record is what pins a footprint: a
 * stored URL is never requested again.
 */

import { sha256Bytes, sha256String } from '@taucad/runtime/kernel';

import { normalizeModelUrl, withoutCachebust } from '#model-resolver.js';

/** The store's directory in the project filesystem. */
export const assetStoreRoot = 'node_modules/.tau-tscircuit';

/** The model CDN of tscircuit: any 3D model on it is admitted. */
const modelHost = 'modelcdn.tscircuit.com';

/**
 * The KiCad library cache of tscircuit, which `@tscircuit/eval` resolves `kicad:` footprints from: only a
 * `/<Library>/<Footprint>.kicad_mod` footprint and its `.step` model are admitted.
 */
const kicadHost = 'kicad-mod-cache.tscircuit.com';

/**
 * The hosts the kernel downloads part assets from, over HTTPS only (blueprint R3, D9): tscircuit's model CDN and its
 * KiCad library cache. The kernel's `permissions.network` and the web CSP list exactly these.
 */
export const assetHosts: readonly string[] = [modelHost, kicadHost];

/** Download bounds. Mutable only so tests can shorten the timeout. */
export const acquisitionLimits = { timeoutMilliseconds: 15_000, maximumBytes: 32 * 1024 * 1024, concurrency: 4 };

/** What kind of asset a record holds: a 3D model, or a KiCad `.kicad_mod` footprint. */
export type AssetKind = 'model' | 'kicad-footprint';

/** The filesystem calls the store makes, all on canonical root-relative paths. */
export type AssetFileSystem = {
  exists(path: string): Promise<boolean>;
  readFile(path: string): Promise<Uint8Array<ArrayBuffer>>;
  writeFile(path: string, content: string | Uint8Array<ArrayBuffer>): Promise<void>;
  ensureDir(path: string): Promise<void>;
};

/** Why a download did not produce an asset. */
export type AssetFailure = 'timeout' | 'too-large' | 'redirect' | 'network' | `http-${number}`;

/** The store's answer for one URL. */
export type AssetOutcome =
  | { readonly kind: 'stored'; readonly bytes: Uint8Array<ArrayBuffer>; readonly mediaType: string }
  | { readonly kind: 'missing' }
  | { readonly kind: 'failed'; readonly reason: AssetFailure };

type AssetRecord = {
  readonly schemaVersion: 1;
  readonly kind: AssetKind;
  readonly url: string;
  readonly sha256: string;
  readonly size: number;
  readonly mediaType: string;
};

type Tracer = {
  startSpan(
    name: string,
    attributes?: Record<string, string | number | boolean>,
  ): { end(attributes?: Record<string, string | number | boolean>): void };
};

const digestPattern = /^[\da-f]{64}$/u;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/**
 * The URL a model reference is stored and requested under: without core's `cachebust_origin`, as the URL parser
 * spells it.
 * @param url - A model reference.
 * @returns The canonical URL.
 */
export const canonicalAssetUrl = (url: string): string => normalizeModelUrl(withoutCachebust(url));

/** A KiCad library or footprint name: KiCad's own characters, never a dot segment or another path separator. */
const kicadSegment = /^[\w+,-][\w.+,-]{0,127}$/u;

/** Where Tau downloads a `kicad:` footprint from: tscircuit's KiCad library cache. */
export type KicadFootprintUrls = {
  /** `Library/Footprint`. */
  readonly name: string;
  /** The `.kicad_mod` footprint. */
  readonly footprint: string;
  /** Its STEP model, the URL `@tscircuit/eval` gives the part as `cadModel.stepUrl`. */
  readonly model: string;
};

/**
 * The URLs Tau downloads a `kicad:` footprint from, as `@tscircuit/eval` names them on tscircuit's KiCad library cache.
 * @param reference - The name after `kicad:`: `Library/Footprint`, or KiCad's own `Library:Footprint`.
 * @returns The URLs, or `undefined` for a name that is not one library and one footprint (it is never requested).
 */
export const kicadFootprintUrls = (reference: string): KicadFootprintUrls | undefined => {
  // KiCad writes `Library:Footprint`; the cache's paths are `Library/Footprint`.
  const name = reference.replace(':', '/');
  const segments = name.split('/');
  if (segments.length !== 2 || !segments.every((segment) => kicadSegment.test(segment))) {
    return undefined;
  }
  const base = `https://${kicadHost}/${name}`;
  return { name, footprint: `${base}.kicad_mod`, model: `${base}.step` };
};

/** The KiCad file a URL on the KiCad library cache names exactly, as {@link kicadFootprintUrls} spells it. */
const kicadFileOf = (url: URL): 'kicad_mod' | 'step' | undefined => {
  const match = /^\/(.+)\.(kicad_mod|step)$/u.exec(url.pathname);
  if (!match || url.search !== '' || url.hash !== '') {
    return undefined;
  }
  const [, path = '', extension] = match;
  let name: string;
  try {
    name = decodeURIComponent(path);
  } catch {
    return undefined;
  }
  const urls = kicadFootprintUrls(name);
  const file = extension === 'kicad_mod' ? 'kicad_mod' : 'step';
  return urls && new URL(file === 'step' ? urls.model : urls.footprint).href === url.href ? file : undefined;
};

/**
 * Whether the kernel may download an asset of this kind from this URL: HTTPS without credentials or a port, and for a
 * model any URL on the model CDN or a KiCad footprint's STEP model, for a KiCad footprint only its `.kicad_mod` file.
 * @param url - A canonical asset URL.
 * @param kind - The asset's kind.
 * @returns True for an admitted URL.
 */
export const isAdmittedAssetUrl = (url: string, kind: AssetKind): boolean => {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const { protocol, hostname, username, password, port } = parsed;
  if (protocol !== 'https:' || username !== '' || password !== '' || port !== '') {
    return false;
  }
  if (hostname === kicadHost) {
    return kicadFileOf(parsed) === (kind === 'model' ? 'step' : 'kicad_mod');
  }
  return kind === 'model' && hostname === modelHost;
};

/**
 * Whether the kernel may download a 3D model from this URL ({@link isAdmittedAssetUrl}).
 * @param url - A model reference.
 * @returns True for a model on {@link assetHosts} that the kernel downloads.
 */
export const isAdmittedModelUrl = (url: string): boolean => isAdmittedAssetUrl(url, 'model');

/**
 * The record path of a canonical URL.
 * @param url - A canonical asset URL.
 * @returns The record's root-relative path.
 */
export const assetRecordPath = async (url: string): Promise<string> =>
  `${assetStoreRoot}/requests/${await sha256String(url)}.json`;

const literalUrls = new RegExp(
  String.raw`(["'\x60])(https://(?:${assetHosts.map((host) => host.replaceAll('.', String.raw`\.`)).join('|')})/[^"'\x60\\\s]*)\1`,
  'gu',
);

const literalKicadNames = /(["'\u0060])kicad:([^"'\u0060\\\s]+)\1/gu;

/**
 * The record paths of the admitted model URLs a bundle names as string literals, for the kernel's dependency list.
 * @param code - Bundled module code.
 * @returns Record paths, sorted and without duplicates.
 */
export const assetRecordPathsIn = async (code: string): Promise<string[]> => {
  const urls = new Set([...code.matchAll(literalUrls)].map((match) => canonicalAssetUrl(match[2] ?? '')));
  const paths = await Promise.all(
    [...urls].filter((url) => isAdmittedModelUrl(url)).map(async (url) => assetRecordPath(url)),
  );
  return [...new Set(paths)].sort();
};

/**
 * The `kicad:` footprints a bundle names as string literals (`footprint="kicad:Library/Footprint"`), each with its
 * download URLs; a name {@link kicadFootprintUrls} refuses is left out.
 * @param code - Bundled module code.
 * @returns The footprints, without duplicates.
 */
export const kicadFootprintsIn = (code: string): KicadFootprintUrls[] => {
  const footprints = new Map<string, KicadFootprintUrls>();
  for (const match of code.matchAll(literalKicadNames)) {
    const urls = kicadFootprintUrls(match[2] ?? '');
    if (urls) {
      footprints.set(urls.name, urls);
    }
  }
  return [...footprints.values()];
};

// =============================================================================
// Reading
// =============================================================================

const readStored = async (
  filesystem: AssetFileSystem,
  url: string,
  kind: AssetKind,
): Promise<{ bytes: Uint8Array<ArrayBuffer>; mediaType: string } | undefined> => {
  const path = await assetRecordPath(url);
  if (!(await filesystem.exists(path))) {
    return undefined;
  }
  const record: unknown = JSON.parse(new TextDecoder().decode(await filesystem.readFile(path)));
  if (
    !isRecord(record) ||
    record['url'] !== url ||
    record['kind'] !== kind ||
    typeof record['sha256'] !== 'string' ||
    !digestPattern.test(record['sha256']) ||
    typeof record['mediaType'] !== 'string'
  ) {
    return undefined;
  }
  const object = `${assetStoreRoot}/objects/${record['sha256']}`;
  if (!(await filesystem.exists(object))) {
    return undefined;
  }
  const bytes = await filesystem.readFile(object);
  return bytes.byteLength === record['size'] && (await sha256Bytes(bytes)) === record['sha256']
    ? { bytes, mediaType: record['mediaType'] }
    : undefined;
};

// =============================================================================
// Downloading
// =============================================================================

class AssetDownloadError extends Error {
  public readonly reason: AssetFailure;

  public constructor(reason: AssetFailure) {
    super(`The asset download failed: ${reason}.`);
    this.reason = reason;
  }
}

const readCapped = async (response: Response, maximumBytes: number): Promise<Uint8Array<ArrayBuffer>> => {
  const reader = response.body?.getReader();
  if (!reader) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > maximumBytes) {
      throw new AssetDownloadError('too-large');
    }
    return bytes;
  }
  const chunks: Array<Uint8Array<ArrayBuffer>> = [];
  let size = 0;
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- a stream is read chunk by chunk
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    size += value.byteLength;
    if (size > maximumBytes) {
      break;
    }
    chunks.push(value);
  }
  if (size > maximumBytes) {
    await reader.cancel();
    throw new AssetDownloadError('too-large');
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
};

const stoppedMark: unique symbol = Symbol('stopped');

/** One download, bounded by the timeout and size cap and stopped by `signal`. */
const download = async (
  url: string,
  fetchImpl: typeof globalThis.fetch,
  signal: AbortSignal,
): Promise<{ bytes: Uint8Array<ArrayBuffer>; mediaType: string }> => {
  signal.throwIfAborted();
  const timedOut = new AssetDownloadError('timeout');
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(timedOut);
  }, acquisitionLimits.timeoutMilliseconds);
  const stop = (): void => {
    controller.abort(signal.reason);
  };
  signal.addEventListener('abort', stop, { once: true });
  try {
    // Raced against the signal too, so a `fetch` that ignores its signal still stops at the timeout.
    const stopped = new Promise<typeof stoppedMark>((resolve) => {
      controller.signal.addEventListener('abort', () => {
        resolve(stoppedMark);
      });
    });
    const unlessStopped = async <T>(task: Promise<T>): Promise<T> => {
      const settled = await Promise.race([task, stopped]);
      if (settled === stoppedMark) {
        throw new AssetDownloadError('network');
      }
      return settled as T;
    };
    const response = await unlessStopped(
      fetchImpl(url, {
        credentials: 'omit',
        referrer: '',
        referrerPolicy: 'no-referrer',
        redirect: 'error',
        signal: controller.signal,
      }),
    );
    if (
      response.type === 'opaqueredirect' ||
      response.redirected ||
      (response.status >= 300 && response.status < 400)
    ) {
      throw new AssetDownloadError('redirect');
    }
    if (!response.ok) {
      throw new AssetDownloadError(`http-${response.status}`);
    }
    if (Number(response.headers.get('content-length') ?? 0) > acquisitionLimits.maximumBytes) {
      throw new AssetDownloadError('too-large');
    }
    const bytes = await unlessStopped(readCapped(response, acquisitionLimits.maximumBytes));
    return { bytes, mediaType: response.headers.get('content-type') ?? 'application/octet-stream' };
  } catch (error) {
    if (signal.aborted) {
      throw signal.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError');
    }
    throw controller.signal.reason === timedOut
      ? timedOut
      : error instanceof AssetDownloadError
        ? error
        : new AssetDownloadError('network');
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
  }
};

type Pending = {
  readonly controller: AbortController;
  readonly promise: Promise<{ bytes: Uint8Array<ArrayBuffer>; mediaType: string }>;
  waiters: number;
};

/** Downloads in flight and queued for one project filesystem, shared by every render of it. */
type Downloads = { readonly pending: Map<string, Pending>; active: number; readonly queue: Array<() => void> };

const downloadsByFilesystem = new WeakMap<AssetFileSystem, Downloads>();

const downloadsOf = (filesystem: AssetFileSystem): Downloads => {
  let downloads = downloadsByFilesystem.get(filesystem);
  if (!downloads) {
    downloads = { pending: new Map(), active: 0, queue: [] };
    downloadsByFilesystem.set(filesystem, downloads);
  }
  return downloads;
};

/** Runs `task` once a concurrency slot is free, or rejects when `signal` aborts first. */
const inSlot = async <T>(downloads: Downloads, signal: AbortSignal, task: () => Promise<T>): Promise<T> => {
  if (downloads.active >= acquisitionLimits.concurrency) {
    await new Promise<void>((resolve, reject) => {
      const start = (): void => {
        signal.removeEventListener('abort', cancel);
        resolve();
      };
      const cancel = (): void => {
        downloads.queue.splice(downloads.queue.indexOf(start), 1);
        reject(signal.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError'));
      };
      downloads.queue.push(start);
      signal.addEventListener('abort', cancel, { once: true });
    });
  }
  downloads.active++;
  try {
    return await task();
  } finally {
    downloads.active--;
    downloads.queue.shift()?.();
  }
};

/** Waits for a shared download, leaving it (and aborting it when nobody else waits) when `signal` aborts. */
const waitFor = async (
  pending: Pending,
  signal: AbortSignal,
): Promise<{ bytes: Uint8Array<ArrayBuffer>; mediaType: string }> => {
  pending.waiters++;
  try {
    return await new Promise((resolve, reject) => {
      const leave = (): void => {
        reject(signal.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError'));
      };
      if (signal.aborted) {
        leave();
        return;
      }
      signal.addEventListener('abort', leave, { once: true });
      pending.promise.then(resolve, reject).finally(() => {
        signal.removeEventListener('abort', leave);
      });
    });
  } finally {
    pending.waiters--;
    if (pending.waiters === 0) {
      pending.controller.abort();
    }
  }
};

const writeStored = async (
  filesystem: AssetFileSystem,
  record: Omit<AssetRecord, 'schemaVersion' | 'sha256' | 'size'>,
  bytes: Uint8Array<ArrayBuffer>,
): Promise<void> => {
  const sha256 = await sha256Bytes(bytes);
  await filesystem.ensureDir(`${assetStoreRoot}/objects`);
  await filesystem.ensureDir(`${assetStoreRoot}/requests`);
  await filesystem.writeFile(`${assetStoreRoot}/objects/${sha256}`, bytes);
  const stored: AssetRecord = { schemaVersion: 1, ...record, sha256, size: bytes.byteLength };
  await filesystem.writeFile(await assetRecordPath(record.url), `${JSON.stringify(stored)}\n`);
};

// =============================================================================
// Store
// =============================================================================

/** A render's view of the project asset store. */
export type AssetStore = {
  /**
   * The stored bytes of an asset URL (a 3D model unless `kind` says otherwise), downloading them first when the store
   * may; never a request to a URL {@link isAdmittedAssetUrl} refuses for that kind.
   */
  lookup(url: string, kind?: AssetKind): Promise<AssetOutcome>;
  /** End the render's telemetry span: hits, misses, downloads and failures, by count only. */
  report(): void;
};

/**
 * A render's asset store over the project filesystem.
 * @param options - The filesystem, whether to download misses, the host's `fetch`, the operation's signal and tracer.
 * @returns The store; lookups of one URL within the render share one answer.
 */
export const createAssetStore = (options: {
  readonly filesystem: AssetFileSystem;
  readonly acquire: boolean;
  readonly fetch: typeof globalThis.fetch;
  readonly signal: AbortSignal;
  readonly tracer?: Tracer | undefined;
}): AssetStore => {
  const { filesystem, acquire, fetch: fetchImpl, signal, tracer } = options;
  const answers = new Map<string, Promise<AssetOutcome>>();
  const counts = { hits: 0, misses: 0, downloads: 0, failures: 0, bytes: 0 };

  const acquireAsset = async (url: string, kind: AssetKind): Promise<AssetOutcome> => {
    const downloads = downloadsOf(filesystem);
    let pending = downloads.pending.get(url);
    if (!pending) {
      const controller = new AbortController();
      const promise = (async () => {
        try {
          const asset = await inSlot(downloads, controller.signal, async () =>
            download(url, fetchImpl, controller.signal),
          );
          try {
            await writeStored(filesystem, { kind, url, mediaType: asset.mediaType }, asset.bytes);
          } catch {
            // A read-only project still renders the downloaded bytes; the next render downloads them again.
          }
          return asset;
        } finally {
          downloads.pending.delete(url);
        }
      })();
      pending = { controller, promise, waiters: 0 };
      downloads.pending.set(url, pending);
    }
    const span = tracer?.startSpan('tscircuit.asset.download', { kind, host: new URL(url).hostname });
    try {
      const asset = await waitFor(pending, signal);
      counts.downloads++;
      counts.bytes += asset.bytes.byteLength;
      span?.end({ outcome: 'downloaded', bytes: asset.bytes.byteLength });
      return { kind: 'stored', ...asset };
    } catch (error) {
      signal.throwIfAborted();
      const reason = error instanceof AssetDownloadError ? error.reason : 'network';
      counts.failures++;
      span?.end({ outcome: 'failed', reason });
      return { kind: 'failed', reason };
    }
  };

  const answer = async (url: string, kind: AssetKind): Promise<AssetOutcome> => {
    if (!isAdmittedAssetUrl(url, kind)) {
      return { kind: 'missing' };
    }
    let stored: Awaited<ReturnType<typeof readStored>>;
    try {
      stored = await readStored(filesystem, url, kind);
    } catch {
      signal.throwIfAborted();
      stored = undefined;
    }
    if (stored) {
      counts.hits++;
      return { kind: 'stored', ...stored };
    }
    if (!acquire) {
      counts.misses++;
      return { kind: 'missing' };
    }
    return acquireAsset(url, kind);
  };

  return {
    async lookup(reference, kind = 'model') {
      const url = canonicalAssetUrl(reference);
      const key = `${kind} ${url}`;
      let outcome = answers.get(key);
      if (!outcome) {
        outcome = answer(url, kind);
        answers.set(key, outcome);
      }
      return outcome;
    },
    report() {
      if (counts.hits + counts.misses + counts.downloads + counts.failures > 0) {
        tracer?.startSpan('tscircuit.assets', { acquire }).end(counts);
      }
    },
  };
};
