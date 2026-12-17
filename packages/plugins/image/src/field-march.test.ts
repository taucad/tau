import { describe, expect, it } from 'vitest';
import * as nanoraster from 'nanoraster';
import type { FieldRender } from '@taucad/field-core';
import { createFieldProgram } from '@taucad/field-core';
import { fieldToImplicitSurface } from '#field-implicit.js';
import { fieldCallerWorld } from '#field-probe.js';

/*
 * The thin-shell fixture of research `nanoraster-field-viewer-parity` (R6), drawn with the viewer's march profile. The
 * rows draw with NanoRaster's native addon on the host's adapter (lavapipe in CI), as `field-render.test.ts` does.
 */

/**
 * A thin-shell fixture (research `nanoraster-field-viewer-parity`, R6): one ear, an ellipsoid hollowed on its front
 * (-Y) by a second, which leaves a curved wall about 2 mm thick. The `k0 * (k0 - 1) / k1` ellipsoid overestimates the
 * distance inside the scoop, so the field breaks its `bound` promise there, as agent-written fields do: a step lands
 * past the wall's front face, and a march that takes that sample as the hit shades the wrong depth.
 */
const ear: FieldRender = {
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

const earWidth = 96;
const earHeight = 192;

/**
 * The ear from its scooped side, a little above and to one side, with ambient occlusion and edges off, as raw RGBA.
 *
 * @param implicit - The surface drawn.
 * @returns The frame's straight-alpha RGBA bytes.
 */
const drawEar = async (implicit: nanoraster.RenderImplicitSurface): Promise<Uint8Array<ArrayBuffer>> => {
  const [image] = await nanoraster.renderImages(
    { implicit },
    {
      format: 'raw',
      width: earWidth,
      height: earHeight,
      world: fieldCallerWorld,
      ao: { intensity: 0 },
      lines: false,
      views: [
        {
          id: 'front',
          camera: {
            framing: 'fixed',
            position: [-14, -42, 12],
            target: [0, 0, 0],
            up: [0, 0, 1],
          },
        },
      ],
    },
  );
  return image.file.bytes;
};

/**
 * Pixels covered in both frames whose colour differs by more than 24 levels in a channel.
 *
 * @param picture - The frame under test.
 * @param reference - The reference frame.
 * @returns The count of such pixels.
 */
const wrongPixels = (picture: Uint8Array<ArrayBuffer>, reference: Uint8Array<ArrayBuffer>): number => {
  let count = 0;
  for (let offset = 0; offset < picture.length; offset += 4) {
    if (picture[offset + 3] !== 255 || reference[offset + 3] !== 255) {
      continue;
    }
    for (let channel = 0; channel < 3; channel += 1) {
      if (Math.abs(picture[offset + channel]! - reference[offset + channel]!) > 24) {
        count += 1;
        break;
      }
    }
  }
  return count;
};

/**
 * Pixels the reference covers fully that the frame under test leaves uncovered: a ray that stepped over the whole wall
 * (research Finding 2) or lost the surface.
 *
 * @param picture - The frame under test.
 * @param reference - The reference frame.
 * @returns The count of such pixels.
 */
const missingPixels = (picture: Uint8Array<ArrayBuffer>, reference: Uint8Array<ArrayBuffer>): number => {
  let count = 0;
  for (let offset = 3; offset < picture.length; offset += 4) {
    if (reference[offset] === 255 && picture[offset] === 0) {
      count += 1;
    }
  }
  return count;
};

describe('a thin shell on the field march profile', () => {
  it(
    'should draw a thin shell whose distance overestimates at the depth of a fine reference march',
    { timeout: 60_000 },
    async () => {
      const implicit = fieldToImplicitSurface(createFieldProgram(ear));
      // The reference marches a tenth of each step with four times the steps: no step reaches past the wall.
      const reference = await drawEar({ ...implicit, stepScale: 0.1, maxSteps: 1024 });
      const covered = reference.filter((_, offset) => offset % 4 === 3 && reference[offset] === 255).length;
      expect(covered).toBeGreaterThan(0.1 * earWidth * earHeight);
      const picture = await drawEar(implicit);
      // Taking the sample past the wall as the hit, as NanoRaster 0.12 did, shades the wrong depth: the fixture must
      // show that, or it proves nothing about the profile.
      const unbisected = await drawEar({ ...implicit, march: { ...implicit.march, bisections: 0 } });
      expect(wrongPixels(unbisected, reference)).toBeGreaterThan(20);
      expect(wrongPixels(picture, reference)).toBe(0);
      // Rays the reference covers that the picture leaves empty. 50 of the 18,432 here, the same with or without
      // bisection: a step that clears the whole 2 mm wall leaves no sign change to bisect (research Finding 2), a
      // breach of the field's own distance bound that the march profile has not yet decided. Pinned so that more holes,
      // or a march that loses the surface, fail here.
      expect(missingPixels(picture, reference)).toBeLessThanOrEqual(60);
    },
  );
});
