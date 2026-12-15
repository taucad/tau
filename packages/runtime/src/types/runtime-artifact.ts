import type { FieldProgram } from '@taucad/field-core';
import { fieldMimeType, parseFieldProgram } from '@taucad/field-core';
import type { Artifact } from '#types/runtime-kernel-v2.types.js';

/** A field artifact: its content is the envelope's JSON text, checked once when it was narrowed. @public */
export type FieldArtifact = Omit<Artifact, 'mimeType' | 'content'> &
  Readonly<{ mimeType: typeof fieldMimeType; content: string }>;

/** Validated CAD media known to the runtime's built-in viewers. @public */
export type KnownArtifact =
  | (Omit<Artifact, 'mimeType' | 'content'> & Readonly<{ mimeType: 'image/svg+xml'; content: string }>)
  | (Omit<Artifact, 'mimeType' | 'content'> &
      Readonly<{ mimeType: 'model/gltf-binary'; content: Uint8Array<ArrayBuffer> }>)
  | FieldArtifact;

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
 * parses its WGSL.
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
  return undefined;
}

/** The issue code for content that breaks its media's rule, as the worker and the client both report it. @internal */
export function artifactContentIssueCode(
  mimeType: string,
): 'SVG_DOCUMENT_INVALID' | 'FIELD_PROGRAM_INVALID' | 'GLTF_BYTES_INVALID' {
  return mimeType === 'image/svg+xml'
    ? 'SVG_DOCUMENT_INVALID'
    : mimeType === fieldMimeType
      ? 'FIELD_PROGRAM_INVALID'
      : 'GLTF_BYTES_INVALID';
}
