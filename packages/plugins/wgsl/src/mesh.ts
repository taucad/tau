import { parseFieldProgram } from '@taucad/field-core';
import { FieldGpuError } from '@taucad/field-core/gpu';
import { FieldMeshError, extractFieldMesh, planFieldGrid } from '@taucad/field-core/mesh';
import type { FieldMesh } from '@taucad/field-core/mesh';
import {
  createEmptyGlb,
  transformNormalArray,
  transformVectorArrayChecked,
  writeGlb,
  writeGltfJson,
} from '@taucad/geometry-core';
import type { GeometryOutputTransformOptions, GlbInput } from '@taucad/geometry-core';
import type { KernelIssue } from '@taucad/runtime/kernel';

import { createWgslMeshSampler } from '#mesh-sampler.js';
import type { WgslFieldSamplerOpener, WgslWebGl2SamplerOpener } from '#mesh-sampler.js';

/**
 * Cells along the longest side of the box (blueprint section 4.6): 128 for the `model` view, 256 for an export.
 * Fixed, so the same field gives the same mesh on one adapter.
 */
export const fieldMeshCells = { view: 128, export: 256 } as const;

/** A refusal the runtime reports with its issues (`RESOURCE_LIMIT`, `GPU_UNAVAILABLE`, `GPU_FAILED`). */
export class WgslMeshError extends Error {
  public readonly issues: KernelIssue[];

  public constructor(issues: readonly KernelIssue[]) {
    super(issues.map((issue) => issue.message).join('; '));
    this.issues = [...issues];
  }
}

const issue = (code: KernelIssue['code'], message: string): KernelIssue => ({
  message,
  code,
  type: 'runtime',
  severity: 'error',
  details: { producer: 'wgsl' },
});

/**
 * Why no GPU could sample: the host's own sampler when it injected one, otherwise the adapters this process lacks.
 *
 * @param hosted - Whether the kernel samples through a host's sampler.
 * @param reason - The sampler's reason.
 * @returns The issue message.
 */
const unavailableMessage = (hosted: boolean, reason: string): string =>
  hosted
    ? `A field is meshed on the GPU, and the GPU this host provides could not sample it: ${reason}`
    : `A field is meshed on the GPU, and this host has neither a WebGPU adapter nor a WebGL2 float render target: ${reason}`;

/**
 * The mesher's own refusals as kernel issues; anything else is rethrown.
 *
 * @param error - What the mesher threw.
 * @param hosted - Whether the kernel samples through a host's sampler.
 * @returns Never; it throws.
 */
const refusal = (error: unknown, hosted: boolean): never => {
  if (error instanceof FieldGpuError) {
    throw new WgslMeshError([
      issue(
        error.code,
        error.code === 'GPU_UNAVAILABLE'
          ? unavailableMessage(hosted, error.message)
          : `The GPU could not mesh this field: ${error.message}`,
      ),
    ]);
  }
  if (error instanceof FieldMeshError) {
    throw new WgslMeshError(
      error.issues.map((item) =>
        issue(
          'RESOURCE_LIMIT',
          `The field mesh is over the mesher's ceiling (${item.path}): ${item.message}. Tighten bounds_min and bounds_max.`,
        ),
      ),
    );
  }
  throw error;
};

/**
 * Mesher arrays may carry a material outside [0, 1] (an HDR colour); the file formats take [0, 1].
 *
 * @param values - Colour or roughness and metallic per vertex.
 * @returns The values clamped to [0, 1].
 */
const clampUnit = (values: Float32Array): Float32Array<ArrayBuffer> =>
  Float32Array.from(values, (value) => (value > 0 ? Math.min(value, 1) : 0));

/**
 * Meshes a field envelope: the GPU (the host's sampler when the kernel was given one; otherwise WebGPU, or the WebGL2
 * fallback where WebGPU has no adapter and the kernel has one) samples it on the grid rule's cells inside its bounds
 * with its own slot values, every texture bound and the clock at `time.default`; the CPU extracts a closed, 2-manifold surface by dual
 * contouring and bakes the module's `material` (Tau's grey only when it has none) into each vertex.
 *
 * @param content - The field envelope's JSON text, the kernel's handle.
 * @param options - Cells along the longest side of the box, the operation's signal, and the host's sampler or the
 * WebGL2 fallback, if any.
 * @returns The mesh with its part name, grid, adapter and clock value.
 */
export const meshField = async (
  content: string,
  options: Readonly<{
    cells: number;
    signal?: AbortSignal;
    webgl2?: WgslWebGl2SamplerOpener;
    openFieldSampler?: WgslFieldSamplerOpener;
  }>,
): Promise<
  Readonly<{
    mesh: FieldMesh;
    name: string;
    cells: number;
    cell: number;
    api: 'webgpu' | 'webgl2';
    adapter: string;
    time: number;
  }>
> => {
  const program = parseFieldProgram(content);
  try {
    const grid = planFieldGrid(program.bounds, { cells: options.cells });
    // The host's sampler alone when it injected one; otherwise WebGPU where the host has an adapter, then WebGL2
    // (blueprint WP-13); `GPU_UNAVAILABLE` only with neither.
    const { api, sampler } = await createWgslMeshSampler(program, {
      grid,
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.openFieldSampler ? { openFieldSampler: options.openFieldSampler } : {}),
      ...(options.webgl2 ? { webgl2: options.webgl2 } : {}),
    });
    try {
      const mesh = await extractFieldMesh(sampler, options.signal ? { signal: options.signal } : {});
      return {
        mesh,
        name: program.parts[0].name,
        cells: options.cells,
        cell: grid.cell,
        api,
        adapter: sampler.adapter,
        time: sampler.time,
      };
    } finally {
      sampler.destroy();
    }
  } catch (error) {
    return refusal(error, options.openFieldSampler !== undefined);
  }
};

/**
 * A meshed field as one glTF node: positions and normals from Z-up millimetres into the requested convention,
 * linear `COLOR_0` and `_TAU_ROUGHNESS_METALLIC` per vertex. The node's extras say it came from the mesh lane.
 *
 * @param meshed - What `meshField` returned.
 * @param convention - Output axes and length unit; glTF's Y-up metres by default.
 * @returns The scene, or `undefined` when the mesh has no triangles.
 */
export const fieldMeshScene = (
  meshed: Awaited<ReturnType<typeof meshField>>,
  convention: GeometryOutputTransformOptions = {},
): GlbInput | undefined => {
  const { mesh, name } = meshed;
  if (mesh.indices.length === 0) {
    return undefined;
  }
  return {
    trustedGeometry: true,
    nodes: [
      {
        name,
        extras: {
          tauFieldMesh: {
            cells: meshed.cells,
            cell: meshed.cell,
            time: meshed.time,
            api: meshed.api,
            adapter: meshed.adapter,
          },
        },
        primitives: [
          {
            mode: 4,
            positions: transformVectorArrayChecked({
              vectors: mesh.positions,
              kind: 'position',
              options: convention,
              invalidMessage: `The field mesh of ${name} has a non-finite vertex.`,
            }),
            normals: transformNormalArray(mesh.normals, convention),
            colors: clampUnit(mesh.colors),
            roughnessMetallic: clampUnit(mesh.roughnessMetallic),
            indices: mesh.indices,
            // The writer sets the base colour white under COLOR_0 and the factors to the per-vertex means.
            material: {
              doubleSided: false,
              pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0, roughnessFactor: 0.5 },
            },
          },
        ],
      },
    ],
  };
};

/**
 * The meshed field as GLB or glTF JSON bytes; a field with no surface inside its box gives the empty scene.
 *
 * @param meshed - What `meshField` returned.
 * @param format - Binary GLB or glTF JSON with the buffer embedded.
 * @param convention - Output axes and length unit.
 * @returns The file's bytes.
 */
export const writeFieldMesh = (
  meshed: Awaited<ReturnType<typeof meshField>>,
  format: 'glb' | 'gltf',
  convention: GeometryOutputTransformOptions = {},
): Uint8Array<ArrayBuffer> => {
  const scene = fieldMeshScene(meshed, convention) ?? { nodes: [] };
  if (format === 'glb') {
    return scene.nodes.length === 0 ? createEmptyGlb() : writeGlb(scene);
  }
  return writeGltfJson(scene);
};
