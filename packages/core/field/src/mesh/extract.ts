import { buildFieldContour, findFieldCrossings } from '#mesh/contour.js';
import type { FieldGrid } from '#mesh/grid.js';
import { checkFieldGridNodes } from '#mesh/grid.js';
import { splitCreases } from '#mesh/normals.js';

/**
 * The GPU half of a mesher job: the field sampled on a grid, and two point passes. The mesher computes no field
 * value itself (blueprint D-34).
 * @public
 */
export type FieldSampler = Readonly<{
  grid: FieldGrid;
  /** Field value per grid node, negative inside, in node order. */
  values: Float32Array;
  /** Field gradient (any positive scale) at each point: xyz per point in, xyz per point out. */
  gradients(points: Float32Array): Promise<Float32Array>;
  /** Material at each point: xyz per point in, five floats per point out (linear r, g, b, roughness, metallic). */
  materials(points: Float32Array): Promise<Float32Array>;
}>;

/** An indexed triangle mesh with outward winding and baked materials. @public */
export type FieldMesh = Readonly<{
  /** Position per vertex, xyz in model units. */
  positions: Float32Array;
  /** Unit normal per vertex, xyz. */
  normals: Float32Array;
  /** Linear rgb per vertex. */
  colors: Float32Array;
  /** Roughness and metallic per vertex. */
  roughnessMetallic: Float32Array;
  /** Three vertices per triangle, counter-clockwise seen from outside. */
  indices: Uint32Array;
}>;

/** Options of {@link extractFieldMesh}. @public */
export type FieldMeshOptions = Readonly<{
  /** Degrees: vertex normals split where two face normals differ by more than this, 30 by default. */
  creaseAngle?: number;
  /** Stops the job between passes. */
  signal?: AbortSignal;
}>;

const emptyMesh = (): FieldMesh => ({
  positions: new Float32Array(0),
  normals: new Float32Array(0),
  colors: new Float32Array(0),
  roughnessMetallic: new Float32Array(0),
  indices: new Uint32Array(0),
});

const expectLength = (array: Float32Array, length: number, what: string): Float32Array => {
  if (!(array instanceof Float32Array) || array.length !== length) {
    throw new TypeError(`${what} must return a Float32Array of ${String(length)} floats`);
  }
  return array;
};

/**
 * Extracts a closed, 2-manifold triangle mesh from a sampled field by manifold dual contouring: one quad per
 * sign-changing grid edge, one vertex per surface component of a cell, placed from the crossings and the
 * sampler's gradients. Normals split at creases, and the sampler's materials are baked per vertex. The same
 * sampler output gives byte-identical arrays. Throws {@link FieldMeshError} above the job ceiling, before any
 * point pass runs.
 * @public
 */
export const extractFieldMesh = async (sampler: FieldSampler, options: FieldMeshOptions = {}): Promise<FieldMesh> => {
  const { creaseAngle = 30, signal } = options;
  if (!(creaseAngle >= 0 && creaseAngle <= 180)) {
    throw new RangeError(`creaseAngle must be between 0 and 180 degrees, got ${String(creaseAngle)}`);
  }
  signal?.throwIfAborted();
  const { grid, values } = sampler;
  if (!grid.nodes.every((count) => Number.isInteger(count) && count >= 2) || !(grid.cell > 0)) {
    throw new RangeError('grid must have at least two nodes per axis and a positive cell');
  }
  const nodes = checkFieldGridNodes(grid.nodes);
  if (!(values instanceof Float32Array) || values.length !== nodes) {
    throw new TypeError(`values must be a Float32Array of ${String(nodes)} samples`);
  }
  const crossings = findFieldCrossings(grid, values);
  const edges = crossings.edgeNode.length;
  if (edges === 0) {
    return emptyMesh();
  }
  const gradients = expectLength(await sampler.gradients(crossings.points), 3 * edges, 'gradients');
  signal?.throwIfAborted();
  const contour = buildFieldContour({ grid, values, crossings, gradients });
  const vertices = contour.positions.length / 3;
  // One point pass at a time: a sampler may hold one staging buffer.
  const vertexGradients = expectLength(await sampler.gradients(contour.positions), 3 * vertices, 'gradients');
  signal?.throwIfAborted();
  const materials = expectLength(await sampler.materials(contour.positions), 5 * vertices, 'materials');
  signal?.throwIfAborted();
  const split = splitCreases({
    ...contour,
    gradients: vertexGradients,
    creaseCos: Math.cos((creaseAngle * Math.PI) / 180),
  });
  const count = split.source.length;
  const positions = new Float32Array(3 * count);
  const colors = new Float32Array(3 * count);
  const roughnessMetallic = new Float32Array(2 * count);
  for (let vertex = 0; vertex < count; vertex++) {
    const from = split.source[vertex]!;
    positions.set(contour.positions.subarray(3 * from, 3 * from + 3), 3 * vertex);
    colors.set(materials.subarray(5 * from, 5 * from + 3), 3 * vertex);
    roughnessMetallic.set(materials.subarray(5 * from + 3, 5 * from + 5), 2 * vertex);
  }
  return {
    positions,
    normals: split.normals,
    colors,
    roughnessMetallic,
    indices: split.indices,
  };
};
