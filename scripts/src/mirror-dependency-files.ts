/**
 * Mirror the dependency files a `tau-plugin.json` pins by URL to the locked dependency hosts, under their SHA-256.
 *
 * A locked `tau prepare` (`TAU_ACQUISITION=locked`, `TAU_DEPENDENCY_MIRROR=<host>`) resolves a mirror key only from a
 * sha256 pin, `blobs/sha256/<hex>`, and never falls back to a file's origin URL. A file pinned to a third-party URL (the
 * PicoGK `dotnet` runtime archives from `builds.dotnet.microsoft.com`, pinned by the sha256 of the bytes whose sha512
 * Microsoft publishes) is therefore served only once these bytes are written to both dependency buckets: `tau-staging-au-dependencies` behind
 * `https://dependencies.taucad.dev` and `tau-prod-dependencies` behind `https://dependencies.tau.new`. The write itself
 * is `.github/actions/dependency-files-publish`, run by `.github/workflows/dependency-files-publish.yml`.
 *
 * A second source mirrors what a publisher attached to a GitHub Release: `--release taucad/cadmpeg-ts@<version>` reads
 * `GET /repos/taucad/cadmpeg-ts/releases/tags/v<version>` and pins each `<id>_bg.wasm.gz` engine asset by the
 * `digest` and `size` GitHub states for it (`releasePins`). The release must be published, hold exactly
 * {@link cadmpegEngineCount} engines, and stay within {@link cadmpegEngineCaps}; the tag name is
 * `cadmpeg-engines-<version>`, so the tag is `dependency@cadmpeg-engines-<version>-<key>` and a tag run recovers the
 * version from it (`release-of`). No other repository is admitted.
 *
 * A third source mirrors one Tau PicoGK worker layer that a staging desktop release built: `--layer
 * taucad/tau@picogk-layer-<16 hex>` reads `GET /repos/taucad/tau/releases/tags/picogk-layer-<16 hex>`, the immutable
 * release `release-build.yml` (`picogk-layer-release`) publishes, and pins its one `tau-picogk-layer-<os>-<arch>.tar.gz`
 * asset by the `digest` and `size` GitHub states (`layerPins`). The release must be published and immutable, by
 * {@link layerPublisher}, and its asset's sha256 must begin with the 16 hex its tag names and stay within
 * {@link picogkLayerCap}. A staging tag writes only the staging bucket, while the pin `compose-tau-plugin.mts` writes
 * names `dependencies.tau.new` first, so this source is how a staging-built layer reaches the production host before
 * its pin lands. The tag name is the release's own, so the tag is `dependency@picogk-layer-<16 hex>-<key>`, and a tag
 * run recovers the release from it (`layer-of`).
 *
 * A fourth source mirrors one downloadable model that `GET /v1/device-models` lists: `--model <id> --catalogue
 * <device-models.json>` pins each of the model's files by the `sha256` and `bytes` the catalogue states, so the list and
 * the buckets cannot disagree. Where each file comes from is in `<catalogue>.sources.json` beside it (`modelPins`): a
 * Hugging Face address at a full commit, or a file of this repository. A file is at most {@link deviceModelFileCap}. The
 * tag name is `rev0-model-<name>-<revision>` for the id `device-<name>`, so the tag is
 * `dependency@rev0-model-<name>-<revision>-<key>`, and a tag run recovers the id from it (`model-of`). `check-models`
 * proves, by a one-byte range request, that both hosts serve every file of every model with `listed: true` at its length.
 *
 * `fetch` downloads every file of the given name from its pinned URLs, in order, and keeps the first download whose bytes
 * match the pinned integrity (sha256, sha384 or sha512) and byte length; a file no URL serves refuses the whole run. Each
 * verified file is written as `<out>/<sha256 hex>`, and `<out>/plan.tsv` lists `<sha256>\t<byteLength>\t<label>` rows.
 * The key, the first 16 hex of the SHA-256 of the sorted, newline-terminated SHA-256 hexes, names the bytes, not the
 * pins: re-pinning the same bytes by another algorithm keeps the key, and with it the tag
 * `dependency@<tag name>-<key>`. With `--tag`, `fetch` refuses unless the tag is that one.
 *
 * `check` proves that a host serves every planned blob with its digest and byte length, retrying a blob that is not served
 * yet (a cached miss right after the write) or was cut off.
 *
 * Usage: node scripts/src/mirror-dependency-files.ts <command> …
 *   fetch --manifest <tau-plugin.json> --name <file name> --tag-name <name> --out <dir> [--tag <tag>]
 *   fetch --release taucad/cadmpeg-ts@<version> --out <dir> [--tag <tag>]
 *                                         `key=` and `tag=` lines for $GITHUB_OUTPUT
 *   fetch --layer taucad/tau@picogk-layer-<16 hex> --out <dir> [--tag <tag>]
 *                                         `key=` and `tag=` lines for $GITHUB_OUTPUT
 *   fetch --model <device model id> --catalogue <device-models.json> --out <dir> [--tag <tag>]
 *                                         `key=` and `tag=` lines for $GITHUB_OUTPUT
 *   release-of --tag <dependency@cadmpeg-engines-<version>-<key>>
 *                                         `release=taucad/cadmpeg-ts@<version>` for $GITHUB_OUTPUT
 *   layer-of --tag <dependency@picogk-layer-<16 hex>-<key>>
 *                                         `layer=taucad/tau@picogk-layer-<16 hex>` for $GITHUB_OUTPUT
 *   model-of --tag <dependency@rev0-model-<name>-<revision>-<key>>
 *                                         `model=device-<name>` for $GITHUB_OUTPUT
 *   check-models --catalogue <device-models.json>
 *                                         prove both hosts answer a range of every listed model's files
 *   check --plan <plan.tsv> --base <url>  prove `<url>blobs/sha256/<hex>` serves every planned blob
 * Environment: GITHUB_TOKEN, optional; sent as a bearer token to the GitHub API only, never to a download URL.
 * Exit codes: 0 success; 1 a refusal or failed check; 2 usage.
 */
import { createHash } from 'node:crypto';
import { mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

/** One dependency file a manifest pins by URL. */
export type UrlPin = {
  readonly label: string;
  readonly integrity: string;
  readonly byteLength: number;
  readonly urls: readonly string[];
};

/** One write-once blob: its digest, its byte length and the dependency file it holds. */
export type PlanRow = { readonly sha256: string; readonly byteLength: number; readonly label: string };

/** How a download or a check retries a URL that is not served yet or was cut off. */
export type RetryPolicy = { readonly attempts: number; readonly wait: (attempt: number) => Promise<void> };

const sriPattern = /^(?<algorithm>sha256|sha384|sha512)-(?<digest>[A-Za-z\d+/]+={0,2})$/u;
const hex64 = /^[\da-f]{64}$/u;
// A tag name may carry a version (`cadmpeg-engines-0.1.0-beta.2`), so dots separate segments as hyphens do.
const tagNamePattern = /^[a-z\d]+(?:[.-][a-z\d]+)*$/u;

/** The one repository whose release assets the second source mirrors. */
export const cadmpegRepository = 'taucad/cadmpeg-ts';

/** How many `<id>_bg.wasm.gz` engines one `cadmpeg-ts` release attaches (charter D15: all of them). */
export const cadmpegEngineCount = 13;

/** The byte ceilings a release's engines must stay within: about 1.5 times the largest and the sum measured today. */
export const cadmpegEngineCaps = { file: 16 * 1024 * 1024, total: 100 * 1024 * 1024 } as const;

const engineAssetPattern = /^[a-z\d]+_bg\.wasm\.gz$/u;
const versionPattern = /^\d+\.\d+\.\d+(?:-[a-z\d]+(?:\.[a-z\d]+)*)?$/u;
const assetDigestPattern = /^sha256:(?<hex>[\da-f]{64})$/u;

/** The one repository whose `picogk-layer-<16 hex>` releases the third source mirrors. */
export const layerRepository = 'taucad/tau';

/** The only account that publishes a layer release: the release bot, in `release-build.yml` `picogk-layer-release`. */
export const layerPublisher = 'tau-release-bot[bot]';

/** The byte ceiling of one layer archive: about 2.5 times the largest measured today (24.5 MB, darwin-arm64). */
export const picogkLayerCap = 64 * 1024 * 1024;

/** The byte ceiling of one device model file: one `put-object` carries at most 5 GiB. */
export const deviceModelFileCap = 4 * 1024 * 1024 * 1024;

/** The dependency hosts a listed device model must be served from: staging's and production's. */
export const dependencyHosts = ['https://dependencies.taucad.dev/', 'https://dependencies.tau.new/'] as const;

const deviceModelIdPattern = /^device-[a-z\d]+(?:[.-][a-z\d]+)*$/u;
const huggingFacePattern = /^https:\/\/huggingface\.co\/[\w.-]+\/[\w.-]+\/resolve\/[\da-f]{40}\/[\w.-]+$/u;
const repositoryPathPattern = /^[\w-][\w.-]*(?:\/[\w-][\w.-]*)*$/u;

const layerReleasePattern = /^picogk-layer-(?<prefix>[\da-f]{16})$/u;
const layerAssetPattern = /^tau-picogk-layer-[a-z\d]+-[a-z\d]+\.tar\.gz$/u;

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const describeError = (error: unknown): string => {
  if (!(error instanceof Error)) {
    return String(error);
  }
  return error.cause instanceof Error ? `${error.message} (${error.cause.message})` : error.message;
};

const defaultRetry: RetryPolicy = {
  attempts: 3,
  wait: async (attempt) =>
    new Promise((resolve) => {
      setTimeout(resolve, attempt * 5000);
    }),
};

// A dependency file's URL pin, or undefined unless it has an SRI integrity, a positive byte length and https URLs.
const asUrlPin = (label: string, file: Readonly<Record<string, unknown>>): UrlPin | undefined => {
  const { integrity, byteLength, origin } = file;
  const urls: unknown = isRecord(origin) && origin['kind'] === 'url' ? origin['urls'] : undefined;
  const valid =
    typeof integrity === 'string' &&
    sriPattern.test(integrity) &&
    Number.isSafeInteger(byteLength) &&
    Number(byteLength) > 0 &&
    Array.isArray(urls) &&
    urls.length > 0 &&
    urls.every((url) => typeof url === 'string' && url.startsWith('https://'));
  return valid ? { label, integrity, byteLength: Number(byteLength), urls: urls as string[] } : undefined;
};

/**
 * Every dependency file of one name that a manifest pins by URL, in manifest order.
 * @param manifest - A parsed `tau-plugin.json`.
 * @param name - The dependency file name, such as `dotnet`.
 * @returns The pins, labelled `<dependency>/<name>@<os>-<arch>`.
 * @throws When the manifest is not schema v1, a pin has no SRI integrity, byte length or URL, or none is named so.
 */
export const urlPins = (manifest: unknown, name: string): UrlPin[] => {
  if (!isRecord(manifest) || manifest['schemaVersion'] !== 1 || !isRecord(manifest['dependencies'])) {
    throw new Error('Not a tau-plugin.json schema v1 manifest.');
  }
  const pins: UrlPin[] = [];
  for (const [dependency, variants] of Object.entries(manifest['dependencies'])) {
    for (const variant of Array.isArray(variants) ? variants : []) {
      const target: unknown = isRecord(variant) ? variant['target'] : undefined;
      const files: unknown = isRecord(variant) ? variant['files'] : undefined;
      for (const file of Array.isArray(files) ? files : []) {
        if (!isRecord(file) || file['name'] !== name) {
          continue;
        }
        const platform = isRecord(target) ? `${String(target['os'])}-${String(target['arch'])}` : 'any';
        const label = `${dependency}/${name}@${platform}`;
        const pin = asUrlPin(label, file);
        if (pin === undefined) {
          throw new Error(`${label} is not pinned by SRI integrity, a byte length and https URLs.`);
        }
        pins.push(pin);
      }
    }
  }
  if (pins.length === 0) {
    throw new Error(`The manifest pins no dependency file named ${name} by URL.`);
  }
  return pins;
};

/**
 * Parse a `--release` selector.
 * @param selector - `taucad/cadmpeg-ts@<version>`.
 * @returns The version.
 * @throws When the repository is not `taucad/cadmpeg-ts` or the version is not a lowercase semantic version.
 */
export const parseRelease = (selector: string): string => {
  const at = selector.lastIndexOf('@');
  const repository = at === -1 ? selector : selector.slice(0, at);
  const version = at === -1 ? '' : selector.slice(at + 1);
  if (repository !== cadmpegRepository) {
    throw new Error(`Only ${cadmpegRepository} releases are mirrored, not ${JSON.stringify(repository)}.`);
  }
  if (!versionPattern.test(version)) {
    throw new Error(`${JSON.stringify(version)} is not a ${cadmpegRepository} version such as 0.1.0-beta.2.`);
  }
  return version;
};

/**
 * The tag name a `cadmpeg-ts` version's engines publish under, before the key.
 * @param version - The `cadmpeg-ts` version.
 * @returns `cadmpeg-engines-<version>`.
 */
export const releaseTagName = (version: string): string => `cadmpeg-engines-${version}`;

/**
 * Recover the release a `dependency@cadmpeg-engines-<version>-<key>` tag publishes. The key itself is checked by
 * `fetch --tag`, which recomputes it from the downloaded bytes.
 * @param tag - The tag.
 * @returns `taucad/cadmpeg-ts@<version>`.
 * @throws When the tag is not of that form or its version is not one.
 */
export const releaseOfTag = (tag: string): string => {
  const groups = /^dependency@cadmpeg-engines-(?<version>.+)-[\da-f]{16}$/u.exec(tag)?.groups;
  if (groups === undefined) {
    throw new Error(`${tag} is not a dependency@cadmpeg-engines-<version>-<16 hex> tag.`);
  }
  const release = `${cadmpegRepository}@${groups['version']!}`;
  parseRelease(release);
  return release;
};

// One release asset's pin, undefined unless it is named `<id>_bg.wasm.gz`; refused unless GitHub states its sha256
// digest and size, it is downloaded from this release, and it is within the per-engine cap.
const engineAssetPin = (asset: unknown, version: string, prefix: string): UrlPin | undefined => {
  const name: unknown = isRecord(asset) ? asset['name'] : undefined;
  if (!isRecord(asset) || typeof name !== 'string' || !engineAssetPattern.test(name)) {
    return undefined;
  }
  const label = `cadmpeg-ts/${name}@${version}`;
  const { size, digest, state } = asset;
  const url: unknown = asset['browser_download_url'];
  const hex = typeof digest === 'string' ? assetDigestPattern.exec(digest)?.groups?.['hex'] : undefined;
  if (state !== 'uploaded' || hex === undefined || !Number.isSafeInteger(size) || Number(size) <= 0) {
    throw new Error(`${label} is not an uploaded asset with a sha256 digest and a byte length.`);
  }
  if (url !== `${prefix}${name}`) {
    throw new Error(`${label} is not downloaded from ${prefix}${name}.`);
  }
  if (Number(size) > cadmpegEngineCaps.file) {
    throw new Error(
      `${label} is ${String(size)} bytes, over the ${String(cadmpegEngineCaps.file)}-byte cap per engine.`,
    );
  }
  const integrity = `sha256-${Buffer.from(hex, 'hex').toString('base64')}`;
  return { label, integrity, byteLength: Number(size), urls: [url] };
};

/**
 * The engine pins of one published `cadmpeg-ts` release, from the GitHub Releases API: every asset named
 * `<id>_bg.wasm.gz`, pinned by the sha256 GitHub computed on upload. Other assets are ignored.
 * @param release - The parsed body of `GET /repos/taucad/cadmpeg-ts/releases/tags/v<version>`.
 * @param version - The version the release must be.
 * @returns The pins, labelled `cadmpeg-ts/<asset name>@<version>`, in asset name order.
 * @throws When the release is a draft, unpublished or another version; an engine asset is not uploaded, has no sha256
 * digest, is over the per-file cap or is not downloaded from this release; the count is not
 * {@link cadmpegEngineCount}; or the engines together exceed the total cap.
 */
export const releasePins = (release: unknown, version: string): UrlPin[] => {
  const tag = `v${version}`;
  if (!isRecord(release) || release['tag_name'] !== tag) {
    throw new Error(`The release is not ${cadmpegRepository} ${tag}.`);
  }
  if (release['draft'] !== false || typeof release['published_at'] !== 'string') {
    throw new Error(`${cadmpegRepository} ${tag} is a draft or unpublished; only a published release is mirrored.`);
  }
  const prefix = `https://github.com/${cadmpegRepository}/releases/download/${tag}/`;
  const assets: unknown = release['assets'];
  const pins: UrlPin[] = [];
  let total = 0;
  for (const asset of Array.isArray(assets) ? assets : []) {
    const pin = engineAssetPin(asset, version, prefix);
    if (pin !== undefined) {
      total += pin.byteLength;
      pins.push(pin);
    }
  }
  if (pins.length !== cadmpegEngineCount) {
    throw new Error(
      `${cadmpegRepository} ${tag} attaches ${String(pins.length)} engines (<id>_bg.wasm.gz), not ${String(cadmpegEngineCount)}.`,
    );
  }
  if (total > cadmpegEngineCaps.total) {
    throw new Error(
      `${cadmpegRepository} ${tag} engines total ${String(total)} bytes, over the ${String(cadmpegEngineCaps.total)}-byte cap.`,
    );
  }
  return pins.toSorted((left, right) => left.label.localeCompare(right.label));
};

// Read one release from the GitHub API; the token, when given, goes to api.github.com only.
const fetchRelease = async (
  repository: string,
  releaseTag: string,
  api: { readonly transport: typeof fetch; readonly token: string | undefined },
): Promise<unknown> => {
  const { transport, token } = api;
  const url = `https://api.github.com/repos/${repository}/releases/tags/${releaseTag}`;
  const headers: Record<string, string> = {
    accept: 'application/vnd.github+json',
    'x-github-api-version': '2022-11-28',
  };
  if (token) {
    headers['authorization'] = `Bearer ${token}`;
  }
  let response: Response;
  try {
    response = await transport(url, { headers, redirect: 'error' });
  } catch (error) {
    throw new Error(`${url} could not be fetched: ${describeError(error)}`, { cause: error });
  }
  if (response.status !== 200) {
    throw new Error(`${url} answered HTTP ${String(response.status)}; a draft or missing release is not mirrored.`);
  }
  return response.json();
};

/**
 * Parse a `--layer` selector.
 * @param selector - `taucad/tau@picogk-layer-<16 hex>`.
 * @returns The layer release's tag, `picogk-layer-<16 hex>`.
 * @throws When the repository is not `taucad/tau` or the tag is not `picogk-layer-<16 lowercase hex>`.
 */
export const parseLayer = (selector: string): string => {
  const at = selector.lastIndexOf('@');
  const repository = at === -1 ? selector : selector.slice(0, at);
  const releaseTag = at === -1 ? '' : selector.slice(at + 1);
  if (repository !== layerRepository) {
    throw new Error(`Only ${layerRepository} layer releases are mirrored, not ${JSON.stringify(repository)}.`);
  }
  if (!layerReleasePattern.test(releaseTag)) {
    throw new Error(`${JSON.stringify(releaseTag)} is not a ${layerRepository} picogk-layer-<16 hex> release.`);
  }
  return releaseTag;
};

/**
 * Recover the layer release a `dependency@picogk-layer-<16 hex>-<key>` tag publishes. The key itself is checked by
 * `fetch --tag`, which recomputes it from the downloaded bytes.
 * @param tag - The tag.
 * @returns `taucad/tau@picogk-layer-<16 hex>`.
 * @throws When the tag is not of that form.
 */
export const layerOfTag = (tag: string): string => {
  const groups = /^dependency@(?<release>picogk-layer-[\da-f]{16})-[\da-f]{16}$/u.exec(tag)?.groups;
  if (groups === undefined) {
    throw new Error(`${tag} is not a dependency@picogk-layer-<16 hex>-<16 hex> tag.`);
  }
  return `${layerRepository}@${groups['release']!}`;
};

// A layer release's archive pin; refused unless GitHub states its sha256 digest and size, the digest begins with the
// tag's 16 hex, it is downloaded from this release, and it is within the per-layer cap.
const layerAssetPin = (asset: Readonly<Record<string, unknown>>, releaseTag: string, prefixHex: string): UrlPin => {
  const name = String(asset['name']);
  const label = `picogk-layer/${name}@${prefixHex}`;
  const { size, digest, state } = asset;
  const url: unknown = asset['browser_download_url'];
  const hex = typeof digest === 'string' ? assetDigestPattern.exec(digest)?.groups?.['hex'] : undefined;
  if (state !== 'uploaded' || hex === undefined || !Number.isSafeInteger(size) || Number(size) <= 0) {
    throw new Error(`${label} is not an uploaded asset with a sha256 digest and a byte length.`);
  }
  if (!hex.startsWith(prefixHex)) {
    throw new Error(`${label} has sha256 ${hex}, which the release tag ${releaseTag} does not name.`);
  }
  const expected = `https://github.com/${layerRepository}/releases/download/${releaseTag}/${name}`;
  if (url !== expected) {
    throw new Error(`${label} is not downloaded from ${expected}.`);
  }
  if (Number(size) > picogkLayerCap) {
    throw new Error(`${label} is ${String(size)} bytes, over the ${String(picogkLayerCap)}-byte cap per layer.`);
  }
  const integrity = `sha256-${Buffer.from(hex, 'hex').toString('base64')}`;
  return { label, integrity, byteLength: Number(size), urls: [expected] };
};

/**
 * The pin of one published Tau PicoGK layer release, from the GitHub Releases API: its one
 * `tau-picogk-layer-<os>-<arch>.tar.gz` asset, pinned by the sha256 GitHub computed on upload. The release's other
 * asset, `tau-layer.json`, is ignored.
 * @param release - The parsed body of `GET /repos/taucad/tau/releases/tags/picogk-layer-<16 hex>`.
 * @param releaseTag - The release's tag, `picogk-layer-<16 hex>`.
 * @returns The one pin, labelled `picogk-layer/<asset name>@<16 hex>`.
 * @throws When the release is another tag, a draft, unpublished, mutable or not published by {@link layerPublisher};
 * it attaches no layer archive or more than one; or the archive is not uploaded, has no sha256 digest, has a digest that
 * does not begin with the tag's 16 hex, is not downloaded from this release or is over {@link picogkLayerCap}.
 */
export const layerPins = (release: unknown, releaseTag: string): UrlPin[] => {
  const prefixHex = layerReleasePattern.exec(releaseTag)?.groups?.['prefix'];
  if (prefixHex === undefined || !isRecord(release) || release['tag_name'] !== releaseTag) {
    throw new Error(`The release is not ${layerRepository} ${releaseTag}.`);
  }
  if (release['draft'] !== false || typeof release['published_at'] !== 'string' || release['immutable'] !== true) {
    throw new Error(
      `${layerRepository} ${releaseTag} is a draft, unpublished or mutable; only an immutable published release is mirrored.`,
    );
  }
  const author: unknown = release['author'];
  if (!isRecord(author) || author['login'] !== layerPublisher) {
    throw new Error(`${layerRepository} ${releaseTag} was not published by ${layerPublisher}.`);
  }
  const assets: unknown = release['assets'];
  const layers = (Array.isArray(assets) ? assets : []).filter(
    (asset): asset is Readonly<Record<string, unknown>> =>
      isRecord(asset) && typeof asset['name'] === 'string' && layerAssetPattern.test(asset['name']),
  );
  if (layers.length !== 1) {
    throw new Error(
      `${layerRepository} ${releaseTag} attaches ${String(layers.length)} layer archives (tau-picogk-layer-<os>-<arch>.tar.gz), not 1.`,
    );
  }
  return [layerAssetPin(layers[0]!, releaseTag, prefixHex)];
};

/** One device model file: pinned like any other, and read from this repository when `path` is set. */
export type ModelPin = UrlPin & { readonly path?: string };

// One model file's digest and length, with its label; refused unless both are stated and within the cap.
const modelFile = (file: unknown, id: string): PlanRow & { readonly name: string } => {
  const name: unknown = isRecord(file) ? file['path'] : undefined;
  const label = `${id}/${String(name)}`;
  const sha256: unknown = isRecord(file) ? file['sha256'] : undefined;
  const byteLength = isRecord(file) ? Number(file['bytes']) : 0;
  const valid = typeof name === 'string' && typeof sha256 === 'string' && hex64.test(sha256);
  if (!valid || !Number.isSafeInteger(byteLength) || byteLength <= 0) {
    throw new Error(`${label} is not pinned by a sha256 and a byte length.`);
  }
  if (byteLength > deviceModelFileCap) {
    throw new Error(
      `${label} is ${String(byteLength)} bytes, over the ${String(deviceModelFileCap)}-byte cap per model file.`,
    );
  }
  return { name, sha256, byteLength, label };
};

const catalogueModels = (catalogue: unknown): ReadonlyArray<Readonly<Record<string, unknown>>> => {
  const models: unknown = isRecord(catalogue) && catalogue['schema'] === 1 ? catalogue['models'] : undefined;
  if (!Array.isArray(models) || !models.every((model) => isRecord(model))) {
    throw new Error('Not a device model catalogue of schema 1.');
  }
  return models;
};

const modelRows = (model: Readonly<Record<string, unknown>>) => {
  const files: unknown = model['files'];
  if (!Array.isArray(files) || files.length === 0) {
    throw new Error(`${String(model['id'])} lists no file.`);
  }
  return files.map((file) => modelFile(file, String(model['id'])));
};

/**
 * The pins of one device model: the digests and lengths the catalogue states, and the source of each file.
 * @param catalogue - The parsed `device-models.json`.
 * @param sources - The parsed `device-models.sources.json`: a source per file path, per model id.
 * @param id - The model id, `device-<name>`.
 * @returns The pins in catalogue order and the tag name, `rev0-model-<name>-<revision>`.
 * @throws When the catalogue is not schema 1 or does not list the model once, its revision is not a positive integer, a
 * file is not pinned or is over {@link deviceModelFileCap}, or a source is neither a Hugging Face address at a full
 * commit nor a path in this repository.
 */
export const modelPins = (
  catalogue: unknown,
  sources: unknown,
  id: string,
): { readonly pins: ModelPin[]; readonly tagName: string } => {
  const [model, ...others] = catalogueModels(catalogue).filter((entry) => entry['id'] === id);
  if (!deviceModelIdPattern.test(id) || model === undefined || others.length > 0) {
    throw new Error(`The catalogue does not list ${JSON.stringify(id)} once.`);
  }
  const { revision } = model;
  if (!Number.isSafeInteger(revision) || Number(revision) <= 0) {
    throw new Error(`${id} has no positive revision.`);
  }
  const from: unknown = isRecord(sources) ? sources[id] : undefined;
  const pins = modelRows(model).map(({ name, sha256, byteLength, label }): ModelPin => {
    const source: unknown = isRecord(from) ? from[name] : undefined;
    const pin = { label, integrity: `sha256-${Buffer.from(sha256, 'hex').toString('base64')}`, byteLength };
    if (typeof source === 'string' && huggingFacePattern.test(source)) {
      return { ...pin, urls: [source] };
    }
    if (typeof source === 'string' && repositoryPathPattern.test(source)) {
      return { ...pin, urls: [], path: source };
    }
    throw new Error(`${label} has no source at a full Hugging Face commit or in this repository.`);
  });
  return { pins, tagName: `rev0-model-${id.slice('device-'.length)}-${String(revision)}` };
};

/**
 * Recover the device model a `dependency@rev0-model-<name>-<revision>-<key>` tag publishes. The revision and the key
 * are checked by `fetch --tag`, which recomputes the whole tag from the catalogue and the downloaded bytes.
 * @param tag - The tag.
 * @returns `device-<name>`.
 * @throws When the tag is not of that form.
 */
export const modelOfTag = (tag: string): string => {
  const id = `device-${/^dependency@rev0-model-(?<name>.+)-\d+-[\da-f]{16}$/u.exec(tag)?.groups?.['name'] ?? ''}`;
  if (!deviceModelIdPattern.test(id)) {
    throw new Error(`${tag} is not a dependency@rev0-model-<name>-<revision>-<16 hex> tag.`);
  }
  return id;
};

/**
 * Prove that both dependency hosts answer a one-byte range of every file of every listed model, at its byte length.
 * The bytes themselves are proven by the publish run, which reads each blob back whole; the hosts never replace one.
 *
 * An edge that has not seen a file before answers the first range with the whole file, because it looks whether it can
 * keep it, and a file of this size it cannot. Every range after that is answered. So a whole answer of the right length
 * is asked for once more.
 * @param catalogue - The parsed `device-models.json`.
 * @param transport - The `fetch` to use.
 * @returns One line per file a host does not serve so. A model with `listed: false` is not checked.
 */
export const checkModelsServed = async (catalogue: unknown, transport: typeof fetch): Promise<string[]> => {
  const rows = catalogueModels(catalogue)
    .filter((model) => model['listed'] !== false)
    .flatMap((model) => modelRows(model));
  const checks = rows.flatMap((row) =>
    dependencyHosts.map(async (host) => {
      const url = `${host}blobs/sha256/${row.sha256}`;
      try {
        const ask = async () => {
          const answer = await transport(url, { headers: { range: 'bytes=0-0' }, redirect: 'error' });
          await answer.body?.cancel();
          return answer;
        };
        let response = await ask();
        if (response.status === 200 && response.headers.get('content-length') === String(row.byteLength)) {
          response = await ask();
        }
        const range = response.headers.get('content-range');
        return response.status === 206 && range === `bytes 0-0/${String(row.byteLength)}`
          ? []
          : [`${row.label}: ${url} answered HTTP ${String(response.status)}, range ${range ?? 'none'}`];
      } catch (error) {
        return [`${row.label}: ${url} could not be fetched: ${describeError(error)}`];
      }
    }),
  );
  const failures = await Promise.all(checks);
  return failures.flat();
};

/**
 * The key that names a set of blobs: the first 16 hex of the SHA-256 of their sorted, newline-terminated hexes.
 * @param digests - SHA-256 hexes.
 * @returns 16 lowercase hex characters.
 */
export const blobsKey = (digests: readonly string[]): string =>
  createHash('sha256')
    .update(
      [...new Set(digests)]
        .sort()
        .map((digest) => `${digest}\n`)
        .join(''),
    )
    .digest('hex')
    .slice(0, 16);

type Download = { readonly sha256?: string; readonly failure?: string; readonly final?: boolean };

// One download into `path`: hashed with the pinned algorithm and SHA-256, refused past the pinned length.
const downloadOnce = async (request: {
  readonly pin: UrlPin;
  readonly url: string;
  readonly path: string;
  readonly transport: typeof fetch;
}): Promise<Download> => {
  const { pin, url, path, transport } = request;
  const { algorithm, digest } = sriPattern.exec(pin.integrity)!.groups!;
  let response: Response;
  try {
    response = await transport(url, { redirect: 'follow' });
  } catch (error) {
    return { failure: `${url} could not be fetched: ${describeError(error)}` };
  }
  if (response.status !== 200 || response.body === null) {
    return { failure: `${url} answered HTTP ${String(response.status)}`, final: response.status === 404 };
  }
  const pinned = createHash(algorithm!);
  const sha256 = createHash('sha256');
  const handle = await open(path, 'w');
  let byteLength = 0;
  try {
    // Leaving the loop early cancels the body, so an oversized file is never read to its end.
    for await (const chunk of response.body) {
      byteLength += chunk.byteLength;
      if (byteLength > pin.byteLength) {
        return { failure: `${url} serves more than the pinned ${String(pin.byteLength)} bytes`, final: true };
      }
      pinned.update(chunk);
      sha256.update(chunk);
      // oxlint-disable-next-line no-await-in-loop -- chunks are written in order
      await handle.write(chunk);
    }
  } catch (error) {
    return { failure: `${url} was cut off after ${String(byteLength)} bytes: ${describeError(error)}` };
  } finally {
    await handle.close();
  }
  if (byteLength !== pin.byteLength) {
    return { failure: `${url} served ${String(byteLength)} bytes, not the pinned ${String(pin.byteLength)}` };
  }
  if (pinned.digest('base64') !== digest) {
    return { failure: `${url} does not match ${pin.integrity}`, final: true };
  }
  return { sha256: sha256.digest('hex') };
};

/**
 * Download one pinned file from the first of its URLs that serves the pinned bytes.
 * @param options - The pin, where to write it, the transport and the retry policy.
 * @param options.pin - The dependency file pin.
 * @param options.out - The directory the verified file is written to, as `<sha256 hex>`.
 * @param options.transport - The `fetch` to use.
 * @param options.retry - How often a URL that is not served whole is fetched again.
 * @returns The verified file's plan row.
 * @throws When no URL serves the pinned bytes.
 */
export const fetchPinned = async (options: {
  readonly pin: UrlPin;
  readonly out: string;
  readonly transport: typeof fetch;
  readonly retry?: RetryPolicy;
}): Promise<PlanRow> => {
  const { pin, out, transport } = options;
  const retry = options.retry ?? defaultRetry;
  const partial = join(out, `${createHash('sha256').update(pin.label).digest('hex').slice(0, 16)}.partial`);
  const failures: string[] = [];
  for (const url of pin.urls) {
    for (let attempt = 1; attempt <= retry.attempts; attempt++) {
      if (attempt > 1) {
        // oxlint-disable-next-line no-await-in-loop -- attempts are sequential by design
        await retry.wait(attempt - 1);
      }
      // oxlint-disable-next-line no-await-in-loop -- URLs are tried in order, one download at a time
      const result = await downloadOnce({ pin, url, path: partial, transport });
      if (result.sha256 !== undefined) {
        // oxlint-disable-next-line no-await-in-loop -- the first verified download ends the search
        await rename(partial, join(out, result.sha256));
        return { sha256: result.sha256, byteLength: pin.byteLength, label: pin.label };
      }
      if (attempt === retry.attempts || result.final === true) {
        failures.push(result.failure!);
        break;
      }
    }
  }
  await rm(partial, { force: true });
  throw new Error(`${pin.label}: no pinned URL serves ${pin.integrity} (${failures.join('; ')}).`);
};

// Copy one pinned file of this repository into the plan's directory, refused unless its bytes match.
const copyPinned = async (pin: UrlPin, path: string, out: string): Promise<PlanRow> => {
  const bytes = await readFile(path);
  const digest = createHash('sha256').update(bytes).digest();
  if (bytes.byteLength !== pin.byteLength || `sha256-${digest.toString('base64')}` !== pin.integrity) {
    throw new Error(`${pin.label}: ${path} (${String(bytes.byteLength)} bytes) does not match ${pin.integrity}.`);
  }
  const sha256 = digest.toString('hex');
  await writeFile(join(out, sha256), bytes);
  return { sha256, byteLength: pin.byteLength, label: pin.label };
};

// One pinned file, from this repository or from its URLs.
const obtainPinned = async (options: {
  readonly pin: ModelPin;
  readonly out: string;
  readonly transport: typeof fetch;
  readonly retry: RetryPolicy;
}): Promise<PlanRow> =>
  options.pin.path === undefined ? fetchPinned(options) : copyPinned(options.pin, options.pin.path, options.out);

/**
 * Parse a plan written by `fetch`.
 * @param text - The `plan.tsv` contents.
 * @returns Its rows.
 * @throws When a row is not `<sha256>\t<byteLength>\t<label>`, or the plan is empty.
 */
export const parsePlan = (text: string): PlanRow[] => {
  const rows = text
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => {
      const [sha256, length, label, ...rest] = line.split('\t');
      const byteLength = Number(length);
      if (
        !hex64.test(sha256 ?? '') ||
        !Number.isSafeInteger(byteLength) ||
        byteLength <= 0 ||
        !label ||
        rest.length > 0
      ) {
        throw new Error(`Not a plan row: ${JSON.stringify(line)}.`);
      }
      return { sha256: sha256!, byteLength, label };
    });
  if (rows.length === 0) {
    throw new Error('The plan lists no blob.');
  }
  return rows;
};

const checkOnce = async (row: PlanRow, url: string, transport: typeof fetch): Promise<Download> => {
  let response: Response;
  try {
    response = await transport(url, { redirect: 'error' });
  } catch (error) {
    return { failure: `${url} could not be fetched: ${describeError(error)}` };
  }
  if (response.status !== 200 || response.body === null) {
    return { failure: `${url} answered HTTP ${String(response.status)}` };
  }
  const hash = createHash('sha256');
  let byteLength = 0;
  try {
    for await (const chunk of response.body) {
      byteLength += chunk.byteLength;
      if (byteLength > row.byteLength) {
        return { failure: `${url} serves more than ${String(row.byteLength)} bytes`, final: true };
      }
      hash.update(chunk);
    }
  } catch (error) {
    return { failure: `${url} was cut off after ${String(byteLength)} bytes: ${describeError(error)}` };
  }
  if (byteLength !== row.byteLength) {
    return { failure: `${url} served ${String(byteLength)} bytes, not ${String(row.byteLength)}` };
  }
  return hash.digest('hex') === row.sha256 ? {} : { failure: `${url} does not hash to ${row.sha256}`, final: true };
};

/**
 * Prove that a host serves every planned blob at `<base>blobs/sha256/<hex>` with its digest and byte length.
 * @param options - The plan, the host base, the transport and the retry policy.
 * @param options.rows - The planned blobs.
 * @param options.base - The host, ending in `/`.
 * @param options.transport - The `fetch` to use.
 * @param options.retry - How often a blob that is not served yet or was cut off is fetched again.
 * @returns One line per blob the host does not serve with its digest.
 */
export const checkServed = async (options: {
  readonly rows: readonly PlanRow[];
  readonly base: string;
  readonly transport: typeof fetch;
  readonly retry?: RetryPolicy;
}): Promise<string[]> => {
  const { rows, base, transport } = options;
  const retry = options.retry ?? defaultRetry;
  const failures: string[] = [];
  for (const row of rows) {
    const url = `${base}blobs/sha256/${row.sha256}`;
    let result: Download = {};
    for (let attempt = 1; attempt <= retry.attempts; attempt++) {
      if (attempt > 1) {
        // oxlint-disable-next-line no-await-in-loop -- attempts are sequential by design
        await retry.wait(attempt - 1);
      }
      // oxlint-disable-next-line no-await-in-loop -- blobs are proven one at a time
      result = await checkOnce(row, url, transport);
      if (result.failure === undefined || result.final === true) {
        break;
      }
    }
    if (result.failure !== undefined) {
      failures.push(`${row.label}: ${result.failure}`);
    }
  }
  return failures;
};

/** Where the command line writes. */
export type Io = { readonly out: (line: string) => void; readonly err: (line: string) => void };

const usage =
  'Usage: node scripts/src/mirror-dependency-files.ts fetch --manifest <tau-plugin.json> --name <file name> --tag-name <name> --out <dir> [--tag <tag>] | fetch --release taucad/cadmpeg-ts@<version> --out <dir> [--tag <tag>] | fetch --layer taucad/tau@picogk-layer-<16 hex> --out <dir> [--tag <tag>] | fetch --model <device model id> --catalogue <device-models.json> --out <dir> [--tag <tag>] | release-of --tag <tag> | layer-of --tag <tag> | model-of --tag <tag> | check-models --catalogue <device-models.json> | check --plan <plan.tsv> --base <url>';

/** Where `fetch` reads its pins: a manifest, a `cadmpeg-ts` release, a Tau PicoGK layer release or a device model. */
type Source = 'manifest' | 'release' | 'layer' | 'model';

// The commands that recover what a tag publishes, each as one line for $GITHUB_OUTPUT.
const tagReaders: ReadonlyMap<string, (tag: string) => string> = new Map([
  ['release-of', (tag: string) => `release=${releaseOfTag(tag)}`],
  ['layer-of', (tag: string) => `layer=${layerOfTag(tag)}`],
  ['model-of', (tag: string) => `model=${modelOfTag(tag)}`],
]);

const flags = (args: readonly string[], names: readonly string[], optional: readonly string[] = []) => {
  const values = new Map<string, string>();
  for (let index = 0; index < args.length; index += 2) {
    const name = args[index]!.replace(/^--/u, '');
    const value = args[index + 1];
    if (!args[index]!.startsWith('--') || ![...names, ...optional].includes(name) || value === undefined) {
      return undefined;
    }
    values.set(name, value);
  }
  return names.every((name) => values.has(name)) ? values : undefined;
};

// The source a `fetch` names; `commandFlags` refuses a second one as an unknown flag.
const sourceOf = (command: string | undefined, args: readonly string[]): Source => {
  if (command === 'fetch' && args.includes('--release')) {
    return 'release';
  }
  if (command === 'fetch' && args.includes('--model')) {
    return 'model';
  }
  return command === 'fetch' && args.includes('--layer') ? 'layer' : 'manifest';
};

// The flags of one command; `fetch` takes exactly one source, never two.
const commandFlags = (command: string | undefined, args: readonly string[], source: Source) => {
  if (command === 'fetch') {
    switch (source) {
      case 'release': {
        return flags(args, ['release', 'out'], ['tag']);
      }
      case 'layer': {
        return flags(args, ['layer', 'out'], ['tag']);
      }
      case 'model': {
        return flags(args, ['model', 'catalogue', 'out'], ['tag']);
      }
      default: {
        return flags(args, ['manifest', 'name', 'tag-name', 'out'], ['tag']);
      }
    }
  }
  if (command === 'check') {
    return flags(args, ['plan', 'base']);
  }
  if (command === 'check-models') {
    return flags(args, ['catalogue']);
  }
  return tagReaders.has(command ?? '') ? flags(args, ['tag']) : undefined;
};

// The pins `fetch` downloads and the tag name they publish under, from a manifest, a release, a layer release or a device model.
const selectPins = async (
  options: ReadonlyMap<string, string>,
  source: Source,
  api: { readonly transport: typeof fetch; readonly token: string | undefined },
): Promise<{ readonly pins: ModelPin[]; readonly tagName: string }> => {
  if (source === 'release') {
    const version = parseRelease(options.get('release')!);
    return {
      pins: releasePins(await fetchRelease(cadmpegRepository, `v${version}`, api), version),
      tagName: releaseTagName(version),
    };
  }
  if (source === 'layer') {
    const releaseTag = parseLayer(options.get('layer')!);
    return { pins: layerPins(await fetchRelease(layerRepository, releaseTag, api), releaseTag), tagName: releaseTag };
  }
  if (source === 'model') {
    const path = options.get('catalogue')!;
    const [catalogue, sources] = await Promise.all(
      [path, path.replace(/\.json$/u, '.sources.json')].map(
        async (file): Promise<unknown> => JSON.parse(await readFile(file, 'utf8')),
      ),
    );
    return modelPins(catalogue, sources, options.get('model')!);
  }
  return {
    pins: urlPins(JSON.parse(await readFile(options.get('manifest')!, 'utf8')), options.get('name')!),
    tagName: options.get('tag-name')!,
  };
};

// `check-models`: one line per listed model file that a host does not serve, or one line that all are served.
const reportModelsServed = async (path: string, io: Io, transport: typeof fetch): Promise<number> => {
  const failures = await checkModelsServed(JSON.parse(await readFile(path, 'utf8')), transport);
  if (failures.length > 0) {
    io.err(`Listed device model files a dependency host does not serve:\n  ${failures.join('\n  ')}`);
    return 1;
  }
  io.out(`Both dependency hosts serve every file of every listed device model (${path}).`);
  return 0;
};

/**
 * Run one command.
 * @param argv - The arguments after the script path.
 * @param io - Where to write results and diagnostics.
 * @param network - The `fetch` to use and how it retries; by default the global `fetch` with three attempts.
 * @param network.transport - The `fetch` to use.
 * @param network.retry - The retry policy.
 * @param network.token - The GitHub API token for `--release` and `--layer`; by default `GITHUB_TOKEN`.
 * @returns The exit code.
 */
export const run = async (
  argv: readonly string[],
  io: Io,
  network?: { readonly transport: typeof fetch; readonly retry: RetryPolicy; readonly token?: string },
): Promise<number> => {
  const [command, ...args] = argv;
  const { transport, retry } = network ?? { transport: fetch, retry: defaultRetry };
  const token = network === undefined ? process.env['GITHUB_TOKEN'] : network.token;
  const source = sourceOf(command, args);
  const options = commandFlags(command, args, source);
  const base = options?.get('base');
  if (
    options === undefined ||
    (command === 'fetch' && source === 'manifest' && !tagNamePattern.test(options.get('tag-name')!)) ||
    (base !== undefined && !/^https:\/\/[^/]+\/$/u.test(base))
  ) {
    io.err(usage);
    return 2;
  }
  const value = (name: string): string => options.get(name)!;
  try {
    if (command === 'check') {
      const rows = parsePlan(await readFile(value('plan'), 'utf8'));
      const failures = await checkServed({ rows, base: value('base'), transport, retry });
      if (failures.length > 0) {
        io.err(`Planned blobs not served with their digest at ${value('base')}:\n  ${failures.join('\n  ')}`);
        return 1;
      }
      io.out(`Every planned blob (${String(rows.length)}) is served with its digest at ${value('base')}blobs/sha256/.`);
      return 0;
    }
    const readTag = tagReaders.get(command ?? '');
    if (readTag !== undefined) {
      io.out(readTag(value('tag')));
      return 0;
    }
    if (command === 'check-models') {
      return await reportModelsServed(value('catalogue'), io, transport);
    }
    const { pins, tagName } = await selectPins(options, source, { transport, token });
    await mkdir(value('out'), { recursive: true });
    const rows: PlanRow[] = [];
    for (const pin of pins) {
      // oxlint-disable-next-line no-await-in-loop -- files are downloaded one at a time
      const row = await obtainPinned({ pin, out: value('out'), transport, retry });
      io.err(`${row.label}: ${String(row.byteLength)} bytes match ${pin.integrity}; sha256 ${row.sha256}.`);
      rows.push(row);
    }
    const key = blobsKey(rows.map((row) => row.sha256));
    const tag = `dependency@${tagName}-${key}`;
    if (options.has('tag') && value('tag') !== tag) {
      io.err(`The tag ${value('tag')} does not name these bytes; they are ${tag}. Nothing is published.`);
      return 1;
    }
    const unique = [...new Map(rows.map((row) => [row.sha256, row])).values()];
    await writeFile(
      join(value('out'), 'plan.tsv'),
      unique.map((row) => `${row.sha256}\t${String(row.byteLength)}\t${row.label}\n`).join(''),
    );
    io.out(`key=${key}`);
    io.out(`tag=${tag}`);
    return 0;
  } catch (error) {
    io.err(error instanceof Error ? error.message : String(error));
    return 1;
  }
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await run(process.argv.slice(2), {
    out: (line) => {
      console.log(line);
    },
    err: (line) => {
      console.error(line);
    },
  });
}
