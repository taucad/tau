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

/* oxlint-disable no-bitwise -- integer hashing for an open-addressing table. */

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

/** The coordinates of one cell and the 13 cells after it: each pair of neighbouring cells is met from one side only. */
const forwardCells: ReadonlyArray<readonly [number, number, number]> = [
  [0, 0, 1],
  [0, 1, -1],
  [0, 1, 0],
  [0, 1, 1],
  [1, -1, -1],
  [1, -1, 0],
  [1, -1, 1],
  [1, 0, -1],
  [1, 0, 0],
  [1, 0, 1],
  [1, 1, -1],
  [1, 1, 0],
  [1, 1, 1],
];

/** Chains of items by a triple of numbers, in typed arrays: `head` of a triple, then `next` of an item, `-1` at the end. */
class TripleChains {
  public readonly next: Int32Array;
  readonly #mask: number;
  readonly #keys: Float64Array;
  /** Item + 1, so an empty slot is 0. */
  readonly #heads: Int32Array;

  public constructor(items: number) {
    const capacity = 2 ** Math.ceil(Math.log2(Math.max(16, items * 2)));
    this.#mask = capacity - 1;
    this.#keys = new Float64Array(capacity * 3);
    this.#heads = new Int32Array(capacity);
    this.next = new Int32Array(items).fill(-1);
  }

  public head(x: number, y: number, z: number): number {
    return this.#heads[this.#slotOf(x, y, z)]! - 1;
  }

  /** Puts an item at the front of its triple's chain. */
  // oxlint-disable-next-line eslint/max-params -- called per vertex, where a tuple would allocate.
  public add(item: number, x: number, y: number, z: number): void {
    const slot = this.#slotOf(x, y, z);
    if (this.#heads[slot] === 0) {
      this.#keys[slot * 3] = x;
      this.#keys[slot * 3 + 1] = y;
      this.#keys[slot * 3 + 2] = z;
    }
    this.next[item] = this.#heads[slot]! - 1;
    this.#heads[slot] = item + 1;
  }

  #slotOf(x: number, y: number, z: number): number {
    let hash = Math.imul(x, 0x9e_37_79_b1) ^ Math.imul(y, 0x85_eb_ca_77) ^ Math.imul(z, 0xc2_b2_ae_3d);
    hash = Math.imul(hash ^ (hash >>> 15), 0x2c_1b_3c_6d);
    let slot = (hash ^ (hash >>> 13)) & this.#mask;
    while (
      this.#heads[slot] !== 0 &&
      (this.#keys[slot * 3] !== x || this.#keys[slot * 3 + 1] !== y || this.#keys[slot * 3 + 2] !== z)
    ) {
      slot = (slot + 1) & this.#mask;
    }
    return slot;
  }
}

/** The groups of {@link coincidentGroups}: group `n` is `members[starts[n]]` up to `members[starts[n + 1]]`. */
type VertexGroups = { readonly members: Int32Array; readonly starts: Int32Array; readonly count: number };

/**
 * Vertices within `step` of each other, by a grid of `step` cells searched with their neighbours. Groups come in the
 * order of their first vertex, and each group's vertices in order.
 */
const coincidentGroups = (positions: ArrayLike<number>, count: number, step: number): VertexGroups => {
  const root = new Int32Array(count);
  for (let vertex = 0; vertex < count; vertex++) {
    root[vertex] = vertex;
  }
  const find = (vertex: number): number => {
    let top = vertex;
    while (root[top] !== top) {
      root[top] = root[root[top]!]!;
      top = root[top]!;
    }
    return top;
  };
  const near = (a: number, b: number) =>
    Math.hypot(
      positions[a * 3]! - positions[b * 3]!,
      positions[a * 3 + 1]! - positions[b * 3 + 1]!,
      positions[a * 3 + 2]! - positions[b * 3 + 2]!,
    ) <= step;
  const cells = new Float64Array(count * 3);
  const chains = new TripleChains(count);
  // The first vertex at each exact place stands for all of them: an unwelded mesh stores a point once per triangle.
  const distinct: number[] = [];
  for (let vertex = 0; vertex < count; vertex++) {
    const [x, y, z] = [positions[vertex * 3]!, positions[vertex * 3 + 1]!, positions[vertex * 3 + 2]!];
    if (!Number.isFinite(x + y + z)) {
      continue;
    }
    const [cx, cy, cz] = [Math.floor(x / step), Math.floor(y / step), Math.floor(z / step)];
    let same = chains.head(cx, cy, cz);
    while (same >= 0 && (positions[same * 3] !== x || positions[same * 3 + 1] !== y || positions[same * 3 + 2] !== z)) {
      same = chains.next[same]!;
    }
    if (same >= 0) {
      root[vertex] = same;
      continue;
    }
    cells[vertex * 3] = cx;
    cells[vertex * 3 + 1] = cy;
    cells[vertex * 3 + 2] = cz;
    chains.add(vertex, cx, cy, cz);
    distinct.push(vertex);
  }
  const join = (vertex: number, chain: number): void => {
    for (let other = chain; other >= 0; other = chains.next[other]!) {
      if (near(vertex, other)) {
        root[find(other)] = find(vertex);
      }
    }
  };
  for (const vertex of distinct) {
    join(vertex, chains.next[vertex]!);
    const [cx, cy, cz] = [cells[vertex * 3]!, cells[vertex * 3 + 1]!, cells[vertex * 3 + 2]!];
    for (const [dx, dy, dz] of forwardCells) {
      join(vertex, chains.head(cx + dx, cy + dy, cz + dz));
    }
  }
  // Counting sort by group.
  const groupOf = new Int32Array(count);
  const groupAtRoot = new Int32Array(count).fill(-1);
  const starts = new Int32Array(count + 1);
  let groups = 0;
  for (let vertex = 0; vertex < count; vertex++) {
    const top = find(vertex);
    if (groupAtRoot[top]! < 0) {
      groupAtRoot[top] = groups++;
    }
    groupOf[vertex] = groupAtRoot[top]!;
    starts[groupOf[vertex]! + 1]! += 1;
  }
  for (let group = 0; group < groups; group++) {
    starts[group + 1]! += starts[group]!;
  }
  const filled = starts.slice(0, groups);
  const members = new Int32Array(count);
  for (let vertex = 0; vertex < count; vertex++) {
    const group = groupOf[vertex]!;
    members[filled[group]!] = vertex;
    filled[group]! += 1;
  }
  return { members, starts, count: groups };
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
  // Whether two vertices have one usable normal bit for bit: no angle between them to work out.
  const sameNormal = (a: number, b: number): boolean => {
    const [x, y, z] = [normals[a * 3]!, normals[a * 3 + 1]!, normals[a * 3 + 2]!];
    const size = x * x + y * y + z * z;
    return (
      x === normals[b * 3] &&
      y === normals[b * 3 + 1] &&
      z === normals[b * 3 + 2] &&
      size > 1e-12 &&
      size < Number.POSITIVE_INFINITY
    );
  };
  // A vertex is on a flat face where every triangle it is in has the same normal at all three corners.
  const curved = new Uint8Array(count);
  const indices = primitive.getIndices()?.getArray();
  const corner = (index: number) => (indices ? indices[index]! : index);
  const corners = indices ? indices.length : count;
  for (let start = 0; start + 2 < corners; start += 3) {
    const triangle = [corner(start), corner(start + 1), corner(start + 2)] as const;
    if (sameNormal(triangle[0], triangle[1]) && sameNormal(triangle[0], triangle[2])) {
      continue;
    }
    const bent = triangle.some((vertex) => angleBetween(normalOf(vertex), normalOf(triangle[0])) > sameFaceAngle);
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
  for (let index = 0; index < groups.count; index++) {
    const [start, end] = [groups.starts[index]!, groups.starts[index + 1]!];
    // A lone vertex, or a point of one face: nothing to join.
    let member = start + 1;
    while (member < end && sameNormal(groups.members[start]!, groups.members[member]!)) {
      member++;
    }
    if (member === end) {
      continue;
    }
    const group = groups.members.subarray(start, end);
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
