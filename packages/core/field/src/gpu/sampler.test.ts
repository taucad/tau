import { createRequire } from 'node:module';
import { beforeAll, describe, expect, it } from 'vitest';
import type { FieldRender } from '#render.js';
import { bracketRender, texturedClockRender } from '#fixtures.test-support.js';
import type { FieldGpu } from '#gpu/index.js';
import { FieldGpuError, createFieldGpuSampler } from '#gpu/index.js';
import type { FieldMesh } from '#mesh/index.js';
import { extractFieldMesh, planFieldGrid } from '#mesh/index.js';
import { createFieldProgram } from '#render.js';

// These rows run the glue on a real WebGPU device: Dawn in Node through the `webgpu` package. CI selects lavapipe
// (Mesa's Vulkan CPU driver) with VK_ICD_FILENAMES; a host with no adapter fails here rather than skipping, because
// a mesher that never ran on a device is not tested. Analytic fields are evaluated in this file only, to compare.

const dawn = createRequire(import.meta.url)('webgpu') as {
  create: (flags: string[]) => FieldGpu;
};
// Held for the whole file: Dawn aborts the process when V8 collects its instance during a later call.
const gpu = dawn.create([]);

type Vector = readonly [number, number, number];
const program = (render: Partial<FieldRender> & Pick<FieldRender, 'code'>): ReturnType<typeof createFieldProgram> =>
  createFieldProgram({
    entries: { field: 'm_field' },
    uniforms: [],
    bounds: { min: [-12, -12, -12], max: [12, 12, 12], quality: 'proven' },
    part: { id: 'part', name: 'Part' },
    ...render,
  });

const sphere = program({
  code: 'fn m_field(p: vec3f) -> f32 { return length(p) - 10.0; }',
});

/** The contract bracket's field, in double precision. */
const bracketField =
  ([width, bossHeight, hole, blend]: readonly [number, number, number, number]) =>
  (p: Vector): number => {
    const roundBox = (half: Vector, r: number): number => {
      const q = p.map((value, axis) => Math.abs(value) - half[axis]! + r);
      return Math.hypot(...q.map((value) => Math.max(value, 0))) + Math.min(Math.max(...q), 0) - r;
    };
    const plate = roundBox([0.5 * width, 20, 8], 3);
    const mid = 0.5 * (8 + bossHeight);
    const dx = Math.hypot(p[0], p[1]) - 14;
    const dz = Math.abs(p[2] - mid) - mid;
    const boss = Math.min(Math.max(dx, dz), 0) + Math.hypot(Math.max(dx, 0), Math.max(dz, 0));
    // The module's round union; its 1e-6 floor makes a blend of 0 a sharp union.
    const w = Math.max(blend, 1e-6);
    const h = Math.max(w - Math.abs(plate - boss), 0) / w;
    return Math.max(Math.min(plate, boss) - h * h * w * 0.25, -(Math.hypot(p[0], p[1]) - 0.5 * hole));
  };
/** Rounded plate (Steiner formula) plus the boss above the plate minus the bore: 42,729.893 mm3. */
const bracketVolume = (() => {
  const r = 3;
  const [a, b, c] = [60 - 2 * r, 40 - 2 * r, 16 - 2 * r];
  const plate =
    a * b * c + 2 * r * (a * b + b * c + c * a) + Math.PI * r * r * (a + b + c) + (4 / 3) * Math.PI * r ** 3;
  return plate + Math.PI * 14 * 14 * 12 - Math.PI * 5 * 5 * 28;
})();

const node = (grid: ReturnType<typeof planFieldGrid>, index: number): Vector => {
  const [nx, ny] = grid.nodes;
  return [
    grid.origin[0] + grid.cell * (index % nx),
    grid.origin[1] + grid.cell * (Math.floor(index / nx) % ny),
    grid.origin[2] + grid.cell * Math.floor(index / (nx * ny)),
  ];
};

const largestError = (values: Float32Array, expected: (index: number) => number): number => {
  let largest = 0;
  for (const [index, value] of values.entries()) {
    largest = Math.max(largest, Math.abs(value - expected(index)));
  }
  return largest;
};

const srgbToLinear = (c: number): number => (c <= 4.045e-2 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

/** Directed-edge census on welded positions: boundary and non-manifold edges, and the enclosed volume. */
const census = (mesh: FieldMesh): Readonly<{ boundary: number; nonManifold: number; volume: number }> => {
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

beforeAll(async () => {
  const adapter = await gpu.requestAdapter();
  if (adapter === null || adapter === undefined) {
    throw new Error(
      'No WebGPU adapter for Dawn: install a Vulkan driver (lavapipe: mesa-vulkan-drivers) and set VK_ICD_FILENAMES.',
    );
  }
});

// A software adapter compiles each pipeline on the CPU; under a busy test lane that can pass Vitest's 5 s default.
describe('createFieldGpuSampler', { timeout: 60_000 }, () => {
  it('samples a sphere on the grid within f32 rounding of its analytic field', async () => {
    const grid = planFieldGrid(sphere.bounds, { cells: 24 });
    const sampler = await createFieldGpuSampler(sphere, { gpu, grid });
    try {
      expect(sampler.values).toHaveLength(grid.nodes[0] * grid.nodes[1] * grid.nodes[2]);
      expect(largestError(sampler.values, (index) => Math.hypot(...node(grid, index)) - 10)).toBeLessThan(1e-5);
      expect(sampler.adapter).not.toBe('');
      expect(sampler.time).toBe(0);
    } finally {
      sampler.destroy();
    }
  });

  it.each([
    {
      name: 'its own values (blend 4)',
      values: undefined,
      field: bracketField([60, 12, 10, 4]),
      tolerance: 1e-4,
    },
    {
      name: 'named values (sharp)',
      values: Object.fromEntries([
        ['m_width', 80],
        ['m_boss_height', 20],
        ['m_hole_diameter', 6],
        ['m_blend', 0],
      ]),
      field: bracketField([80, 20, 6, 0]),
      tolerance: 1e-4,
    },
  ])('samples the bracket at $name across several slabs', async ({ values, field, tolerance }) => {
    const bracket = createFieldProgram(bracketRender);
    const grid = planFieldGrid(bracket.bounds, { cells: 48 });
    // Seven z-slices per slab, so the slab loop runs with a short last slab.
    const slabBytes = 7 * 4 * grid.nodes[0] * grid.nodes[1];
    const sampler = await createFieldGpuSampler(bracket, {
      gpu,
      grid,
      slabBytes,
      ...(values ? { values } : {}),
    });
    try {
      expect(largestError(sampler.values, (index) => field(node(grid, index)))).toBeLessThan(tolerance);
    } finally {
      sampler.destroy();
    }
  });

  it('returns unit gradients from the taps, or from the gradient entry where it answers', async () => {
    const points = Float32Array.of(10, 0, 0, 0, -10, 0, 6, 0, 8, 3, 4, 0);
    const expected = [1, 0, 0, 0, -1, 0, 0.6, 0, 0.8, 0.6, 0.8, 0];
    const tapped = await createFieldGpuSampler(sphere, {
      gpu,
      grid: planFieldGrid(sphere.bounds, { cells: 4 }),
    });
    const entry = program({
      code: `fn m_field(p: vec3f) -> f32 { return length(p) - 10.0; }
fn m_gradient(p: vec3f) -> vec4f { if (p.z > 1.0) { return vec4f(0.0, 0.0, 2.0, 1.0); } return vec4f(0.0); }`,
      entries: { field: 'm_field', gradient: 'm_gradient' },
    });
    const answered = await createFieldGpuSampler(entry, {
      gpu,
      grid: planFieldGrid(entry.bounds, { cells: 4 }),
    });
    try {
      // Four taps a hundredth of a cell (0.06 mm) apart: off by about tap / radius on a curved surface.
      const fromTaps = await tapped.gradients(points);
      expect(largestError(fromTaps, (index) => expected[index]!)).toBeLessThan(1e-2);
      // The entry answers at z > 1 only (w = 1); elsewhere the taps stand in.
      const fromEntry = await answered.gradients(points);
      expect([...fromEntry.subarray(6, 9)]).toStrictEqual([0, 0, 1]);
      expect(largestError(fromEntry.subarray(9), (index) => expected[9 + index]!)).toBeLessThan(1e-2);
      expect(await tapped.gradients(new Float32Array(0))).toHaveLength(0);
    } finally {
      tapped.destroy();
      answered.destroy();
    }
  });

  it("takes colour from the module's material entry, and Tau's default grey only without one", async () => {
    const bracket = createFieldProgram(bracketRender);
    const withMaterial = await createFieldGpuSampler(bracket, {
      gpu,
      grid: planFieldGrid(bracket.bounds, { cells: 4 }),
    });
    const without = await createFieldGpuSampler(sphere, {
      gpu,
      grid: planFieldGrid(sphere.bounds, { cells: 4 }),
    });
    try {
      // On the bore wall: brass. On the plate's end face, far from the bore: anodised blue.
      const materials = await withMaterial.materials(Float32Array.of(5, 0, 4, 30, 0, 0));
      const brass = [...[0.8, 0.62, 0.26].map((c) => srgbToLinear(c)), 0.3, 1];
      const anodised = [...[0.16, 0.36, 0.78].map((c) => srgbToLinear(c)), 0.55, 0];
      expect(largestError(materials, (index) => [...brass, ...anodised][index]!)).toBeLessThan(1e-5);
      const grey = await without.materials(Float32Array.of(10, 0, 0));
      expect([...grey]).toStrictEqual([0.8, 0.8, 0.8, 0.5, 0].map((value) => Math.fround(value)));
    } finally {
      withMaterial.destroy();
      without.destroy();
    }
  });

  const clocked = (level: number): ReturnType<typeof createFieldProgram> =>
    program({
      code: `var<private> m_time: f32;
fn m_field(p: vec3f, t: texture_2d<f32>, s: sampler) -> f32 { return length(p) - m_time - 4.0 * textureLoad(t, vec2i(0), 0).r; }
fn m_material(p: vec3f, t: texture_2d<f32>, s: sampler) -> m_Material { return m_Material(vec3f(textureSampleLevel(t, s, vec2f(0.5), 0.0).r), 0.25, 0.0); }
struct m_Material { color: vec3f, roughness: f32, metallic: f32 }`,
      entries: { field: 'm_field', material: 'm_material' },
      textures: [
        {
          name: 'level',
          dimension: '2d',
          format: 'r8unorm',
          size: [1, 1, 1],
          filter: 'nearest',
          address: 'clamp',
          texels: Uint8Array.of(level),
        },
      ],
      time: { name: 'm_time', default: 3 },
    });

  it.each([
    [0, undefined, -3],
    [255, undefined, -7],
    [255, 4.5, -8.5],
  ] as const)(
    'binds a texel of %i in every pass and uses time.default unless a clock value (%s) is named',
    async (level, time, expected) => {
      const grid = planFieldGrid({ min: [-1, -1, -1], max: [1, 1, 1] }, { cells: 2, padding: 0 });
      const sampler = await createFieldGpuSampler(clocked(level), {
        gpu,
        grid,
        ...(time === undefined ? {} : { time }),
      });
      try {
        expect(sampler.time).toBe(time ?? 3);
        // The centre node of the 3 x 3 x 3 grid is the origin.
        expect(sampler.values[13]).toBeCloseTo(expected, 5);
        const gradient = await sampler.gradients(Float32Array.of(5, 0, 0));
        expect([...gradient]).toStrictEqual([1, 0, 0]);
        const material = await sampler.materials(Float32Array.of(0, 0, 0));
        expect(material[0]).toBeCloseTo(level / 255, 6);
      } finally {
        sampler.destroy();
      }
    },
  );

  it("runs the contract's textured, clocked fixture and repeats byte for byte", async () => {
    const textured = createFieldProgram(texturedClockRender);
    const grid = planFieldGrid(textured.bounds, { cells: 32 });
    const first = await createFieldGpuSampler(textured, { gpu, grid });
    const second = await createFieldGpuSampler(textured, { gpu, grid });
    const later = await createFieldGpuSampler(textured, { gpu, grid, time: 2 });
    try {
      expect(Buffer.from(first.values.buffer).equals(Buffer.from(second.values.buffer))).toBe(true);
      expect(Buffer.from(first.values.buffer).equals(Buffer.from(later.values.buffer))).toBe(false);
      const mesh = await extractFieldMesh(first);
      expect(mesh.indices.length).toBeGreaterThan(0);
      expect(census(mesh)).toMatchObject({ boundary: 0 });
    } finally {
      first.destroy();
      second.destroy();
      later.destroy();
    }
  });

  it.each([64, 128])(
    'meshes the sharp bracket at %i cells through the CPU mesher, closed and 2-manifold, within 0.1% of its volume',
    async (cells) => {
      const bracket = createFieldProgram(bracketRender);
      const values = { ...bracket.uniforms.values, ...Object.fromEntries([['m_blend', 0]]) };
      const grid = planFieldGrid(bracket.bounds, { cells });
      const sampler = await createFieldGpuSampler(bracket, {
        gpu,
        grid,
        values,
      });
      try {
        const mesh = await extractFieldMesh(sampler);
        const result = census(mesh);
        expect(result.boundary).toBe(0);
        expect(result.nonManifold).toBe(0);
        expect(Math.abs(result.volume - bracketVolume) / bracketVolume).toBeLessThan(1e-3);
        // The bore is brass, the body anodised: the module's material reached the vertices.
        const metallic = mesh.roughnessMetallic.filter((_, index) => index % 2 === 1);
        expect(metallic.some((value) => value > 0.99)).toBe(true);
        expect(metallic.some((value) => value < 0.01)).toBe(true);
        const again = await extractFieldMesh(sampler);
        expect(Buffer.from(again.positions.buffer).equals(Buffer.from(mesh.positions.buffer))).toBe(true);
      } finally {
        sampler.destroy();
      }
    },
  );

  it.each([
    ['no WebGPU', undefined],
    ['no adapter', { requestAdapter: async () => undefined }],
  ] as const)('refuses with GPU_UNAVAILABLE when the host has %s', async (_name, host) => {
    const grid = planFieldGrid(sphere.bounds, { cells: 4 });
    const refused = createFieldGpuSampler(sphere, {
      grid,
      ...(host ? { gpu: host } : {}),
    });
    await expect(refused).rejects.toBeInstanceOf(FieldGpuError);
    await expect(refused).rejects.toMatchObject({ code: 'GPU_UNAVAILABLE' });
  });

  it('refuses with GPU_FAILED a module that a compute stage cannot run', async () => {
    const derivative = program({
      code: 'fn m_field(p: vec3f) -> f32 { return length(p) - 10.0 + dpdx(p.x); }',
    });
    const refused = createFieldGpuSampler(derivative, {
      gpu,
      grid: planFieldGrid(derivative.bounds, { cells: 4 }),
    });
    await expect(refused).rejects.toBeInstanceOf(FieldGpuError);
    await expect(refused).rejects.toMatchObject({ code: 'GPU_FAILED' });
  });

  it('stops between passes when aborted', async () => {
    const controller = new AbortController();
    const sampler = await createFieldGpuSampler(sphere, {
      gpu,
      grid: planFieldGrid(sphere.bounds, { cells: 4 }),
      signal: controller.signal,
    });
    controller.abort();
    await expect(sampler.gradients(Float32Array.of(1, 0, 0))).rejects.toThrow();
    sampler.destroy();
  });
});
