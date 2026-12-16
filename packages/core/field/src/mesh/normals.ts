/** The mesh after crease splitting: each output vertex names the contour vertex it copies. */
export type FieldCreaseSplit = Readonly<{
  /** Contour vertex of each output vertex. */
  source: Uint32Array;
  normals: Float32Array;
  indices: Uint32Array;
}>;

/** Twice-area normals of every triangle, xyz per triangle. */
const faceNormals = (positions: Float32Array, indices: Uint32Array): Float64Array => {
  const out = new Float64Array(indices.length);
  for (let triangle = 0; triangle < indices.length / 3; triangle++) {
    crossInto({ positions, indices, out }, triangle);
  }
  return out;
};

const crossInto = (
  mesh: Readonly<{
    positions: Float32Array;
    indices: Uint32Array;
    out: Float64Array;
  }>,
  triangle: number,
): void => {
  const { positions, indices, out } = mesh;
  const a = 3 * indices[3 * triangle]!;
  const b = 3 * indices[3 * triangle + 1]!;
  const c = 3 * indices[3 * triangle + 2]!;
  const ux = positions[b]! - positions[a]!;
  const uy = positions[b + 1]! - positions[a + 1]!;
  const uz = positions[b + 2]! - positions[a + 2]!;
  const vx = positions[c]! - positions[a]!;
  const vy = positions[c + 1]! - positions[a + 1]!;
  const vz = positions[c + 2]! - positions[a + 2]!;
  out[3 * triangle] = uy * vz - uz * vy;
  out[3 * triangle + 1] = uz * vx - ux * vz;
  out[3 * triangle + 2] = ux * vy - uy * vx;
};

/**
 * Splits vertex normals at creases. Around each vertex, the fan of triangles is cut at every edge whose two face
 * normals differ by more than the crease angle, and each arc becomes its own vertex with the area-weighted mean of
 * its face normals. A vertex whose fan has no cut keeps the field gradient, when the gradient agrees with its faces
 * within the crease angle. Vertices come out in contour order, then arc order, so the result is deterministic.
 */
export const splitCreases = (
  input: Readonly<{
    positions: Float32Array;
    indices: Uint32Array;
    gradients: Float32Array;
    creaseCos: number;
  }>,
): FieldCreaseSplit => {
  const { positions, indices, gradients, creaseCos } = input;
  const vertexCount = positions.length / 3;
  const halfEdges = indices.length;
  const triangles = halfEdges / 3;
  const face = faceNormals(positions, indices);
  const faceLength = new Float64Array(triangles);
  for (let triangle = 0; triangle < triangles; triangle++) {
    faceLength[triangle] = Math.hypot(face[3 * triangle]!, face[3 * triangle + 1]!, face[3 * triangle + 2]!);
  }
  // A degenerate triangle never makes a crease.
  const isCrease = (first: number, second: number): boolean => {
    const lengths = faceLength[first]! * faceLength[second]!;
    if (!(lengths > 0)) {
      return false;
    }
    const dot =
      face[3 * first]! * face[3 * second]! +
      face[3 * first + 1]! * face[3 * second + 1]! +
      face[3 * first + 2]! * face[3 * second + 2]!;
    return dot < creaseCos * lengths;
  };
  // Outgoing half-edges per vertex (half-edge h = 3t + c runs from corner c to corner c + 1), by counting sort.
  const start = new Uint32Array(vertexCount + 1);
  for (let half = 0; half < halfEdges; half++) {
    start[indices[half]! + 1]!++;
  }
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    start[vertex + 1]! += start[vertex]!;
  }
  const outgoing = new Uint32Array(halfEdges);
  const fill = start.slice(0, vertexCount);
  for (let half = 0; half < halfEdges; half++) {
    outgoing[fill[indices[half]!]!++] = half;
  }
  const next = (half: number): number => half - (half % 3) + ((half + 1) % 3);
  const previous = (half: number): number => half - (half % 3) + ((half + 2) % 3);
  /** The half-edge running the other way, or -1 at a boundary or a non-manifold edge. */
  const opposite = (half: number): number => {
    const from = indices[half]!;
    const to = indices[next(half)]!;
    let found = -1;
    for (let slot = start[to]!; slot < start[to + 1]!; slot++) {
      const candidate = outgoing[slot]!;
      if (indices[next(candidate)] === from) {
        if (found >= 0) {
          return -1;
        }
        found = candidate;
      }
    }
    return found;
  };
  // Rotating around the vertex: forward crosses the edge before the half-edge, backward the half-edge itself.
  const forward = (half: number): number => opposite(previous(half));
  const backward = (half: number): number => {
    const twin = opposite(half);
    return twin < 0 ? -1 : next(twin);
  };
  const group = new Int32Array(halfEdges).fill(-1);
  // At most one vertex per half-edge; grown by doubling from the contour's vertex count.
  let source = new Uint32Array(Math.max(vertexCount, 1));
  let normals = new Float32Array(source.length * 3);
  let count = 0;
  const add = (vertex: number, normal: readonly number[]): void => {
    if (count === source.length) {
      const grownSource = new Uint32Array(source.length * 2);
      grownSource.set(source);
      const grownNormals = new Float32Array(grownSource.length * 3);
      grownNormals.set(normals);
      source = grownSource;
      normals = grownNormals;
    }
    source[count] = vertex;
    normals.set(normal, 3 * count);
    count++;
  };
  const sum = [0, 0, 0];
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    const first = start[vertex]!;
    const last = start[vertex + 1]!;
    const firstGroup = count;
    for (let slot = first; slot < last; slot++) {
      const seed = outgoing[slot]!;
      if (group[seed]! >= 0) {
        continue;
      }
      // Back up to the start of the arc: a crease, a boundary, or once round the whole fan.
      let arcStart = seed;
      for (let steps = last - first; steps > 0; steps--) {
        const before = backward(arcStart);
        if (
          before < 0 ||
          before === seed ||
          group[before]! >= 0 ||
          isCrease(Math.floor(before / 3), Math.floor(arcStart / 3))
        ) {
          break;
        }
        arcStart = before;
      }
      const id = count;
      sum.fill(0);
      let current = arcStart;
      while (current >= 0 && group[current]! < 0) {
        group[current] = id;
        const triangle = Math.floor(current / 3);
        sum[0]! += face[3 * triangle]!;
        sum[1]! += face[3 * triangle + 1]!;
        sum[2]! += face[3 * triangle + 2]!;
        const after = forward(current);
        current = after >= 0 && !isCrease(triangle, Math.floor(after / 3)) ? after : -1;
      }
      const length = Math.hypot(sum[0]!, sum[1]!, sum[2]!);
      const scale = length > 0 ? 1 / length : 0;
      add(vertex, [sum[0]! * scale, sum[1]! * scale, sum[2]! * scale]);
    }
    if (count === firstGroup + 1) {
      // One arc: the gradient is the finer normal, unless it disagrees with the faces (a vertex on a crease).
      const gx = gradients[3 * vertex]!;
      const gy = gradients[3 * vertex + 1]!;
      const gz = gradients[3 * vertex + 2]!;
      const length = Math.hypot(gx, gy, gz);
      const at = 3 * firstGroup;
      const faceNormal = [normals[at]!, normals[at + 1]!, normals[at + 2]!];
      const faceless = faceNormal[0] === 0 && faceNormal[1] === 0 && faceNormal[2] === 0;
      if (length > 0 && Number.isFinite(length)) {
        const unit = [gx / length, gy / length, gz / length];
        const agree = unit[0]! * faceNormal[0]! + unit[1]! * faceNormal[1]! + unit[2]! * faceNormal[2]!;
        if (faceless || agree >= creaseCos) {
          normals.set(unit, at);
        }
      }
    }
  }
  return {
    source: source.slice(0, count),
    normals: normals.slice(0, 3 * count),
    indices: new Uint32Array(group),
  };
};
