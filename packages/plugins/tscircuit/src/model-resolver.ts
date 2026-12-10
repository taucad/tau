/**
 * The model resolver: every `cad_component` model reference made local before `circuit-json-to-gltf` runs.
 *
 * The converter fetches whatever URL a `cad_component` names and, for OBJ, STL and glTF, lets one failed
 * load abort the whole GLB. So the converter only ever sees references that cannot fail on the network:
 * a `tau-models:` URL from Tau's KiCad pack, a project file (`/models/part.step` or `./part.obj`, read from the
 * project filesystem and handed over as a `data:` URL), a stored local copy (a seam that always misses until the
 * asset store lands), a `data:` URL (local bytes, which the fetch guard decodes itself), or, when the
 * host lets parts load online, a URL on a tscircuit part host that the kernel watches and replaces if it
 * fails. Everything else becomes a generic body inside the part's courtyard and exactly one `warning`
 * naming the part, the host and the reason.
 *
 * The handle keeps tscircuit's own references, less core's `cachebust_origin` query parameter
 * ({@link canonicalModelReferences}), so exports and caches do not depend on the host's origin.
 */

import type { KernelIssue } from '@taucad/runtime/types';

import { kicadNameOfModelUrl, loadKicadPack, loadPackPadCentre, packModelScheme, packModelUrl } from '#kicad-pack.js';
import type { KicadPackEntry } from '#kicad-pack.js';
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
 * - `offline`: the model is on a tscircuit part host, and this render does not download parts.
 * - `host-not-allowed`: the model is on a host that is not a tscircuit part host.
 * - `unsupported-format`: the part names only a VRML (`.wrl`) model, which the converter does not read.
 * - `unsupported-reference`: the reference is not a URL the kernel can read (`file:`, `blob:`).
 * - `missing-file`: the reference names a project file (`/models/part.step`, `./part.obj`) the project does not have.
 * - `load-failed`: the model was requested or decoded and did not load.
 */
export type ModelPlaceholderReason =
  | 'offline'
  | 'host-not-allowed'
  | 'unsupported-format'
  | 'unsupported-reference'
  | 'missing-file'
  | 'load-failed';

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
};

/**
 * Supplies a local URL the fetch guard can serve for a remote model reference, or `undefined` on a miss.
 * The seam where the project asset store plugs in; until then {@link noStoredModels} always misses.
 */
export type StoredModelLookup = (reference: {
  readonly url: string;
  readonly format: ConverterModelFormat;
}) => Promise<string | undefined>;

/** The stored-model step before an asset store exists: always a miss. */
export const noStoredModels: StoredModelLookup = async () => undefined;

/** What {@link resolveModels} may reach, and what an earlier conversion failed to load. */
export type ResolveModelsOptions = {
  /** Whether references on a tscircuit part host may pass to the converter. */
  readonly online: boolean;
  /** Whether a URL is on a tscircuit part host, over HTTPS. */
  readonly isPartHostUrl: (url: string) => boolean;
  /** Fetches the pack's bundled assets. */
  readonly fetchAsset: typeof globalThis.fetch;
  readonly storedModel?: StoredModelLookup;
  /** Reads project files; without it a project-file reference is an `unsupported-reference` placeholder. */
  readonly readProjectFile?: ReadProjectFile;
  /** References that failed to load in an earlier conversion, as {@link normalizeModelUrl} spells them. */
  readonly failed?: ReadonlySet<string>;
};

/** The converter input {@link resolveModels} made, with its warnings and the references still able to fail. */
export type ResolvedModels = {
  /** Converter input: the circuit JSON with every model reference made local. */
  readonly input: ResolverElement[];
  /** One warning per part that shows a placeholder body. */
  readonly issues: KernelIssue[];
  /**
   * References handed to the converter that may still fail to load (`data:` URLs and online part hosts),
   * as {@link normalizeModelUrl} spells them. A failure among them is retried as a placeholder.
   */
  readonly passThrough: ReadonlySet<string>;
  /** Every remote reference the resolver reported a placeholder for, so the fetch guard does not repeat it. */
  readonly reported: ReadonlySet<string>;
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
  try {
    if (isBase64) {
      // oxlint-disable-next-line no-restricted-globals -- the kernel has no base64 dependency; atob exists in every host it targets
      const binary = atob(decodeURIComponent(payload));
      const bytes = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index++) {
        bytes[index] = binary.codePointAt(index) ?? 0;
      }
      return { bytes, mediaType };
    }
    const encoded = new TextEncoder().encode(decodeURIComponent(payload));
    const bytes = new Uint8Array(encoded.byteLength);
    bytes.set(encoded);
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
      return `its 3D model on ${host} is not downloaded, because Tau renders tscircuit boards offline`;
    }
    case 'host-not-allowed': {
      return `its 3D model is on ${host}, which is not a tscircuit part host, so it is not downloaded`;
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
    case 'load-failed': {
      return host === 'data:'
        ? 'its inline data: 3D model could not be loaded'
        : `its 3D model from ${host} could not be loaded`;
    }
  }
};

const placeholderIssue = (
  part: string,
  reason: ModelPlaceholderReason,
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
  };
  return {
    message: `${part} shows a placeholder body: ${reasonText(reason, host, url)}.`,
    code: 'RUNTIME',
    type: 'runtime',
    severity: 'warning',
    details,
  };
};

// =============================================================================
// Resolver
// =============================================================================

type Outcome =
  | { kind: 'keep' }
  | { kind: 'local'; field: string; url: string; passThrough: boolean }
  | { kind: 'placeholder'; reason: ModelPlaceholderReason };

// Where a remote reference comes from: the stored-asset step, then the part host when online.
const resolveReference = async (
  reference: { format: ModelFormat; url: string },
  options: ResolveModelsOptions,
): Promise<Outcome> => {
  const { online, isPartHostUrl, storedModel = noStoredModels, failed } = options;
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
      reason: isHttpUrl(url) && !isPartHostUrl(url) ? 'host-not-allowed' : 'unsupported-format',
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
    if (!bytes) {
      return { kind: 'placeholder', reason: 'missing-file' };
    }
    const local = encodeDataUrl(bytes, modelMediaTypes[format]);
    return failed?.has(normalizeModelUrl(local))
      ? { kind: 'placeholder', reason: 'load-failed' }
      : { kind: 'local', field, url: local, passThrough: true };
  }
  if (!isHttpUrl(url)) {
    return { kind: 'placeholder', reason: 'unsupported-reference' };
  }
  if (!isPartHostUrl(url)) {
    return { kind: 'placeholder', reason: 'host-not-allowed' };
  }
  const stored = await storedModel({ url, format });
  if (stored !== undefined) {
    return { kind: 'local', field, url: stored, passThrough: false };
  }
  return online ? { kind: 'local', field, url, passThrough: true } : { kind: 'placeholder', reason: 'offline' };
};

/* eslint-disable @typescript-eslint/naming-convention -- circuit JSON field names. */

// A KiCad model the pack carries (by its kicad-mod-cache STEP/WRL URL), or the pack's model for a footprinter
// string, as a `tau-models:` GLB.
const packModelElement = async (
  element: ResolverElement,
  { entry, footprinterEntry }: { entry: KicadPackEntry; footprinterEntry: KicadPackEntry | undefined },
  fetchAsset: typeof globalThis.fetch,
): Promise<ResolverElement> => {
  const rest = without(element, (key) => key === 'model_step_url' || key === wrlField);
  const turn = footprinterEntry?.footprinterRotation ?? 0;
  const rotation: unknown = Reflect.get(element, 'rotation');
  const z: unknown = isRecord(rotation) ? rotation['z'] : undefined;
  const turned =
    turn !== 0 && isRecord(rotation) ? { rotation: { ...rotation, z: (typeof z === 'number' ? z : 0) + turn } } : {};
  // A footprinter footprint is centred on its pads; KiCad's origin is often pin 1 (headers, terminals).
  // The converter reads the origin in its loaded mesh frame: Y up, the KiCad model's Y along Z.
  const centre = footprinterEntry ? await loadPackPadCentre(footprinterEntry, fetchAsset) : undefined;
  const origin = centre ? { model_origin_position: { x: centre.x, y: 0, z: centre.y } } : {};
  return { ...rest, ...turned, ...origin, type: element.type, model_glb_url: packModelUrl(entry) };
};

/**
 * Converter input with every model reference local (see the module comment). The handle's circuit JSON is not
 * changed, so exports keep tscircuit's references.
 */
export const resolveModels = async (
  circuitJson: ResolverElement[],
  options: ResolveModelsOptions,
): Promise<ResolvedModels> => {
  const pack = await loadKicadPack();
  const { genericBodyOf, genericBodyUrl } = await import('#engine/generic-body.js');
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

  // A generic body about the component centre (or, for a placeholder, the model's own position and turn).
  const withBody = (element: ResolverElement, placeholder: boolean): ResolverElement | undefined => {
    const pcbComponentId = stringField(element, 'pcb_component_id');
    const position: unknown = Reflect.get(element, 'position');
    const rotation: unknown = Reflect.get(element, 'rotation');
    const frame =
      placeholder && isRecord(position) && typeof position['x'] === 'number' && typeof position['y'] === 'number'
        ? {
            center: { x: position['x'], y: position['y'] },
            rotation: isRecord(rotation) && typeof rotation['z'] === 'number' ? rotation['z'] : 0,
          }
        : undefined;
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
    // The body is built about its frame's centre, so its own origin places it.
    return {
      ...rest,
      type: element.type,
      model_glb_url: genericBodyUrl(body),
      model_origin_position: { x: 0, y: 0, z: 0 },
    };
  };

  const mapped = circuitJson.map(async (element, index): Promise<ResolverElement> => {
    if (element.type !== 'cad_component') {
      return element;
    }
    const reference = modelReferenceOf(element);
    const kicadUrl = stringField(element, 'model_step_url') ?? stringField(element, wrlField);
    const kicadName = kicadUrl === undefined ? undefined : kicadNameOfModelUrl(kicadUrl);
    const hasJscad = Boolean(Reflect.get(element, 'model_jscad'));
    const footprinterString = stringField(element, 'footprinter_string');
    const kicadEntry = kicadName === undefined ? undefined : pack.entry(kicadName);
    const footprinterEntry =
      reference === undefined && !hasJscad && footprinterString !== undefined
        ? pack.forFootprinter(footprinterString, ftypeOf(element))
        : undefined;
    const entry = kicadEntry ?? footprinterEntry;
    if (entry) {
      return packModelElement(element, { entry, footprinterEntry }, options.fetchAsset);
    }
    if (reference === undefined) {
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
        // Only the loaded reference: a higher-precedence field left beside it would win over it.
        return { ...without(element, isModelUrlField), [outcome.field]: outcome.url };
      }
      case 'placeholder': {
        const part =
          stringField(sources.get(stringField(element, 'source_component_id')) ?? element, 'name') ??
          stringField(element, 'source_component_id') ??
          'unnamed part';
        issues[index] = placeholderIssue(part, outcome.reason, reference);
        reported.add(normalizeModelUrl(reference.url));
        // With nothing to size a body from, the part keeps no model source rather than one the converter would fetch.
        // A footprinter string that named the model would otherwise draw as a footprinter body.
        return (
          withBody(element, true) ??
          without(
            element,
            (key) => authoredModelFields.has(key) || (key === 'footprinter_string' && element[key] === reference.url),
          )
        );
      }
    }
  });
  const input = await Promise.all(mapped);
  return { input, issues: issues.filter((issue) => issue !== undefined), passThrough, reported };
};

/* eslint-enable @typescript-eslint/naming-convention -- end of circuit JSON field names. */
