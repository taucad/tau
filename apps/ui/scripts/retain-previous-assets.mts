/**
 * Keep the previous deploys' hashed assets in a new UI deploy (TAU-UI-6).
 *
 * A deploy publishes only its own `/assets/*`, so a page loaded from the build
 * before it fails its next lazy import the moment the new one goes live. This
 * runs last in the Netlify build command, after source-map injection has given
 * every chunk its final bytes. It reads the live deploy's index of served
 * assets, downloads each asset the new build lacks from the live origin, checks
 * it against the index's integrity, and writes it beside the new build's own.
 * An asset is kept while either holds: it left the live build at most `retentionWindow` ago
 * (TAU-UI-S: staging deploys many times a day, so a count of deploys can pass within hours and a tab
 * open since then fails its next navigation), or it is within `retainedGenerations` deploys of the
 * one that built it (production deploys per release, so the window alone could keep less).
 * It then writes the new deploy's index (`tau-served-assets.json`), which the
 * next deploy reads in turn. Netlify stores files by content, so a retained
 * asset is not uploaded again.
 *
 * Besides `/assets/*`, it keeps the content-addressed runtime bundles a page starts later: the C#
 * language service (`csharp-language/<sha256>/`). A tab loaded before a deploy that changed it fetches
 * the old bundle by the address its build named, so dropping it would fail the C# service in that tab.
 * The PicoGK browser host was such a bundle until it moved to the dependency hosts; a live index that
 * still lists it is read without it ({@link retiredRuntimeBundleRoots}). They are listed in their own index,
 * `tau-served-runtimes.json`: a build from before them refuses any path outside `assets/` in
 * `tau-served-assets.json`, and a rollback to such a build must still deploy. These bundles are large and
 * rarely change, so they are not downloaded again each deploy: with
 * `TAU_RETAIN_ASSETS_STORE` set, the deploy reads them from that directory (a CI cache `deploy-ui.yml`
 * restores) when their integrity matches, and leaves in it exactly the runtime bundle files this deploy
 * serves, its own included, for the next deploy.
 *
 * Generations age per distinct build: a redeploy of the build the live deploy
 * already serves keeps every asset at the age the live index lists.
 *
 * The index also records the builds the deploy serves (`builds`: build id, generation, retirement), kept by the
 * same rule as their assets. The deploy's retained build floor is the oldest of them, raised above every build a
 * deploy of this site stopped serving (`droppedBuildFloor`, carried in the index): builds leave by retirement, not by
 * id, so after a rollback a dropped build can have a higher id than a kept one. A cached shell below the floor names
 * files this deploy may no longer serve. It is stamped into the server graph over the placeholder
 * `unstampedRetainedBuildFloor` (same length, so every byte offset holds), where `/health/build` reads it and
 * reports it in `minBuildId` (FP2 of Brain `research/pl7-service-worker-staging-defects-blueprint.md`). An index from
 * before the records lists no builds, so the floor starts at the oldest build recorded: higher than the truth, which
 * only sends more cached shells to the network first, never fewer. This build's id comes from the record the build
 * writes beside its output (`build/sentry-release`, `tau-ui@<build id>`); without it no floor is stamped.
 *
 * A request the live origin answers with a 408, a 429 or a 5xx is retried for about 7 s (longer when a
 * `Retry-After` asks); a 403, or one that fails without an answer (a network error), for about 60 s, since a production
 * deploy downloads about 1 GB and a runner link saturated by it can time out new connections for that long. The
 * CLI also gives each address of a new connection 5 s, not Node's 250 ms happy-eyeballs default, to connect.
 *
 * It fails closed: a malformed index, an asset that does not match its integrity,
 * a listed asset the live deploy lost, or a live index it cannot read (a network
 * error, any status but 200 or 404 after the retries, or a 200 that is not the
 * JSON index, such as an SPA catch-all) fails the build, since publishing then
 * would drop every retained asset. Only a 404 means the live site has no index
 * yet; it keeps nothing and says so. A site whose catch-all answers 200 needs
 * `TAU_RETAIN_ASSETS_SKIP=1` for the first deploy that runs this.
 *
 * Optional env vars:
 *   TAU_RETAIN_ASSETS_FROM   Netlify origin of the live deploy, e.g. https://taucad-prod-us.netlify.app
 *                            (`deploy-ui.yml`), never the public host. Unset: only the new deploy's index is written.
 *   TAU_RETAIN_ASSETS_SKIP   `1` retains nothing and asks the live deploy nothing, with a warning: the emergency
 *                            path while the live origin is down (`skip_asset_retention` in `deploy-ui.yml`).
 *   TAU_RETAIN_ASSETS_SHIP_IF_UNREACHABLE
 *                            `1` ships without retention, with a warning, when the live deploy cannot be reached
 *                            after the retries, or will not serve an asset its index lists (staging, whose tabs
 *                            reload into the new build). A malformed index or an asset that fails its integrity
 *                            still fails the deploy. Production leaves it unset.
 *   TAU_RETAIN_ASSETS_STORE  Directory of runtime bundle files kept between deploys, by integrity. Unset or empty:
 *                            every retained file is downloaded. It is a cache: a missing or changed file is fetched.
 *
 * Usage: node scripts/retain-previous-assets.mts   (from apps/ui, after the client build)
 * Exit codes: 0 success, 1 a malformed or unreadable index, or an asset that cannot be retained.
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import type { Dirent } from 'node:fs';
import { copyFile, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net';
import { dirname, join, posix, relative, resolve, sep } from 'node:path';
import process from 'node:process';
import { pipeline } from 'node:stream/promises';
import { setTimeout } from 'node:timers/promises';
import { sri } from '#scripts/subresource-integrity.mts';
/* oxlint-disable no-restricted-imports -- Native Node build step shares the build configuration's placeholder. */
import { unstampedRetainedBuildFloor } from '../build-environment.ts';
/* oxlint-enable no-restricted-imports */

/** File the new deploy publishes at its root, listing every asset it serves. */
export const servedAssetsIndexFileName = 'tau-served-assets.json';

/**
 * File the new deploy publishes at its root, listing the runtime bundle files it serves
 * ({@link isRuntimeBundlePath}). It is separate from {@link servedAssetsIndexFileName} because a build from
 * before runtime retention refuses any path outside `assets/` there, and a rollback to one must still deploy.
 */
export const servedRuntimesIndexFileName = 'tau-served-runtimes.json';

/** `schema` of {@link ServedAssetsIndex}. */
export const servedAssetsIndexSchema = 'tau-ui-served-assets-v1';

/** Deploys after its own that an asset stays served for, however long ago it left the live build. */
export const retainedGenerations = 2;

/**
 * Milliseconds after leaving the live build that an asset stays served for, up to {@link retainedGenerationsCap}:
 * 30 days, so a tab or a service worker's cached shell from a build retired up to a month ago still loads its files
 * (FP2, operator decision of 2026-11-20; the number is the operator's to confirm).
 */
export const retentionWindow = 30 * 24 * 60 * 60_000;

/**
 * Deploys after its own that the window keeps an asset for at most: each deploy downloads every retained asset again
 * (about 1.5 MiB a build, 15 MiB a staging deploy at 10 builds, measured 2026-11-05), so the window must not grow
 * without bound on staging, which deploys many times a day. Production released 16 builds in the 14 days to
 * 2026-11-18, about 34 in a window, so this cap leaves production's 30 days to the window and bounds a staging deploy
 * at about 60 MiB. A cap that cuts the window short stays safe: the floor reports the oldest build actually retained.
 */
export const retainedGenerationsCap = 40;

/** One served asset: its path under the client root, its SRI integrity and its age in deploys. */
export type ServedAsset = {
  readonly path: string;
  readonly integrity: string;
  /** `0` for the deploy's own build, `n` for an asset kept from `n` deploys before. */
  readonly generation: number;
  /** Milliseconds since the epoch when the asset left the live build; absent while it is part of it. */
  readonly retiredAt?: number;
};

/** One build a deploy serves assets for: its id (its build time), its age in deploys and when it left the live build. */
export type ServedBuild = {
  readonly buildId: number;
  /** `0` for the deploy's own build (and a build it redeploys), `n` for one kept from `n` deploys before. */
  readonly generation: number;
  /** Milliseconds since the epoch when the build left the live deploy; absent while it is live. */
  readonly retiredAt?: number;
};

/** Every asset one deploy serves, and the builds they belong to (absent from an index written before FP2). */
export type ServedAssetsIndex = {
  readonly schema: typeof servedAssetsIndexSchema;
  readonly assets: readonly ServedAsset[];
  readonly builds?: readonly ServedBuild[];
  /**
   * One above the highest build id a deploy of this site stopped serving, carried from deploy to deploy: builds leave
   * retention by retirement, not by id, so after a rollback a dropped build can have a higher id than a kept one.
   */
  readonly droppedBuildFloor?: number;
};

/** Characters a published asset path may not carry: controls, a backslash, and URL syntax (`?`, `#`, `%`). */
// oxlint-disable-next-line no-control-regex -- Control characters are exactly what this refuses.
const forbiddenPathCharacter = /[\u0000-\u001F\u007F\\?#%]/u;

/**
 * Roots of the content-addressed runtime bundles a deploy serves beside `/assets/*`, each under a
 * `<sha256>/` directory: the C# language service (its Vite plugin).
 */
export const runtimeBundleRoots = ['csharp-language'] as const;

/**
 * Runtime bundle roots a deploy no longer serves. The PicoGK browser host loads by digest from the
 * dependency hosts (`dependencies.tau.new`, `dependencies.taucad.dev`) since `ui@0.7.0`, so no page a
 * live deploy can hand out names `/picogk-browser/`. A live index written while it was retained still
 * lists its files: they are dropped from that index rather than refused, so the next deploy serves none.
 */
export const retiredRuntimeBundleRoots = ['picogk-browser'] as const;

const contentAddress = /^[a-f\d]{64}$/u;

/**
 * Whether a path belongs to a content-addressed runtime bundle: `<root>/<sha256>/<file>`.
 *
 * @param path - A path relative to the client root, with `/` separators.
 * @returns `true` for a runtime bundle file.
 */
export const isRuntimeBundlePath = (path: string): boolean => {
  const [root, address, ...rest] = path.split('/');
  return (
    (runtimeBundleRoots as readonly string[]).includes(root ?? '') &&
    contentAddress.test(address ?? '') &&
    rest.length > 0
  );
};

const isSafePath = (path: string): boolean =>
  !forbiddenPathCharacter.test(path) &&
  path
    .split('/')
    .slice(1)
    .every((segment) => segment !== '' && segment !== '.' && segment !== '..');

/**
 * Whether a path can be published by one deploy and read back by the next: under `assets/`,
 * every segment a real name, nothing a URL or a file system would read differently. This is
 * the one check both sides apply, so no build can publish a name its successor refuses.
 *
 * @param path - A path relative to the client root, with `/` separators.
 * @returns `true` when the path is safe to publish and to retain.
 */
export const isServableAssetPath = (path: string): boolean =>
  path.split('/')[0] === 'assets' && path.split('/').length > 1 && isSafePath(path);

/**
 * The same check for {@link servedRuntimesIndexFileName}: a file under a runtime bundle's content address.
 *
 * @param path - A path relative to the client root, with `/` separators.
 * @returns `true` when the path is safe to publish and to retain as a runtime bundle file.
 */
export const isServableRuntimePath = (path: string): boolean => isRuntimeBundlePath(path) && isSafePath(path);

/**
 * Whether a live runtime index entry belongs to a retired runtime bundle root.
 *
 * @param path - A path relative to the client root, with `/` separators.
 * @returns `true` for a file under a retired root's content address.
 */
export const isRetiredRuntimePath = (path: string): boolean => {
  const [root, address, ...rest] = path.split('/');
  return (
    (retiredRuntimeBundleRoots as readonly string[]).includes(root ?? '') &&
    contentAddress.test(address ?? '') &&
    rest.length > 0
  );
};

/** Which index a retention pass reads and writes. */
type IndexKind = {
  readonly fileName: string;
  readonly isServable: (path: string) => boolean;
  /** The top-level directories the build's own files are listed from. */
  readonly roots: readonly string[];
  /** Whether a live index entry belongs to a retired root, and is dropped rather than refused. */
  readonly isRetired: (path: string) => boolean;
  /** Whether a build may lack every root (a build without the C# bundle). */
  readonly optional: boolean;
  /**
   * Whether a 200 that is not JSON means "no index yet": the live deploy's assets index was read just
   * before, so such an answer is a catch-all on a build from before runtime retention, not an outage.
   */
  readonly catchAllMeansNone: boolean;
  /** Whether the index records the builds the deploy serves (the assets index only). */
  readonly recordsBuilds: boolean;
};

const assetsKind: IndexKind = {
  fileName: servedAssetsIndexFileName,
  isServable: isServableAssetPath,
  roots: ['assets'],
  isRetired: () => false,
  optional: false,
  catchAllMeansNone: false,
  recordsBuilds: true,
};

const runtimesKind: IndexKind = {
  fileName: servedRuntimesIndexFileName,
  isServable: isServableRuntimePath,
  roots: runtimeBundleRoots,
  isRetired: isRetiredRuntimePath,
  optional: true,
  catchAllMeansNone: true,
  recordsBuilds: false,
};

const refusePath = (path: string, where: string): Error =>
  new Error(`The ${where} refuses the path ${JSON.stringify(path)}.`);

/** The URL of an asset on an origin, each segment encoded. */
const assetUrl = (origin: string, path: string): string =>
  `${origin}/${path
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/')}`;
const sha384Integrity = /^sha384-[A-Za-z0-9+/]+={0,2}$/u;
const downloadConcurrency = 8;
/** Milliseconds to wait before each retry of a request the live origin answered with a retryable status. */
const retryBackoff = [1000, 2000, 4000] as const;
/**
 * Milliseconds to wait before each retry of a request that failed without an answer (a thrown `fetch`), 60 s
 * in all. A production deploy downloads about 1 GB, eight files at a time, and the saturated runner link can
 * time out every new connection for longer than the 7 s `retryBackoff` spans (ui@0.15.0 failed twice so).
 */
const networkRetryBackoff = [...retryBackoff, 8000, 15_000, 30_000] as const;
/**
 * Milliseconds each address of a new connection may take before the CLI gives up on it. Node's happy-eyeballs
 * default is 250 ms, which a runner link saturated by `downloadConcurrency` large downloads misses for every
 * address, failing the connection with `ETIMEDOUT` though the origin is healthy.
 */
const connectAttemptTimeout = 5000;
/** Milliseconds one request may take, the body included. */
const defaultRequestTimeout = 30_000;

/**
 * Files no page loads, so keeping them would only cost transfer: precompressed siblings only the
 * local Node server uses (`compress-static-assets.mts`), source maps (deleted by the upload), and
 * the build's module-graph provenance (`tau-module-graph-*.json`, about 3 MiB a build).
 */
const isNeverLoadedByPages = (path: string): boolean =>
  /\.(?:br|gz|map)$/u.test(path) || /(?:^|\/)tau-module-graph-[^/]+\.json$/u.test(path);

type Transport = {
  readonly requestTimeout: number;
  readonly wait: (milliseconds: number) => Promise<void>;
};

/** Check one live index entry, which arrives as untrusted JSON. */
const assertServedAsset = (entry: unknown, isServable: (path: string) => boolean): ServedAsset => {
  if (typeof entry !== 'object' || entry === null) {
    throw new TypeError(`The live asset index has a malformed entry: ${JSON.stringify(entry)}.`);
  }
  const { path, integrity, generation, retiredAt } = entry as Partial<Record<keyof ServedAsset, unknown>>;
  if (typeof path !== 'string' || typeof integrity !== 'string' || typeof generation !== 'number') {
    throw new TypeError(`The live asset index has a malformed entry: ${JSON.stringify(entry)}.`);
  }
  if (!isServable(path)) {
    throw refusePath(path, 'live asset index');
  }
  if (!sha384Integrity.test(integrity) || !Number.isInteger(generation) || generation < 0) {
    throw new Error(`The live asset index has a malformed entry for ${path}.`);
  }
  if (retiredAt === undefined) {
    return { path, integrity, generation };
  }
  if (typeof retiredAt !== 'number' || !Number.isInteger(retiredAt) || retiredAt < 0) {
    throw new Error(`The live asset index has a malformed retirement time for ${path}.`);
  }
  return { path, integrity, generation, retiredAt };
};

/** Check one live build record, which arrives as untrusted JSON. */
const assertServedBuild = (entry: unknown): ServedBuild => {
  const { buildId, generation, retiredAt } = (typeof entry === 'object' && entry !== null ? entry : {}) as Partial<
    Record<keyof ServedBuild, unknown>
  >;
  const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
  if (!isCount(buildId) || buildId === 0 || !isCount(generation) || (retiredAt !== undefined && !isCount(retiredAt))) {
    throw new TypeError(`The live asset index has a malformed build record: ${JSON.stringify(entry)}.`);
  }
  return retiredAt === undefined ? { buildId, generation } : { buildId, generation, retiredAt };
};

/** Check a live index's dropped-build floor, which arrives as untrusted JSON: a positive safe integer, or absent. */
const parseDroppedBuildFloor = (value: unknown, source: string): Pick<ServedAssetsIndex, 'droppedBuildFloor'> => {
  if (value === undefined) {
    return {};
  }
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new TypeError(`${source} has a malformed dropped-build floor.`);
  }
  return { droppedBuildFloor: value };
};

/**
 * Check a live index, which arrives as untrusted JSON, once: its schema, every entry, and one entry
 * per path (a path listed twice keeps its youngest generation, so it is downloaded once).
 *
 * @param value - The parsed JSON.
 * @param source - Where it came from, for the error.
 * @param kind - Which paths the index may list (`isServable`, by default `/assets/*`) and which belong
 * to a retired root and are dropped rather than refused (`isRetired`, by default none).
 * @returns The index with checked entries.
 * @throws When the schema, an entry or a path is not one this script publishes.
 */
export const parseServedAssetsIndex = (
  value: unknown,
  source: string,
  kind: Partial<Pick<IndexKind, 'isServable' | 'isRetired'>> = {},
): ServedAssetsIndex => {
  const { isServable = isServableAssetPath, isRetired = (): boolean => false } = kind;
  const index = (typeof value === 'object' && value !== null ? value : {}) as Partial<
    Record<'schema' | 'assets' | 'builds' | 'droppedBuildFloor', unknown>
  >;
  if (index.schema !== servedAssetsIndexSchema || !Array.isArray(index.assets)) {
    throw new Error(`${source} is not a ${servedAssetsIndexSchema} index.`);
  }
  const youngest = new Map<string, ServedAsset>();
  for (const entry of index.assets as readonly unknown[]) {
    const path = typeof entry === 'object' && entry !== null ? (entry as { path?: unknown }).path : undefined;
    if (typeof path === 'string' && isRetired(path)) {
      continue;
    }
    const asset = assertServedAsset(entry, isServable);
    const known = youngest.get(asset.path);
    if (known === undefined || asset.generation < known.generation) {
      youngest.set(asset.path, asset);
    }
  }
  const assets = [...youngest.values()];
  const dropped = parseDroppedBuildFloor(index.droppedBuildFloor, source);
  if (index.builds === undefined) {
    return { schema: servedAssetsIndexSchema, assets, ...dropped };
  }
  if (!Array.isArray(index.builds)) {
    throw new TypeError(`${source} has a malformed build list.`);
  }
  const builds = new Map<number, ServedBuild>();
  for (const entry of index.builds as readonly unknown[]) {
    const build = assertServedBuild(entry);
    const known = builds.get(build.buildId);
    if (known === undefined || build.generation < known.generation) {
      builds.set(build.buildId, build);
    }
  }
  return { schema: servedAssetsIndexSchema, assets, builds: [...builds.values()], ...dropped };
};

/**
 * Whether the new build is the one the live deploy already serves: its own asset paths are exactly
 * the live index's generation `0`. The paths carry Vite's content hashes, taken before source-map
 * injection, so they identify the build even if an injector stamps per-run ids into the bytes (the
 * unpinned `npx @posthog/cli` has minted random chunk ids in older modes). The build id cannot tell
 * either, since every build stamps a fresh one (`vite.config.ts`).
 *
 * @param previous - The live deploy's index.
 * @param own - The new build's own assets.
 * @returns `true` for a redeploy of the same build, whose generations must not age.
 */
export const isSameBuild = (previous: ServedAssetsIndex, own: readonly ServedAsset[]): boolean => {
  const live = new Set(previous.assets.filter((asset) => asset.generation === 0).map((asset) => asset.path));
  return live.size === own.length && own.every((asset) => live.has(asset.path));
};

/**
 * The assets a new deploy keeps from the live one.
 *
 * @param previous - The live deploy's index, checked ({@link parseServedAssetsIndex}).
 * @param ownPaths - Asset paths the new build has itself.
 * @param options - `now`: this deploy's time (milliseconds since the epoch); `generations`: deploys after
 *   its own that an asset stays served for; `window`: milliseconds after leaving the live build that it
 *   stays served for, within `cap` deploys; `shouldAge`: `false` for a redeploy of the same build
 *   ({@link isSameBuild}), whose ages stay as listed.
 * @returns The assets to download, one generation older than the live index lists them unless not aging.
 *   Those leaving the live build with this deploy are stamped now; an entry an index from before the stamp
 *   lists stays unstamped and only the generation count keeps it.
 */
export const planRetention = (
  previous: ServedAssetsIndex,
  ownPaths: ReadonlySet<string>,
  options: RetentionOptions,
): readonly ServedAsset[] =>
  keepAged(
    previous.assets.filter((asset) => !ownPaths.has(asset.path)),
    options,
  );

/** How long entries stay served: see {@link planRetention}. */
type RetentionOptions = {
  readonly now: number;
  readonly generations?: number;
  readonly window?: number;
  readonly cap?: number;
  readonly shouldAge?: boolean;
};

/** Age the live index's entries by one deploy (stamping those leaving the live build now) and keep those in bounds. */
const keepAged = <T extends { readonly generation: number; readonly retiredAt?: number }>(
  entries: readonly T[],
  options: RetentionOptions,
): readonly T[] => {
  const {
    now,
    generations = retainedGenerations,
    window = retentionWindow,
    cap = retainedGenerationsCap,
    shouldAge = true,
  } = options;
  const step = shouldAge ? 1 : 0;
  return entries
    .map((entry) => {
      const aged = { ...entry, generation: entry.generation + step };
      return entry.generation === 0 && shouldAge ? { ...aged, retiredAt: now } : aged;
    })
    .filter(
      (entry) =>
        entry.generation <= generations ||
        (entry.generation <= cap && entry.retiredAt !== undefined && now - entry.retiredAt <= window),
    );
};

/**
 * The builds a new deploy keeps serving from the live one: the live index's build records but this build's, aged and
 * kept by the same rule as their assets ({@link planRetention}), so a build is listed exactly while its own assets are.
 *
 * @param previous - The live index's build records.
 * @param ownBuildId - This build's id.
 * @param options - As {@link planRetention}.
 * @returns The builds kept.
 */
export const planBuildRetention = (
  previous: readonly ServedBuild[],
  ownBuildId: number,
  options: RetentionOptions,
): readonly ServedBuild[] =>
  keepAged(
    previous.filter((build) => build.buildId !== ownBuildId),
    options,
  );

/** Files hashed at once: the build holds about 2,000 files and 330 MiB, which must not all be read together. */
const hashConcurrency = 16;

/**
 * Map `items` through `task`, at most `limit` at a time, keeping the input order.
 *
 * After the first failure no further task starts, and the tasks already in flight are awaited, so nothing still
 * writes once this settles and no failure goes unseen: one failure is thrown as itself, several as an
 * `AggregateError` holding every one.
 *
 * @param items - The inputs.
 * @param limit - Tasks in flight at most.
 * @param task - The work for one input.
 * @returns The results, in input order.
 */
export const mapWithConcurrency = async <T, R>(
  items: readonly T[],
  limit: number,
  task: (item: T) => Promise<R>,
): Promise<R[]> => {
  const results: R[] = Array.from({ length: items.length });
  const failures: unknown[] = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    for (let index = next++; index < items.length && failures.length === 0; index = next++) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- Each worker runs one task at a time.
        results[index] = await task(items[index] as T);
      } catch (error) {
        failures.push(error);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  if (failures.length === 1) {
    throw failures[0];
  }
  if (failures.length > 1) {
    throw new AggregateError(failures, `${String(failures.length)} tasks failed`);
  }
  return results;
};

/** SRI integrity of a file, streamed so a large asset is never held whole. */
const integrityOfFile = async (path: string): Promise<string> => {
  const hash = createHash('sha384');
  await pipeline(createReadStream(path), hash);
  return `sha384-${hash.digest('base64')}`;
};

/** Every file under a root, or none when the build lacks it and it is optional. */
const listRoot = async (directory: string, optional: boolean): Promise<Dirent[]> => {
  try {
    return await readdir(directory, { recursive: true, withFileTypes: true });
  } catch (error) {
    if (optional && (error as NodeJS.ErrnoException).code === 'ENOENT') {
      return [];
    }
    throw error;
  }
};

const listOwnAssets = async (clientDirectory: string, kind: IndexKind): Promise<readonly ServedAsset[]> => {
  // A build without its asset directory is broken; publishing an empty index would drop every retained asset.
  const listed = await Promise.all(
    kind.roots.map(async (root) => listRoot(join(clientDirectory, root), kind.optional)),
  );
  const files = listed.flat().filter((entry) => entry.isFile() && !isNeverLoadedByPages(entry.name));
  const paths = files.map((entry) => {
    const absolute = join(entry.parentPath, entry.name);
    const path = relative(clientDirectory, absolute).split(sep).join(posix.sep);
    if (!kind.isServable(path)) {
      // Published, it would fail every later deploy that reads this index.
      throw refusePath(path, 'new build');
    }
    return { absolute, path };
  });
  return mapWithConcurrency(paths, hashConcurrency, async ({ absolute, path }) => ({
    path,
    integrity: await integrityOfFile(absolute),
    generation: 0,
  }));
};

/** One finished request: its status, content type and whole body. */
type Fetched = { readonly status: number; readonly contentType: string; readonly body: Uint8Array<ArrayBuffer> };

/** Milliseconds a `Retry-After` may ask for before the wait is capped. */
const retryAfterCap = 30_000;

/**
 * Answers worth asking again: a request timeout, a throttle, any server error, and a 403, which Netlify gives
 * GitHub's runners part-way through a deploy's downloads for assets it serves elsewhere (ui@0.18.0 failed three times so).
 */
const isRetryable = (status: number): boolean => status === 403 || status === 408 || status === 429 || status >= 500;

/**
 * Milliseconds a `Retry-After` header asks for (seconds or an HTTP date), capped.
 *
 * @param header - The header value, when present.
 * @returns The wait, or `undefined` when the header names none.
 */
const retryAfterWait = (header: string | undefined): number | undefined => {
  if (header === undefined || header.trim() === '') {
    return undefined;
  }
  const seconds = Number(header);
  const milliseconds = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - Date.now();
  return Number.isFinite(milliseconds) ? Math.min(Math.max(milliseconds, 0), retryAfterCap) : undefined;
};

/**
 * One request, its body read within the timeout. A 408, a 429 or a 5xx is retried after the
 * `retryBackoff`, or after the wait a `Retry-After` names (capped); a 403 or a network error, after the
 * longer `networkRetryBackoff`. The latest failure picks the schedule for the next wait.
 */
const fetchWithRetry = async (url: string, transport: Transport): Promise<Fetched> => {
  for (let attempt = 0; ; attempt += 1) {
    let failure: unknown;
    let schedule: readonly number[];
    let requestedWait: number | undefined;
    try {
      const signal = AbortSignal.timeout(transport.requestTimeout);
      // oxlint-disable-next-line no-await-in-loop -- Retries are sequential by definition.
      const response = await fetch(url, { cache: 'no-store', signal });
      // oxlint-disable-next-line no-await-in-loop -- The body belongs to this attempt.
      const body = new Uint8Array(await response.arrayBuffer());
      // A 403 that lasts is an answer, not an outage: the caller says what it means for the file it asked for.
      const isLastingRefusal = response.status === 403 && attempt >= networkRetryBackoff.length;
      if (!isRetryable(response.status) || isLastingRefusal) {
        return { status: response.status, contentType: response.headers.get('content-type') ?? '', body };
      }
      requestedWait = retryAfterWait(response.headers.get('retry-after') ?? undefined);
      failure = new Error(`${url} answered ${String(response.status)}`);
      schedule = response.status === 403 ? networkRetryBackoff : retryBackoff;
    } catch (error) {
      failure = error;
      schedule = networkRetryBackoff;
    }
    const backoff = schedule[attempt];
    if (backoff === undefined) {
      throw failure;
    }
    // A `Retry-After` may ask for longer than the backoff, never for less (zero, or a date already past).
    // oxlint-disable-next-line no-await-in-loop -- Retries are sequential by definition.
    await transport.wait(Math.min(Math.max(requestedWait ?? 0, backoff), retryAfterCap));
  }
};

/** The environment variable that skips retention for one deploy, when the live origin is down and a fix must ship. */
export const skipRetentionVariable = 'TAU_RETAIN_ASSETS_SKIP';

/** The environment variable that lets a deploy ship without retention when the live deploy cannot be reached. */
export const shipIfUnreachableVariable = 'TAU_RETAIN_ASSETS_SHIP_IF_UNREACHABLE';

/**
 * The live deploy could not be reached at all: the request failed, timed out or kept answering 408, 429 or 5xx through
 * every retry. Only this failure may be shipped past (`TAU_RETAIN_ASSETS_SHIP_IF_UNREACHABLE`, staging); an index that
 * answers but is wrong, or an asset that fails its integrity, always fails the deploy.
 */
export class LiveIndexUnreachableError extends Error {
  public override readonly name = 'LiveIndexUnreachableError';
}

/**
 * The live deploy would not serve an asset its own index lists: the request failed, or kept failing, or answered
 * something other than 200 (Netlify has answered GitHub's runners 403 for assets that load everywhere else). Like
 * {@link LiveIndexUnreachableError}, only this may be shipped past on staging; bytes that answer but fail their
 * integrity always fail the deploy.
 */
export class LiveAssetUnavailableError extends Error {
  public override readonly name = 'LiveAssetUnavailableError';
}

/** Why the live index could not be read; the deploy fails rather than drop the generations it should keep. */
const unreadableIndex = (origin: string, fileName: string, reason: string): Error =>
  new Error(
    `Retention could not read the live asset index at ${origin}/${fileName} (${reason}). ` +
      `Publishing now would drop every retained asset. Re-run once the live deploy answers, or set ` +
      `${skipRetentionVariable}=1 to ship this deploy without retention.`,
  );

const readLiveIndex = async (
  origin: string,
  transport: Transport,
  kind: IndexKind,
): Promise<ServedAssetsIndex | undefined> => {
  const { fileName } = kind;
  let response: Fetched;
  try {
    response = await fetchWithRetry(`${origin}/${fileName}`, transport);
  } catch (error) {
    // After the retries: a live deploy that cannot be reached, or keeps failing, may still have assets to keep.
    throw new LiveIndexUnreachableError(unreadableIndex(origin, fileName, String(error)).message, { cause: error });
  }
  // No index yet: only a 404. The first deploy that runs this on a site whose catch-all answers 200 skips once.
  if (response.status === 404) {
    console.log(`→ ${origin} publishes no ${fileName} yet; nothing to retain.`);
    return undefined;
  }
  if (response.status !== 200) {
    throw unreadableIndex(origin, fileName, `answered ${String(response.status)}`);
  }
  /* A 200 that is not the index (an SPA catch-all, a maintenance page, a rollback to a deploy from
   * before retention) may stand in front of assets pages still load: it fails rather than keep none. */
  if (!response.contentType.includes('application/json')) {
    if (kind.catchAllMeansNone) {
      console.log(`→ ${origin} answers ${fileName} with its catch-all, a build from before it; nothing to retain.`);
      return undefined;
    }
    throw unreadableIndex(
      origin,
      fileName,
      `answered 200 ${response.contentType || 'without a content type'}, not the index`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(response.body));
  } catch (error) {
    throw unreadableIndex(origin, fileName, `answered JSON that does not parse (${String(error)})`);
  }
  return parseServedAssetsIndex(parsed, `${origin}/${fileName}`, kind);
};

type Download = {
  readonly origin: string;
  readonly clientDirectory: string;
  readonly transport: Transport;
  readonly store: string | undefined;
};

/** A store file's name: its SRI integrity, made safe as a file name. */
const storeFileName = (integrity: string): string => integrity.replaceAll('/', '_').replaceAll('+', '-');

/** A runtime bundle file's bytes from the store, when it holds them unchanged. */
const readFromStore = async (
  store: string | undefined,
  asset: ServedAsset,
): Promise<Uint8Array<ArrayBuffer> | undefined> => {
  if (store === undefined || !isRuntimeBundlePath(asset.path)) {
    return undefined;
  }
  const file = join(store, storeFileName(asset.integrity));
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = Uint8Array.from(await readFile(file));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    throw error;
  }
  if (sri(bytes) === asset.integrity) {
    return bytes;
  }
  // A cache is not trusted: a changed file is dropped, fetched from the live deploy, and stored again.
  await rm(file, { force: true });
  return undefined;
};

/** Where one retained asset's bytes came from. */
type Retained = { readonly bytes: number; readonly fromStore: boolean };

const downloadAsset = async (
  { origin, clientDirectory, transport, store }: Download,
  asset: ServedAsset,
): Promise<Retained> => {
  const destination = join(clientDirectory, asset.path);
  const stored = await readFromStore(store, asset);
  if (stored !== undefined) {
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, stored);
    return { bytes: stored.byteLength, fromStore: true };
  }
  let response: Fetched;
  try {
    response = await fetchWithRetry(assetUrl(origin, asset.path), transport);
  } catch (error) {
    throw new LiveAssetUnavailableError(`${asset.path} could not be fetched from ${origin}: ${String(error)}`, {
      cause: error,
    });
  }
  if (response.status !== 200) {
    throw new LiveAssetUnavailableError(
      `${asset.path} answered ${String(response.status)} on ${origin}; the live deploy lost an asset its index lists.`,
    );
  }
  const bytes = response.body;
  if (sri(bytes) !== asset.integrity) {
    throw new Error(`${asset.path} does not match its integrity in the live index; refusing to publish it.`);
  }
  await mkdir(dirname(destination), { recursive: true });
  await writeFile(destination, bytes);
  return { bytes: bytes.byteLength, fromStore: false };
};

/**
 * Leave in the store exactly the runtime bundle files this deploy serves, its own and those it kept,
 * so the next deploy reads them from it rather than downloading them again.
 *
 * @param store - The store directory.
 * @param clientDirectory - The new client build, which now holds every served file.
 * @param served - The new deploy's index entries.
 */
const refreshStore = async (store: string, clientDirectory: string, served: readonly ServedAsset[]): Promise<void> => {
  const wanted = new Map(
    served.filter((asset) => isRuntimeBundlePath(asset.path)).map((asset) => [storeFileName(asset.integrity), asset]),
  );
  await mkdir(store, { recursive: true });
  const present = new Set(await readdir(store));
  await Promise.all(
    [...present].filter((name) => !wanted.has(name)).map(async (name) => rm(join(store, name), { recursive: true })),
  );
  await mapWithConcurrency(
    [...wanted].filter(([name]) => !present.has(name)),
    hashConcurrency,
    async ([name, asset]) => copyFile(join(clientDirectory, asset.path), join(store, name)),
  );
};

type Pass = {
  readonly clientDirectory: string;
  readonly origin: string | undefined;
  readonly transport: Transport;
  readonly skip: boolean;
  readonly now: number;
  readonly store: string | undefined;
  /** This build's id, when known: the assets index then records the builds it serves. */
  readonly buildId: number | undefined;
};

type PassResult = {
  readonly retained: number;
  readonly bytes: number;
  readonly storedBytes: number;
  readonly index: ServedAssetsIndex;
};

/**
 * The deploy's retained build floor: no lower than the oldest build it serves, and above every build a deploy of this
 * site stopped serving ({@link ServedAssetsIndex.droppedBuildFloor}). A kept build below it is only sent to the
 * network first, which is safe; a dropped build at or above it would open a shell whose files are gone.
 *
 * @param index - The new deploy's index.
 * @returns The floor, or `undefined` when the index records no builds.
 */
const retainedBuildFloor = (index: ServedAssetsIndex): number | undefined =>
  index.builds === undefined || index.builds.length === 0
    ? undefined
    : Math.max(Math.min(...index.builds.map((build) => build.buildId)), index.droppedBuildFloor ?? 0);

const droppedFloorField = (floor: number | undefined): Pick<ServedAssetsIndex, 'droppedBuildFloor'> =>
  floor === undefined ? {} : { droppedBuildFloor: floor };

/**
 * One above the highest build id the new deploy stops serving, or the live index's, whichever is higher.
 *
 * @param previous - The live index.
 * @param builds - The builds the new deploy serves.
 * @returns The new dropped-build floor, or `undefined` when no build was ever dropped.
 */
const nextDroppedBuildFloor = (
  previous: ServedAssetsIndex | undefined,
  builds: readonly ServedBuild[],
): number | undefined => {
  const served = new Set(builds.map((build) => build.buildId));
  const dropped = (previous?.builds ?? [])
    .filter((build) => !served.has(build.buildId))
    .map((build) => build.buildId + 1);
  const floor = Math.max(previous?.droppedBuildFloor ?? 0, ...dropped);
  return floor > 0 ? floor : undefined;
};

/** One index: list the build's own files, keep the live deploy's, write the new index. */
const retainIndex = async (pass: Pass, kind: IndexKind): Promise<PassResult> => {
  const own = await listOwnAssets(pass.clientDirectory, kind);
  const previous =
    pass.origin === undefined || pass.skip ? undefined : await readLiveIndex(pass.origin, pass.transport, kind);
  const shouldAge = previous === undefined || !isSameBuild(previous, own);
  const kept =
    previous === undefined
      ? []
      : planRetention(previous, new Set(own.map((asset) => asset.path)), { now: pass.now, shouldAge });
  const builds =
    kind.recordsBuilds && pass.buildId !== undefined
      ? [
          { buildId: pass.buildId, generation: 0 },
          ...planBuildRetention(previous?.builds ?? [], pass.buildId, { now: pass.now, shouldAge }),
        ].toSorted((left, right) => left.generation - right.generation)
      : undefined;
  const download: Download = {
    origin: pass.origin ?? '',
    clientDirectory: pass.clientDirectory,
    transport: pass.transport,
    store: pass.store,
  };
  const results = await mapWithConcurrency(kept, downloadConcurrency, async (asset) => downloadAsset(download, asset));
  const index: ServedAssetsIndex = {
    schema: servedAssetsIndexSchema,
    assets: [...own, ...kept].toSorted((left, right) => left.path.localeCompare(right.path)),
    ...(builds === undefined ? {} : { builds }),
    ...(builds === undefined ? {} : droppedFloorField(nextDroppedBuildFloor(previous, builds))),
  };
  await writeFile(join(pass.clientDirectory, kind.fileName), `${JSON.stringify(index)}\n`);
  return {
    retained: kept.length,
    bytes: results.reduce((total, result) => total + result.bytes, 0),
    storedBytes: results.reduce((total, result) => total + (result.fromStore ? result.bytes : 0), 0),
    index,
  };
};

/**
 * Retain the live deploy's assets and runtime bundles in a new client build and write both indexes.
 *
 * @param options - The new client build directory and the live deploy's origin (none: indexes only).
 * @returns How many files and bytes were retained (both indexes), and the two new indexes.
 */
export const retainPreviousAssets = async (options: {
  readonly clientDirectory: string;
  readonly origin: string | undefined;
  /** Milliseconds one request may take; defaults to 30 s. */
  readonly requestTimeout?: number;
  /** Waits out a retry's backoff; replaceable in tests. */
  readonly wait?: (milliseconds: number) => Promise<void>;
  /** Retain nothing and ask the live deploy nothing (`TAU_RETAIN_ASSETS_SKIP`): an emergency deploy while it is down. */
  readonly skip?: boolean;
  /** This deploy's time in milliseconds since the epoch; replaceable in tests. */
  readonly now?: number;
  /** Directory of runtime bundle files kept between deploys (`TAU_RETAIN_ASSETS_STORE`); none: download them all. */
  readonly store?: string;
  /** This build's id ({@link readOwnBuildId}); unknown, the index records no builds and there is no floor. */
  readonly buildId?: number;
}): Promise<{
  readonly retained: number;
  readonly bytes: number;
  /** Of `bytes`, those read from the store rather than downloaded. */
  readonly storedBytes: number;
  /** The `/assets/*` index (`tau-served-assets.json`). */
  readonly index: ServedAssetsIndex;
  /** The runtime bundle index (`tau-served-runtimes.json`). */
  readonly runtimes: ServedAssetsIndex;
  /** The oldest build whose assets the new deploy serves, to stamp ({@link stampRetainedBuildFloor}); none when unknown. */
  readonly floor: number | undefined;
}> => {
  const pass: Pass = {
    clientDirectory: options.clientDirectory,
    origin: options.origin?.replace(/\/+$/u, ''),
    transport: {
      requestTimeout: options.requestTimeout ?? defaultRequestTimeout,
      wait: options.wait ?? (async (milliseconds) => setTimeout(milliseconds)),
    },
    skip: options.skip === true,
    now: options.now ?? Date.now(),
    store: options.store,
    buildId: options.buildId,
  };
  // The assets index first: it fails closed on an unreadable live deploy before any runtime is fetched.
  const assets = await retainIndex(pass, assetsKind);
  const runtimes = await retainIndex(pass, runtimesKind);
  if (options.store !== undefined) {
    await refreshStore(options.store, options.clientDirectory, runtimes.index.assets);
  }
  return {
    retained: assets.retained + runtimes.retained,
    bytes: assets.bytes + runtimes.bytes,
    storedBytes: assets.storedBytes + runtimes.storedBytes,
    index: assets.index,
    runtimes: runtimes.index,
    floor: retainedBuildFloor(assets.index),
  };
};

/** The record of this build's id the build writes beside its output (`vite.config.ts`, `tau-ui@<build id>`). */
const buildRecordFileName = 'sentry-release';

/**
 * This build's id, from the record the build writes beside its output.
 *
 * @param buildDirectory - `apps/ui/build`.
 * @returns The build id, or `undefined` when the build wrote no record (a test build) or it names none.
 */
export const readOwnBuildId = async (buildDirectory: string): Promise<number | undefined> => {
  let record: string;
  try {
    record = await readFile(join(buildDirectory, buildRecordFileName), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    throw error;
  }
  const buildId = Number(/^tau-ui@(?<id>\d+)\s*$/u.exec(record)?.groups?.['id']);
  return Number.isSafeInteger(buildId) && buildId > 0 ? buildId : undefined;
};

const floorPlaceholder = new RegExp(`(["'\`])${unstampedRetainedBuildFloor}\\1`, 'gu');

/**
 * Stamp the retained build floor over its placeholder in every server script, where `/health/build` reads it (FP2).
 * The id has the placeholder's length, so every byte offset, and with it the server source maps, stays valid.
 *
 * @param buildDirectory - `apps/ui/build`: it holds `server/`.
 * @param floor - The oldest build whose assets the deploy serves.
 * @returns The server scripts that held the placeholder, relative to `server/`.
 * @throws When the id has another length, or no server script holds the placeholder.
 */
export const stampRetainedBuildFloor = async (buildDirectory: string, floor: number): Promise<string[]> => {
  const stamp = String(floor);
  if (stamp.length !== unstampedRetainedBuildFloor.length) {
    throw new Error(
      `A build id is ${String(unstampedRetainedBuildFloor.length)} characters, got "${stamp}"; stamping it would move every byte after it.`,
    );
  }
  const serverDirectory = join(buildDirectory, 'server');
  const listed = await readdir(serverDirectory, { recursive: true });
  const names = listed
    .map(String)
    .filter((name) => /\.[cm]?js$/u.test(name))
    .toSorted();
  const stamped: string[] = [];
  for (const name of names) {
    const file = join(serverDirectory, name);
    // oxlint-disable-next-line no-await-in-loop -- One server file at a time bounds memory.
    const source = await readFile(file, 'utf8');
    const next = source.replaceAll(floorPlaceholder, (_literal, quote: string) => `${quote}${stamp}${quote}`);
    if (next !== source) {
      // oxlint-disable-next-line no-await-in-loop -- See above.
      await writeFile(file, next);
      stamped.push(name.split(sep).join(posix.sep));
    }
  }
  if (stamped.length === 0) {
    throw new Error(
      `No server script under ${serverDirectory} holds the retained floor placeholder: build it with \`pnpm nx build ui\` ` +
        'before retaining, and retain each build once.',
    );
  }
  return stamped;
};

/** Whether a failure is only the live deploy being unavailable: every part of it, when several downloads failed. */
const isUnavailable = (error: unknown): error is Error =>
  error instanceof LiveIndexUnreachableError ||
  error instanceof LiveAssetUnavailableError ||
  (error instanceof AggregateError && error.errors.length > 0 && error.errors.every(isUnavailable));

/** Every file under `directory`, as absolute paths. */
const listFiles = async (directory: string): Promise<Set<string>> => {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  return new Set(entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)));
};

/**
 * Retain the previous assets, or, when the live deploy cannot be reached and the caller allows it, ship with none.
 *
 * @param options - As {@link retainPreviousAssets}.
 * @param fallback - Whether an unreachable live deploy ships without retention, and where the warning goes.
 * @returns What {@link retainPreviousAssets} returns, from the retaining pass or the pass that keeps nothing.
 */
export const retainOrShipWithout = async (
  options: Parameters<typeof retainPreviousAssets>[0],
  fallback: { readonly shipIfUnreachable: boolean; readonly warn: (message: string) => void },
): ReturnType<typeof retainPreviousAssets> => {
  const shippable = fallback.shipIfUnreachable && options.skip !== true;
  // The build's own files, so a fallback can remove what the failed pass wrote before the pass that keeps nothing
  // lists the directory: a retained file left there would be indexed as this build's own.
  const own = shippable ? await listFiles(options.clientDirectory) : undefined;
  try {
    return await retainPreviousAssets(options);
  } catch (error) {
    if (own === undefined || !isUnavailable(error)) {
      throw error;
    }
    const written = [...(await listFiles(options.clientDirectory))].filter((file) => !own.has(file));
    await Promise.all(written.map(async (file) => rm(file, { force: true })));
    fallback.warn(
      `::warning::${error.message} ${shipIfUnreachableVariable}=1: this deploy ships with NO previous assets. Pages ` +
        'open across it reload into the new build when a lazy import fails.',
    );
    return retainPreviousAssets({ ...options, skip: true });
  }
};

const main = async (): Promise<void> => {
  const configured = process.env['TAU_RETAIN_ASSETS_FROM']?.trim();
  const origin = configured === undefined || configured === '' ? undefined : configured;
  const skip = process.env[skipRetentionVariable]?.trim() === '1';
  if (skip) {
    console.warn(
      `::warning::${skipRetentionVariable}=1: this deploy retains NO previous assets. Pages open across it ` +
        'may fail their next lazy import until they reload. Use only to ship a fix while the live origin is down.',
    );
  }
  const configuredStore = process.env['TAU_RETAIN_ASSETS_STORE']?.trim();
  const store = configuredStore === undefined || configuredStore === '' ? undefined : resolve(configuredStore);
  const buildDirectory = resolve(import.meta.dirname, '../build');
  const buildId = await readOwnBuildId(buildDirectory);
  if (buildId === undefined) {
    console.warn(
      `::warning::The build wrote no ${buildRecordFileName} record: the deploy records no builds and its /health/build reports no retained floor.`,
    );
  }
  const { retained, bytes, storedBytes, index, runtimes, floor } = await retainOrShipWithout(
    { clientDirectory: join(buildDirectory, 'client'), origin, skip, store, buildId },
    {
      shipIfUnreachable: process.env[shipIfUnreachableVariable]?.trim() === '1',
      warn: (message) => {
        console.warn(message);
      },
    },
  );
  console.log(
    `✓ ${String(retained)} assets (${String(Math.round(bytes / 1024))} KiB, ${String(Math.round(storedBytes / 1024))} KiB of it from the store) retained from ${origin ?? 'no live deploy'}; ${String(index.assets.length)} assets and ${String(runtimes.assets.length)} runtime files served.`,
  );
  if (floor !== undefined) {
    const stamped = await stampRetainedBuildFloor(buildDirectory, floor);
    console.log(
      `✓ Oldest retained build ${String(floor)} of ${String(index.builds?.length ?? 0)} stamped into ${String(stamped.length)} server script(s) as the /health/build floor.`,
    );
  }
};

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  setDefaultAutoSelectFamilyAttemptTimeout(connectAttemptTimeout);
  try {
    await main();
  } catch (error) {
    console.error('retain-previous-assets failed:', error);
    process.exit(1);
  }
}
