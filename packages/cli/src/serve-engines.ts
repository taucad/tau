// The engines a `tau serve` page loads from the daemon: the cadmpeg importers and SolidCraft's modelling engine, each too
// large for the UI layer. Every one follows the rules below, written for cadmpeg; `engineSources` says what differs.
// The cadmpeg engines a `tau serve` page loads (cadmpeg engine delivery charter W6, D12, I9, EQ1 option A). The serve
// UI build carries the cadmpeg glue and no engine: it fetches `<id>_bg.wasm` same-origin from the path it names in
// `cadmpeg-engines.json`, and the daemon answers that path from the `cadmpeg-ts` this CLI has installed. The layer and
// the CLI are released at different commits (F9), so before mounting anything the daemon compares the layer's
// `cadmpeg-ts` version and engine digests with its own. On a difference it mounts nothing and says why: the page's
// integrity check would refuse every engine anyway (I2), and a warning at start names both versions and the fix.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import type { StaticUiWasmMount } from '@taucad/host';

/** The file the serve UI build writes at its client root to say which engines it loads, and from where. */
export const servedEnginesManifestName = 'cadmpeg-engines.json';

/** The packages whose engines a serve UI build leaves to the daemon. */
export type EnginePackage = 'cadmpeg-ts' | '@taucad/solidcraft-wasm';

/** The SHA-256 (lowercase hex) and byte length of one engine, as `cadmpeg-ts/digests` states its `wasm` file. */
export type EngineDigest = { readonly sha256: string; readonly byteLength: number };

/**
 * `cadmpeg-engines.json`, written by `apps/ui/serve/vite.config.ts`: the `cadmpeg-ts` version the build bundled the glue
 * of, the URL path it fetches `<id>_bg.wasm` from (`layout: 'package'`), and each engine's `wasm` digest.
 */
export type ServedEnginesManifest = {
  readonly schemaVersion: 1;
  readonly package: EnginePackage;
  readonly version: string;
  readonly path: string;
  readonly modules: Readonly<Record<string, EngineDigest>>;
};

/** The engine package this CLI has installed: its version, engine directory and digests. */
export type InstalledEngines = {
  readonly version: string;
  /** The package's directory of `<id>_bg.wasm` files. */
  readonly directory: string;
  readonly modules: Readonly<Record<string, EngineDigest>>;
};

/** What the daemon serves beside the UI. */
export type ServeEngines =
  | {
      readonly status: 'mounted';
      readonly package: EnginePackage;
      readonly version: string;
      readonly mount: StaticUiWasmMount;
      /** The mounted engines' digests, which the layer and the CLI agree on. */
      readonly modules: Readonly<Record<string, EngineDigest>>;
    }
  /** The layer and the CLI disagree (EQ1 option A): nothing is mounted. */
  | { readonly status: 'skew'; readonly message: string }
  /** The UI names no engines (a build from before engine delivery, or not a Tau UI): nothing is mounted. */
  | { readonly status: 'none' };

const sha256Hex = /^[\da-f]{64}$/u;
/* The same shape `serveStaticUi` accepts for a mount: one lowercase segment between slashes. */
const mountPath = /^\/[\da-z][\d_a-z-]*\/$/u;
const moduleId = /^[\da-z]+$/u;

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const readDigests = (value: unknown, where: string): Readonly<Record<string, EngineDigest>> => {
  if (!isRecord(value) || Object.keys(value).length === 0) {
    throw new TypeError(`${where} lists no engines.`);
  }
  const modules: Record<string, EngineDigest> = {};
  for (const [id, digest] of Object.entries(value)) {
    const { sha256, byteLength } = isRecord(digest) ? digest : {};
    if (
      !moduleId.test(id) ||
      typeof sha256 !== 'string' ||
      !sha256Hex.test(sha256) ||
      !Number.isSafeInteger(byteLength) ||
      (byteLength as number) < 1
    ) {
      throw new TypeError(`${where} states no valid digest for engine ${JSON.stringify(id)}.`);
    }
    modules[id] = { sha256, byteLength: byteLength as number };
  }
  return modules;
};

/**
 * Validate a parsed engine manifest.
 *
 * @param value - The parsed file.
 * @param source - The package it must name.
 * @returns The manifest.
 * @throws {TypeError} When a field is missing or malformed.
 */
export const readServedEnginesManifest = (
  value: unknown,
  source: EngineSource = cadmpegEngineSource,
): ServedEnginesManifest => {
  const manifest = isRecord(value) ? value : {};
  const { version, path } = manifest;
  if (
    manifest['schemaVersion'] !== 1 ||
    manifest['package'] !== source.package ||
    typeof version !== 'string' ||
    version === '' ||
    typeof path !== 'string' ||
    !mountPath.test(path)
  ) {
    throw new TypeError(`${source.manifestName} is not a schema 1 ${source.package} engine manifest.`);
  }
  return {
    schemaVersion: 1,
    package: source.package,
    version,
    path,
    modules: readDigests(manifest['modules'], source.manifestName),
  };
};

/**
 * Read the engine manifest a UI build carries at its client root.
 *
 * @param uiRoot - The UI build's client directory.
 * @param source - The package whose manifest to read.
 * @returns The manifest, or `undefined` when the build carries none.
 * @throws {TypeError} When the file exists and is malformed.
 */
export const servedEnginesManifest = async (
  uiRoot: string,
  source: EngineSource = cadmpegEngineSource,
): Promise<ServedEnginesManifest | undefined> => {
  const text = await readFile(join(uiRoot, source.manifestName), 'utf8').catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    throw error;
  });
  return text === undefined ? undefined : readServedEnginesManifest(JSON.parse(text), source);
};

/**
 * Resolve the `cadmpeg-ts` this CLI loads, exactly as its runtime does: through `@taucad/cadmpeg`, whose dependency it
 * is. The digests are the package's own `cadmpeg-ts/digests`, generated from the bytes it ships.
 *
 * @param from - The module to resolve from; this one by default.
 * @returns The installed engines.
 * @throws {Error} When `@taucad/cadmpeg` or `cadmpeg-ts` cannot be resolved.
 */
export const installedEngines = async (from: string = import.meta.url): Promise<InstalledEngines> => {
  const plugin = createRequire(createRequire(from).resolve('@taucad/cadmpeg/package.json'));
  const packageJson = JSON.parse(await readFile(plugin.resolve('cadmpeg-ts/package.json'), 'utf8')) as {
    readonly version?: unknown;
  };
  if (typeof packageJson.version !== 'string') {
    throw new TypeError('The installed cadmpeg-ts states no version.');
  }
  const { digests } = (await import(pathToFileURL(plugin.resolve('cadmpeg-ts/digests')).href)) as {
    readonly digests: Readonly<Record<string, { readonly wasm: unknown }>>;
  };
  const wasm = Object.fromEntries(Object.entries(digests).map(([id, digest]) => [id, digest.wasm]));
  return {
    version: packageJson.version,
    /* `cadmpeg-ts/wasm/*` is the package's exported engine directory; its `package.json` sits beside the engines. */
    directory: dirname(plugin.resolve('cadmpeg-ts/wasm/package.json')),
    modules: readDigests(wasm, 'cadmpeg-ts/digests'),
  };
};

/**
 * Resolve the `@taucad/solidcraft-wasm` this CLI has installed. Its `build.json` states the digest of the one engine.
 *
 * @param from - The module to resolve from; this one by default.
 * @returns The installed engine.
 * @throws {Error} When the package cannot be resolved.
 */
export const installedSolidcraftEngine = async (from: string = import.meta.url): Promise<InstalledEngines> => {
  const { resolve } = createRequire(from);
  const readJson = async (specifier: string): Promise<Readonly<Record<string, unknown>>> =>
    JSON.parse(await readFile(resolve(specifier), 'utf8')) as Readonly<Record<string, unknown>>;
  const { version } = await readJson('@taucad/solidcraft-wasm/package.json');
  if (typeof version !== 'string') {
    throw new TypeError('The installed @taucad/solidcraft-wasm states no version.');
  }
  const { engine } = await readJson('@taucad/solidcraft-wasm/build.json');
  return {
    version,
    directory: dirname(resolve('@taucad/solidcraft-wasm/engine.wasm')),
    modules: readDigests({ engine }, '@taucad/solidcraft-wasm/build.json'),
  };
};

/** What sets one package's engines apart from another's. */
export type EngineSource = {
  readonly package: EnginePackage;
  /** The file the serve UI build writes at its client root. */
  readonly manifestName: string;
  /** What the served page lacks without them, as a sentence. */
  readonly unavailable: string;
  readonly installed: () => Promise<InstalledEngines>;
};

/** The cadmpeg importers. */
export const cadmpegEngineSource: EngineSource = {
  package: 'cadmpeg-ts',
  manifestName: servedEnginesManifestName,
  unavailable: `Native CAD import (SOLIDWORKS, CATIA, Inventor and the other cadmpeg formats) is unavailable in the served UI; every other kernel, and the agent's own native import, still work.`,
  installed: async () => installedEngines(),
};

/** SolidCraft's modelling engine. */
export const solidcraftEngineSource: EngineSource = {
  package: '@taucad/solidcraft-wasm',
  manifestName: 'solidcraft-engine.json',
  unavailable: 'SolidCraft Code models do not open in the served UI; every other kernel still works.',
  installed: async () => installedSolidcraftEngine(),
};

/** Every package whose engines a serve UI build leaves to the daemon. */
export const engineSources: readonly EngineSource[] = [cadmpegEngineSource, solidcraftEngineSource];

/** The first engine whose digest differs between the two maps, or that only one of them lists. */
const firstDifference = (
  layer: Readonly<Record<string, EngineDigest>>,
  installed: Readonly<Record<string, EngineDigest>>,
): string | undefined =>
  [...new Set([...Object.keys(layer), ...Object.keys(installed)])]
    .toSorted()
    .find((id) => layer[id]?.sha256 !== installed[id]?.sha256 || layer[id]?.byteLength !== installed[id]?.byteLength);

/**
 * Decide what the daemon serves beside a UI (EQ1 option A): the installed engine directory when the UI's manifest names
 * the same `cadmpeg-ts` version and the same engine digests, and nothing otherwise.
 *
 * @param manifest - The UI build's manifest, if it carries one.
 * @param installed - The CLI's installed engines, or why they could not be resolved.
 * @param source - The package they come from.
 * @returns The mount, or why there is none.
 */
export const serveEngines = (
  manifest: ServedEnginesManifest | undefined,
  installed: InstalledEngines | Error,
  source: EngineSource = cadmpegEngineSource,
): ServeEngines => {
  if (manifest === undefined) {
    return { status: 'none' };
  }
  const { package: name, unavailable } = source;
  if (installed instanceof Error) {
    return {
      status: 'skew',
      message: `The Tau UI served here expects ${name} ${manifest.version} engines, and this CLI could not resolve its own ${name} (${installed.message}), so tau serve serves no engines. ${unavailable} Fix: reinstall the CLI (npm install -g @taucad/cli).`,
    };
  }
  const difference = firstDifference(manifest.modules, installed.modules);
  if (manifest.version !== installed.version || difference !== undefined) {
    const what =
      manifest.version === installed.version
        ? `${name} ${manifest.version} engines whose ${difference!} digest differs from the ${name} ${installed.version} this CLI has installed`
        : `${name} ${manifest.version} engines, and this CLI has ${name} ${installed.version} installed`;
    return {
      status: 'skew',
      message: `The Tau UI served here was built against ${what}, so tau serve does not serve its engines. ${unavailable} Fix: install the Tau CLI release whose UI layer matches its ${name} (npm install -g @taucad/cli@latest once the next Tau UI layer is pinned), or pass --ui=<a Tau UI serve build made against ${name} ${installed.version}>.`,
    };
  }
  return {
    status: 'mounted',
    package: name,
    version: installed.version,
    mount: { path: manifest.path, root: installed.directory },
    modules: installed.modules,
  };
};

/**
 * Read the UI's manifest and the installed engines, and decide what to serve.
 *
 * @param uiRoot - The UI build's client directory.
 * @param resolveInstalled - Where the installed engines come from (tests).
 * @param source - The package they come from.
 * @returns The mount, or why there is none.
 * @throws {TypeError} When the UI carries a malformed manifest.
 */
export const prepareServeEngines = async (
  uiRoot: string,
  resolveInstalled?: () => Promise<InstalledEngines>,
  source: EngineSource = cadmpegEngineSource,
): Promise<ServeEngines> => {
  const manifest = await servedEnginesManifest(uiRoot, source);
  if (manifest === undefined) {
    return { status: 'none' };
  }
  const installed = await (resolveInstalled ?? source.installed)().catch((error: unknown) =>
    error instanceof Error ? error : new Error(String(error)),
  );
  return serveEngines(manifest, installed, source);
};

/**
 * One word for every package's engines, for `--json`: `skew` when any was refused, else `mounted` when any is served.
 *
 * @param engines - What the daemon serves of each package.
 * @returns The status.
 */
export const serveEnginesStatus = (engines: readonly ServeEngines[]): ServeEngines['status'] =>
  (['skew', 'mounted'] as const).find((status) => engines.some((entry) => entry.status === status)) ?? 'none';

/**
 * The engine the `--smoke-test` fetches: the smallest one stated, so the check stays quick.
 *
 * @param modules - The mounted engines' digests.
 * @returns Its id and digest.
 */
export const smokeTestEngine = (
  modules: Readonly<Record<string, EngineDigest>>,
): { readonly id: string } & EngineDigest => {
  const [id, digest] = Object.entries(modules).toSorted(
    ([, left], [, right]) => left.byteLength - right.byteLength,
  )[0]!;
  return { id, ...digest };
};

/**
 * Hash a response body as it streams.
 *
 * @param response - A response whose body has not been read.
 * @returns The body's SHA-256 (lowercase hex) and byte length.
 */
export const sha256OfResponse = async (response: Response): Promise<EngineDigest> => {
  const hash = createHash('sha256');
  let byteLength = 0;
  if (response.body !== null) {
    for await (const chunk of response.body) {
      hash.update(chunk);
      byteLength += chunk.byteLength;
    }
  }
  return { sha256: hash.digest('hex'), byteLength };
};
