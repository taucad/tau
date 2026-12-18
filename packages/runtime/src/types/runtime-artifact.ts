import type { FieldProgram } from '@taucad/field-core';
import { fieldMimeType, parseFieldProgram } from '@taucad/field-core';
import type { Artifact } from '#types/runtime-kernel-v2.types.js';

/** A field artifact: its content is the envelope's JSON text, checked once when it was narrowed. @public */
export type FieldArtifact = Omit<Artifact, 'mimeType' | 'content'> &
  Readonly<{ mimeType: typeof fieldMimeType; content: string }>;

/**
 * The media type of the `brep-table` kind (owner ruling Q4, gate G2). `@taucad/brep-table-core` owns the format; the
 * runtime admits the kind by this name alone and imports no table code.
 */
const brepTableMediaType = 'model/vnd.tau.brep-table';

/**
 * A BRep face-table artifact (kind `brep-table`): the container's bytes, admitted when they start with the `TFT1` or
 * `TPA0` magic. The runtime reads no further and does not validate the table; `@taucad/brep-table-core` validates it
 * where it is written and where it is drawn.
 * @public
 */
export type BrepTableArtifact = Omit<Artifact, 'mimeType' | 'content'> &
  Readonly<{ mimeType: typeof brepTableMediaType; content: Uint8Array<ArrayBuffer> }>;

/**
 * CAD media known to the runtime's built-in viewers, each checked by its media's rule at the boundary. A BRep table's
 * check is its magic only: its table rules are not validated here.
 * @public
 */
export type KnownArtifact =
  | (Omit<Artifact, 'mimeType' | 'content'> & Readonly<{ mimeType: 'image/svg+xml'; content: string }>)
  | (Omit<Artifact, 'mimeType' | 'content'> &
      Readonly<{ mimeType: 'model/gltf-binary'; content: Uint8Array<ArrayBuffer> }>)
  | FieldArtifact
  | BrepTableArtifact;

/** The known kinds a GPU presenter draws from their own content instead of a mesh: fields and BRep tables. @public */
export type GpuPresentedArtifact = FieldArtifact | BrepTableArtifact;

const gpuPresentedMediaTypes: ReadonlySet<string> = new Set<GpuPresentedArtifact['mimeType']>([
  fieldMimeType,
  brepTableMediaType,
]);

/**
 * Whether an artifact or a view offer is of a kind a GPU presenter draws (a field, a BRep table) rather than a mesh or
 * a drawing. It reads the media type alone, so it answers for an offer before anything renders. A consumer that
 * assumes a mesh (captures, thumbnails, mesh telemetry) refuses by it or takes the build's mesh view; a consumer that
 * reads one kind's content still narrows to that kind's media type.
 *
 * @param value - An artifact, a known artifact or a view offer: anything with a media type.
 * @returns `true` for a field or a BRep table, narrowing a `KnownArtifact` to `GpuPresentedArtifact`.
 * @public
 */
export function isGpuPresentedArtifact<Value extends Readonly<{ mimeType: string }>>(
  value: Value,
): value is Value & Readonly<{ mimeType: GpuPresentedArtifact['mimeType'] }> {
  return gpuPresentedMediaTypes.has(value.mimeType);
}

/** Parsed programs by content: a narrowed artifact is read again by its viewer without a second parse. */
const parsedPrograms = new Map<string, FieldProgram>();
const parsedProgramLimit = 8;

const parseCached = (content: string): FieldProgram => {
  const cached = parsedPrograms.get(content);
  if (cached) {
    parsedPrograms.delete(content);
    parsedPrograms.set(content, cached);
    return cached;
  }
  const program = parseFieldProgram(content);
  parsedPrograms.set(content, program);
  if (parsedPrograms.size > parsedProgramLimit) {
    parsedPrograms.delete(parsedPrograms.keys().next().value!);
  }
  return program;
};

/**
 * The checked program of a field artifact, parsed once per content string. Throws `FieldProgramError` (a
 * `TypeError`) when the content is not a valid version 0 envelope.
 * @public
 */
export function readFieldProgram(artifact: FieldArtifact): FieldProgram {
  return parseCached(artifact.content);
}

/**
 * Validate and narrow known media; retain unknown MIME types as opaque artifacts. A field artifact is narrowed after
 * a structural check of its envelope (version, features, limits, slot layout, texture sizes); the runtime never
 * parses its WGSL. A BRep table is narrowed when its bytes start with the `TFT1` or `TPA0` magic; the rest of its
 * container is not read here.
 * @public
 */
export function asKnownArtifact(artifact: Artifact): KnownArtifact | undefined {
  if (artifact.mimeType === 'image/svg+xml') {
    if (typeof artifact.content !== 'string') {
      throw new TypeError('SVG artifact content must be a complete SVG string.');
    }
    const content = artifact.content.trim();
    if (!/^(?:<\?xml\s[^?]*\?>\s*)?<svg(?:\s[^>]*)?(?:\/>|>[\s\S]*<\/svg\s*>)$/u.test(content)) {
      throw new TypeError('SVG artifact content must be a complete SVG string.');
    }
    return { ...artifact, mimeType: 'image/svg+xml', content };
  }
  if (artifact.mimeType === 'model/gltf-binary') {
    if (!(artifact.content instanceof Uint8Array) || artifact.content.byteLength === 0) {
      throw new TypeError('GLB artifact content must be nonempty Uint8Array bytes.');
    }
    return { ...artifact, mimeType: 'model/gltf-binary', content: artifact.content };
  }
  if (artifact.mimeType === fieldMimeType) {
    if (typeof artifact.content !== 'string') {
      throw new TypeError('Field artifact content must be the envelope as JSON text.');
    }
    parseCached(artifact.content);
    return { ...artifact, mimeType: fieldMimeType, content: artifact.content };
  }
  if (artifact.mimeType === brepTableMediaType) {
    if (
      !(artifact.content instanceof Uint8Array) ||
      !/^T(?:FT1|PA0)$/u.test(String.fromCodePoint(...artifact.content.subarray(0, 4)))
    ) {
      throw new TypeError('BRep table artifact content must be Uint8Array bytes that start with TFT1 or TPA0.');
    }
    return { ...artifact, mimeType: brepTableMediaType, content: artifact.content };
  }
  return undefined;
}

/** The issue code for content that breaks its media's rule, as the worker and the client both report it. @internal */
export function artifactContentIssueCode(
  mimeType: string,
): 'SVG_DOCUMENT_INVALID' | 'FIELD_PROGRAM_INVALID' | 'BREP_TABLE_INVALID' | 'GLTF_BYTES_INVALID' {
  return mimeType === 'image/svg+xml'
    ? 'SVG_DOCUMENT_INVALID'
    : mimeType === fieldMimeType
      ? 'FIELD_PROGRAM_INVALID'
      : mimeType === brepTableMediaType
        ? 'BREP_TABLE_INVALID'
        : 'GLTF_BYTES_INVALID';
}
