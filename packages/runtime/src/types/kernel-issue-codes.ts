/**
 * Canonical runtime issue-code registry.
 *
 * This file is the single source of truth for the public
 * {@link KernelIssueCode} discriminator. Keep codes provider-neutral; kernel
 * provenance belongs in `KernelIssue.details`.
 *
 * @public
 */
export const kernelIssueCodeValues = [
  'OPERATION_TIMEOUT',
  'KERNEL_BINDING_FAILED',
  'KERNEL_CAPABILITY_MISSING',
  'KERNEL_NOT_PREPARED',
  'LIBRARY_VERSION_MISMATCH',
  'KERNEL_REALM_CONFLICT',
  'TRANSCODER_CAPABILITY_MISSING',
  'TRANSCODER_OPTIONS_INVALID',
  'TRANSCODER_INITIALIZATION_FAILED',
  'TRANSCODER_EXECUTION_FAILED',
  'TRANSCODER_TIMEOUT',
  'BUNDLER_FAILED',
  'MIDDLEWARE_FAILED',
  'INVALID_SCHEMA',
  'INVALID_ANNOTATION',
  'INVALID_REFERENCE',
  'RESOURCE_LIMIT',
  // Retired: no kernel produces it since previews lost their triangle budget (kernel budget program D1, D9). It stays
  // so stored chat transcripts, results and telemetry that carry it still validate against this closed list.
  'TESSELLATION_DOWNGRADED',
  // Retired: nothing produces it since the display simplification middleware was removed. It stays so stored
  // chat transcripts and results that carry it still validate against this closed list.
  'DISPLAY_SIMPLIFIED',
  'METADATA_CONFLICT',
  'SEMANTICS_UNRESOLVED',
  'REPRESENTATION_UNSUPPORTED',
  'LEGACY_PROJECTION_LOSS',
  'INVALID_RECORD',
  'RENDER_ARTIFACT_MISSING',
  'GLTF_BYTES_INVALID',
  'SVG_DOCUMENT_INVALID',
  'FIELD_PROGRAM_INVALID',
  // A `brep-table` artifact whose content is not bytes of at least 16 starting with the prefix `TFT1` or `TPA0`, prefix
  // version 1; producers and consumers report table rules (`@taucad/brep-table-core`) with this code.
  'BREP_TABLE_INVALID',
  // A kernel could not write one of a build's faces in any `brep-table` record kind (a fatal face: no record, or a trim
  // or wire dropped), so it refuses the `brep` view before a table exists, naming the first such face; the mesh view stays.
  'BREP_FACE_UNSUPPORTED',
  // WGSL a field kernel refused: a link, contract or validation error located in the author's file.
  'SHADER_INVALID',
  // A field kernel's GPU work (the mesher): no WebGPU device on the host, or the device refused the job or was lost.
  'GPU_UNAVAILABLE',
  'GPU_FAILED',
  'HANDLE_MISSING',
  'VIEW_UNKNOWN',
  'VIEW_UNAVAILABLE',
  'VIEW_OPTIONS_INVALID',
  'EXPORT_UNKNOWN',
  'EXPORT_AMBIGUOUS',
  'EXPORT_OPTIONS_INVALID',
  'EVALUATE_OPTIONS_INVALID',
  'EXPORT_ARTIFACT_SET_INVALID',
  'RUNTIME_CONTENT_UNSUPPORTED',
  'SOURCE_SNAPSHOT_CHANGED',
  'SOURCE_SNAPSHOT_INVALID',
  'GEOMETRY_INVALID',
  'AUTHENTICATION_ERROR',
  'RUNTIME',
  'UNKNOWN',
] as const;

/**
 * Public discriminator values for {@link import('./runtime.types.js').KernelIssue}.
 *
 * @public
 */
export type KernelIssueCode = (typeof kernelIssueCodeValues)[number];

const kernelIssueCodeSet: ReadonlySet<string> = new Set(kernelIssueCodeValues);

/**
 * Validate untrusted issue codes at runtime boundaries.
 *
 * @param code - Candidate issue-code value.
 * @returns `true` when the value is a known {@link KernelIssueCode}.
 * @public
 */
export const isKernelIssueCode = (code: unknown): code is KernelIssueCode =>
  typeof code === 'string' && kernelIssueCodeSet.has(code);

/**
 * Admit an untrusted issue code, mapping an unknown or missing one to `'UNKNOWN'`.
 *
 * @param code - Candidate issue-code value.
 * @returns The code when it is a known {@link KernelIssueCode}, otherwise `'UNKNOWN'`.
 * @internal
 */
export const toKernelIssueCode = (code: unknown): KernelIssueCode => (isKernelIssueCode(code) ? code : 'UNKNOWN');
