import type { FieldGrid } from '#mesh/grid.js';
import { checkFieldMeshTriangles } from '#mesh/grid.js';

// Manifold dual contouring over a sampled grid (spike S-06's `dual`, with one vertex per surface component of a
// cell instead of one per cell). Every loop runs in a fixed order over typed arrays, so the same samples and
// gradients give the same bytes. No field value is computed here: crossings interpolate the samples, and normals
// come from the sampler.
//
// Topology. Each cell's surface is the set of loops formed by the segments on its six faces, as in marching
// cubes. A face with two crossings holds one segment; a face with four (diagonal signs) holds two, and the
// asymptotic decider on the face's own four samples says which pair of corners they join, so both cells that
// share the face see the same segments. Each loop is one vertex, so two sheets through one cell (a thin wall)
// get two vertices. The mesh is the dual of that closed marching cubes surface: one quad per sign-changing grid
// edge, joining the loop that holds the edge in each of its four cells. The dual is closed and 2-manifold except
// where one loop on each side of a face holds both of that face's segments (a tunnel thinner than a cell): those
// faces flip their decision and the topology pass runs again.

/** Sign-changing grid edges in node order, ready for the gradient pass. */
export type FieldCrossings = Readonly<{
  /** 1 where a node counts as inside: negative, and not on the outer layer of the grid. */
  inside: Uint8Array<ArrayBuffer>;
  /** Node at the low end of each crossing edge, ascending. */
  edgeNode: Uint32Array;
  /** Axis of each crossing edge. */
  edgeAxis: Uint8Array<ArrayBuffer>;
  /** Crossing point of each edge, xyz. */
  points: Float32Array;
}>;

/** Vertices and outward-wound triangles of a contour. */
export type FieldContour = Readonly<{
  positions: Float32Array;
  indices: Uint32Array;
}>;

const cornerOffset = (corner: number, axis: number): number => Math.floor(corner / 2 ** axis) % 2;

/** Local edge `axis * 4 + low + 2 * high`, where low and high are the start corner's offsets on the other axes. */
const localEdge = (axis: number, offsets: readonly number[]): number => {
  const [low, high] = [0, 1, 2].filter((other) => other !== axis).map((other) => offsets[other]!);
  return axis * 4 + low! + 2 * high!;
};

const cornerOf = (offsets: readonly number[]): number => offsets[0]! + 2 * offsets[1]! + 4 * offsets[2]!;

/** Per local edge: axis, start corner, end corner and slot in the edge's quad. */
const edgeAxisOf = new Uint8Array(12);
const edgeStartOf = new Uint8Array(12);
const edgeEndOf = new Uint8Array(12);
const edgeSlotOf = new Uint8Array(12);
// The quad runs counter-clockwise seen from +axis through the cells at (b, c) offsets (-1,-1), (0,-1), (0,0),
// (-1,0) from the edge's start node. Seen from the cell, the edge starts at (1,1), (0,1), (0,0), (1,0).
const slotByStart = [2, 1, 3, 0];
for (let corner = 0; corner < 8; corner++) {
  const offsets = [0, 1, 2].map((axis) => cornerOffset(corner, axis));
  for (let axis = 0; axis < 3; axis++) {
    if (offsets[axis] === 0) {
      const edge = localEdge(axis, offsets);
      edgeAxisOf[edge] = axis;
      edgeStartOf[edge] = corner;
      edgeEndOf[edge] = corner + 2 ** axis;
      const b = offsets[(axis + 1) % 3]!;
      const c = offsets[(axis + 2) % 3]!;
      edgeSlotOf[edge] = slotByStart[b + 2 * c]!;
    }
  }
}

/**
 * Per face (normal axis, side): its four corners in the face's own order (00, 10, 01, 11 along the next two axes),
 * its four edges (u at v=0, u at v=1, v at u=0, v at u=1), its normal axis and side.
 */
const faceTable = (() => {
  const faces: Array<Readonly<{ axis: number; side: number; corners: number[]; edges: number[] }>> = [];
  for (let axis = 0; axis < 3; axis++) {
    for (let side = 0; side < 2; side++) {
      const u = (axis + 1) % 3;
      const v = (axis + 2) % 3;
      const at = (du: number, dv: number): number[] => {
        const offsets = [0, 0, 0];
        offsets[axis] = side;
        offsets[u] = du;
        offsets[v] = dv;
        return offsets;
      };
      faces.push({
        axis,
        side,
        corners: [cornerOf(at(0, 0)), cornerOf(at(1, 0)), cornerOf(at(0, 1)), cornerOf(at(1, 1))],
        edges: [localEdge(u, at(0, 0)), localEdge(u, at(0, 1)), localEdge(v, at(0, 0)), localEdge(v, at(1, 0))],
      });
    }
  }
  return faces;
})();

/** A sample as the mesher reads it: an outer-layer node or a NaN counts as exactly on the outside. */
const effectiveValue = (values: Float32Array, inside: Uint8Array<ArrayBuffer>, node: number): number => {
  const value = values[node]!;
  if (inside[node] === 1) {
    return value;
  }
  return Number.isNaN(value) ? 0 : Math.max(value, 0);
};

/** Marks inside nodes: negative samples off the outer layer of the grid. */
const markInside = (grid: FieldGrid, values: Float32Array): Uint8Array<ArrayBuffer> => {
  const [nx, ny, nz] = grid.nodes;
  const inside = new Uint8Array(values.length);
  for (let k = 1; k < nz - 1; k++) {
    for (let j = 1; j < ny - 1; j++) {
      const row = nx * (j + ny * k);
      for (let i = 1; i < nx - 1; i++) {
        inside[row + i] = values[row + i]! < 0 ? 1 : 0;
      }
    }
  }
  return inside;
};

type CrossingVisitor = (node: number, axis: number, at: readonly number[]) => void;

/** Calls `visit` for every sign-changing grid edge in node order, then axis order. */
const forEachCrossing = (grid: FieldGrid, inside: Uint8Array<ArrayBuffer>, visit: CrossingVisitor): void => {
  const [nx, ny] = grid.nodes;
  const strides = [1, nx, nx * ny];
  const at = [0, 0, 0];
  for (let node = 0; node < inside.length; node++) {
    at[0] = node % nx;
    at[1] = Math.floor(node / nx) % ny;
    at[2] = Math.floor(node / (nx * ny));
    const sign = inside[node];
    for (let axis = 0; axis < 3; axis++) {
      if (at[axis]! + 1 < grid.nodes[axis]! && inside[node + strides[axis]!] !== sign) {
        visit(node, axis, at);
      }
    }
  }
};

/**
 * Pass 1: every sign-changing grid edge. The outer layer of nodes counts as outside whatever it holds, so the
 * surface closes at the grid boundary even when the declared box is too small. Refuses a job above the triangle
 * ceiling before allocating it.
 */
export const findFieldCrossings = (grid: FieldGrid, values: Float32Array): FieldCrossings => {
  const inside = markInside(grid, values);
  let count = 0;
  forEachCrossing(grid, inside, () => {
    count++;
  });
  // One quad, two triangles, per crossing edge.
  checkFieldMeshTriangles(2 * count);
  const edgeNode = new Uint32Array(count);
  const edgeAxis = new Uint8Array(count);
  const points = new Float32Array(3 * count);
  const strides = [1, grid.nodes[0], grid.nodes[0] * grid.nodes[1]];
  let edge = 0;
  forEachCrossing(grid, inside, (node, axis, at) => {
    const a = effectiveValue(values, inside, node);
    const b = effectiveValue(values, inside, node + strides[axis]!);
    let t = a / (a - b);
    if (!(t >= 0 && t <= 1)) {
      t = 0.5;
    }
    edgeNode[edge] = node;
    edgeAxis[edge] = axis;
    for (let component = 0; component < 3; component++) {
      points[3 * edge + component] =
        grid.origin[component]! + grid.cell * (at[component]! + (component === axis ? t : 0));
    }
    edge++;
  });
  return { inside, edgeNode, edgeAxis, points };
};

/** Symmetric 3x3 eigen-decomposition by eight cyclic Jacobi sweeps, in place: `m` ends diagonal. */
const jacobi = (m: Float64Array, vectors: Float64Array): void => {
  vectors.fill(0);
  vectors[0] = 1;
  vectors[4] = 1;
  vectors[8] = 1;
  for (let sweep = 0; sweep < 8; sweep++) {
    for (const [p, q] of [
      [0, 1],
      [0, 2],
      [1, 2],
    ] as const) {
      const apq = m[p * 3 + q]!;
      if (Math.abs(apq) < 1e-30) {
        continue;
      }
      const theta = (m[q * 3 + q]! - m[p * 3 + p]!) / (2 * apq);
      const t = (theta < 0 ? -1 : 1) / (Math.abs(theta) + Math.hypot(theta, 1));
      const cos = 1 / Math.hypot(t, 1);
      const sin = t * cos;
      for (let r = 0; r < 3; r++) {
        const mrp = m[r * 3 + p]!;
        const mrq = m[r * 3 + q]!;
        m[r * 3 + p] = cos * mrp - sin * mrq;
        m[r * 3 + q] = sin * mrp + cos * mrq;
      }
      for (let r = 0; r < 3; r++) {
        const mpr = m[p * 3 + r]!;
        const mqr = m[q * 3 + r]!;
        m[p * 3 + r] = cos * mpr - sin * mqr;
        m[q * 3 + r] = sin * mpr + cos * mqr;
      }
      for (let r = 0; r < 3; r++) {
        const vrp = vectors[r * 3 + p]!;
        const vrq = vectors[r * 3 + q]!;
        vectors[r * 3 + p] = cos * vrp - sin * vrq;
        vectors[r * 3 + q] = sin * vrp + cos * vrq;
      }
    }
  }
};

/** The face decision: whether corners 00 and 11 of an ambiguous face are joined, by the asymptotic decider. */
const joinsDiagonal = (corners: Float64Array, inside00: boolean): boolean => {
  const [f00, f10, f01, f11] = corners as unknown as [number, number, number, number];
  const saddle = (f00 * f11 - f10 * f01) / (f00 + f11 - f10 - f01);
  // Without a usable saddle value, outside corners join and inside corners stay apart.
  return Number.isNaN(saddle) ? !inside00 : saddle < 0 === inside00;
};

/** A growable list of face keys. */
class KeyList {
  private keys = new Float64Array(256);
  private size = 0;

  public push(key: number): void {
    if (this.size === this.keys.length) {
      const grown = new Float64Array(this.keys.length * 2);
      grown.set(this.keys);
      this.keys = grown;
    }
    this.keys[this.size++] = key;
  }

  /** Keys that were pushed twice, ascending. */
  public duplicates(): Float64Array {
    const sorted = this.keys.slice(0, this.size).sort();
    const out: number[] = [];
    for (let index = 1; index < sorted.length; index++) {
      if (sorted[index] === sorted[index - 1]) {
        out.push(sorted[index]!);
      }
    }
    return Float64Array.from(out);
  }
}

/** What the emitting pass writes. */
type Emit = Readonly<{
  gradients: Float32Array;
  positions: Float32Array;
  /** Vertex of each crossing edge's quad, four per edge in quad order. */
  quads: Uint32Array;
}>;

type WalkInput = Readonly<{
  grid: FieldGrid;
  values: Float32Array;
  crossings: FieldCrossings;
  /** Face keys whose decision is flipped. */
  flipped: ReadonlySet<number>;
  emit?: Emit;
}>;

/**
 * Walks every cell in node order and forms its loops. Without `emit` it collects the faces in conflict; with it,
 * it places one vertex per loop and records the vertex in the quads of the loop's edges.
 */
class CellWalker {
  public vertices = 0;
  // oxlint-disable-next-line @typescript-eslint/parameter-properties -- erasableSyntaxOnly forbids parameter properties
  private readonly input: WalkInput;
  private readonly cornerNode: readonly number[];
  private readonly layer: number;
  private readonly flags = new KeyList();
  private readonly corner = new Uint8Array(8);
  private readonly crosses = new Uint8Array(12);
  private readonly linkA = new Int8Array(12);
  private readonly linkB = new Int8Array(12);
  private readonly loopOf = new Int8Array(12);
  private readonly faceValues = new Float64Array(4);
  /** Per ambiguous face of the current cell: its key and one edge on each of its two segments. */
  private readonly ambiguousKeys = new Float64Array(6);
  private readonly ambiguousEdges = new Int8Array(12);
  private ambiguous = 0;
  // Emitting pass: crossing edge ids of node layers k and k + 1, three per node, and QEF scratch.
  private lower: Int32Array;
  private upper: Int32Array;
  private cursor = 0;
  private readonly loopEdges = new Int32Array(12);
  private readonly low = new Float64Array(3);
  private readonly ata = new Float64Array(9);
  private readonly atb = new Float64Array(3);
  private readonly eigenvectors = new Float64Array(9);
  private readonly mass = new Float64Array(3);

  public constructor(input: WalkInput) {
    this.input = input;
    const [nx, ny] = input.grid.nodes;
    this.layer = nx * ny;
    this.cornerNode = Array.from({ length: 8 }, (_, corner) =>
      [0, 1, 2].reduce((sum, axis) => sum + cornerOffset(corner, axis) * [1, nx, nx * ny][axis]!, 0),
    );
    const size = input.emit ? this.layer * 3 : 0;
    this.lower = new Int32Array(size);
    this.upper = new Int32Array(size);
  }

  /** Face keys where the cells on both sides hold both segments in one loop, ascending. */
  public conflicts(): Float64Array {
    return this.flags.duplicates();
  }

  public walk(): void {
    const [nx, ny, nz] = this.input.grid.nodes;
    this.fillLayer(this.upper, 0);
    for (let k = 0; k < nz - 1; k++) {
      [this.lower, this.upper] = [this.upper, this.lower];
      this.fillLayer(this.upper, k + 1);
      for (let j = 0; j < ny - 1; j++) {
        for (let i = 0; i < nx - 1; i++) {
          this.visitCell([i, j, k]);
        }
      }
    }
  }

  private fillLayer(map: Int32Array, k: number): void {
    if (!this.input.emit) {
      return;
    }
    map.fill(-1);
    const { edgeNode, edgeAxis } = this.input.crossings;
    const end = (k + 1) * this.layer;
    while (this.cursor < edgeNode.length && edgeNode[this.cursor]! < end) {
      map[(edgeNode[this.cursor]! - k * this.layer) * 3 + edgeAxis[this.cursor]!] = this.cursor;
      this.cursor++;
    }
  }

  private visitCell(at: readonly [number, number, number]): void {
    const { grid, crossings } = this.input;
    const base = at[0] + grid.nodes[0] * (at[1] + grid.nodes[1] * at[2]);
    let count = 0;
    for (let q = 0; q < 8; q++) {
      this.corner[q] = crossings.inside[base + this.cornerNode[q]!]!;
      count += this.corner[q]!;
    }
    if (count === 0 || count === 8) {
      return;
    }
    for (let edge = 0; edge < 12; edge++) {
      this.crosses[edge] = this.corner[edgeStartOf[edge]!] === this.corner[edgeEndOf[edge]!] ? 0 : 1;
    }
    this.linkA.fill(-1);
    this.linkB.fill(-1);
    this.ambiguous = 0;
    for (const face of faceTable) {
      this.linkFace(face, base);
    }
    const loops = this.formLoops();
    if (this.input.emit) {
      for (let loop = 0; loop < loops; loop++) {
        this.emitLoop({ loop, base, at });
      }
    } else {
      // A face conflicts on this side when both its segments are in one loop; the key counts only when the cell
      // on the other side pushes it too.
      for (let face = 0; face < this.ambiguous; face++) {
        if (this.loopOf[this.ambiguousEdges[2 * face]!] === this.loopOf[this.ambiguousEdges[2 * face + 1]!]) {
          this.flags.push(this.ambiguousKeys[face]!);
        }
      }
    }
    this.vertices += loops;
  }

  private link(a: number, b: number): void {
    for (const [from, to] of [
      [a, b],
      [b, a],
    ] as const) {
      if (this.linkA[from]! < 0) {
        this.linkA[from] = to;
      } else {
        this.linkB[from] = to;
      }
    }
  }

  /** Adds the segments of one face of the cell. */
  private linkFace(face: (typeof faceTable)[number], base: number): void {
    const { crosses } = this;
    const [edgeU0, edgeU1, edgeV0, edgeV1] = face.edges as [number, number, number, number];
    const crossing = crosses[edgeU0]! + crosses[edgeU1]! + crosses[edgeV0]! + crosses[edgeV1]!;
    if (crossing === 2) {
      const ends = face.edges.filter((edge) => crosses[edge] === 1);
      this.link(ends[0]!, ends[1]!);
      return;
    }
    if (crossing !== 4) {
      return;
    }
    const { values, crossings, flipped } = this.input;
    for (let slot = 0; slot < 4; slot++) {
      this.faceValues[slot] = effectiveValue(values, crossings.inside, base + this.cornerNode[face.corners[slot]!]!);
    }
    const key = (base + this.cornerNode[face.corners[0]!]!) * 3 + face.axis;
    const join = joinsDiagonal(this.faceValues, this.corner[face.corners[0]!] === 1) !== flipped.has(key);
    if (join) {
      // Corners 00 and 11 meet across the face: cut off 10 (edges u0, v1) and 01 (edges u1, v0).
      this.link(edgeU0, edgeV1);
      this.link(edgeU1, edgeV0);
    } else {
      this.link(edgeU0, edgeV0);
      this.link(edgeU1, edgeV1);
    }
    // Edges u0 and u1 always lie on different segments of the face.
    this.ambiguousEdges[2 * this.ambiguous] = edgeU0;
    this.ambiguousEdges[2 * this.ambiguous + 1] = edgeU1;
    this.ambiguousKeys[this.ambiguous++] = key;
  }

  /** Numbers the loops of the cell from its lowest crossing edge up, and returns their count. */
  private formLoops(): number {
    const { crosses, loopOf, linkA, linkB } = this;
    loopOf.fill(-1);
    let loops = 0;
    for (let edge = 0; edge < 12; edge++) {
      if (crosses[edge] === 0 || loopOf[edge]! >= 0) {
        continue;
      }
      let current = edge;
      while (current >= 0 && loopOf[current]! < 0) {
        loopOf[current] = loops;
        const a = linkA[current]!;
        const b = linkB[current]!;
        if (a >= 0 && loopOf[a]! < 0) {
          current = a;
        } else {
          current = b >= 0 && loopOf[b]! < 0 ? b : -1;
        }
      }
      loops++;
    }
    return loops;
  }

  private emitLoop(
    cell: Readonly<{
      loop: number;
      base: number;
      at: readonly [number, number, number];
    }>,
  ): void {
    const emit = this.input.emit!;
    const { grid } = this.input;
    const { loop, base, at } = cell;
    const vertex = this.vertices + loop;
    let size = 0;
    for (let edge = 0; edge < 12; edge++) {
      if (this.loopOf[edge] !== loop) {
        continue;
      }
      const start = edgeStartOf[edge]!;
      const upper = cornerOffset(start, 2);
      const map = upper === 0 ? this.lower : this.upper;
      const node = base + this.cornerNode[start]! - (at[2] + upper) * this.layer;
      const id = map[node * 3 + edgeAxisOf[edge]!]!;
      this.loopEdges[size++] = id;
      emit.quads[id * 4 + edgeSlotOf[edge]!] = vertex;
    }
    for (let axis = 0; axis < 3; axis++) {
      this.low[axis] = grid.origin[axis]! + grid.cell * at[axis]!;
    }
    this.placeVertex(size, vertex);
  }

  /**
   * The vertex of one loop: the point nearest, in least squares, to the tangent planes at its crossings, about
   * their mean; directions the planes do not constrain keep the mean (eigenvalues under 0.1 of the largest are
   * dropped). The result is clamped to the cell so quads cannot fold through their neighbours.
   */
  private placeVertex(count: number, vertex: number): void {
    const { points } = this.input.crossings;
    const { gradients, positions } = this.input.emit!;
    const { loopEdges, mass, ata, atb, eigenvectors, low } = this;
    mass.fill(0);
    for (let index = 0; index < count; index++) {
      for (let axis = 0; axis < 3; axis++) {
        mass[axis]! += points[3 * loopEdges[index]! + axis]!;
      }
    }
    for (let axis = 0; axis < 3; axis++) {
      mass[axis]! /= count;
    }
    ata.fill(0);
    atb.fill(0);
    for (let index = 0; index < count; index++) {
      const edge = loopEdges[index]!;
      const length = Math.hypot(gradients[3 * edge]!, gradients[3 * edge + 1]!, gradients[3 * edge + 2]!);
      if (!(length > 0 && Number.isFinite(length))) {
        continue;
      }
      const gx = gradients[3 * edge]! / length;
      const gy = gradients[3 * edge + 1]! / length;
      const gz = gradients[3 * edge + 2]! / length;
      const r =
        gx * (points[3 * edge]! - mass[0]!) +
        gy * (points[3 * edge + 1]! - mass[1]!) +
        gz * (points[3 * edge + 2]! - mass[2]!);
      ata[0]! += gx * gx;
      ata[1]! += gx * gy;
      ata[2]! += gx * gz;
      ata[4]! += gy * gy;
      ata[5]! += gy * gz;
      ata[8]! += gz * gz;
      atb[0]! += gx * r;
      atb[1]! += gy * r;
      atb[2]! += gz * r;
    }
    ata[3] = ata[1]!;
    ata[6] = ata[2]!;
    ata[7] = ata[5]!;
    jacobi(ata, eigenvectors);
    const largest = Math.max(ata[0]!, ata[4]!, ata[8]!);
    const { cell } = this.input.grid;
    for (let axis = 0; axis < 3; axis++) {
      let position = mass[axis]!;
      for (let column = 0; column < 3; column++) {
        const value = ata[column * 4]!;
        if (value > 0.1 * largest) {
          const projection =
            eigenvectors[column]! * atb[0]! + eigenvectors[3 + column]! * atb[1]! + eigenvectors[6 + column]! * atb[2]!;
          position += (eigenvectors[axis * 3 + column]! * projection) / value;
        }
      }
      positions[3 * vertex + axis] = Math.min(Math.max(position, low[axis]!), low[axis]! + cell);
    }
  }
}

const distance2 = (positions: Float32Array, a: number, b: number): number =>
  (positions[3 * a]! - positions[3 * b]!) ** 2 +
  (positions[3 * a + 1]! - positions[3 * b + 1]!) ** 2 +
  (positions[3 * a + 2]! - positions[3 * b + 2]!) ** 2;

/** Rounds of face flips before the topology is taken as it stands. */
const maxFlipRounds = 8;

/** Settles the face decisions: flips every face in conflict until none is left or the rounds run out. */
const settleFaces = (
  input: Omit<WalkInput, 'emit' | 'flipped'>,
): Readonly<{ flipped: Set<number>; vertices: number }> => {
  const flipped = new Set<number>();
  let walker = new CellWalker({ ...input, flipped });
  walker.walk();
  for (let round = 0; round < maxFlipRounds; round++) {
    const conflicts = walker.conflicts();
    if (conflicts.length === 0) {
      break;
    }
    for (const key of conflicts) {
      if (flipped.has(key)) {
        flipped.delete(key);
      } else {
        flipped.add(key);
      }
    }
    walker = new CellWalker({ ...input, flipped });
    walker.walk();
  }
  return { flipped, vertices: walker.vertices };
};

/**
 * Pass 2: loops, vertices and triangles. `gradients` holds xyz per crossing at any positive scale. Triangles wind
 * outward (the field is negative inside).
 */
export const buildFieldContour = (
  input: Readonly<{
    grid: FieldGrid;
    values: Float32Array;
    crossings: FieldCrossings;
    gradients: Float32Array;
  }>,
): FieldContour => {
  const { grid, values, crossings, gradients } = input;
  const { inside, edgeNode } = crossings;
  const { flipped, vertices } = settleFaces({ grid, values, crossings });
  const edges = edgeNode.length;
  const positions = new Float32Array(vertices * 3);
  const quads = new Uint32Array(edges * 4);
  new CellWalker({
    grid,
    values,
    crossings,
    flipped,
    emit: { gradients, positions, quads },
  }).walk();
  const indices = new Uint32Array(edges * 6);
  for (let edge = 0; edge < edges; edge++) {
    let a = quads[edge * 4]!;
    const b = quads[edge * 4 + 1]!;
    let c = quads[edge * 4 + 2]!;
    const d = quads[edge * 4 + 3]!;
    // The quad is counter-clockwise seen from +axis; that faces outward when the edge's start node is outside.
    if (inside[edgeNode[edge]!] === 1) {
      [a, c] = [c, a];
    }
    // Split along the shorter diagonal; a tie keeps a-c.
    const triangles = distance2(positions, b, d) < distance2(positions, a, c) ? [a, b, d, b, c, d] : [a, b, c, a, c, d];
    indices.set(triangles, edge * 6);
  }
  return { positions, indices };
};
