import { createFieldProgram } from '@taucad/field-core';
import type { FieldProgram } from '@taucad/field-core';

/**
 * A slot the bench scrubs: its uniform name and the range one drag sweeps.
 *
 * @public
 */
export type FieldBenchSlot = Readonly<{ name: string; from: number; to: number }>;

/**
 * One field of the bench matrix.
 *
 * @public
 */
export type FieldBenchField = Readonly<{
  /** The field's name in the report. */
  name: string;
  program: FieldProgram;
  /** The point the orbit circles and its distance, in module millimetres. */
  view: Readonly<{ target: readonly [number, number, number]; radius: number }>;
  /** A slot that changes the whole shape, and one whose change stays local, when the field has them. */
  scrub: Readonly<{ global?: FieldBenchSlot; local?: FieldBenchSlot }>;
}>;

/**
 * The WGSL of the bench fields, as `packages/viewer/src/graphics/three/fixtures/field-*.module.wgsl` hold it.
 *
 * @public
 */
export type FieldBenchFixtureCode = Readonly<{ bracket: string; lampshade: string; texturedClock: string }>;

/** Slot values as `[name, value]` pairs: the WGSL names are snake_case. */
const lampshadeValues: ReadonlyArray<readonly [string, number]> = [
  ['height', 140],
  ['rim_diameter', 200],
  ['top_diameter', 90],
  ['bell', 1.6],
  ['socket_hole', 40.5],
  ['plate_thickness', 3],
  ['vents', 8],
  ['wall', 2.4],
  ['skin', 0.8],
  ['ribs', 24],
  ['rib_width', 3],
  ['rib_angle', 60],
  ['bottom_band', 8],
  ['top_band', 10],
];

const bracketValues: ReadonlyArray<readonly [string, number]> = [
  ['width', 60],
  ['boss_height', 12],
  ['hole_diameter', 10],
  ['blend', 4],
];

/** Park and Miller's minimal standard generator's modulus. */
const minimalStandardModulus = 2_147_483_647;

/**
 * Seeded bytes, so every machine traces the same texels.
 *
 * @param count - Bytes.
 * @param seed - A seed from 1 to 2^31 - 2.
 * @returns The bytes.
 */
const noiseBytes = (count: number, seed: number): Uint8Array<ArrayBuffer> => {
  let state = seed;
  return Uint8Array.from({ length: count }, () => {
    state = (state * 16_807) % minimalStandardModulus;
    return Math.floor((state / minimalStandardModulus) * 256);
  });
};

/**
 * The fields of the hardware measurement plan that live in this repository: the bracket, the lampshade and the
 * textured clock fixture. The sandworm and `terrain_bracket` come from emitters this repository does not hold.
 *
 * @param code - The fixtures' WGSL.
 * @returns The bench fields.
 * @public
 */
export const createFieldBenchFields = (code: FieldBenchFixtureCode): FieldBenchField[] => [
  {
    name: 'bracket',
    program: createFieldProgram({
      code: code.bracket,
      entries: { field: 'm_field', material: 'm_material' },
      uniforms: bracketValues.map(([name, value]) => ({ name: `m_${name}`, type: 'f32', pointer: `/${name}`, value })),
      bounds: { min: [-46, -21, -9], max: [46, 21, 39], quality: 'declared' },
      part: { id: 'bracket', name: 'Bracket' },
    }),
    view: { target: [0, 0, 8], radius: 130 },
    scrub: { global: { name: 'm_width', from: 50, to: 70 }, local: { name: 'm_hole_diameter', from: 6, to: 14 } },
  },
  {
    name: 'lampshade',
    program: createFieldProgram({
      code: code.lampshade,
      entries: { field: 'm_field' },
      uniforms: lampshadeValues.map(([name, value]) => ({
        name: `m_${name}`,
        type: name === 'vents' || name === 'ribs' ? 'i32' : 'f32',
        pointer: `/${name}`,
        value,
      })),
      bounds: { min: [-132, -132, -1], max: [132, 132, 202], quality: 'declared' },
      part: { id: 'lampshade', name: 'Lampshade' },
    }),
    view: { target: [0, 0, 70], radius: 300 },
    scrub: { global: { name: 'm_height', from: 120, to: 160 }, local: { name: 'm_socket_hole', from: 30, to: 50 } },
  },
  {
    name: 'textured-clock',
    program: createFieldProgram({
      code: code.texturedClock,
      entries: { field: 'm_field', material: 'm_material' },
      uniforms: [{ name: 'm_width', type: 'f32', pointer: '/width', value: 60 }],
      bounds: { min: [-34, -24, -12], max: [34, 24, 12] },
      distance: { quality: 'unknown', stepScale: 0.7 },
      part: { id: 'slab', name: 'Slab' },
      textures: [
        {
          name: 'noise',
          dimension: '3d',
          format: 'rgba8unorm',
          size: [16, 16, 16],
          filter: 'linear',
          address: 'repeat',
          texels: noiseBytes(16 * 16 * 16 * 4, 7),
        },
        {
          name: 'height',
          dimension: '2d',
          format: 'r8unorm',
          size: [64, 64, 1],
          filter: 'linear',
          address: 'mirror',
          texels: noiseBytes(64 * 64, 11),
        },
      ],
      time: { name: 'm_time', default: 0, loop: 8 },
    }),
    view: { target: [0, 0, 0], radius: 110 },
    scrub: { global: { name: 'm_width', from: 50, to: 66 } },
  },
];
