import { describe, expect, it } from 'vitest';
import type { FieldGpuSampler } from '#gpu/index.js';
import { createFieldGpuSampler } from '#gpu/index.js';
import type { FieldGrid, FieldSampler } from '#mesh/index.js';
import { extractFieldMesh, planFieldGrid } from '#mesh/index.js';
import { createFieldProgram } from '#render.js';
import {
  bracketVolume,
  census,
  largestDifference,
  loadBracket,
  loadNaga,
  loadTexturedClock,
  sphereRender,
} from '#webgl2/browser.test-support.js';
import type { FieldWebGl2Sampler } from '#webgl2/index.js';
import { FieldGpuError, createFieldWebGl2Sampler, fieldNeedsWebGpuMessage } from '#webgl2/index.js';

// Headless Chromium: WebGL2 runs through ANGLE on SwiftShader and WebGPU through Dawn on SwiftShader, both software.
// The rows compare the WebGL2 sampler with the WebGPU sampler in the same page and with analytic fields. They say
// nothing about precision on real GL drivers, which this suite cannot reach.

type Program = ReturnType<typeof createFieldProgram>;

const withSamplers = async <T>(
  program: Program,
  grid: FieldGrid,
  use: (gl: FieldWebGl2Sampler, gpu: FieldGpuSampler) => Promise<T>,
): Promise<T> => {
  const gl = await createFieldWebGl2Sampler(program, {
    grid,
    naga: await loadNaga(),
  });
  const gpu = await createFieldGpuSampler(program, { grid });
  try {
    return await use(gl, gpu);
  } finally {
    gl.destroy();
    gpu.destroy();
  }
};

const node = (grid: FieldGrid, index: number): [number, number, number] => {
  const [nx, ny] = grid.nodes;
  return [
    grid.origin[0] + grid.cell * (index % nx),
    grid.origin[1] + grid.cell * (Math.floor(index / nx) % ny),
    grid.origin[2] + grid.cell * Math.floor(index / (nx * ny)),
  ];
};

/** Points near the surface: the midpoints of the grid edges whose ends differ in sign. */
const crossings = (sampler: FieldSampler): Float32Array => {
  const { grid, values } = sampler;
  const points: number[] = [];
  const [nx] = grid.nodes;
  for (let index = 0; index + 1 < values.length; index++) {
    if (index % nx !== nx - 1 && values[index]! < 0 !== values[index + 1]! < 0) {
      const [x, y, z] = node(grid, index);
      points.push(x + 0.5 * grid.cell, y, z);
    }
  }
  return Float32Array.from(points);
};

describe('createFieldWebGl2Sampler (WebGL2, headless Chromium)', () => {
  it('samples a sphere within f32 rounding of its analytic field and equal to the WebGPU sampler', async () => {
    const program = createFieldProgram(sphereRender);
    const grid = planFieldGrid(program.bounds, { cells: 24 });
    await withSamplers(program, grid, async (gl, gpu) => {
      const analytic = Array.from(gl.values, (_, index) => Math.hypot(...node(grid, index)) - 10);
      expect(largestDifference(gl.values, analytic)).toBeLessThan(1e-5);
      expect(largestDifference(gl.values, gpu.values)).toBeLessThan(1e-5);
    });
  });

  it('tiles many z-slices per draw and gives the same grid as one slice per draw', async () => {
    const program = createFieldProgram(sphereRender);
    const grid = planFieldGrid(program.bounds, { cells: 20 });
    const naga = await loadNaga();
    const tiled = await createFieldWebGl2Sampler(program, { grid, naga });
    const single = await createFieldWebGl2Sampler(program, {
      grid,
      naga,
      slabBytes: 16 * grid.nodes[0] * grid.nodes[1],
    });
    try {
      expect(largestDifference(tiled.values, single.values)).toBe(0);
    } finally {
      tiled.destroy();
      single.destroy();
    }
  });

  it("matches the WebGPU sampler on the bracket's grid, gradients and materials within 1e-4", async () => {
    const program = await loadBracket();
    const grid = planFieldGrid(program.bounds, { cells: 48 });
    await withSamplers(program, grid, async (gl, gpu) => {
      // Bit-equal on SwiftShader, as S-09 found; the tolerance is for drivers that round differently.
      expect(largestDifference(gl.values, gpu.values)).toBeLessThan(1e-4);
      const points = crossings(gpu);
      expect(points.length).toBeGreaterThan(300);
      expect(largestDifference(await gl.gradients(points), await gpu.gradients(points))).toBeLessThan(1e-4);
      const materials = await gl.materials(points);
      expect(materials.length).toBe((5 * points.length) / 3);
      expect(largestDifference(materials, await gpu.materials(points))).toBeLessThan(1e-4);
    });
  });

  it('meshes the sharp bracket through the CPU mesher, closed and 2-manifold, within 0.1% of its volume', async () => {
    const program = await loadBracket();
    const grid = planFieldGrid(program.bounds, { cells: 64 });
    await withSamplers(program, grid, async (gl, gpu) => {
      const mesh = await extractFieldMesh(gl);
      const result = census(mesh);
      expect(result.boundary).toBe(0);
      expect(result.nonManifold).toBe(0);
      expect(Math.abs(result.volume - bracketVolume) / bracketVolume).toBeLessThan(1e-3);
      const metallic = mesh.roughnessMetallic.filter((_, index) => index % 2 === 1);
      expect(metallic.some((value) => value > 0.99)).toBe(true);
      expect(metallic.some((value) => value < 0.01)).toBe(true);
      // Same extractor, samples equal within rounding: the same topology as the WebGPU mesh.
      const reference = await extractFieldMesh(gpu);
      expect(mesh.indices.length).toBe(reference.indices.length);
    });
  });

  it('binds textures as translated samplers and the clock at time.default unless named', async () => {
    const program = await loadTexturedClock();
    const grid = planFieldGrid(program.bounds, { cells: 32 });
    const naga = await loadNaga();
    await withSamplers(program, grid, async (gl, gpu) => {
      expect(gl.time).toBe(0);
      // Linear filtering of 8-bit texels may differ by a fraction of a 1/256 step between samplers; on SwiftShader
      // the grid was bit-equal.
      expect(largestDifference(gl.values, gpu.values)).toBeLessThan(1e-3);
      const points = crossings(gpu);
      expect(points.length).toBeGreaterThan(100);
      expect(largestDifference(await gl.materials(points), await gpu.materials(points))).toBeLessThan(1e-3);
    });
    const later = await createFieldWebGl2Sampler(program, {
      grid,
      naga,
      time: 3,
    });
    const laterGpu = await createFieldGpuSampler(program, { grid, time: 3 });
    try {
      expect(later.time).toBe(3);
      expect(largestDifference(later.values, laterGpu.values)).toBeLessThan(1e-3);
      const atDefault = await createFieldWebGl2Sampler(program, { grid, naga });
      expect(largestDifference(later.values, atDefault.values)).toBeGreaterThan(0.01);
      atDefault.destroy();
    } finally {
      later.destroy();
      laterGpu.destroy();
    }
  });

  it('runs inside a dedicated worker on an OffscreenCanvas and gives the page the same samples', async () => {
    const worker = new Worker(new URL('sampler.worker.test-support.ts', import.meta.url), { type: 'module' });
    try {
      const result = await new Promise<Record<string, unknown>>((resolve, reject) => {
        worker.addEventListener('message', (event: MessageEvent<Record<string, unknown>>) => {
          resolve(event.data);
        });
        worker.addEventListener('error', (event) => {
          reject(new Error(event.message));
        });
        worker.postMessage('run');
      });
      expect(result).toMatchObject({
        ok: true,
        inWorker: true,
        census: { boundary: 0, nonManifold: 0 },
      });
      expect(result['triangles']).toBeGreaterThan(100);
      const program = createFieldProgram(sphereRender);
      const page = await createFieldWebGl2Sampler(program, {
        grid: planFieldGrid(program.bounds, { cells: 24 }),
        naga: await loadNaga(),
      });
      expect(largestDifference(page.values, result['values'] as Float32Array)).toBe(0);
      page.destroy();
    } finally {
      worker.terminate();
    }
  });

  it('says the field needs WebGPU where no WebGL2 context or no float render target exists', async () => {
    const program = createFieldProgram(sphereRender);
    const grid = planFieldGrid(program.bounds, { cells: 4 });
    const naga = await loadNaga();
    const noContext = createFieldWebGl2Sampler(program, {
      grid,
      naga,
      target: { getContext: () => undefined },
    });
    await expect(noContext).rejects.toMatchObject({ code: 'GPU_UNAVAILABLE' });
    await expect(noContext).rejects.toThrow(fieldNeedsWebGpuMessage);

    const real = new OffscreenCanvas(1, 1).getContext('webgl2')!;
    const noFloat = new Proxy(real, {
      get: (context, key) =>
        key === 'getExtension'
          ? (name: string): unknown => (name === 'EXT_color_buffer_float' ? undefined : context.getExtension(name))
          : (Reflect.get(context, key) as unknown),
    });
    const refused = createFieldWebGl2Sampler(program, {
      grid,
      naga,
      target: noFloat,
    });
    await expect(refused).rejects.toBeInstanceOf(FieldGpuError);
    await expect(refused).rejects.toMatchObject({
      code: 'GPU_UNAVAILABLE',
      message: fieldNeedsWebGpuMessage,
    });
  });

  it('refuses with GPU_FAILED a module naga cannot translate, and stops when aborted', async () => {
    const naga = await loadNaga();
    const broken = createFieldProgram({
      ...sphereRender,
      code: 'fn m_field(p: vec3f) -> f32 { return nope; }',
    });
    const grid = planFieldGrid(broken.bounds, { cells: 4 });
    await expect(createFieldWebGl2Sampler(broken, { grid, naga })).rejects.toMatchObject({ code: 'GPU_FAILED' });

    const controller = new AbortController();
    controller.abort();
    await expect(
      createFieldWebGl2Sampler(createFieldProgram(sphereRender), {
        grid,
        naga,
        signal: controller.signal,
      }),
    ).rejects.toThrow();
  });
});
