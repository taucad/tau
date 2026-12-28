/**
 * The shadow caster: every visible surface of the model merged into one world-space indexed triangle list, simplified
 * when it is too dense for the bake's instanced draw. Only the bake reads it, so it needs positions alone.
 *
 * @module
 */

import { InstancedBufferGeometry, Matrix4, Vector3 } from 'three';
import type { BufferGeometry, InstancedMesh, Mesh, MeshPhysicalMaterial, Object3D } from 'three';
import { sceneTag } from '#graphics/three/utils/scene-tags.js';
import type { GroundBasis, GroundBounds } from '#graphics/three/ground/ground-frame.js';

/** Triangles above which the caster is simplified before baking (Tau Brain viewer-ground-shadow-blueprint.md). */
export const groundCasterTriangleBudget = 16_000;

/**
 * Merged caster triangles in world units.
 *
 * @public
 */
export type GroundCaster = Readonly<{ positions: Float32Array; indices: Uint32Array; triangles: number }>;

/**
 * A caster that is the drawn surface itself, triangle for triangle. The floor's shadow is blurred over several percent
 * of the part, so any {@link GroundCaster} will do for it, simplified or sampled; a shadow the part casts on itself
 * compares the caster with the drawn surface texel by texel, and every difference between them shows as a false shadow.
 * The key light therefore takes only this type, which only {@link mergeGroundCasters} makes.
 *
 * @public
 */
export type SurfaceCaster = GroundCaster & Readonly<{ isDrawnSurface: true }>;

/**
 * One light sample's tile of the key light's height atlas, in world units: each texel holds the highest surface on its
 * ray towards the sample, which meets the floor at `corner + uv × size` and moves by `shear` across it per unit of
 * height. A height `h` above `floor` is stored as `(h + below) / range`, and as depth `1 - stored`.
 *
 * @public
 */
export type KeyTile = Readonly<{
  basis: GroundBasis;
  shear: readonly [across: number, along: number];
  corner: readonly [across: number, along: number];
  size: readonly [across: number, along: number];
  /** Texels per side. */
  texels: number;
  floor: number;
  below: number;
  range: number;
}>;

const excludedTags = [
  sceneTag.gltfSurfacePresentation,
  sceneTag.sectionViewHelper,
  sceneTag.measurementUi,
  // A field's proxy box is not its shape: the field casts through its own {@link FieldGroundCaster} instead.
  sceneTag.fieldPresentation,
] as const;

/**
 * How a presented field casts shadows, only when its shape changes. A field has no triangles, and its proxy box is not
 * its shape. For the floor's blurred shadow it traces its solid, top down and bottom up, into a coarse caster; for the
 * key light's shadow on the model it marches its own surface into the light's atlas, texel by texel.
 *
 * @public
 */
export type FieldGroundCaster = Readonly<{
  /**
   * Counts changes to what the field's solid is: slots, clock, bounds, textures and placement. Not the section, which
   * no caster honours, nor the frame governor's step share, which a ground trace never uses.
   */
  revision: () => number;
  /**
   * Trace the field's solid over the floor `basis` and build its caster in world units; `undefined` when the field
   * meets no ray or the renderer cannot trace it.
   */
  trace: (renderer: unknown, basis: GroundBasis) => Promise<GroundCaster | undefined>;
  /** World bounds of the field's surface: what its last trace found, or before one the bounds it declares. */
  bounds: () => GroundBounds;
  /**
   * Draw the field's surface, as the picture marches it, into a tile of the key light's atlas: the renderer's current
   * target, against its depth.
   */
  drawKeyTile: (renderer: unknown, tile: KeyTile) => void;
}>;

const fieldCasters = new WeakMap<Object3D, FieldGroundCaster>();

/**
 * Register (or, with `undefined`, remove) the ground caster of a field's proxy box.
 *
 * @param object - The field presenter's proxy box.
 * @param caster - Its caster.
 * @public
 */
export const setFieldGroundCaster = (object: Object3D, caster: FieldGroundCaster | undefined): void => {
  if (caster === undefined) {
    fieldCasters.delete(object);
  } else {
    fieldCasters.set(object, caster);
  }
};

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
 * Whether a mesh stops light. A lens, a window or a clear cover lets it through, so it must not shade what stands inside
 * it; the floor's soft shadow still counts it as part of the silhouette.
 *
 * @param mesh - A caster mesh.
 * @returns Whether any of its materials is opaque.
 * @public
 */
export const blocksLight = (mesh: Mesh): boolean => {
  const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  return materials.some(
    (material) =>
      material.visible &&
      material.colorWrite &&
      !material.transparent &&
      !(material as Partial<MeshPhysicalMaterial>).transmission,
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

/**
 * The visible fields under `root` that cast the ground shadow, through their registered {@link FieldGroundCaster}.
 *
 * @param root - The model's group.
 * @returns The casters, in traversal order.
 * @public
 */
export const collectFieldGroundCasters = (root: Object3D): FieldGroundCaster[] => {
  const casters: FieldGroundCaster[] = [];
  const visit = (object: Object3D): void => {
    const isHelper = [sceneTag.sectionViewHelper, sceneTag.measurementUi].some((tag) => object.userData[tag]);
    if (!object.visible || isHelper) {
      return;
    }
    const caster = object.userData[sceneTag.fieldPresentation] ? fieldCasters.get(object) : undefined;
    if (caster !== undefined) {
      casters.push(caster);
    }
    for (const child of object.children) {
      visit(child);
    }
  };
  visit(root);
  return casters;
};

/** A buffer's edit count; an interleaved attribute's is its buffer's. */
const versionOf = (attribute: BufferGeometry['index'] | BufferGeometry['attributes'][string]): number =>
  attribute === null ? -1 : 'data' in attribute ? attribute.data.version : attribute.version;

/**
 * Names what {@link mergeGroundCasters} would read of these meshes. Equal names mean the same drawn triangles in the
 * same places, split alike between those that stop light and those that do not: the shadow baked for one is the other's.
 *
 * @param meshes - The caster meshes, with current world matrices.
 * @returns The name.
 * @public
 */
export const nameGroundCasters = (meshes: readonly Mesh[]): string =>
  JSON.stringify(
    meshes.map((mesh) => [
      mesh.geometry.id,
      versionOf(mesh.geometry.getAttribute('position')),
      versionOf(mesh.geometry.index),
      blocksLight(mesh),
      // To the precision casters are drawn at: standing the model up again moves it by less.
      ...mesh.matrixWorld.elements.map((value) => Math.fround(value)),
      ...(isInstanced(mesh) ? [mesh.id, mesh.count, mesh.instanceMatrix.version] : []),
    ]),
  );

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
export const mergeGroundCasters = (meshes: readonly Mesh[]): SurfaceCaster => {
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
  return { positions, indices, triangles: indexCount / 3, isDrawnSurface: true };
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

/**
 * A solid sampled as one span per floor cell: the heights along `up` of its highest and lowest surface over the cell's
 * centre, `NaN` where the cell's vertical line misses it. Cell `(column, row)` is at index `row * columns + column`, its
 * centre at `origin + (column × step[0]) across + (row × step[1]) along`.
 *
 * @public
 */
export type GroundHeightfield = Readonly<{
  basis: GroundBasis;
  origin: readonly [across: number, along: number];
  step: readonly [across: number, along: number];
  columns: number;
  rows: number;
  top: Float32Array;
  bottom: Float32Array;
}>;

/**
 * Close a heightfield into a caster: its top and bottom surfaces over every square of four solid cell centres, and a
 * wall between them along the outline, all wound outward. A shadow is the projection of a solid's boundary, so the
 * closed spans cast the solid's shadow, up to an overhang that a span fills in and half a cell along the outline.
 *
 * @param field - The heightfield.
 * @returns The caster in world units; empty when no square of four cells is solid.
 * @public
 */
export const createHeightfieldCaster = (field: GroundHeightfield): GroundCaster => {
  const { basis, origin, step, columns, rows, top, bottom } = field;
  const vertexOf = new Int32Array(columns * rows).fill(-1);
  const positions: number[] = [];
  const isSolid = (column: number, row: number): boolean =>
    column >= 0 && row >= 0 && column < columns && row < rows && !Number.isNaN(top[row * columns + column]!);
  const isSquare = (column: number, row: number): boolean =>
    isSolid(column, row) && isSolid(column + 1, row) && isSolid(column, row + 1) && isSolid(column + 1, row + 1);
  const push = (column: number, row: number, level: number): void => {
    const across = origin[0] + column * step[0];
    const along = origin[1] + row * step[1];
    for (let axis = 0; axis < 3; axis++) {
      positions.push(basis.across[axis]! * across + basis.along[axis]! * along + basis.up[axis]! * level);
    }
  };
  // Each solid cell is two vertices: its top at 2k and its bottom at 2k + 1.
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      if (!isSolid(column, row)) {
        continue;
      }
      const cell = row * columns + column;
      vertexOf[cell] = positions.length / 6;
      push(column, row, top[cell]!);
      push(column, row, bottom[cell]!);
    }
  }
  const indices: number[] = [];
  const topOf = (column: number, row: number): number => 2 * vertexOf[row * columns + column]!;
  // The square's corners counter-clockwise seen from above (`across` × `along` = `up`), each edge with the square
  // across it.
  const corners = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
  ] as const;
  const neighbours = [
    [0, -1],
    [1, 0],
    [0, 1],
    [-1, 0],
  ] as const;
  for (let row = 0; row + 1 < rows; row++) {
    for (let column = 0; column + 1 < columns; column++) {
      if (!isSquare(column, row)) {
        continue;
      }
      const [a, b, c, d] = corners.map(([x, y]) => topOf(column + x, row + y)) as [number, number, number, number];
      indices.push(a, b, c, a, c, d);
      indices.push(a + 1, c + 1, b + 1, a + 1, d + 1, c + 1);
      for (const [edge, [x, y]] of neighbours.entries()) {
        if (isSquare(column + x, row + y)) {
          continue;
        }
        // A wall down the outline edge from one corner to the next, its outside on the right going round.
        const [fromX, fromY] = corners[edge]!;
        const [toX, toY] = corners[(edge + 1) % 4]!;
        const from = topOf(column + fromX, row + fromY);
        const to = topOf(column + toX, row + toY);
        indices.push(from, from + 1, to + 1, from, to + 1, to);
      }
    }
  }
  return { positions: new Float32Array(positions), indices: new Uint32Array(indices), triangles: indices.length / 3 };
};

/**
 * Join casters into one.
 *
 * @param casters - The casters, in world units.
 * @returns Their union, or the caster itself when there is one.
 * @public
 */
export const joinGroundCasters = (casters: readonly GroundCaster[]): GroundCaster => {
  if (casters.length === 1) {
    return casters[0]!;
  }
  let vertexCount = 0;
  let indexCount = 0;
  for (const caster of casters) {
    vertexCount += caster.positions.length / 3;
    indexCount += caster.indices.length;
  }
  const positions = new Float32Array(vertexCount * 3);
  const indices = new Uint32Array(indexCount);
  let vertexOffset = 0;
  let indexOffset = 0;
  for (const caster of casters) {
    positions.set(caster.positions, vertexOffset * 3);
    for (let index = 0; index < caster.indices.length; index++) {
      indices[indexOffset + index] = caster.indices[index]! + vertexOffset;
    }
    vertexOffset += caster.positions.length / 3;
    indexOffset += caster.indices.length;
  }
  return { positions, indices, triangles: indexCount / 3 };
};
