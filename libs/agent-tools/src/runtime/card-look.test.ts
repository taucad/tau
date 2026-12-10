import { describe, expect, it } from 'vitest';
import { buildImageWarmup, buildModelRenderOptions } from '#runtime/card-look.js';
import { glbChunks } from '#runtime/glb-chunks.js';

describe('buildImageWarmup', () => {
  it('should draw a triangle and its edges exactly as a model render', () => {
    const { content, exportOptions } = buildImageWarmup();
    const chunks = glbChunks(content);

    expect(exportOptions).toEqual(buildModelRenderOptions());
    expect(new DataView(content.buffer).getUint32(8, true)).toBe(content.byteLength);
    expect(chunks?.json).toMatchObject({
      // eslint-disable-next-line @typescript-eslint/naming-convention -- glTF names its vertex attributes in capitals.
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }, { attributes: { POSITION: 0 }, indices: 1, mode: 1 }] }],
      accessors: [
        { count: 3, type: 'VEC3' },
        { count: 6, type: 'SCALAR' },
      ],
    });
    expect(chunks?.bin?.byteLength).toBe(9 * 4 + 6 * 2);
  });
});
