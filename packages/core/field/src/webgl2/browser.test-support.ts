import type { Module, ModuleInfo } from 'naga-wasm';
import { init, parseWgsl, validate, writeGlsl } from 'naga-wasm';
import type { FieldProgram } from '#field-program.js';
import type { FieldMesh } from '#mesh/index.js';
import type { FieldRender } from '#render.js';
import { createFieldProgram } from '#render.js';
import type { FieldNaga } from '#webgl2/index.js';

// Browser-side fixtures of the WebGL2 sampler's suite. The contract fixtures are fetched from the dev server, as
// `fixtures.test-support.ts` reads them with `node:fs`; their manifests are repeated here.

type Naga = FieldNaga<Module, ModuleInfo>;

let loaded: Promise<Naga> | undefined;

/** The naga-wasm functions, initialised once per page or worker. */
export const loadNaga = async (): Promise<Naga> => {
  loaded ??= (async () => {
    await init();
    return { parseWgsl, validate, writeGlsl };
  })();
  return loaded;
};

const fetchFixture = async (name: string): Promise<string> => {
  const response = await fetch(new URL(`../fixtures/${name}`, import.meta.url));
  if (!response.ok) {
    throw new Error(`fixture ${name}: HTTP ${String(response.status)}`);
  }
  return response.text();
};

export const sphereRender: FieldRender = {
  code: 'fn m_field(p: vec3f) -> f32 { return length(p) - 10.0; }',
  entries: { field: 'm_field' },
  uniforms: [],
  bounds: { min: [-12, -12, -12], max: [12, 12, 12], quality: 'proven' },
  part: { id: 'part', name: 'Part' },
};

/** The contract's bracket, as `fixtures.test-support.ts` declares it. */
export const loadBracket = async (): Promise<FieldProgram> =>
  createFieldProgram({
    code: await fetchFixture('bracket.module.wgsl'),
    entries: { field: 'm_field', material: 'm_material' },
    uniforms: [
      { name: 'm_width', type: 'f32', pointer: '/width', value: 60 },
      {
        name: 'm_boss_height',
        type: 'f32',
        pointer: '/boss_height',
        value: 12,
      },
      {
        name: 'm_hole_diameter',
        type: 'f32',
        pointer: '/hole_diameter',
        value: 10,
      },
      { name: 'm_blend', type: 'f32', pointer: '/blend', value: 0 },
    ],
    bounds: { min: [-46, -21, -9], max: [46, 21, 39], quality: 'declared' },
    part: { id: 'bracket', name: 'Bracket' },
  });

/**
 * The contract's textured, clocked module, as `fixtures.test-support.ts` declares it, except that its `textureLoad`
 * stays inside the 4-texel noise texture: the fixture's `& 63` reads out of bounds, which WGSL and GLSL ES each
 * leave to the implementation (Dawn and ANGLE answer differently), so it compares nothing about translation.
 */
export const loadTexturedClock = async (): Promise<FieldProgram> => {
  const code = await fetchFixture('textured-clock.module.wgsl');
  return createFieldProgram({
    code: code.replace('& vec3i(63)', '& vec3i(3)'),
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
  });
};

/** Rounded plate (Steiner formula) plus the boss above the plate minus the bore, sharp union: 42,729.893 mm3. */
export const bracketVolume = (() => {
  const r = 3;
  const [a, b, c] = [60 - 2 * r, 40 - 2 * r, 16 - 2 * r];
  const plate =
    a * b * c + 2 * r * (a * b + b * c + c * a) + Math.PI * r * r * (a + b + c) + (4 / 3) * Math.PI * r ** 3;
  return plate + Math.PI * 14 * 14 * 12 - Math.PI * 5 * 5 * 28;
})();

/** Largest absolute difference of two equally long arrays. */
export const largestDifference = (left: Float32Array, right: ArrayLike<number>): number => {
  let largest = 0;
  for (const [index, value] of left.entries()) {
    largest = Math.max(largest, Math.abs(value - right[index]!));
  }
  return largest;
};

/** Directed-edge census on welded positions: boundary and non-manifold edges, and the enclosed volume. */
export const census = (mesh: FieldMesh): Readonly<{ boundary: number; nonManifold: number; volume: number }> => {
  const { positions, indices } = mesh;
  const ids = new Map<string, number>();
  const welded = new Uint32Array(positions.length / 3);
  for (let vertex = 0; vertex < welded.length; vertex++) {
    const key = `${positions[3 * vertex]},${positions[3 * vertex + 1]},${positions[3 * vertex + 2]}`;
    if (!ids.has(key)) {
      ids.set(key, ids.size);
    }
    welded[vertex] = ids.get(key)!;
  }
  const count = ids.size;
  const directed = new Map<number, number>();
  for (let corner = 0; corner < indices.length; corner++) {
    const a = welded[indices[corner]!]!;
    const b = welded[indices[corner - (corner % 3) + ((corner + 1) % 3)]!]!;
    directed.set(a * count + b, (directed.get(a * count + b) ?? 0) + 1);
  }
  let boundary = 0;
  let nonManifold = 0;
  for (const [key, uses] of directed) {
    const reverse = directed.get((key % count) * count + Math.floor(key / count)) ?? 0;
    if (reverse === 0) {
      boundary++;
    } else if (uses > 1 || reverse > 1) {
      nonManifold++;
    }
  }
  let volume = 0;
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, c] = [3 * indices[t]!, 3 * indices[t + 1]!, 3 * indices[t + 2]!];
    const [ax, ay, az] = [positions[a]!, positions[a + 1]!, positions[a + 2]!];
    const [bx, by, bz] = [positions[b]!, positions[b + 1]!, positions[b + 2]!];
    const [cx, cy, cz] = [positions[c]!, positions[c + 1]!, positions[c + 2]!];
    volume += (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6;
  }
  return { boundary, nonManifold: nonManifold / 2, volume };
};
