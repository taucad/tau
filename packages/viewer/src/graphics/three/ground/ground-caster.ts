/**
 * The shadow caster: every visible surface of the model merged into one world-space indexed triangle list, simplified
 * when it is too dense for the bake's instanced draw. Only the bake reads it, so it needs positions alone.
 *
 * @module
 */

import { InstancedBufferGeometry, Matrix4, Vector3 } from 'three';
import type { BufferGeometry, InstancedMesh, Mesh, Object3D } from 'three';
import { sceneTag } from '#graphics/three/utils/scene-tags.js';

/** Triangles above which the caster is simplified before baking (Tau Brain viewer-ground-shadow-blueprint.md). */
export const groundCasterTriangleBudget = 16_000;
/** The simplifier's error bound, relative to the caster's extent. */

/**
 * Merged caster triangles in world units.
 *
 * @public
 */
export type GroundCaster = Readonly<{ positions: Float32Array; indices: Uint32Array; triangles: number }>;

const excludedTags = [
  sceneTag.gltfSurfacePresentation,
  sceneTag.sectionViewHelper,
  sceneTag.measurementUi,
  // The field casts no ground shadow in the first release (blueprint section 4.4); its proxy box is not its shape.
  sceneTag.fieldPresentation,
] as const;

/**
 * A surface mesh. Fat lines (`LineSegments2`, `Line2`) are meshes of instanced quads whose positions are a unit
 * template, not geometry, so anything drawn from instanced buffer geometry is left out.
 */
const isMesh = (object: Object3D): object is Mesh =>
  Boolean((object as Partial<Mesh>).isMesh) && !((object as Mesh).geometry instanceof InstancedBufferGeometry);
const isInstanced = (object: Object3D): object is InstancedMesh =>
  Boolean((object as Partial<InstancedMesh>).isInstancedMesh);

/** Whether a material draws anything a viewer would read as a solid surface. */
const castsShadow = (mesh: Mesh): boolean => {
  const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  return materials.some(
    (material) => material.visible && material.colorWrite && (!material.transparent || material.opacity >= 0.5),
  );
};

/**
 * The surfaces under `root` that cast the ground shadow: visible meshes, without viewport helpers or edge batches.
 *
 * @param root - The model's group.
 * @returns The meshes, in traversal order.
 * @public
 */
export const collectGroundCasters = (root: Object3D): Mesh[] => {
  const meshes: Mesh[] = [];
  const visit = (object: Object3D): void => {
    if (!object.visible || excludedTags.some((tag) => object.userData[tag])) {
      return;
    }
    const mesh = isMesh(object) ? object : undefined;
    if (mesh !== undefined && castsShadow(mesh)) {
      meshes.push(mesh);
    }
    for (const child of object.children) {
      visit(child);
    }
  };
  visit(root);
  return meshes;
};

const triangleCount = (geometry: BufferGeometry): number =>
  Math.floor((geometry.index?.count ?? geometry.getAttribute('position').count) / 3);

/**
 * Merge meshes into one world-space caster. Mirrored transforms keep their outward winding, since the bake draws only
 * faces turned away from the light.
 *
 * @param meshes - The caster meshes, with current world matrices.
 * @returns The merged caster.
 * @public
 */
export const mergeGroundCasters = (meshes: readonly Mesh[]): GroundCaster => {
  const placements: Array<{ geometry: BufferGeometry; matrix: Matrix4 }> = [];
  for (const mesh of meshes) {
    if (isInstanced(mesh)) {
      const instance = new Matrix4();
      for (let index = 0; index < mesh.count; index++) {
        mesh.getMatrixAt(index, instance);
        placements.push({
          geometry: mesh.geometry,
          matrix: new Matrix4().multiplyMatrices(mesh.matrixWorld, instance),
        });
      }
    } else {
      placements.push({ geometry: mesh.geometry, matrix: mesh.matrixWorld });
    }
  }
  let vertexCount = 0;
  let indexCount = 0;
  for (const { geometry } of placements) {
    vertexCount += geometry.getAttribute('position').count;
    indexCount += triangleCount(geometry) * 3;
  }
  const positions = new Float32Array(vertexCount * 3);
  const indices = new Uint32Array(indexCount);
  const point = new Vector3();
  let vertexOffset = 0;
  let indexOffset = 0;
  for (const { geometry, matrix } of placements) {
    const position = geometry.getAttribute('position');
    for (let index = 0; index < position.count; index++) {
      point.fromBufferAttribute(position, index).applyMatrix4(matrix);
      positions[(vertexOffset + index) * 3] = point.x;
      positions[(vertexOffset + index) * 3 + 1] = point.y;
      positions[(vertexOffset + index) * 3 + 2] = point.z;
    }
    const flip = matrix.determinant() < 0;
    const source = geometry.index;
    const count = triangleCount(geometry) * 3;
    for (let index = 0; index < count; index += 3) {
      const a = source ? source.getX(index) : index;
      const b = source ? source.getX(index + 1) : index + 1;
      const c = source ? source.getX(index + 2) : index + 2;
      indices[indexOffset + index] = vertexOffset + a;
      indices[indexOffset + index + 1] = vertexOffset + (flip ? c : b);
      indices[indexOffset + index + 2] = vertexOffset + (flip ? b : c);
    }
    vertexOffset += position.count;
    indexOffset += count;
  }
  return { positions, indices, triangles: indexCount / 3 };
};

/**
 * The world bounds of a caster's vertices.
 *
 * @param caster - The merged caster.
 * @returns The bounds, empty (`min` above `max`) for no vertices.
 * @public
 */
export const groundCasterBounds = (
  caster: GroundCaster,
): Readonly<{ min: [number, number, number]; max: [number, number, number] }> => {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  const { positions } = caster;
  for (let index = 0; index < positions.length; index += 3) {
    for (let axis = 0; axis < 3; axis++) {
      const value = positions[index + axis]!;
      if (value < min[axis]!) {
        min[axis] = value;
      }
      if (value > max[axis]!) {
        max[axis] = value;
      }
    }
  }
  return { min, max };
};

/** Cells across the caster's diagonal for the first clustering pass; each pass over budget coarsens by `0.7`. */
const clusterCells = 160;
const clusterCoarsening = 0.7;
const clusterMinimumCells = 8;

/**
 * Cluster the caster's vertices on a grid of `cells` cells across `diagonal`, each cluster drawn at its first vertex.
 * Vertices in the floor band keep their own position.
 */
const clusterCaster = (
  caster: GroundCaster,
  band: Uint8Array<ArrayBuffer>,
  { min, cell, cells }: Readonly<{ min: readonly number[]; cell: number; cells: number }>,
): GroundCaster => {
  const span = cells + 1;
  const clusterOf = new Map<number, number>();
  const representative = new Int32Array(caster.positions.length / 3);
  const positions: number[] = [];
  const vertexCount = caster.positions.length / 3;
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    const x = caster.positions[vertex * 3]!;
    const y = caster.positions[vertex * 3 + 1]!;
    const z = caster.positions[vertex * 3 + 2]!;
    const key =
      band[vertex] === 1
        ? -1 - vertex
        : Math.floor((x - min[0]!) / cell) +
          span * (Math.floor((y - min[1]!) / cell) + span * Math.floor((z - min[2]!) / cell));
    let cluster = clusterOf.get(key);
    if (cluster === undefined) {
      cluster = positions.length / 3;
      clusterOf.set(key, cluster);
      positions.push(x, y, z);
    }
    representative[vertex] = cluster;
  }
  const indices: number[] = [];
  for (let corner = 0; corner < caster.indices.length; corner += 3) {
    const a = representative[caster.indices[corner]!]!;
    const b = representative[caster.indices[corner + 1]!]!;
    const c = representative[caster.indices[corner + 2]!]!;
    if (a !== b && b !== c && a !== c) {
      indices.push(a, b, c);
    }
  }
  return { positions: new Float32Array(positions), indices: new Uint32Array(indices), triangles: indices.length / 3 };
};

/**
 * Simplify a dense caster towards the triangle budget by vertex clustering, coarsening the grid until it fits. The
 * shadow is blurred over several percent of the part, so a cluster grid far finer than the blur leaves it unchanged.
 * Vertices within `lockBand` of the floor stay where they are, so the footprint, which the contact seam and the
 * shadow's inner edge show, is exact.
 *
 * @param caster - The merged caster.
 * @param options - The floor basis' up vector, the floor level and the locked band's height.
 * @returns The simplified caster, or the caster itself when it is within budget.
 * @public
 */
export const simplifyGroundCaster = (
  caster: GroundCaster,
  { up, floor, lockBand }: Readonly<{ up: readonly [number, number, number]; floor: number; lockBand: number }>,
): GroundCaster => {
  if (caster.triangles <= groundCasterTriangleBudget) {
    return caster;
  }
  const { min, max } = groundCasterBounds(caster);
  const diagonal = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
  if (!(diagonal > 0)) {
    return caster;
  }
  const vertexCount = caster.positions.length / 3;
  const band = new Uint8Array(vertexCount);
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    const level =
      caster.positions[vertex * 3]! * up[0] +
      caster.positions[vertex * 3 + 1]! * up[1] +
      caster.positions[vertex * 3 + 2]! * up[2];
    band[vertex] = level - floor <= lockBand ? 1 : 0;
  }
  let simplified = caster;
  for (let cells = clusterCells; cells >= clusterMinimumCells; cells = Math.floor(cells * clusterCoarsening)) {
    simplified = clusterCaster(caster, band, { min, cell: diagonal / cells, cells: Math.ceil(cells) });
    if (simplified.triangles <= groundCasterTriangleBudget) {
      return simplified;
    }
  }
  // A dense part lying on the floor keeps its floor band exact through every pass; give that up rather than bake an
  // unbounded caster.
  return clusterCaster(caster, new Uint8Array(vertexCount), {
    min,
    cell: diagonal / clusterMinimumCells,
    cells: clusterMinimumCells,
  });
};
