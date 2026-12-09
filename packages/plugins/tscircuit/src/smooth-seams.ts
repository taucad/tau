/**
 * Weld the shading seams between smooth faces of a part model.
 *
 * A STEP body is tessellated face by face, so a point on the edge between two faces is stored once per face, each
 * copy with its own face's normal. Where the faces meet smoothly (a lead's straight run and its bend, a body and its
 * fillet) those normals should agree, but the tessellator's per-face normals can differ by up to the tessellation's
 * angular step, and the lighting jumps along the edge. This pass gives such copies one normal.
 *
 * A real edge keeps its crease: copies more than {@link smoothSeamAngle} apart, and any edge between two flat faces
 * (an IC body's parting line, a chamfer), are left alone. Where a flat face meets a curved one, the curved side takes
 * the flat face's normal, so the flat face stays flat.
 */

import type { Primitive } from '@gltf-transform/core';

/** Normals further apart than this, in degrees, are a real edge (the pack is tessellated at 0.5 rad, 28.6°). @public */
export const smoothSeamAngle = 30;

/** Normals closer than this, in degrees, are the same face's. */
const sameFaceAngle = 0.5;

type Cluster = { normal: [number, number, number]; members: number[]; flat: boolean };

const angleBetween = (a: readonly number[], b: readonly number[]): number => {
  const dot = a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
  const length = Math.hypot(a[0]!, a[1]!, a[2]!) * Math.hypot(b[0]!, b[1]!, b[2]!) || 1;
  return (Math.acos(Math.min(1, Math.max(-1, dot / length))) * 180) / Math.PI;
};

const normalize = (vector: [number, number, number]): [number, number, number] => {
  const length = Math.hypot(...vector) || 1;
  return [vector[0] / length, vector[1] / length, vector[2] / length];
};

/** Vertices within `step` of each other, by a grid of `step` cells searched with their neighbours. */
const coincidentGroups = (positions: ArrayLike<number>, count: number, step: number): number[][] => {
  const cellOf = (vertex: number) => [0, 1, 2].map((axis) => Math.floor(positions[vertex * 3 + axis]! / step));
  const cells = new Map<string, number[]>();
  for (let vertex = 0; vertex < count; vertex++) {
    const key = cellOf(vertex).join(',');
    const cell = cells.get(key);
    if (cell) {
      cell.push(vertex);
    } else {
      cells.set(key, [vertex]);
    }
  }
  const root = Array.from({ length: count }, (_, vertex) => vertex);
  const find = (vertex: number): number => {
    let top = vertex;
    while (root[top] !== top) {
      top = root[top]!;
    }
    root[vertex] = top;
    return top;
  };
  const near = (a: number, b: number) =>
    Math.hypot(
      positions[a * 3]! - positions[b * 3]!,
      positions[a * 3 + 1]! - positions[b * 3 + 1]!,
      positions[a * 3 + 2]! - positions[b * 3 + 2]!,
    ) <= step;
  for (let vertex = 0; vertex < count; vertex++) {
    const [x = 0, y = 0, z = 0] = cellOf(vertex);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          for (const other of cells.get(`${x + dx},${y + dy},${z + dz}`) ?? []) {
            if (other > vertex && near(vertex, other)) {
              root[find(other)] = find(vertex);
            }
          }
        }
      }
    }
  }
  const groups = new Map<number, number[]>();
  for (let vertex = 0; vertex < count; vertex++) {
    const key = find(vertex);
    groups.set(key, [...(groups.get(key) ?? []), vertex]);
  }
  return [...groups.values()];
};

/**
 * Give coincident vertices on a smooth seam one normal. Returns how many vertices changed.
 *
 * @public
 */
export const weldSmoothSeams = (primitive: Primitive): number => {
  const position = primitive.getAttribute('POSITION');
  const normalAccessor = primitive.getAttribute('NORMAL');
  const positions = position?.getArray();
  const source = normalAccessor?.getArray();
  if (!position || !normalAccessor || !positions || !source) {
    return 0;
  }
  const count = position.getCount();
  const normals = Float32Array.from(source);
  const normalOf = (vertex: number) => [normals[vertex * 3]!, normals[vertex * 3 + 1]!, normals[vertex * 3 + 2]!];
  // A vertex is on a flat face where every triangle it is in has the same normal at all three corners.
  const curved = new Uint8Array(count);
  const indices = primitive.getIndices()?.getArray();
  const corner = (index: number) => (indices ? indices[index]! : index);
  const corners = indices ? indices.length : count;
  for (let start = 0; start + 2 < corners; start += 3) {
    const triangle = [corner(start), corner(start + 1), corner(start + 2)];
    const bent = triangle.some((vertex) => angleBetween(normalOf(vertex), normalOf(triangle[0]!)) > sameFaceAngle);
    if (bent) {
      for (const vertex of triangle) {
        curved[vertex] = 1;
      }
    }
  }
  // Coincident vertices, to 2e-5 of the primitive's size (0.2 µm on a 10 mm part: STEP edge copies can differ by
  // a few hundredths of a micrometre).
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let vertex = 0; vertex < count; vertex++) {
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis]!, positions[vertex * 3 + axis]!);
      max[axis] = Math.max(max[axis]!, positions[vertex * 3 + axis]!);
    }
  }
  const step = Math.hypot(max[0]! - min[0]!, max[1]! - min[1]!, max[2]! - min[2]!) * 2e-5 || 1e-9;
  const groups = coincidentGroups(positions, count, step);
  let changed = 0;
  for (const group of groups) {
    if (group.length < 2) {
      continue;
    }
    // One cluster per face meeting at this point.
    const clusters: Cluster[] = [];
    for (const vertex of group) {
      const normal = normalOf(vertex);
      const cluster = clusters.find((candidate) => angleBetween(candidate.normal, normal) <= sameFaceAngle);
      if (cluster) {
        cluster.members.push(vertex);
        cluster.flat &&= curved[vertex] === 0;
      } else {
        clusters.push({
          normal: normalize(normal as [number, number, number]),
          members: [vertex],
          flat: curved[vertex] === 0,
        });
      }
    }
    if (clusters.length < 2) {
      continue;
    }
    // Join faces that meet smoothly; two flat faces always meet at a real edge.
    const root = clusters.map((_, index) => index);
    const find = (index: number): number => {
      let top = index;
      while (root[top] !== top) {
        top = root[top]!;
      }
      root[index] = top;
      return top;
    };
    for (let a = 0; a < clusters.length; a++) {
      for (let b = a + 1; b < clusters.length; b++) {
        const [first, second] = [clusters[a]!, clusters[b]!];
        if (!(first.flat && second.flat) && angleBetween(first.normal, second.normal) < smoothSeamAngle) {
          root[find(a)] = find(b);
        }
      }
    }
    const components = new Map<number, Cluster[]>();
    for (const [index, cluster] of clusters.entries()) {
      const key = find(index);
      components.set(key, [...(components.get(key) ?? []), cluster]);
    }
    for (const component of components.values()) {
      if (component.length < 2) {
        continue;
      }
      const flats = component.filter((cluster) => cluster.flat);
      if (flats.length > 1) {
        // A corner where two flat faces and a curved one meet: no one normal suits both flats.
        continue;
      }
      const anchors = flats.length === 1 ? flats : component;
      const sum: [number, number, number] = [0, 0, 0];
      for (const cluster of anchors) {
        for (const vertex of cluster.members) {
          const normal = normalOf(vertex);
          sum[0] += normal[0]!;
          sum[1] += normal[1]!;
          sum[2] += normal[2]!;
        }
      }
      const target = normalize(sum);
      for (const cluster of component) {
        if (cluster.flat && anchors !== component) {
          continue;
        }
        for (const vertex of cluster.members) {
          normals.set(target, vertex * 3);
          changed++;
        }
      }
    }
  }
  if (changed > 0) {
    normalAccessor.setArray(normals);
  }
  return changed;
};
