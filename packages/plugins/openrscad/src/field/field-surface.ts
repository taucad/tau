/**
 * The surface of a field, as one closed mesh.
 *
 * Marching cubes finds where the surface crosses the grid and joins the crossings into rings, one or more in each cube
 * (`cube-rings.ts`). Crossings are then measured again on the formula itself, not only between the grid's points. Where
 * a ring turns sharply an edge of the solid runs through the cube, and joining the crossings straight across would leave
 * it ragged. The ring gets a point on that edge instead, found from the planes at its crossings (Kobbelt and others,
 * "Feature Sensitive Surface Extraction from Volume Data", 2001), and neighbouring points are joined.
 */

import { cubeRings, edgeAt } from '#field/cube-rings.js';
import { fieldRunner } from '#field/formula-program.js';
import type { FormulaProgram, Triple } from '#field/formula-program.js';
import { FormulaError } from '#field/formula-source.js';

/** Points of the grid. Beyond it a browser runs out of memory. */
const maximumPoints = 16_000_000;
/** How near a corner the surface may cross an edge, in steps. Closer, and triangles shrink to nothing. */
const nearest = 0.001;
/** Halvings of an edge to find a crossing: to a thousandth of a step. */
const halvings = 10;
/** The cosine of 37°: a ring whose planes turn by more has an edge of the solid in it. */
const sharpCosine = 0.8;
/** Planes that turn less than this, against the ones that turn most, say nothing about where the edge is. */
const flat = 0.08;
/** A loose piece smaller than this share of the largest one is a crumb. */
const crumb = 0.001;

/** The grid that a field is measured on. It covers the bounds exactly. */
export type FieldGrid = Readonly<{
  low: Triple;
  step: Triple;
  /** Points along each axis, at least two. */
  points: Triple;
}>;

/** A closed mesh: three numbers for each vertex, three vertices for each triangle. */
export type FieldMesh = Readonly<{ positions: Float64Array; indices: Uint32Array }>;

const triple = (of: (axis: 0 | 1 | 2) => number): [number, number, number] => [of(0), of(1), of(2)];

/**
 * The grid for a formula.
 *
 * @param program - The formula, with its bounds and its step.
 * @returns A grid as fine as the step, or 64 cells along the longest side.
 * @throws FormulaError when the bounds hold nothing or the grid would be too large.
 */
export const gridFor = ({ bounds: [low, high], step }: Pick<FormulaProgram, 'bounds' | 'step'>): FieldGrid => {
  const size = triple((axis) => high[axis] - low[axis]);
  if (!size.every((side) => Number.isFinite(side) && side > 0)) {
    throw new FormulaError('The bounds have no space in them');
  }
  const wanted = step ?? Math.max(...size) / 64;
  if (!(Number.isFinite(wanted) && wanted > 0)) {
    throw new FormulaError('The step is not a size');
  }
  const cells = triple((axis) => Math.max(1, Math.ceil(size[axis] / wanted - 1e-9)));
  if (cells.reduce((product, count) => product * (count + 1), 1) > maximumPoints) {
    throw new FormulaError('The step is too fine for these bounds');
  }
  return { low, step: triple((axis) => size[axis] / cells[axis]), points: triple((axis) => cells[axis] + 1) };
};

/** The field at every point of the grid: x fastest, then y, then z. */
const sample = (
  run: (points: Float64Array) => Float64Array,
  grid: FieldGrid,
  signal: AbortSignal | undefined,
): Float32Array => {
  const [nx, ny, nz] = grid.points;
  const values = new Float32Array(nx * ny * nz);
  const layer = new Float64Array(nx * ny * 3);
  for (let y = 0; y < ny; y++) {
    for (let x = 0; x < nx; x++) {
      layer[(y * nx + x) * 3] = grid.low[0] + x * grid.step[0];
      layer[(y * nx + x) * 3 + 1] = grid.low[1] + y * grid.step[1];
    }
  }
  for (let z = 0; z < nz; z++) {
    signal?.throwIfAborted();
    for (let at = 2; at < layer.length; at += 3) {
      layer[at] = grid.low[2] + z * grid.step[2];
    }
    values.set(run(layer), z * nx * ny);
  }
  return values;
};

/** Where the surface crosses an edge of the grid: a place in steps, and the way out of the solid from it. */
type Crossing = Readonly<{
  from: readonly number[];
  axis: number;
  out: number;
  /** Whether the bounds cut the solid here, so that the crossing is exactly at `from`. */
  isCut: boolean;
}>;

/** One ring of a cube: its crossings, and the cube's lowest corner in steps unless it is in the layer around the grid. */
type Ring = Readonly<{ corners: readonly number[]; isCentred: boolean; cube?: Triple }>;

const march = (
  values: Float32Array,
  grid: FieldGrid,
  signal: AbortSignal | undefined,
): Readonly<{ crossings: readonly Crossing[]; rings: readonly Ring[] }> => {
  const cases = Array.from({ length: 256 }, (_, inside) => cubeRings(inside));
  const edges = Array.from({ length: 12 }, (_, index) => edgeAt(index));
  const [nx, ny, nz] = grid.points;
  // A layer of nothing around the grid closes the solid where the bounds cut it.
  const valueAt = (x: number, y: number, z: number): number =>
    x > 0 && y > 0 && z > 0 && x <= nx && y <= ny && z <= nz
      ? values[((z - 1) * ny + y - 1) * nx + x - 1]!
      : Number.POSITIVE_INFINITY;
  const width = nx + 2;
  const layer = width * (ny + 2) * 3;
  // The crossing on each edge, for the layer of points below the cubes and the one above.
  let below = new Int32Array(layer).fill(-1);
  let above = new Int32Array(layer).fill(-1);
  const crossings: Crossing[] = [];
  const rings: Ring[] = [];
  for (let z = 0; z <= nz; z++) {
    signal?.throwIfAborted();
    for (let y = 0; y <= ny; y++) {
      let near = 0;
      for (let x = 0; x <= nx; x++) {
        // The far side of the last cube is the near side of this one.
        const far =
          (valueAt(x + 1, y, z) < 0 ? 2 : 0) +
          (valueAt(x + 1, y + 1, z) < 0 ? 8 : 0) +
          (valueAt(x + 1, y, z + 1) < 0 ? 32 : 0) +
          (valueAt(x + 1, y + 1, z + 1) < 0 ? 128 : 0);
        const inside = near + far;
        near = far / 2;
        if (inside === 0 || inside === 255) {
          continue;
        }
        const isWithin = x > 0 && y > 0 && z > 0 && x < nx && y < ny && z < nz;
        for (const { edges: ring, isCentred } of cases[inside]!) {
          // oxlint-disable-next-line no-loop-func -- called at once, in the same turn
          const corners = ring.map((index) => {
            const { axis, corner } = edges[index]!;
            const low = [x + (corner % 2), y + (Math.trunc(corner / 2) % 2), z + Math.trunc(corner / 4)];
            const held = corner < 4 ? below : above;
            const slot = (low[1]! * width + low[0]!) * 3 + axis;
            if (held[slot] === -1) {
              const high = low.map((place, one) => (one === axis ? place + 1 : place));
              const isUp = valueAt(low[0]!, low[1]!, low[2]!) < 0;
              const [from, to] = isUp ? [low, high] : [high, low];
              held[slot] = crossings.length;
              crossings.push({
                from: from.map((place) => place - 1),
                axis,
                out: isUp ? 1 : -1,
                isCut: !Number.isFinite(valueAt(to[0]!, to[1]!, to[2]!)),
              });
            }
            return held[slot]!;
          });
          rings.push({ corners, isCentred, ...(isWithin ? { cube: [x - 1, y - 1, z - 1] } : {}) });
        }
      }
    }
    [below, above] = [above, below];
    above.fill(-1);
  }
  return { crossings, rings };
};

/** Where the formula itself crosses each edge. */
const settle = (
  run: (points: Float64Array) => Float64Array,
  crossings: readonly Crossing[],
  grid: FieldGrid,
): Float64Array => {
  const points = new Float64Array(crossings.length * 3);
  const put = (at: number, { from, axis, out }: Crossing, by: number): void => {
    for (const one of [0, 1, 2] as const) {
      points[at * 3 + one] = grid.low[one] + (from[one]! + (one === axis ? out * by : 0)) * grid.step[one];
    }
  };
  const near = new Float64Array(crossings.length);
  let half = 0.5;
  for (let turn = 0; turn < halvings; turn++) {
    for (const [at, crossing] of crossings.entries()) {
      put(at, crossing, near[at]! + half);
    }
    for (const [at, value] of run(points).entries()) {
      if (value < 0) {
        near[at]! += half;
      }
    }
    half /= 2;
  }
  for (const [at, crossing] of crossings.entries()) {
    put(at, crossing, crossing.isCut ? 0 : Math.min(Math.max(near[at]! + half, nearest), 1 - nearest));
  }
  return points;
};

/** The way the field grows at each point. Zero where it does not say. */
const slopesAt = (run: (points: Float64Array) => Float64Array, points: Float64Array, grid: FieldGrid): Float64Array => {
  const slopes = new Float64Array(points.length);
  for (const axis of [0, 1, 2] as const) {
    const by = grid.step[axis] * 1e-3;
    const moved = (way: number): Float64Array => {
      const there = Float64Array.from(points);
      for (let at = axis; at < there.length; at += 3) {
        there[at]! += way;
      }
      return run(there);
    };
    const [after, before] = [moved(by), moved(-by)];
    for (const [at, element] of after.entries()) {
      slopes[at * 3 + axis] = (element - before[at]!) / (2 * by);
    }
  }
  for (let at = 0; at < slopes.length; at += 3) {
    const length = Math.hypot(slopes[at]!, slopes[at + 1]!, slopes[at + 2]!);
    const scale = length > 0 && Number.isFinite(length) ? 1 / length : 0;
    for (let one = at; one < at + 3; one++) {
      slopes[one] = scale === 0 ? 0 : slopes[one]! * scale;
    }
  }
  return slopes;
};

const dot = (a: Triple, b: Triple): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

type Plane = Readonly<{ point: Triple; normal: Triple }>;

/**
 * The point nearest `start` that lies on all the planes as well as can be. Directions that the planes say little about
 * are left alone, so on an edge the point does not slide along it.
 */
const meeting = (start: Triple, planes: readonly Plane[]): Triple => {
  const matrix = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  const wanted: [number, number, number] = [0, 0, 0];
  for (const { point, normal } of planes) {
    const distance = dot(
      normal,
      triple((axis) => point[axis] - start[axis]),
    );
    for (const row of [0, 1, 2] as const) {
      wanted[row] += normal[row] * distance;
      for (const column of [0, 1, 2] as const) {
        matrix[row]![column]! += normal[row] * normal[column];
      }
    }
  }
  // Jacobi: turn the axes until the matrix is a scale along each.
  const axes: Array<[number, number, number]> = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  for (let turn = 0; turn < 8; turn++) {
    for (const [p, q] of [
      [0, 1],
      [0, 2],
      [1, 2],
    ] as const) {
      if (matrix[p]![q] === 0) {
        continue;
      }
      const angle = 0.5 * Math.atan2(2 * matrix[p]![q]!, matrix[q]![q]! - matrix[p]![p]!);
      const [s, c] = [Math.sin(angle), Math.cos(angle)];
      for (const row of matrix) {
        [row[p], row[q]] = [c * row[p]! - s * row[q]!, s * row[p]! + c * row[q]!];
      }
      for (const table of [matrix, axes]) {
        const [first, second] = [[...table[p]!], [...table[q]!]];
        for (const one of [0, 1, 2]) {
          table[p]![one] = c * first[one]! - s * second[one]!;
          table[q]![one] = s * first[one]! + c * second[one]!;
        }
      }
    }
  }
  const most = Math.max(matrix[0]![0]!, matrix[1]![1]!, matrix[2]![2]!);
  let point = start;
  for (const [at, axis] of axes.entries()) {
    const strength = matrix[at]![at]!;
    if (strength > most * flat) {
      const by = dot(axis, wanted) / strength;
      const from = point;
      point = triple((one) => from[one] + axis[one] * by);
    }
  }
  return point;
};

/** The mesh without loose crumbs. A hollow inside the solid has a volume below zero and stays. */
const withoutCrumbs = ({ positions, indices }: FieldMesh): FieldMesh => {
  const parent = new Uint32Array(positions.length / 3).map((_, vertex) => vertex);
  const rootOf = (vertex: number): number => {
    let at = vertex;
    while (parent[at] !== at) {
      parent[at] = parent[parent[at]!]!;
      at = parent[at]!;
    }
    return at;
  };
  for (let at = 0; at < indices.length; at += 3) {
    for (const other of [indices[at + 1]!, indices[at + 2]!]) {
      const [a, b] = [rootOf(indices[at]!), rootOf(other)];
      parent[Math.max(a, b)] = Math.min(a, b);
    }
  }
  const volumes = new Map<number, number>();
  const pointAt = (vertex: number): Triple => triple((axis) => positions[vertex * 3 + axis]!);
  for (let at = 0; at < indices.length; at += 3) {
    const [a, b, c] = [pointAt(indices[at]!), pointAt(indices[at + 1]!), pointAt(indices[at + 2]!)];
    const six = dot(a, [b[1] * c[2] - b[2] * c[1], b[2] * c[0] - b[0] * c[2], b[0] * c[1] - b[1] * c[0]]);
    const root = rootOf(indices[at]!);
    volumes.set(root, (volumes.get(root) ?? 0) + six / 6);
  }
  const least = Math.max(0, ...volumes.values()) * crumb;
  const crumbs = new Set([...volumes].flatMap(([root, volume]) => (volume >= 0 && volume < least ? [root] : [])));
  if (crumbs.size === 0) {
    return { positions, indices };
  }
  return { positions, indices: indices.filter((_, at) => !crumbs.has(rootOf(indices[at - (at % 3)]!))) };
};

/**
 * Mesh the solid of a formula: where its field is below zero, cut off at its bounds.
 *
 * @param program - The formula.
 * @param signal - Stops the work.
 * @returns A closed mesh in the formula's own space, seen against the clock from outside. It has no triangle when the
 *   solid is empty.
 */
export const meshField = (program: FormulaProgram, signal?: AbortSignal): FieldMesh => {
  const grid = gridFor(program);
  const run = fieldRunner(program);
  const { crossings, rings } = march(sample(run, grid, signal), grid, signal);
  const settled = settle(run, crossings, grid);
  const normals = slopesAt(run, settled, grid);
  signal?.throwIfAborted();
  const added: number[] = [];
  const indices: number[] = [];
  // For each line of a ring with a point on an edge of the solid: that point, and the triangle.
  const sharp = new Map<number, Readonly<{ centre: number; triangle: number }>>();
  const joined: Array<
    Readonly<{ from: number; to: number; centre: number; triangle: number; other: number; second: number }>
  > = [];
  const count = crossings.length;
  const planeAt = (vertex: number): Plane => ({
    point: triple((axis) => settled[vertex * 3 + axis]!),
    normal: triple((axis) => normals[vertex * 3 + axis]!),
  });
  for (const { corners, isCentred, cube } of rings) {
    const planes = corners.map((vertex) => planeAt(vertex));
    const isSharp =
      cube !== undefined &&
      planes.some(({ normal }, at) => planes.slice(0, at).some((other) => dot(normal, other.normal) < sharpCosine));
    if (!isSharp && !isCentred) {
      for (let at = 1; at + 1 < corners.length; at++) {
        indices.push(corners[0]!, corners[at]!, corners[at + 1]!);
      }
      continue;
    }
    let middle: Triple = triple((axis) => planes.reduce((sum, { point }) => sum + point[axis], 0) / planes.length);
    if (isSharp) {
      const point = meeting(middle, planes);
      // Outside its own cube it could pass through the surface next door, and on the cube's side it could meet the
      // neighbour's point.
      middle = triple((axis) => {
        const [low, high] = [cube[axis] + nearest, cube[axis] + 1 - nearest].map(
          (place) => grid.low[axis] + place * grid.step[axis],
        );
        return Math.min(Math.max(point[axis], low!), high!);
      });
    }
    const centre = count + added.length / 3;
    added.push(...middle);
    for (const [at, from] of corners.entries()) {
      const to = corners[(at + 1) % corners.length]!;
      const triangle = indices.length;
      if (isSharp) {
        const other = sharp.get(to * count + from);
        if (other) {
          sharp.delete(to * count + from);
          joined.push({ from, to, centre, triangle, other: other.centre, second: other.triangle });
        } else {
          sharp.set(from * count + to, { centre, triangle });
        }
      }
      indices.push(centre, from, to);
    }
  }
  // Join the points on the solid's edge to each other instead of crossing it.
  const once = new Set<string>();
  for (const { from, to, centre, triangle, other, second } of joined) {
    // Two rings can share two lines, and one line between their points is enough.
    const pair = `${centre} ${other}`;
    if (!once.has(pair)) {
      once.add(pair);
      [indices[triangle], indices[triangle + 1], indices[triangle + 2]] = [centre, from, other];
      [indices[second], indices[second + 1], indices[second + 2]] = [other, to, centre];
    }
  }
  const positions = new Float64Array(settled.length + added.length);
  positions.set(settled);
  positions.set(added, settled.length);
  return withoutCrumbs({ positions, indices: Uint32Array.from(indices) });
};
