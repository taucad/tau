import type { FieldProgram } from '@taucad/field-core';
import { fieldMimeType, parseFieldProgram } from '@taucad/field-core';
import type { Artifact } from '#types/runtime-kernel-v2.types.js';

/** A field artifact: its content is the envelope's JSON text, checked once when it was narrowed. @public */
export type FieldArtifact = Omit<Artifact, 'mimeType' | 'content'> &
  Readonly<{ mimeType: typeof fieldMimeType; content: string }>;

/**
 * The media type of the `brep-table` kind (owner ruling Q4, gate G2). `@taucad/brep-table-core` owns the format; the
 * runtime admits the kind by this name and its container prefix (`asKnownArtifact`), and imports no table code.
 */
const brepTableMediaType = 'model/vnd.tau.brep-table';

/**
 * A BRep face-table artifact (kind `brep-table`): the container's bytes, admitted by their prefix (`TFT1` or `TPA0`,
 * prefix version 1). The runtime does not validate the table: its producer validates it before emitting it, and every
 * consumer that reads its sections validates it once on load (`@taucad/brep-table-core`).
 * @public
 */
export type BrepTableArtifact = Omit<Artifact, 'mimeType' | 'content'> &
  Readonly<{ mimeType: typeof brepTableMediaType; content: Uint8Array<ArrayBuffer> }>;

/**
 * CAD media known to the runtime's built-in viewers, each checked by its media's rule at the boundary. A BRep table is
 * checked by its prefix only and validated by its producer and its consumer.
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
  return value.mimeType === fieldMimeType || value.mimeType === brepTableMediaType;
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
 * parses its WGSL. A BRep table is narrowed when its bytes start with a version 1 `TFT1` or `TPA0` prefix, and is
 * refused with the reader's V1 code in the message otherwise; the rest of its container is not read here.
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
    // The prefix only: word 0 is `TFT1` or `TPA0` and word 1 is version 1; a refusal names the reader's V1 code.
    const { content } = artifact;
    // Bytes that are not a Uint8Array of at least 16 read as no prefix.
    const prefix =
      content instanceof Uint8Array && content.length > 15 ? String.fromCodePoint(...content.subarray(0, 8)) : '';
    // oxlint-disable-next-line no-control-regex -- Prefix version 1 is the little-endian bytes 01 00 00 00.
    if (!/^T(?:FT1|PA0)\u0001\0\0\0$/u.test(prefix)) {
      throw new TypeError(
        `BRep table content must start with a version 1 TFT1 or TPA0 prefix (${/^T(?:FT|PA)\d/u.test(prefix) ? 'TABLE_VERSION_UNSUPPORTED' : 'TABLE_MAGIC_INVALID'}).`,
      );
    }
    // oxlint-disable-next-line typescript-eslint/consistent-type-assertions -- a prefix was read, so the content is bytes.
    return { ...artifact, mimeType: brepTableMediaType, content: content as Uint8Array<ArrayBuffer> };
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
