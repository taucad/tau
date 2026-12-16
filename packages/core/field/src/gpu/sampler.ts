// oxlint-disable-next-line typescript/triple-slash-reference -- `@webgpu/types` is a global script with no module to import: a workspace consumer compiles this file from source under its own `types`, and the reference gives it the WebGPU globals. Built declarations do not carry it.
/// <reference types="@webgpu/types" />
import type { FieldProgram, FieldTexture, FieldUniformValue } from '#field-program.js';
import { fieldTexelBytes } from '#field-program.js';
import type { FieldGpu } from '#gpu/device.js';
import { FieldGpuError, defaultFieldGpu, holdFieldGpuDevice } from '#gpu/device.js';
import { createFieldMeshShader, meshGroup, meshUniformBytes } from '#gpu/mesh-glue.js';
import type { FieldSampler } from '#mesh/extract.js';
import type { FieldGrid } from '#mesh/grid.js';
import { checkFieldGridNodes } from '#mesh/grid.js';
import { decodeFieldTexels } from '#texels.js';
import { writeFieldUniforms } from '#uniforms.js';

/** Options of {@link createFieldGpuSampler}. @public */
export type FieldGpuSamplerOptions = Readonly<{
  /** The grid to sample, from `planFieldGrid`. */
  grid: FieldGrid;
  /** WebGPU entry object: `navigator.gpu` by default; in Node, Dawn's `create([])` from the `webgpu` package. */
  gpu?: FieldGpu;
  /** Slot values, keyed by slot name; the artifact's own by default. */
  values?: Readonly<Record<string, FieldUniformValue>>;
  /** Clock value in seconds for a clocked module; `time.default` unless named (contract rule 11). */
  time?: number;
  /** Bytes of one slab's storage buffer for grid sampling, 32 MiB by default. */
  slabBytes?: number;
  /** Stops the grid pass between slabs, and each point pass before it starts. */
  signal?: AbortSignal;
}>;

/**
 * The GPU half of a mesher job, for `extractFieldMesh`. Holds GPU buffers and textures until {@link destroy}; the
 * device is the process's and stays.
 * @public
 */
export type FieldGpuSampler = FieldSampler &
  Readonly<{
    /** Clock value the passes used, in seconds; 0 for a module with no clock. */
    time: number;
    /** Vendor, architecture and description of the adapter that sampled; determinism is per adapter. */
    adapter: string;
    /** Releases the job's GPU buffers and textures. */
    destroy: () => void;
  }>;

// WebGPU's flag values, so the package reads no host globals (Dawn in Node defines none until asked). Each flag is
// one bit, so a sum is their union.
const usage = {
  mapRead: 0x1,
  copySrc: 0x4,
  copyDst: 0x8,
  uniform: 0x40,
  storage: 0x80,
};
const textureUsage = { copyDst: 0x2, textureBinding: 0x4 };
const computeStage = 0x4;
const mapRead = 0x1;

/** Points per dispatch of a point pass: 16,384 workgroups of 64, under every device's 65,535. */
const pointsPerDispatch = 1_048_576;
/** Byte size of the glue's `tau_View` and the offset of its `time` member. */
const viewBytes = 128;
const viewTimeOffset = 112;

const roundUp16 = (bytes: number): number => Math.max(16, Math.ceil(bytes / 16) * 16);

const addressModes = {
  repeat: 'repeat',
  mirror: 'mirror-repeat',
  clamp: 'clamp-to-edge',
} as const;

const describe = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * Samples a field on the GPU for the CPU mesher: runs `module.code` with the contract glue in three compute entries
 * (the grid, gradients at points, materials at points), with the slot block, the clock and every texture bound in
 * every pass. Resolves once the grid pass has filled `values`. The module's `material` entry always gives the
 * colour; Tau's default grey is used only when the module has none.
 *
 * Throws {@link FieldGpuError} `GPU_UNAVAILABLE` when the host has no WebGPU, no adapter or no device, and
 * `GPU_FAILED` when the device refuses the shader or loses itself during the job; `FieldMeshError` above the node
 * ceiling.
 * @public
 */
export async function createFieldGpuSampler(
  program: FieldProgram,
  options: FieldGpuSamplerOptions,
): Promise<FieldGpuSampler> {
  const { grid, signal, slabBytes = 33_554_432 } = options;
  const nodes = checkFieldGridNodes(grid.nodes);
  const time = options.time ?? program.time?.default ?? 0;
  if (!Number.isFinite(time)) {
    throw new RangeError(`time must be finite, got ${String(time)}`);
  }
  signal?.throwIfAborted();
  const { device, label } = await holdFieldGpuDevice(options.gpu ?? defaultFieldGpu());
  const owned: Array<{ destroy: () => void }> = [];
  const own = <T extends { destroy: () => void }>(resource: T): T => {
    owned.push(resource);
    return resource;
  };
  const destroy = (): void => {
    for (const resource of owned.splice(0)) {
      resource.destroy();
    }
  };

  try {
    // Group 0: slots (only when the module has some) and the view block with the clock.
    const hasSlots = program.uniforms.members.length > 0;
    const group0Entries: GPUBindGroupLayoutEntry[] = [
      { binding: 1, visibility: computeStage, buffer: { type: 'uniform' } },
    ];
    if (hasSlots) {
      group0Entries.unshift({
        binding: 0,
        visibility: computeStage,
        buffer: { type: 'uniform' },
      });
    }
    const group0Layout = device.createBindGroupLayout({
      entries: group0Entries,
    });
    const group1Layout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: computeStage, buffer: { type: 'uniform' } },
        {
          binding: 1,
          visibility: computeStage,
          buffer: { type: 'read-only-storage' },
        },
        { binding: 2, visibility: computeStage, buffer: { type: 'storage' } },
      ],
    });
    const textures = program.textures ?? [];
    const group2Layout =
      textures.length > 0
        ? device.createBindGroupLayout({
            entries: textures.flatMap((texture, index): GPUBindGroupLayoutEntry[] => [
              {
                binding: 2 * index,
                visibility: computeStage,
                texture: {
                  sampleType: 'float',
                  viewDimension: texture.dimension,
                },
              },
              {
                binding: 2 * index + 1,
                visibility: computeStage,
                sampler: { type: 'filtering' },
              },
            ]),
          })
        : undefined;

    const params = own(
      device.createBuffer({
        size: roundUp16(program.uniforms.byteLength),
        usage: usage.uniform + usage.copyDst,
      }),
    );
    if (hasSlots) {
      device.queue.writeBuffer(params, 0, writeFieldUniforms(program, options.values ?? program.uniforms.values));
    }
    const view = new ArrayBuffer(viewBytes);
    const viewFloats = new Float32Array(view);
    viewFloats.set(program.bounds.min, 20);
    viewFloats.set(program.bounds.max, 24);
    new DataView(view).setFloat32(viewTimeOffset, time, true);
    const viewBuffer = own(
      device.createBuffer({
        size: viewBytes,
        usage: usage.uniform + usage.copyDst,
      }),
    );
    device.queue.writeBuffer(viewBuffer, 0, view);
    const group0 = device.createBindGroup({
      layout: group0Layout,
      entries: [
        ...(hasSlots ? [{ binding: 0, resource: { buffer: params } }] : []),
        { binding: 1, resource: { buffer: viewBuffer } },
      ],
    });
    const group2 = group2Layout
      ? device.createBindGroup({
          layout: group2Layout,
          entries: textures.flatMap((texture, index) => [
            {
              binding: 2 * index,
              resource: uploadTexture(device, texture, own).createView(),
            },
            {
              binding: 2 * index + 1,
              resource: createSampler(device, texture),
            },
          ]),
        })
      : undefined;

    const layout = device.createPipelineLayout({
      bindGroupLayouts: group2Layout ? [group0Layout, group1Layout, group2Layout] : [group0Layout, group1Layout],
    });
    device.pushErrorScope('validation');
    const module = device.createShaderModule({
      code: createFieldMeshShader(program),
      label: `tau-field-mesh:${program.module.hash.slice(7, 19)}`,
    });
    const moduleError = await device.popErrorScope();
    if (moduleError) {
      const info = await module.getCompilationInfo();
      const first = info.messages.find((message) => message.type === 'error');
      throw new FieldGpuError(
        'GPU_FAILED',
        `The GPU refused the field shader: ${first ? `line ${String(first.lineNum)}: ${first.message}` : moduleError.message}`,
      );
    }
    const createPipeline = async (entryPoint: string): Promise<GPUComputePipeline> => {
      try {
        return await device.createComputePipelineAsync({
          layout,
          compute: { module, entryPoint },
        });
      } catch (error) {
        throw new FieldGpuError('GPU_FAILED', `The GPU refused the ${entryPoint} pass: ${describe(error)}`, {
          cause: error,
        });
      }
    };
    const pipelines = new Map<string, Promise<GPUComputePipeline>>();
    const pipeline = async (entryPoint: string): Promise<GPUComputePipeline> => {
      const created = pipelines.get(entryPoint) ?? createPipeline(entryPoint);
      pipelines.set(entryPoint, created);
      return created;
    };

    const meshUniform = own(
      device.createBuffer({
        size: meshUniformBytes,
        usage: usage.uniform + usage.copyDst,
      }),
    );
    const writeMesh = (z0: number, count: number): void => {
      const bytes = new ArrayBuffer(meshUniformBytes);
      const floats = new Float32Array(bytes);
      const words = new Uint32Array(bytes);
      floats.set(grid.origin, 0);
      floats[3] = grid.cell;
      words.set(grid.nodes, 4);
      words[7] = z0;
      words[8] = count;
      floats[9] = grid.cell * 0.01;
      device.queue.writeBuffer(meshUniform, 0, bytes);
    };

    type Pass = Readonly<{
      entryPoint: string;
      input: GPUBuffer;
      output: GPUBuffer;
      outputBytes: number;
      workgroups: readonly [number, number, number];
    }>;
    const run = async ({ entryPoint, input, output, outputBytes, workgroups }: Pass): Promise<Float32Array> => {
      const group1 = device.createBindGroup({
        layout: group1Layout,
        entries: [
          { binding: 0, resource: { buffer: meshUniform } },
          { binding: 1, resource: { buffer: input } },
          { binding: 2, resource: { buffer: output } },
        ],
      });
      const read = device.createBuffer({
        size: roundUp16(outputBytes),
        usage: usage.copyDst + usage.mapRead,
      });
      try {
        device.pushErrorScope('validation');
        const encoder = device.createCommandEncoder();
        const pass = encoder.beginComputePass();
        pass.setPipeline(await pipeline(entryPoint));
        pass.setBindGroup(0, group0);
        pass.setBindGroup(meshGroup, group1);
        if (group2) {
          pass.setBindGroup(2, group2);
        }
        pass.dispatchWorkgroups(...workgroups);
        pass.end();
        encoder.copyBufferToBuffer(output, 0, read, 0, roundUp16(outputBytes));
        device.queue.submit([encoder.finish()]);
        const error = await device.popErrorScope();
        if (error) {
          throw new FieldGpuError('GPU_FAILED', `The ${entryPoint} pass failed: ${error.message}`);
        }
        try {
          await read.mapAsync(mapRead);
        } catch (mapError) {
          throw new FieldGpuError('GPU_FAILED', `The ${entryPoint} pass lost the device: ${describe(mapError)}`, {
            cause: mapError,
          });
        }
        return Float32Array.from(new Float32Array(read.getMappedRange(0, outputBytes)));
      } finally {
        read.destroy();
      }
    };

    // The grid, one slab of z-slices per dispatch, x fastest.
    const [nx, ny, nz] = grid.nodes;
    const slice = nx * ny;
    const slab = Math.max(1, Math.min(nz, Math.floor(slabBytes / (4 * slice))));
    const values = new Float32Array(nodes);
    const slabBuffer = device.createBuffer({
      size: roundUp16(4 * slice * slab),
      usage: usage.storage + usage.copySrc,
    });
    const noPoints = device.createBuffer({ size: 16, usage: usage.storage });
    try {
      for (let z0 = 0; z0 < nz; z0 += slab) {
        signal?.throwIfAborted();
        const depth = Math.min(slab, nz - z0);
        writeMesh(z0, 0);
        values.set(
          // oxlint-disable-next-line no-await-in-loop -- one slab at a time bounds the job's GPU memory to one slab
          await run({
            entryPoint: 'tau_mesh_sample',
            input: noPoints,
            output: slabBuffer,
            outputBytes: 4 * slice * depth,
            workgroups: [Math.ceil(nx / 8), Math.ceil(ny / 8), depth],
          }),
          slice * z0,
        );
      }
    } finally {
      slabBuffer.destroy();
      noPoints.destroy();
    }

    // Point passes run one at a time, in chunks of `pointsPerDispatch`.
    let queue = Promise.resolve();
    const points =
      (entryPoint: string, width: number) =>
      async (input: Float32Array): Promise<Float32Array> => {
        const previous = queue;
        let release = (): void => undefined;
        queue = new Promise((resolve) => {
          release = resolve;
        });
        await previous;
        try {
          signal?.throwIfAborted();
          if (!(input instanceof Float32Array) || input.length % 3 !== 0) {
            throw new TypeError('points must be a Float32Array of xyz triples');
          }
          const count = input.length / 3;
          const out = new Float32Array(width * count);
          for (let first = 0; first < count; first += pointsPerDispatch) {
            const chunk = Math.min(pointsPerDispatch, count - first);
            const pointBuffer = device.createBuffer({
              size: roundUp16(12 * chunk),
              usage: usage.storage + usage.copyDst,
            });
            const outBuffer = device.createBuffer({
              size: roundUp16(4 * width * chunk),
              usage: usage.storage + usage.copySrc,
            });
            try {
              device.queue.writeBuffer(
                pointBuffer,
                0,
                Float32Array.from(input.subarray(3 * first, 3 * (first + chunk))),
              );
              writeMesh(0, chunk);
              out.set(
                // oxlint-disable-next-line no-await-in-loop -- one chunk at a time bounds the pass's GPU memory
                await run({
                  entryPoint,
                  input: pointBuffer,
                  output: outBuffer,
                  outputBytes: 4 * width * chunk,
                  workgroups: [Math.ceil(chunk / 64), 1, 1],
                }),
                width * first,
              );
            } finally {
              pointBuffer.destroy();
              outBuffer.destroy();
            }
          }
          return out;
        } finally {
          release();
        }
      };

    return {
      grid,
      values,
      time: program.time ? time : 0,
      adapter: label,
      gradients: points('tau_mesh_gradient', 3),
      materials: points('tau_mesh_material', 5),
      destroy,
    };
  } catch (error) {
    destroy();
    throw error;
  }
}

function uploadTexture(
  device: GPUDevice,
  texture: FieldTexture,
  own: <T extends { destroy: () => void }>(resource: T) => T,
): GPUTexture {
  const [width, height, depth] = texture.size;
  const gpuTexture = own(
    device.createTexture({
      dimension: texture.dimension,
      format: texture.format,
      size: { width, height, depthOrArrayLayers: depth },
      usage: textureUsage.textureBinding + textureUsage.copyDst,
    }),
  );
  device.queue.writeTexture(
    { texture: gpuTexture },
    decodeFieldTexels(texture),
    {
      bytesPerRow: width * fieldTexelBytes[texture.format],
      rowsPerImage: height,
    },
    { width, height, depthOrArrayLayers: depth },
  );
  return gpuTexture;
}

function createSampler(device: GPUDevice, texture: FieldTexture): GPUSampler {
  const mode = addressModes[texture.address];
  return device.createSampler({
    addressModeU: mode,
    addressModeV: mode,
    addressModeW: mode,
    magFilter: texture.filter,
    minFilter: texture.filter,
  });
}
