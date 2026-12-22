/* oxlint-disable no-bitwise -- integer hashing for open-addressing tables. */

const degreesToRadians = Math.PI / 180;

/** Edge geometry as a de-indexed line soup: every pair of vertices is one segment. @public */
export type EdgeDetectionResult = {
  positions: Float32Array<ArrayBuffer>;
};

const capacityFor = (count: number): number => 2 ** Math.ceil(Math.log2(Math.max(16, count * 2)));

const mix = (hash: number): number => {
  const mixed = Math.imul(hash ^ (hash >>> 15), 0x2c_1b_3c_6d);
  return mixed ^ (mixed >>> 13);
};

/** Numbers the corners of the triangles by exact Float32 position, `-0` as `0`: equal positions, equal numbers. */
const weldCorners = (
  positions: Float32Array,
  { count, indexOf }: { readonly count: number; readonly indexOf: (corner: number) => number },
): Int32Array => {
  // Adding zero turns -0 into 0, so equal values have equal bits.
  const values = new Float32Array(positions.length);
  for (const [index, value] of positions.entries()) {
    values[index] = value + 0;
  }
  const bits = new Int32Array(values.buffer);
  const mask = capacityFor(count) - 1;
  // The first corner found at each position, plus one.
  const slots = new Int32Array(mask + 1);
  const welded = new Int32Array(count);
  for (let corner = 0; corner < count; corner++) {
    const at = indexOf(corner) * 3;
    const [x, y, z] = [bits[at] ?? 0, bits[at + 1] ?? 0, bits[at + 2] ?? 0];
    let slot = mix(Math.imul(Math.imul(x, 0x9e_37_79_b1) ^ y, 0x85_eb_ca_77) ^ z) & mask;
    for (;;) {
      const first = slots[slot]! - 1;
      if (first === -1) {
        slots[slot] = corner + 1;
        welded[corner] = corner;
        break;
      }
      const other = indexOf(first) * 3;
      if ((bits[other] ?? 0) === x && (bits[other + 1] ?? 0) === y && (bits[other + 2] ?? 0) === z) {
        welded[corner] = first;
        break;
      }
      slot = (slot + 1) & mask;
    }
  }
  return welded;
};

/** The directed edges met so far, each named by the corner it starts at and found by the two welded corners it joins. */
class EdgeMap {
  /** The corner each edge starts at, in the order the edges were added. */
  public readonly corners: Int32Array;
  public size = 0;
  /** An edge's place in `corners`, plus one. */
  readonly #slots: Int32Array;
  readonly #mask: number;
  readonly #startOf: (corner: number) => number;
  readonly #endOf: (corner: number) => number;

  public constructor(count: number, ends: { start: (corner: number) => number; end: (corner: number) => number }) {
    this.#mask = capacityFor(count) - 1;
    this.#slots = new Int32Array(this.#mask + 1);
    this.corners = new Int32Array(count);
    this.#startOf = ends.start;
    this.#endOf = ends.end;
  }

  /** The edge from `start` to `end`, or `-1`. */
  public placeOf(start: number, end: number): number {
    return this.#slots[this.#slotOf(start, end)]! - 1;
  }

  public add(corner: number): void {
    this.corners[this.size++] = corner;
    this.#slots[this.#slotOf(this.#startOf(corner), this.#endOf(corner))] = this.size;
  }

  #slotOf(start: number, end: number): number {
    let slot = mix(Math.imul(start, 0x9e_37_79_b1) ^ Math.imul(end, 0x85_eb_ca_77)) & this.#mask;
    for (;;) {
      const edge = this.#slots[slot]! - 1;
      if (edge === -1) {
        return slot;
      }
      const corner = this.corners[edge]!;
      if (this.#startOf(corner) === start && this.#endOf(corner) === end) {
        return slot;
      }
      slot = (slot + 1) & this.#mask;
    }
  }
}

/**
 * Detect boundary and sharp dihedral edges in triangle positions.
 *
 * Vertices are welded by exact Float32 position so indexed meshes and triangle soup
 * share the same classification. Boundary edges are always emitted; shared
 * edges are emitted when their face-normal angle meets the threshold.
 *
 * @param positions - Flat XYZ vertex positions.
 * @param indices - Optional triangle indices; omit for sequential triangle soup.
 * @param thresholdDegrees - Minimum face-normal angle classified as sharp.
 * @returns Line-segment positions, two vertices per segment and no index buffer.
 * @public
 */
export const detectEdges = (
  positions: Float32Array,
  indices: Uint32Array | Uint16Array | undefined,
  thresholdDegrees = 30,
): EdgeDetectionResult => {
  const thresholdCos = Math.cos(thresholdDegrees * degreesToRadians);
  const triangleCount = Math.floor((indices?.length ?? positions.length / 3) / 3);
  const cornerCount = triangleCount * 3;
  const indexOf = (corner: number): number => (indices ? indices[corner]! : corner);
  const nextOf = (corner: number): number => (corner % 3 === 2 ? corner - 2 : corner + 1);
  const welded = weldCorners(positions, { count: cornerCount, indexOf: (corner) => indexOf(corner) });
  const startOf = (corner: number): number => welded[corner]!;
  const endOf = (corner: number): number => welded[nextOf(corner)]!;

  const normals = new Float64Array(cornerCount);
  const edges = new EdgeMap(cornerCount, { start: startOf, end: endOf });
  /** Whether a second triangle has met the edge. */
  const shared = new Uint8Array(cornerCount);
  const edgeVertices: number[] = [];
  const emit = (corner: number): void => {
    for (const end of [corner, nextOf(corner)]) {
      const at = indexOf(end) * 3;
      edgeVertices.push(positions[at] ?? 0, positions[at + 1] ?? 0, positions[at + 2] ?? 0);
    }
  };

  for (let triangle = 0; triangle < cornerCount; triangle += 3) {
    if (
      welded[triangle] === welded[triangle + 1] ||
      welded[triangle + 1] === welded[triangle + 2] ||
      welded[triangle + 2] === welded[triangle]
    ) {
      continue;
    }
    const [a, b, c] = [indexOf(triangle) * 3, indexOf(triangle + 1) * 3, indexOf(triangle + 2) * 3];
    const [bx, by, bz] = [positions[b] ?? 0, positions[b + 1] ?? 0, positions[b + 2] ?? 0];
    const [cbx, cby, cbz] = [(positions[c] ?? 0) - bx, (positions[c + 1] ?? 0) - by, (positions[c + 2] ?? 0) - bz];
    const [abx, aby, abz] = [(positions[a] ?? 0) - bx, (positions[a + 1] ?? 0) - by, (positions[a + 2] ?? 0) - bz];
    const nx = cby * abz - cbz * aby;
    const ny = cbz * abx - cbx * abz;
    const nz = cbx * aby - cby * abx;
    const length = Math.hypot(nx, ny, nz) || 1;
    normals[triangle] = nx / length;
    normals[triangle + 1] = ny / length;
    normals[triangle + 2] = nz / length;

    for (let corner = triangle; corner < triangle + 3; corner++) {
      const opposite = edges.placeOf(endOf(corner), startOf(corner));
      if (opposite !== -1 && shared[opposite] === 0) {
        const first = edges.corners[opposite]!;
        const other = first - (first % 3);
        const cosine =
          normals[triangle]! * normals[other]! +
          normals[triangle + 1]! * normals[other + 1]! +
          normals[triangle + 2]! * normals[other + 2]!;
        if (cosine <= thresholdCos) {
          emit(first);
        }
        shared[opposite] = 1;
      } else if (edges.placeOf(startOf(corner), endOf(corner)) === -1) {
        edges.add(corner);
      }
    }
  }

  for (let edge = 0; edge < edges.size; edge++) {
    if (shared[edge] === 0) {
      emit(edges.corners[edge]!);
    }
  }

  return { positions: new Float32Array(edgeVertices) };
};
