/**
 * The model resolver: every `cad_component` model reference made local before `circuit-json-to-gltf` runs.
 *
 * The converter fetches whatever URL a `cad_component` names and, for OBJ, STL and glTF, lets one failed
 * load abort the whole GLB. So the converter only ever sees references that cannot fail on the network:
 * a `tau-models:` URL from Tau's KiCad pack, a project file (`/models/part.step` or `./part.obj`, read from the
 * project filesystem and handed over as a `data:` URL), a model on an admitted host from the project's asset store
 * (`asset-store.ts`, which downloads it first when the host allows), also as a `data:` URL, or an authored `data:` URL
 * (local bytes, which the fetch guard decodes itself). Everything else becomes a generic body inside the part's
 * courtyard and exactly one `warning` naming the part, the host and the reason.
 *
 * The handle keeps tscircuit's own references, less core's `cachebust_origin` query parameter
 * ({@link canonicalModelReferences}), so exports and caches do not depend on the host's origin.
 */

import type { KernelIssue } from '@taucad/runtime/types';

import type { PackPad } from '#engine/pack-resolver.js';
import { kicadNameOfModelUrl, loadKicadPack, packModelScheme, packModelUrl, resolvePackModel } from '#kicad-pack.js';
import type { KicadPack, KicadPackEntry, PackModel } from '#kicad-pack.js';
import { projectPathOfReference } from '#project-files.js';
import type { ReadProjectFile } from '#project-files.js';

// =============================================================================
// Types
// =============================================================================

/** A circuit JSON element as the kernel's handle stores it. */
export type ResolverElement = { type: string } & Record<string, unknown>;

/** A model format the converter reads, named by its `cad_component` field. */
export type ConverterModelFormat = 'stl' | 'obj' | 'glb' | 'gltf' | 'step';

/** Every model format a `cad_component` can name; the converter never reads `wrl`. */
export type ModelFormat = ConverterModelFormat | 'wrl';

/**
 * Why a part shows a placeholder body instead of its authored 3D model.
 *
 * - `offline`: the model is on an admitted host, is not in the project's asset store, and this host does not download.
 * - `host-not-allowed`: the model is on a host Tau does not download 3D models from.
 * - `unsupported-format`: the part names only a VRML (`.wrl`) model, which the converter does not read.
 * - `unsupported-reference`: the reference is not a URL the kernel can read (`file:`, `blob:`).
 * - `missing-file`: the reference names a project file (`/models/part.step`, `./part.obj`) the project does not have.
 * - `load-failed`: the model was downloaded or decoded and did not load; `cause` names a failed download's reason.
 * - `model-misaligned`: the model loaded, but placed in its footprint's frame its leads or contacts miss the part's
 *   holes or pads (`engine/alignment.ts`); `residual` says by how much.
 */
export type ModelPlaceholderReason =
  | 'offline'
  | 'host-not-allowed'
  | 'unsupported-format'
  | 'unsupported-reference'
  | 'missing-file'
  | 'load-failed'
  | 'model-misaligned';

/**
 * `details` of the warning a part reports when tscircuit draws no 3D body for its footprint string, so it shows
 * Tau's generic body (reason `no-model`).
 */
export type MissingBodyDetails = {
  readonly producer: 'tscircuit';
  readonly kind: 'model-placeholder';
  readonly reason: 'no-model';
  /** The part's name (its source component name). */
  readonly components: readonly [string];
  /** The footprint string tscircuit drew nothing for. */
  readonly footprint: string;
};

/** `details` of the warning a placeholder body reports. */
export type ModelPlaceholderDetails = {
  readonly producer: 'tscircuit';
  readonly kind: 'model-placeholder';
  readonly reason: ModelPlaceholderReason;
  /** The part's name (its source component name). */
  readonly components: readonly [string];
  /** The model's host name, `data:` for an inline model, or the reference itself when it has no host. */
  readonly host: string;
  readonly format: ModelFormat;
  /** The canonical reference, without `cachebust_origin`; a `data:` URL is shortened to its media type. */
  readonly url: string;
  /** Why a download failed (`timeout`, `too-large`, `redirect`, `network`, `http-<status>`), for `load-failed`. */
  readonly cause?: string;
  /** Millimetres the model's leads or contacts stand off the part's copper, for `model-misaligned`. */
  readonly residual?: number;
};

/** The project asset store's answer for a model on an admitted host: its bytes, a miss, or a failed download. */
export type StoredModel =
  | { readonly kind: 'stored'; readonly bytes: Uint8Array<ArrayBuffer> }
  | { readonly kind: 'missing' }
  | { readonly kind: 'failed'; readonly reason: string };

/** Looks a model on an admitted host up in the project's asset store (`asset-store.ts`). */
export type StoredModelLookup = (reference: {
  readonly url: string;
  readonly format: ConverterModelFormat;
}) => Promise<StoredModel>;

/** A store with nothing in it. */
export const noStoredModels: StoredModelLookup = async () => ({ kind: 'missing' });

/** What {@link resolveModels} may reach, and what an earlier conversion failed to load. */
export type ResolveModelsOptions = {
  /** Whether a URL is on a host Tau downloads 3D models from, over HTTPS. */
  readonly isAdmittedUrl: (url: string) => boolean;
  /** Fetches the pack's bundled assets. */
  readonly fetchAsset: typeof globalThis.fetch;
  readonly storedModel?: StoredModelLookup;
  /** Reads project files; without it a project-file reference is an `unsupported-reference` placeholder. */
  readonly readProjectFile?: ReadProjectFile;
  /** References that failed to load in an earlier conversion, as {@link normalizeModelUrl} spells them. */
  readonly failed?: ReadonlySet<string>;
  /**
   * `cad_component_id`s of parts whose footprint string the converter drew no body for. Each that still converts
   * from its footprint string alone gets the generic body and a `no-model` warning.
   */
  readonly bodiless?: ReadonlySet<string>;
  /**
   * Residuals in millimetres, by `cad_component_id`, of parts whose model an earlier conversion placed off the part's
   * copper (`engine/alignment.ts`). Each gets the placeholder body and a `model-misaligned` warning.
   */
  readonly misaligned?: ReadonlyMap<string, number>;
};

/** The converter input {@link resolveModels} made, with its warnings and the references still able to fail. */
export type ResolvedModels = {
  /** Converter input: the circuit JSON with every model reference made local. */
  readonly input: ResolverElement[];
  /** One warning per part that shows a placeholder body. */
  readonly issues: KernelIssue[];
  /**
   * References handed to the converter that may still fail to load (the `data:` URLs of authored, project and stored
   * models), as {@link normalizeModelUrl} spells them. A failure among them is retried as a placeholder.
   */
  readonly passThrough: ReadonlySet<string>;
  /** Every remote reference the resolver reported a placeholder for, so the fetch guard does not repeat it. */
  readonly reported: ReadonlySet<string>;
  /**
   * `cad_component_id`s of the parts whose model the kernel checks against their copper after conversion: every pack
   * model (by KiCad name, or a footprinter part's by pad fit), a kicad-mod-cache model and any downloaded model.
   */
  readonly alignmentChecked: ReadonlySet<string>;
};

// =============================================================================
// Model references
// =============================================================================

/** The `cad_component` field of each format, in the order the converter loads them: STL, OBJ, GLB, glTF, STEP. */
export const converterModelFields: ReadonlyArray<readonly [ConverterModelFormat, string]> = [
  ['stl', 'model_stl_url'],
  ['obj', 'model_obj_url'],
  ['glb', 'model_glb_url'],
  ['gltf', 'model_gltf_url'],
  ['step', 'model_step_url'],
];

const wrlField = 'model_wrl_url';

/** Fields that describe the authored model and would distort a placeholder body. */
const authoredModelFields = new Set([
  ...converterModelFields.map(([, field]) => field),
  wrlField,
  'model_mtl_url',
  'model_jscad',
  'model_unit_to_mm_scale_factor',
  'model_board_normal_direction',
  'model_object_fit',
  'size',
]);

const stringField = (element: ResolverElement, key: string): string | undefined => {
  const value: unknown = Reflect.get(element, key);
  return typeof value === 'string' && value !== '' ? value : undefined;
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/** The element without the fields `drop` names. */
const without = (element: ResolverElement, drop: (key: string) => boolean): ResolverElement => ({
  ...Object.fromEntries(Object.entries(element).filter(([key]) => !drop(key))),
  type: element.type,
});

const isModelUrlField = (key: string): boolean =>
  key === wrlField || converterModelFields.some(([, field]) => field === key);

/** The format a project file's extension names, if the converter reads it. */
const projectModelFormat = (path: string): ConverterModelFormat | undefined => {
  const extension = /\.([a-z]+)$/iu.exec(path)?.[1]?.toLowerCase();
  return extension === 'stp' ? 'step' : converterModelFields.find(([format]) => format === extension)?.[0];
};

/**
 * The reference the converter loads for a `cad_component`, else its VRML reference; `undefined` when it names none.
 * A `cadModel` string that names a project model (`cadModel="./part.obj"`, or an imported model's reference) reaches
 * the circuit as a footprinter string, and is read as that model.
 */
export const modelReferenceOf = (element: ResolverElement): { format: ModelFormat; url: string } | undefined => {
  for (const [format, field] of converterModelFields) {
    const url = stringField(element, field);
    if (url) {
      return { format, url };
    }
  }
  const wrl = stringField(element, wrlField);
  if (wrl) {
    return { format: 'wrl', url: wrl };
  }
  const footprinter = stringField(element, 'footprinter_string');
  const path = footprinter === undefined ? undefined : projectPathOfReference(footprinter);
  const format = path === undefined ? undefined : projectModelFormat(path);
  return footprinter && format ? { format, url: footprinter } : undefined;
};

/** A media type the converter's loaders accept for a project model. */
const modelMediaTypes: Record<ConverterModelFormat, string> = {
  stl: 'model/stl',
  // eslint-disable-next-line id-denylist -- OBJ file format identifier
  obj: 'model/obj',
  glb: 'model/gltf-binary',
  gltf: 'model/gltf+json',
  step: 'model/step',
};

/** A URL as the converter and fetch guard spell it, so a failure seen by the guard maps back to its reference. */
export const normalizeModelUrl = (url: string): string => {
  try {
    return new URL(url).href;
  } catch {
    return url;
  }
};

/**
 * A model URL without `cachebust_origin`, the query parameter `@tscircuit/core` appends to tscircuit CDN URLs from
 * `self.location.origin`. Every other byte of the URL is kept.
 */
export const withoutCachebust = (url: string): string => {
  const hashAt = url.indexOf('#');
  const [beforeHash, hash] = hashAt === -1 ? [url, ''] : [url.slice(0, hashAt), url.slice(hashAt)];
  const queryAt = beforeHash.indexOf('?');
  if (queryAt === -1) {
    return url;
  }
  const kept = beforeHash
    .slice(queryAt + 1)
    .split('&')
    .filter((parameter) => parameter.split('=')[0] !== 'cachebust_origin');
  return `${beforeHash.slice(0, queryAt)}${kept.length > 0 ? `?${kept.join('&')}` : ''}${hash}`;
};

/**
 * Circuit JSON with canonical model references: no `cachebust_origin` on any `cad_component` URL. Elements without
 * one are returned as they are.
 */
export const canonicalModelReferences = <T extends ResolverElement>(circuitJson: T[]): T[] =>
  circuitJson.map((element) => {
    if (element.type !== 'cad_component') {
      return element;
    }
    const changed = Object.entries(element).filter(
      ([key, value]) => key.endsWith('_url') && typeof value === 'string' && withoutCachebust(value) !== value,
    );
    return changed.length === 0
      ? element
      : { ...element, ...Object.fromEntries(changed.map(([key, value]) => [key, withoutCachebust(String(value))])) };
  });

// =============================================================================
// data: URLs
// =============================================================================

const isHexDigit = (byte: number | undefined): boolean =>
  byte !== undefined &&
  ((byte >= 0x30 && byte <= 0x39) || (byte >= 0x41 && byte <= 0x46) || (byte >= 0x61 && byte <= 0x66));

/**
 * The WHATWG URL percent-decode: the text as UTF-8 bytes with each `%XX` replaced by its byte, so `%80` is byte
 * 128 rather than invalid UTF-8. A `%` not followed by two hex digits stays as it is.
 */
const percentDecode = (text: string): Uint8Array<ArrayBuffer> => {
  const input = new TextEncoder().encode(text);
  const output = new Uint8Array(input.length);
  let length = 0;
  for (let index = 0; index < input.length; index++) {
    const byte = input[index] ?? 0;
    if (byte === 0x25 && isHexDigit(input[index + 1]) && isHexDigit(input[index + 2])) {
      output[length++] = Number.parseInt(String.fromCodePoint(input[index + 1] ?? 0, input[index + 2] ?? 0), 16);
      index += 2;
    } else {
      output[length++] = byte;
    }
  }
  return output.slice(0, length);
};

/** The bytes and media type of a `data:` URL, or `undefined` when it is malformed. */
export const decodeDataUrl = (url: string): { bytes: Uint8Array<ArrayBuffer>; mediaType: string } | undefined => {
  const match = /^data:([^,]*),(.*)$/isu.exec(url);
  if (!match) {
    return undefined;
  }
  const [, header = '', payload = ''] = match;
  const parameters = header.split(';');
  const isBase64 = parameters.at(-1)?.toLowerCase() === 'base64';
  const mediaType = (isBase64 ? parameters.slice(0, -1) : parameters).join(';') || 'text/plain;charset=US-ASCII';
  const decoded = percentDecode(payload);
  if (!isBase64) {
    return { bytes: decoded, mediaType };
  }
  try {
    // oxlint-disable-next-line no-restricted-globals -- the kernel has no base64 dependency; atob exists in every host it targets
    const binary = atob(Array.from(decoded, (byte) => String.fromCodePoint(byte)).join(''));
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index++) {
      bytes[index] = binary.codePointAt(index) ?? 0;
    }
    return { bytes, mediaType };
  } catch {
    return undefined;
  }
};

/** A base64 `data:` URL of some bytes. */
const encodeDataUrl = (bytes: Uint8Array<ArrayBuffer>, mediaType: string): string => {
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x80_00) {
    binary += String.fromCodePoint(...bytes.subarray(index, index + 0x80_00));
  }
  // oxlint-disable-next-line no-restricted-globals -- the kernel has no base64 dependency; btoa exists in every host it targets
  return `data:${mediaType};base64,${btoa(binary)}`;
};

// =============================================================================
// Placeholder issues
// =============================================================================

const hostOf = (url: string): string => {
  if (url.startsWith('data:')) {
    return 'data:';
  }
  try {
    return new URL(url).hostname || url;
  } catch {
    return url;
  }
};

const isHttpUrl = (url: string): boolean => /^https?:\/\//iu.test(url);

const shownUrl = (url: string): string => (url.startsWith('data:') ? `${url.slice(0, url.indexOf(',') + 1)}…` : url);

const reasonText = (reason: ModelPlaceholderReason, host: string, url: string): string => {
  switch (reason) {
    case 'offline': {
      return `its 3D model on ${host} is not in the project's asset store, and this host does not download parts`;
    }
    case 'host-not-allowed': {
      return `its 3D model is on ${host}, which Tau does not download 3D models from`;
    }
    case 'unsupported-format': {
      return `its only 3D model, on ${host}, is VRML (.wrl), which the 3D board does not read`;
    }
    case 'unsupported-reference': {
      return `its 3D model ${url} is not a URL Tau can read yet`;
    }
    case 'missing-file': {
      return `its 3D model ${url} is not in the project`;
    }
    case 'model-misaligned': {
      return `its 3D model from ${host} misses the part's pads and holes when placed on its footprint`;
    }
    case 'load-failed': {
      return host === 'data:'
        ? 'its inline data: 3D model could not be loaded'
        : `its 3D model from ${host} could not be loaded`;
    }
  }
};

/** Why a download failed, in words a user reads. */
export const causeText = (cause: string): string =>
  cause === 'timeout'
    ? 'the host did not answer in time'
    : cause === 'too-large'
      ? 'the file is larger than Tau downloads'
      : cause === 'redirect'
        ? 'the host redirected the request'
        : cause.startsWith('http-')
          ? `the host answered HTTP ${cause.slice(5)}`
          : 'the request failed';

const placeholderIssue = (
  part: string,
  { reason, cause, residual }: { reason: ModelPlaceholderReason; cause?: string | undefined; residual?: number },
  reference: { format: ModelFormat; url: string },
): KernelIssue => {
  const host = hostOf(reference.url);
  const url = shownUrl(reference.url);
  const details: ModelPlaceholderDetails = {
    producer: 'tscircuit',
    kind: 'model-placeholder',
    reason,
    components: [part],
    host,
    format: reference.format,
    url,
    ...(cause === undefined ? {} : { cause }),
    ...(residual === undefined ? {} : { residual }),
  };
  const because =
    cause === undefined ? (residual === undefined ? '' : ` (by ${residual} mm)`) : `: ${causeText(cause)}`;
  return {
    message: `${part} shows a placeholder body: ${reasonText(reason, host, url)}${because}.`,
    code: 'RUNTIME',
    type: 'runtime',
    severity: 'warning',
    details,
  };
};

/** The warning for a part whose footprint string the converter drew no body for. */
const missingBodyIssue = (part: string, footprint: string): KernelIssue => {
  const details: MissingBodyDetails = {
    producer: 'tscircuit',
    kind: 'model-placeholder',
    reason: 'no-model',
    components: [part],
    footprint,
  };
  return {
    message: `${part} shows a generic body: tscircuit draws no 3D body for its footprint ${footprint}.`,
    code: 'RUNTIME',
    type: 'runtime',
    severity: 'warning',
    details,
  };
};

// =============================================================================
// Generic body placement
// =============================================================================

const pointOf = (value: unknown): { x: number; y: number } | undefined =>
  isRecord(value) && typeof value['x'] === 'number' && typeof value['y'] === 'number'
    ? { x: value['x'], y: value['y'] }
    : undefined;

const isFolded = (element: ResolverElement): boolean => Reflect.get(element, 'is_on_folded_board') === true;

/** A folded-board part's `cad_component` placement (position and Z turn), which the converter refolds from. */
const foldedFrame = (element: ResolverElement): { center: { x: number; y: number }; rotation: number } | undefined => {
  const center = isFolded(element) ? pointOf(Reflect.get(element, 'position')) : undefined;
  const rotation: unknown = Reflect.get(element, 'rotation');
  return center && { center, rotation: isRecord(rotation) && typeof rotation['z'] === 'number' ? rotation['z'] : 0 };
};

/**
 * The footprint-owned transform of a generic body built about its own centre: at the body's centre, turned as the
 * footprint, flipped only for the bottom layer. The converter turns a model by its `cad_component`'s rotation, which
 * carries any authored model offset and, on the bottom layer, a flip about Y that mirrors an off-centre body, so the
 * part's own placement would misplace the body. `undefined` for a part on a folded board, which keeps the placement
 * the converter refolds from, or a part without a board surface height.
 */
const ownPlacement = (
  element: ResolverElement,
  pcbComponent: ResolverElement,
  body: { readonly x: number; readonly y: number },
): { position: { x: number; y: number; z: number }; rotation: { x: number; y: number; z: number } } | undefined => {
  const position: unknown = Reflect.get(element, 'position');
  const surface = isRecord(position) && typeof position['z'] === 'number' ? position['z'] : undefined;
  const centre = pointOf(pcbComponent['center']);
  if (isFolded(element) || surface === undefined || !centre) {
    return undefined;
  }
  const turn = typeof pcbComponent['rotation'] === 'number' ? pcbComponent['rotation'] : 0;
  const angle = (turn * Math.PI) / 180;
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const bottom = (stringField(element, 'layer') ?? stringField(pcbComponent, 'layer')) === 'bottom';
  return {
    position: { x: centre.x + body.x * cos - body.y * sin, y: centre.y + body.x * sin + body.y * cos, z: surface },
    // As core composes a footprint's own CAD turn: the bottom-layer flip negates the board-plane angle.
    rotation: { x: 0, y: bottom ? 180 : 0, z: bottom && turn !== 0 ? -turn : turn },
  };
};

// =============================================================================
// Resolver
// =============================================================================

type Outcome =
  | { kind: 'keep' }
  | { kind: 'local'; field: string; url: string; passThrough: boolean; downloaded?: boolean }
  | { kind: 'placeholder'; reason: ModelPlaceholderReason; cause?: string };

// Bytes handed to the converter as a `data:` URL, unless an earlier conversion failed to load that URL.
const localBytes = (
  { bytes, format, field }: { bytes: Uint8Array<ArrayBuffer>; format: ConverterModelFormat; field: string },
  failed: ReadonlySet<string> | undefined,
): Outcome => {
  const local = encodeDataUrl(bytes, modelMediaTypes[format]);
  return failed?.has(normalizeModelUrl(local))
    ? { kind: 'placeholder', reason: 'load-failed' }
    : { kind: 'local', field, url: local, passThrough: true };
};

// Where a remote reference comes from: the pack, the project, an inline `data:` URL, or the project's asset store.
const resolveReference = async (
  reference: { format: ModelFormat; url: string },
  options: ResolveModelsOptions,
): Promise<Outcome> => {
  const { isAdmittedUrl, storedModel = noStoredModels, failed } = options;
  const { format, url } = reference;
  if (failed?.has(normalizeModelUrl(url))) {
    return { kind: 'placeholder', reason: 'load-failed' };
  }
  if (format === 'wrl') {
    // A kicad-mod-cache VRML model has a STEP sibling the converter reads.
    const kicadName = kicadNameOfModelUrl(url);
    const step = kicadName === undefined ? undefined : url.replace(/\.wrl(?=$|\?)/iu, '.step');
    if (step && step !== url) {
      return resolveReference({ format: 'step', url: step }, options);
    }
    return {
      kind: 'placeholder',
      reason: isHttpUrl(url) && !isAdmittedUrl(url) ? 'host-not-allowed' : 'unsupported-format',
    };
  }
  const field = converterModelFields.find(([candidate]) => candidate === format)?.[1] ?? 'model_glb_url';
  if (url.startsWith(packModelScheme)) {
    return { kind: 'keep' };
  }
  if (url.startsWith('data:')) {
    return { kind: 'local', field, url, passThrough: true };
  }
  const projectPath = projectPathOfReference(url);
  if (projectPath !== undefined && options.readProjectFile) {
    // The bytes go to the converter as a `data:` URL, never into the handle, which keeps the reference.
    const bytes = await options.readProjectFile(projectPath);
    return bytes ? localBytes({ bytes, format, field }, failed) : { kind: 'placeholder', reason: 'missing-file' };
  }
  if (!isHttpUrl(url)) {
    return { kind: 'placeholder', reason: 'unsupported-reference' };
  }
  if (!isAdmittedUrl(url)) {
    return { kind: 'placeholder', reason: 'host-not-allowed' };
  }
  const stored = await storedModel({ url, format });
  switch (stored.kind) {
    case 'stored': {
      const local = localBytes({ bytes: stored.bytes, format, field }, failed);
      return local.kind === 'local' ? { ...local, downloaded: true } : local;
    }
    case 'missing': {
      return { kind: 'placeholder', reason: 'offline' };
    }
    case 'failed': {
      return { kind: 'placeholder', reason: 'load-failed', cause: stored.reason };
    }
  }
};

/* eslint-disable @typescript-eslint/naming-convention -- circuit JSON field names. */

/**
 * The model origin of a model authored in its KiCad footprint's frame: the footprint origin, as @tscircuit/3d-viewer
 * reads a KiCad model. Core places the `cad_component` at the footprint origin and leaves the origin unset, which the
 * converter would fill by centring the model's lowest vertices (its lead tips) there.
 */
const footprintFrameOrigin = { model_origin_position: { x: 0, y: 0, z: 0 } } as const;

// A KiCad model the pack carries (by its kicad-mod-cache STEP/WRL URL), or the pack model a footprinter part resolved
// to, as a `tau-models:` GLB. A model by KiCad name keeps its footprint frame; a resolved model turns by the pad fit's
// turn, and its origin is the model point the fit's pad pairs put at the footprint origin (`fitOrigin`).
const packModelElement = (
  element: ResolverElement,
  { entry, fitted }: { entry: KicadPackEntry; fitted: PackModel | undefined },
  { fitOrigin }: KicadPack['resolver'],
): ResolverElement => {
  const rest = without(element, (key) => key === 'model_step_url' || key === wrlField);
  const turn = fitted?.turn ?? 0;
  const rotation: unknown = Reflect.get(element, 'rotation');
  const z: unknown = isRecord(rotation) ? rotation['z'] : undefined;
  const turned =
    turn !== 0 && isRecord(rotation) ? { rotation: { ...rotation, z: (typeof z === 'number' ? z : 0) + turn } } : {};
  // The converter reads the origin in its loaded mesh frame: Y up, the KiCad model's Y along Z.
  const origin = fitted ? fitOrigin(fitted) : undefined;
  const frame = origin ? { model_origin_position: { x: origin.x, y: 0, z: origin.y } } : footprintFrameOrigin;
  return { ...rest, ...turned, ...frame, type: element.type, model_glb_url: packModelUrl(entry) };
};

/**
 * The post-condition of {@link resolveModels}: every `cad_component` that draws a model (a model URL, JSCAD or a
 * footprinter string) names its model origin, so the converter never infers one from the mesh. A model that names
 * none is read as @tscircuit/3d-viewer reads it: its authored origin on the `cad_component`'s position.
 */
const withExplicitOrigin = (element: ResolverElement): ResolverElement =>
  element.type !== 'cad_component' ||
  isRecord(Reflect.get(element, 'model_origin_position')) ||
  (modelReferenceOf(element) === undefined &&
    !Reflect.get(element, 'model_jscad') &&
    stringField(element, 'footprinter_string') === undefined)
    ? element
    : { ...element, ...footprintFrameOrigin };

/**
 * A part seated on its pads: its `cad_component` moved outward from its side of the board by the pad surface's height,
 * from the laminate face where core places it. A part's walls would otherwise share the first micrometres of height
 * with its pads' finish walls and its mask openings' walls, and z-fight with them wherever they line up (a generic
 * body is sized from its pads, so its walls are theirs). A part on a folded board keeps the folded placement the
 * converter refolds from, and a `cad_component` without a footprint is not on the board.
 * @param element - A converter input element.
 * @param seat - The part's `pcb_component` and the pad surface's height above the laminate face.
 * @returns The element, its `cad_component` placement seated on its pads.
 */
const seatedOnPads = (
  element: ResolverElement,
  { pcbComponent, height }: { pcbComponent: ResolverElement | undefined; height: number },
): ResolverElement => {
  const position: unknown = Reflect.get(element, 'position');
  if (
    element.type !== 'cad_component' ||
    pcbComponent === undefined ||
    isFolded(element) ||
    !isRecord(position) ||
    typeof position['z'] !== 'number'
  ) {
    return element;
  }
  // As the converter reads a part's side.
  const bottom = (stringField(element, 'layer') ?? stringField(pcbComponent, 'layer')) === 'bottom';
  return { ...element, position: { ...position, z: position['z'] + (bottom ? -height : height) } };
};

/** Whether an element's `port_hints` hold a hint. */
const hasHint = (element: ResolverElement, hint: string): boolean => {
  const hints: unknown = Reflect.get(element, 'port_hints');
  return Array.isArray(hints) && hints.includes(hint);
};

/**
 * A part's pads in its footprint's own frame: about the `cad_component`'s position (the footprint origin, where the
 * converter puts the model's origin), turned back by the component's rotation and mirrored back for the bottom layer
 * (core mirrors a bottom footprint about Y before turning it). Each pad's pin number comes from its port.
 */
const footprintPads = (
  { resolver: { padOfElement } }: KicadPack,
  pads: readonly ResolverElement[],
  {
    origin,
    pcbComponent,
    pinOfPort,
  }: {
    origin: { x: number; y: number };
    pcbComponent: ResolverElement | undefined;
    pinOfPort: (pcbPortId: string | undefined) => string | undefined;
  },
): PackPad[] => {
  const rotation = typeof pcbComponent?.['rotation'] === 'number' ? pcbComponent['rotation'] : 0;
  const bottom = pcbComponent !== undefined && stringField(pcbComponent, 'layer') === 'bottom';
  const back = (-rotation * Math.PI) / 180;
  const at = {
    x: origin.x * Math.cos(back) - origin.y * Math.sin(back),
    y: origin.x * Math.sin(back) + origin.y * Math.cos(back),
  };
  return pads.flatMap((element) => {
    const pad = padOfElement(element, {
      pin: pinOfPort(stringField(element, 'pcb_port_id')),
      frameRotation: rotation,
    });
    if (!pad) {
      return [];
    }
    const x = pad.x - at.x;
    return [{ ...pad, x: bottom ? -x : x, y: pad.y - at.y }];
  });
};

/**
 * Converter input with every model reference local (see the module comment) and every part seated on its pads
 * ({@link seatedOnPads}). The handle's circuit JSON is not changed, so exports keep tscircuit's references and
 * placement.
 */
export const resolveModels = async (
  circuitJson: ResolverElement[],
  options: ResolveModelsOptions,
): Promise<ResolvedModels> => {
  const pack = await loadKicadPack();
  const { genericBodyOf, genericBodyUrl } = await import('#engine/generic-body.js');
  const { padSurfaceHeight } = await import('#engine/board-geometry.js');
  const sources = new Map(
    circuitJson
      .filter((element) => element.type === 'source_component')
      .map((element) => [stringField(element, 'source_component_id'), element] as const),
  );
  const ftypeOf = (element: ResolverElement) =>
    stringField(sources.get(stringField(element, 'source_component_id')) ?? element, 'ftype');
  // Indexed by element, so the warnings keep circuit order whatever order the lookups settle in.
  const issues: Array<KernelIssue | undefined> = [];
  const passThrough = new Set<string>();
  const reported = new Set<string>();
  const alignmentChecked = new Set<string>();
  const checkAlignment = (element: ResolverElement): void => {
    const id = stringField(element, 'cad_component_id');
    if (id !== undefined) {
      alignmentChecked.add(id);
    }
  };

  const pcbComponents = new Map(
    circuitJson
      .filter((element) => element.type === 'pcb_component')
      .map((element) => [stringField(element, 'pcb_component_id'), element] as const),
  );
  const padsByComponent = Map.groupBy(
    circuitJson.filter((element) => element.type === 'pcb_smtpad' || element.type === 'pcb_plated_hole'),
    (element) => stringField(element, 'pcb_component_id'),
  );
  const sourcePortOf = new Map(
    circuitJson
      .filter((element) => element.type === 'pcb_port')
      .map((element) => [stringField(element, 'pcb_port_id'), stringField(element, 'source_port_id')] as const),
  );
  const pinNumbers = new Map(
    circuitJson
      .filter((element) => element.type === 'source_port')
      .map((element) => {
        const pin: unknown = Reflect.get(element, 'pin_number');
        return [stringField(element, 'source_port_id'), typeof pin === 'number' ? String(pin) : undefined] as const;
      }),
  );
  const pinOfPort = (pcbPortId: string | undefined) =>
    pcbPortId === undefined ? undefined : pinNumbers.get(sourcePortOf.get(pcbPortId));
  // Each part's cathode pin: the number of its port hinted `cathode` (core hints a diode's and an LED's ports).
  const cathodePins = new Map(
    circuitJson
      .filter((element) => element.type === 'source_port' && hasHint(element, 'cathode'))
      .map(
        (element) =>
          [
            stringField(element, 'source_component_id'),
            pinNumbers.get(stringField(element, 'source_port_id')),
          ] as const,
      ),
  );

  // The pack model a footprinter part resolves to by kind, name and pad fit ({@link resolvePackModel}).
  const fittedModel = async (element: ResolverElement) => {
    const footprinterString = stringField(element, 'footprinter_string');
    if (footprinterString === undefined) {
      return undefined;
    }
    const pcbComponentId = stringField(element, 'pcb_component_id');
    const pcbComponent = pcbComponents.get(pcbComponentId);
    const origin = pointOf(Reflect.get(element, 'position')) ?? (pcbComponent && pointOf(pcbComponent['center']));
    if (!origin) {
      return undefined;
    }
    const pads = footprintPads(pack, padsByComponent.get(pcbComponentId) ?? [], {
      origin,
      pcbComponent,
      pinOfPort,
    });
    const ftype = ftypeOf(element);
    const cathodePin = cathodePins.get(stringField(element, 'source_component_id'));
    const fitted = await resolvePackModel(
      pack,
      {
        footprinterString,
        pads,
        ...(ftype === undefined ? {} : { ftype }),
        ...(cathodePin === undefined ? {} : { cathodePin }),
      },
      options.fetchAsset,
    );
    return fitted && { entry: fitted.entry, fitted };
  };

  // A generic body, sized in its footprint's frame and placed by a footprint-owned transform ({@link ownPlacement}).
  const withBody = (element: ResolverElement, placeholder: boolean): ResolverElement | undefined => {
    const pcbComponentId = stringField(element, 'pcb_component_id');
    const pcbComponent = pcbComponents.get(pcbComponentId);
    const frame = placeholder ? foldedFrame(element) : undefined;
    const body =
      pcbComponentId === undefined
        ? undefined
        : genericBodyOf(circuitJson, pcbComponentId, {
            ftype: ftypeOf(element),
            placeholder,
            ...(frame ? { frame } : {}),
          });
    if (!body) {
      return undefined;
    }
    const rest = placeholder ? without(element, (key) => authoredModelFields.has(key)) : element;
    const placement = pcbComponent === undefined ? undefined : ownPlacement(element, pcbComponent, body);
    return {
      ...rest,
      ...placement,
      type: element.type,
      model_glb_url: genericBodyUrl(placement ? { ...body, x: 0, y: 0 } : body),
      model_origin_position: { x: 0, y: 0, z: 0 },
    };
  };

  // A footprint string the converter drew nothing for (see `bodiless`) gets the generic body and a warning.
  const bodilessBody = (element: ResolverElement, index: number): ResolverElement | undefined => {
    const cadComponentId = stringField(element, 'cad_component_id');
    const footprint = stringField(element, 'footprinter_string');
    const body =
      cadComponentId !== undefined &&
      footprint !== undefined &&
      !Reflect.get(element, 'model_jscad') &&
      options.bodiless?.has(cadComponentId)
        ? withBody(element, false)
        : undefined;
    if (body && footprint !== undefined) {
      const part = stringField(sources.get(stringField(element, 'source_component_id')) ?? element, 'name');
      issues[index] = missingBodyIssue(part ?? cadComponentId ?? 'unnamed part', footprint);
    }
    return body;
  };

  const partName = (element: ResolverElement): string =>
    stringField(sources.get(stringField(element, 'source_component_id')) ?? element, 'name') ??
    stringField(element, 'source_component_id') ??
    'unnamed part';

  // A placeholder body and its warning; with nothing to size a body from, the part keeps no model source rather than
  // one the converter would fetch. A footprinter string that named the model would otherwise draw as a footprinter body.
  const placeholder = (
    { element, index }: { element: ResolverElement; index: number },
    outcome: { reason: ModelPlaceholderReason; cause?: string; residual?: number },
    reference: { format: ModelFormat; url: string },
  ): ResolverElement => {
    issues[index] = placeholderIssue(partName(element), outcome, reference);
    reported.add(normalizeModelUrl(reference.url));
    return (
      withBody(element, true) ??
      without(
        element,
        (key) => authoredModelFields.has(key) || (key === 'footprinter_string' && element[key] === reference.url),
      )
    );
  };

  const mapped = circuitJson.map(async (element, index): Promise<ResolverElement> => {
    if (element.type !== 'cad_component') {
      return element;
    }
    const reference = modelReferenceOf(element);
    const residual = options.misaligned?.get(stringField(element, 'cad_component_id') ?? '');
    if (residual !== undefined && reference !== undefined) {
      return placeholder({ element, index }, { reason: 'model-misaligned', residual }, reference);
    }
    const kicadUrl = stringField(element, 'model_step_url') ?? stringField(element, wrlField);
    const kicadName = kicadUrl === undefined ? undefined : kicadNameOfModelUrl(kicadUrl);
    const hasJscad = Boolean(Reflect.get(element, 'model_jscad'));
    const footprinterString = stringField(element, 'footprinter_string');
    const kicadEntry = kicadName === undefined ? undefined : pack.entry(kicadName);
    // A pack KiCad model by name; else, for a part without its own model or JSCAD, the pack model its pads fit.
    const packModel = kicadEntry
      ? { entry: kicadEntry, fitted: undefined }
      : reference === undefined && !hasJscad
        ? await fittedModel(element)
        : undefined;
    if (packModel) {
      if (residual !== undefined) {
        // A fitted model the converter placed off its copper: the reference is the pack model the fit chose.
        const model: { format: ModelFormat; url: string } = { format: 'glb', url: packModelUrl(packModel.entry) };
        return placeholder({ element, index }, { reason: 'model-misaligned', residual }, model);
      }
      checkAlignment(element);
      return packModelElement(element, packModel, pack.resolver);
    }
    if (reference === undefined) {
      const generic = bodilessBody(element, index);
      if (generic) {
        return generic;
      }
      // A part with no model at all (an inline `<footprint>`) gets a body; a footprinter string or JSCAD is local.
      return (hasJscad || footprinterString !== undefined ? undefined : withBody(element, false)) ?? element;
    }
    const outcome = await resolveReference(reference, options);
    switch (outcome.kind) {
      case 'keep': {
        return element;
      }
      case 'local': {
        if (outcome.passThrough) {
          passThrough.add(normalizeModelUrl(outcome.url));
        }
        // Only the loaded reference: a higher-precedence field left beside it would win over it. A KiCad model from
        // kicad-mod-cache is authored in its footprint's frame.
        const frame = kicadNameOfModelUrl(reference.url) === undefined ? {} : footprintFrameOrigin;
        if (outcome.downloaded === true || kicadNameOfModelUrl(reference.url) !== undefined) {
          checkAlignment(element);
        }
        return { ...without(element, isModelUrlField), ...frame, [outcome.field]: outcome.url };
      }
      case 'placeholder': {
        return placeholder({ element, index }, outcome, reference);
      }
    }
  });
  const settled = await Promise.all(mapped);
  const input = settled.map((element) =>
    seatedOnPads(withExplicitOrigin(element), {
      pcbComponent: pcbComponents.get(stringField(element, 'pcb_component_id')),
      height: padSurfaceHeight,
    }),
  );
  return { input, issues: issues.filter((issue) => issue !== undefined), passThrough, reported, alignmentChecked };
};

/* eslint-enable @typescript-eslint/naming-convention -- end of circuit JSON field names. */
