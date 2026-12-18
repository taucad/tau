import { describe, expect, it } from 'vitest';
import { isGpuPresentedArtifact } from '@taucad/runtime/types';
import { gpuPresentedMediaTypes } from '#lib/gpu-presented-media.js';

describe('gpuPresentedMediaTypes', () => {
  it('should hold exactly the media types the runtime presents on the GPU', () => {
    const mediaTypes = [
      'model/gltf-binary',
      'image/svg+xml',
      'model/vnd.tau.field+json',
      'model/vnd.tau.brep-table',
      'application/octet-stream',
    ];

    expect(mediaTypes.map((mimeType) => gpuPresentedMediaTypes.has(mimeType))).toEqual(
      mediaTypes.map((mimeType) => isGpuPresentedArtifact({ mimeType })),
    );
    expect([...gpuPresentedMediaTypes].every((mimeType) => isGpuPresentedArtifact({ mimeType }))).toBe(true);
  });
});
