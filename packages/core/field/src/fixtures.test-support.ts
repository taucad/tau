import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FieldRender } from '#render.js';

const read = (name: string): string => readFileSync(join(import.meta.dirname, 'fixtures', name), 'utf8');

/** The contract's bracket after lowering and the `m_` prefix: four live `f32` parameters and a material. */
export const bracketRender: FieldRender = {
  code: read('bracket.module.wgsl'),
  entries: { field: 'm_field', material: 'm_material' },
  uniforms: [
    { name: 'm_width', type: 'f32', pointer: '/width', value: 60 },
    { name: 'm_boss_height', type: 'f32', pointer: '/boss_height', value: 12 },
    { name: 'm_hole_diameter', type: 'f32', pointer: '/hole_diameter', value: 10 },
    { name: 'm_blend', type: 'f32', pointer: '/blend', value: 4 },
  ],
  bounds: { min: [-46, -21, -9], max: [46, 21, 39], quality: 'declared' },
  part: { id: 'bracket', name: 'Bracket' },
};

/** A module that samples a `3d` and a `2d` texture through entry parameters and reads a clock slot. */
export const texturedClockRender: FieldRender = {
  code: read('textured-clock.module.wgsl'),
  entries: { field: 'm_field', material: 'm_material' },
  uniforms: [{ name: 'm_width', type: 'f32', pointer: '/width', value: 60 }],
  bounds: { min: [-34, -24, -12], max: [34, 24, 12] },
  distance: { quality: 'bound', stepScale: 0.7 },
  part: { id: 'slab', name: 'Slab' },
  textures: [
    {
      name: 'noise',
      dimension: '3d',
      format: 'rgba8unorm',
      size: [4, 4, 4],
      filter: 'linear',
      address: 'repeat',
      texels: Uint8Array.from({ length: 4 * 4 * 4 * 4 }, (_, index) => (index * 37) % 256),
    },
    {
      name: 'height',
      dimension: '2d',
      format: 'r8unorm',
      size: [8, 8, 1],
      filter: 'linear',
      address: 'mirror',
      texels: Uint8Array.from({ length: 64 }, (_, index) => index * 4),
    },
  ],
  time: { name: 'm_time', default: 0, loop: 8 },
};
