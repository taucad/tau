/**
 * Field fixtures that every field renderer is held to: the viewer's presenter and the NanoRaster picture path draw the
 * same fixture, so a drift in either march fails its own tests.
 *
 * @module
 */

import type { FieldRender } from '#render.js';

/**
 * The thin-shell fixture (Tau Brain `research/nanoraster-field-viewer-parity.md`, R6): one ear, an ellipsoid hollowed
 * on its front (-Y) by a second, which leaves a curved wall about 2 mm thick.
 *
 * The `k0 * (k0 - 1) / k1` ellipsoid overestimates the distance inside the scoop, so the field breaks its `bound`
 * promise there, as agent-written fields do: a step lands past the wall's front face, and a march that takes that sample
 * as the hit shades the wrong depth. Seen from its scooped side (a camera at about `[-14, -42, 12]` looking at the
 * origin, Z up) it is the case the march profile's bisection exists for.
 *
 * @public
 *
 * @example <caption>Draw it with a renderer's march and compare a fine reference</caption>
 * ```typescript
 * import { createFieldProgram } from '@taucad/field-core';
 * import { thinShellEar } from '@taucad/field-core/testing';
 *
 * const program = createFieldProgram(thinShellEar);
 * ```
 */
export const thinShellEar: FieldRender = {
  code: [
    'fn m_ellipsoid(p: vec3f, r: vec3f) -> f32 {',
    '  let k0 = length(p / r);',
    '  let k1 = length(p / (r * r));',
    '  return k0 * (k0 - 1.0) / max(k1, 1e-6);',
    '}',
    'fn m_field(p: vec3f) -> f32 {',
    '  let outer = m_ellipsoid(p, vec3f(5.0, 2.6, 15.0));',
    '  let inner = m_ellipsoid(p - vec3f(0.0, -1.7, 1.5), vec3f(3.6, 2.0, 12.5));',
    '  return max(outer, -inner);',
    '}',
  ].join('\n'),
  entries: { field: 'm_field' },
  uniforms: [],
  bounds: { min: [-6, -4, -16], max: [6, 4, 16] },
  part: { id: 'ear', name: 'Ear' },
};

/**
 * {@link thinShellEar}'s field in TypeScript, for a reference march on the CPU: the same expression in `f64`.
 *
 * @param point - A point in the fixture's millimetres.
 * @returns The field's value there.
 * @public
 */
export const thinShellEarField = (point: readonly [number, number, number]): number => {
  const ellipsoid = (p: readonly [number, number, number], r: readonly [number, number, number]): number => {
    const k0 = Math.hypot(p[0] / r[0], p[1] / r[1], p[2] / r[2]);
    const k1 = Math.hypot(p[0] / (r[0] * r[0]), p[1] / (r[1] * r[1]), p[2] / (r[2] * r[2]));
    return (k0 * (k0 - 1)) / Math.max(k1, 1e-6);
  };
  const outer = ellipsoid(point, [5, 2.6, 15]);
  const inner = ellipsoid([point[0], point[1] + 1.7, point[2] - 1.5], [3.6, 2, 12.5]);
  return Math.max(outer, -inner);
};
