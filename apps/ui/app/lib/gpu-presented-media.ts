/**
 * The media types of the GPU-presented kinds (a field, a BRep table), for the composer on the Home route. It mirrors
 * the runtime's `isGpuPresentedArtifact` without importing the runtime, which Home's interactive tier does not load;
 * a test holds the two equal.
 */
export const gpuPresentedMediaTypes: ReadonlySet<string> = new Set([
  'model/vnd.tau.field+json',
  'model/vnd.tau.brep-table',
]);
