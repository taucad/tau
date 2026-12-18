import type { GpuPresentedArtifact } from '@taucad/runtime/types';

/**
 * Every GPU-presented kind's media type (a field, a BRep table), keyed by the runtime's own union so the compiler
 * fails here when the runtime adds a kind. A type-only import: no runtime code loads.
 */
const gpuPresentedMediaRecord = {
  'model/vnd.tau.field+json': true,
  'model/vnd.tau.brep-table': true,
} as const satisfies Record<GpuPresentedArtifact['mimeType'], true>;

/**
 * The media types of the GPU-presented kinds, for the composer on the Home route. It mirrors the runtime's
 * `isGpuPresentedArtifact` without importing the runtime, which Home's interactive tier does not load; a test holds
 * the two equal.
 */
export const gpuPresentedMediaTypes: ReadonlySet<string> = new Set(Object.keys(gpuPresentedMediaRecord));
