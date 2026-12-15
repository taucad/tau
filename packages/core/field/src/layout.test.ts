import { describe, expect, it } from 'vitest';
import { layoutFieldUniforms } from '#layout.js';

describe('layoutFieldUniforms', () => {
  it('should pack four f32 slots into 16 bytes, as the contract example does', () => {
    const layout = layoutFieldUniforms(
      ['a', 'b', 'c', 'd'].map((name): { name: string; type: 'f32' } => ({ name, type: 'f32' })),
    );
    expect(layout.members.map(({ offset, size }) => [offset, size])).toEqual([
      [0, 4],
      [4, 4],
      [8, 4],
      [12, 4],
    ]);
    expect(layout.byteLength).toBe(16);
  });

  it('should align vectors by the WGSL uniform rules and round the block to its alignment', () => {
    const layout = layoutFieldUniforms([
      { name: 'a', type: 'f32' },
      { name: 'b', type: 'vec3f' },
      { name: 'c', type: 'bool' },
      { name: 'd', type: 'vec2f' },
      { name: 'e', type: 'vec4f' },
    ]);
    expect(layout.members.map(({ offset, size }) => [offset, size])).toEqual([
      [0, 4],
      [16, 12],
      [28, 4],
      [32, 8],
      [48, 16],
    ]);
    expect(layout.byteLength).toBe(64);
  });

  it('should give an empty block for no slots', () => {
    expect(layoutFieldUniforms([])).toEqual({ members: [], byteLength: 0 });
  });
});
