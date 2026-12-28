import { describe, expect, it } from 'vitest';

import { decodeAccessorBounds } from '#graphics/metadata/gltf-normalized.js';

describe('decodeAccessorBounds', () => {
  it.each([
    { name: 'BYTE', componentType: 5120, lowest: -128, highest: 127 },
    { name: 'SHORT', componentType: 5122, lowest: -32_768, highest: 32_767 },
  ])('should decode the lowest normalized $name as -1, as its vertices are', ({ componentType, lowest, highest }) => {
    const accessor = { componentType, normalized: true };
    expect(decodeAccessorBounds(accessor, [lowest, -highest, highest])).toEqual([-1, -1, 1]);
  });

  it('should scale unsigned bounds and leave those that are not normalized', () => {
    expect(decodeAccessorBounds({ componentType: 5121, normalized: true }, [0, 51, 255])).toEqual([0, 0.2, 1]);
    expect(decodeAccessorBounds({ componentType: 5122 }, [-32_768, 0, 5])).toEqual([-32_768, 0, 5]);
    expect(decodeAccessorBounds({ componentType: 5126, normalized: true }, [-2.5, 0, 5])).toEqual([-2.5, 0, 5]);
  });
});
