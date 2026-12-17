// @vitest-environment node
import { createFieldProgram } from '@taucad/field-core';
import { FieldGpuError } from '@taucad/field-core/gpu';
import type { FieldGpu } from '@taucad/field-core/gpu';
import { createTestGeometry } from '@taucad/runtime-testing';
import { asKnownArtifact } from '@taucad/runtime/types';
import { defineRuntime } from '@taucad/runtime/worker';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { WgslFieldSamplerOpener, WgslMeshJob } from '#index.js';
import { createWgslKernel } from '#index.js';
import { meshField } from '#mesh.js';
import { createWgslMeshSampler } from '#mesh-sampler.js';

// A host's own field sampler (`openFieldSampler`): Tau Desktop's kernel utility, which has no WebGPU, opens each job
// on a window's GPU. These rows replace that GPU with a CPU sphere, so they need no adapter.

const sphereModel = `
const bounds_min = vec3f(-12.0, -12.0, -12.0);
const bounds_max = vec3f(12.0, 12.0, 12.0);

fn field(p: vec3f) -> f32 {
  return length(p) - 10.0;
}
`;

const program = createFieldProgram({
  code: 'fn m_field(p: vec3f) -> f32 { return length(p) - 10.0; }',
  entries: { field: 'm_field' },
  uniforms: [],
  bounds: { min: [-12, -12, -12], max: [12, 12, 12], quality: 'proven' },
  part: { id: 'part', name: 'Part' },
});
const envelope = JSON.stringify(program);
const grid = { origin: [-12, -12, -12], cell: 6, nodes: [5, 5, 5] } as const;

/** A sphere of radius 10 sampled on the CPU, counting how often the kernel destroys each job. */
const createSphereHost = (overrides: Readonly<{ gradients?: Error; values?: Float32Array }> = {}) => {
  const destroyed: number[] = [];
  const open = vi.fn<WgslFieldSamplerOpener>(async (_program, { grid: jobGrid, signal }: WgslMeshJob) => {
    signal?.throwIfAborted();
    const [nx, ny, nz] = jobGrid.nodes;
    const values = new Float32Array(nx * ny * nz);
    for (let index = 0; index < values.length; index += 1) {
      const x = jobGrid.origin[0] + (index % nx) * jobGrid.cell;
      const y = jobGrid.origin[1] + (Math.floor(index / nx) % ny) * jobGrid.cell;
      const z = jobGrid.origin[2] + Math.floor(index / (nx * ny)) * jobGrid.cell;
      values[index] = Math.hypot(x, y, z) - 10;
    }
    const job = destroyed.push(0) - 1;
    return {
      api: 'webgpu',
      sampler: {
        grid: jobGrid,
        values: overrides.values ?? values,
        time: 0,
        adapter: 'test double (CPU sphere)',
        gradients: async (points) => {
          const failure = overrides.gradients;
          if (failure !== undefined) {
            throw failure;
          }
          const out = new Float32Array(points.length);
          for (let point = 0; point < points.length; point += 3) {
            const length = Math.hypot(points[point]!, points[point + 1]!, points[point + 2]!) || 1;
            out[point] = points[point]! / length;
            out[point + 1] = points[point + 1]! / length;
            out[point + 2] = points[point + 2]! / length;
          }
          return out;
        },
        materials: async (points) => new Float32Array((points.length / 3) * 5).fill(0.5),
        destroy: () => {
          destroyed[job]! += 1;
        },
      },
    };
  });
  return { open, destroyed };
};

/** A WebGPU entry object that records whether anything asked it for an adapter. */
const spyGpu = () => ({
  requestAdapter: vi.fn<FieldGpu['requestAdapter']>(async () => undefined),
});

describe('createWgslMeshSampler with a host sampler', () => {
  it('opens the job on the host sampler alone, never on the local GPU or WebGL2', async () => {
    const host = createSphereHost();
    const gpu = spyGpu();
    const webgl2 = vi.fn();

    const { api, sampler } = await createWgslMeshSampler(program, {
      grid,
      gpu,
      webgl2,
      openFieldSampler: host.open,
    });

    expect(api).toBe('webgpu');
    expect(sampler.adapter).toBe('test double (CPU sphere)');
    expect(host.open).toHaveBeenCalledExactlyOnceWith(program, { grid });
    expect(gpu.requestAdapter).not.toHaveBeenCalled();
    expect(webgl2).not.toHaveBeenCalled();
  });

  it("keeps the host's refusal when it cannot sample, without trying a local route", async () => {
    const gpu = spyGpu();
    const webgl2 = vi.fn();
    const refusal = new FieldGpuError('GPU_UNAVAILABLE', 'no Tau window is open to sample this field.');

    const result = createWgslMeshSampler(program, {
      grid,
      gpu,
      webgl2,
      openFieldSampler: async () => {
        throw refusal;
      },
    });

    await expect(result).rejects.toBe(refusal);
    expect(gpu.requestAdapter).not.toHaveBeenCalled();
    expect(webgl2).not.toHaveBeenCalled();
  });

  it('reports a plain error from the host as GPU_FAILED with its message', async () => {
    const cause = new Error('the window answered out of order.');

    const result = createWgslMeshSampler(program, {
      grid,
      openFieldSampler: async () => {
        throw cause;
      },
    });

    await expect(result).rejects.toBeInstanceOf(FieldGpuError);
    await expect(result).rejects.toMatchObject({
      code: 'GPU_FAILED',
      message: cause.message,
      cause,
    });
  });

  it("reports a host point pass's plain error as GPU_FAILED", async () => {
    const host = createSphereHost({
      gradients: new Error('the device was lost.'),
    });
    const { sampler } = await createWgslMeshSampler(program, {
      grid,
      openFieldSampler: host.open,
    });

    const result = sampler.gradients(new Float32Array(3));

    await expect(result).rejects.toMatchObject({
      code: 'GPU_FAILED',
      message: 'the device was lost.',
    });
  });

  it("rejects with the signal's reason once the job is aborted, whatever the host threw", async () => {
    const controller = new AbortController();
    const reason = new DOMException('superseded', 'AbortError');

    const result = createWgslMeshSampler(program, {
      grid,
      signal: controller.signal,
      openFieldSampler: async () => {
        controller.abort(reason);
        throw new Error('the port closed.');
      },
    });

    await expect(result).rejects.toBe(reason);
  });
});

describe('meshField with a host sampler', () => {
  it('destroys the job exactly once after a mesh', async () => {
    const host = createSphereHost();

    const meshed = await meshField(envelope, {
      cells: 8,
      openFieldSampler: host.open,
    });

    expect(meshed.mesh.indices.length).toBeGreaterThan(0);
    expect(meshed.adapter).toBe('test double (CPU sphere)');
    expect(host.destroyed).toEqual([1]);
  });

  it('destroys the job exactly once when a point pass fails', async () => {
    const host = createSphereHost({
      gradients: new Error('the device was lost.'),
    });

    await expect(meshField(envelope, { cells: 8, openFieldSampler: host.open })).rejects.toMatchObject({
      issues: [
        {
          code: 'GPU_FAILED',
          message: 'The GPU could not mesh this field: the device was lost.',
        },
      ],
    });
    expect(host.destroyed).toEqual([1]);
  });

  it('destroys the job exactly once when the host answers values of the wrong length', async () => {
    const host = createSphereHost({ values: new Float32Array(3) });

    await expect(meshField(envelope, { cells: 8, openFieldSampler: host.open })).rejects.toThrow(TypeError);
    expect(host.destroyed).toEqual([1]);
  });

  it("rejects with the signal's reason and destroys a job the host opened after the abort", async () => {
    const host = createSphereHost();
    const controller = new AbortController();
    const reason = new DOMException('superseded', 'AbortError');
    const late: WgslFieldSamplerOpener = async (input, job) => {
      // A host that ignores the signal: the job opens after the operation was cancelled.
      const opened = await host.open(input, { grid: job.grid });
      controller.abort(reason);
      return opened;
    };

    await expect(
      meshField(envelope, {
        cells: 8,
        signal: controller.signal,
        openFieldSampler: late,
      }),
    ).rejects.toBe(reason);
    expect(host.destroyed).toEqual([1]);
  });

  it('names the host sampler, not a missing adapter, when it cannot sample', async () => {
    const result = meshField(envelope, {
      cells: 8,
      openFieldSampler: async () => {
        throw new FieldGpuError('GPU_UNAVAILABLE', 'no Tau window is open to sample this field.');
      },
    });

    await expect(result).rejects.toMatchObject({
      issues: [
        {
          code: 'GPU_UNAVAILABLE',
          message:
            'A field is meshed on the GPU, and the GPU this host provides could not sample it: no Tau window is open to sample this field.',
          details: { producer: 'wgsl' },
        },
      ],
    });
  });
});

describe('createWgslKernel({ openFieldSampler })', { timeout: 30_000 }, () => {
  const gpu = spyGpu();

  beforeEach(() => {
    Object.defineProperty(globalThis.navigator, 'gpu', {
      value: gpu,
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    Object.defineProperty(globalThis.navigator, 'gpu', {
      value: undefined,
      configurable: true,
      writable: true,
    });
  });

  const renderModel = async (openFieldSampler: WgslFieldSamplerOpener) =>
    createTestGeometry({
      runtime: defineRuntime({
        kernels: [
          createWgslKernel({
            compileShader: async () => [],
            openFieldSampler,
          })(),
        ],
      }),
      files: { 'model.wgsl': sphereModel },
      open: { source: { path: 'model.wgsl' } },
      view: (document) => document.view('model'),
    });

  it("draws the model view on the host's sampler and never asks navigator.gpu", async () => {
    const host = createSphereHost();

    const result = await renderModel(host.open);

    if (!result.success) {
      throw new Error(result.issues.map(({ message }) => message).join('\n'));
    }
    expect(asKnownArtifact(result.artifact)?.mimeType).toBe('model/gltf-binary');
    expect(host.open).toHaveBeenCalledOnce();
    expect(host.destroyed).toEqual([1]);
    expect(gpu.requestAdapter).not.toHaveBeenCalled();
  });

  it("refuses the model view with the host's GPU_UNAVAILABLE reason", async () => {
    const result = await renderModel(async () => {
      throw new FieldGpuError('GPU_UNAVAILABLE', 'no Tau window is open to sample this field.');
    });

    expect(result.success).toBe(false);
    expect(result.issues[0]).toMatchObject({
      code: 'GPU_UNAVAILABLE',
      message: expect.stringContaining('the GPU this host provides could not sample it') as unknown,
    });
    expect(gpu.requestAdapter).not.toHaveBeenCalled();
  });
});
