import { describe, expect, it } from 'vitest';
import { createFieldProgram } from '@taucad/field-core';
import type { FieldProgram } from '@taucad/field-core';
import { fieldValuesOnScreen } from '#graphics/three/react/field-mesh.utils.js';

const ball = (radius: number, code = 'fn m_field(p: vec3f) -> f32 { return length(p) - m_radius; }'): FieldProgram =>
  createFieldProgram({
    code: `var<private> m_radius: f32;\n${code}`,
    entries: { field: 'm_field' },
    uniforms: [{ name: 'm_radius', type: 'f32', pointer: '/radius', value: radius }],
    bounds: { min: [-20, -20, -20], max: [20, 20, 20] },
    part: { id: 'ball', name: 'Ball' },
  });

/** The ball's one slot, as the module names it. */
const radiusSlot = 'm_radius';

describe('fieldValuesOnScreen', () => {
  const committed = ball(10);
  const preview = { key: 'a', values: { [radiusSlot]: 14 } };

  it('should show the preview of the artifact on screen, and its committed values once the drag ends', () => {
    const state = { moduleHash: committed.module.hash, program: committed, adopted: committed, artifactKey: 'a' };

    expect(fieldValuesOnScreen({ ...state, preview })).toEqual({ [radiusSlot]: 14 });
    expect(fieldValuesOnScreen({ ...state, preview: undefined })).toEqual(committed.uniforms.values);
    expect(fieldValuesOnScreen({ ...state, preview: { ...preview, key: 'b' } })).toEqual(committed.uniforms.values);
  });

  it('should return a kept presenter to its committed values when the requested module is another', () => {
    // The replacement compiles, or the GPU refused it: the presenter on screen still holds the ended preview.
    const replacement = ball(10, 'fn m_field(p: vec3f) -> f32 { return length(p) - m_radius - 1.0; }');
    expect(replacement.module.hash).not.toBe(committed.module.hash);

    expect(
      fieldValuesOnScreen({
        moduleHash: committed.module.hash,
        program: replacement,
        adopted: committed,
        preview: undefined,
        artifactKey: 'b',
      }),
    ).toEqual(committed.uniforms.values);
  });
});
