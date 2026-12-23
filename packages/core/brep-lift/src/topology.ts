/**
 * Topology read from the kernel's table at the base (charter step 4): vertices are clusters of trim end points within
 * 1e-5 mm; an edge's other face holds the twin curve (same vertex pair, same midpoint); seams are curves whose twin is
 * on the same face; tangent edges are those where the two faces' normals are parallel at a vertex. Then each vertex
 * gets its solve method: linear, line against quadric, Gauss-Newton or none.
 */
import { evaluateRecord, gradientOf, implicitOf, localOf } from '#base.js';
import type { BaseCurve, BasePart, BaseRecord } from '#base.js';
import { cross3, distance3, dot3, isNear, length3, sub3, unit3 } from '#tape.js';
import type { Vec3 } from '#tape.js';

/** A trim curve with its vertices and neighbour face. */
export type CurveRef = Readonly<{
  face: number;
  loop: number;
  curve: BaseCurve;
  v0: number;
  v1: number;
  /** The face holding the twin curve, the face itself for a seam, or −1. */
  neighbour: number;
}>;

/** How a vertex is solved. */
export type VertexMethod = 'linear' | 'line-quadric' | 'newton' | 'none';

/** A vertex of the base table. */
export type Vertex = {
  readonly id: number;
  readonly point: Vec3;
  readonly faces: readonly number[];
  readonly seamFaces: readonly number[];
  readonly tangentPairs: ReadonlyArray<readonly [number, number]>;
  /** Indices into the auxiliary planes that pass through it. */
  aux: number[];
  method: VertexMethod;
};

/** The topology of a part. */
export type Topology = Readonly<{
  curves: ReadonlyArray<ReadonlyArray<readonly CurveRef[]>>;
  vertices: readonly Vertex[];
}>;

/** A plain plane: a point and a unit normal. */
export type PlainPlane = Readonly<{ point: Vec3; normal: Vec3 }>;

type PlainEquation = Readonly<{
  f: (x: Vec3) => number;
  linear?: PlainPlane;
  quadric?: BaseRecord;
}>;

const planeEquation = (plane: PlainPlane): PlainEquation => ({
  f: (x) => dot3(sub3(x, plane.point), plane.normal),
  linear: plane,
});

/**
 * The plain equations of a vertex: its faces' surfaces (each distinct record once), the contact construction of each
 * tangent pair, the seam half-plane of each seam face and the auxiliary planes.
 * @param vertex - The vertex.
 * @param records - The face records.
 * @param aux - The auxiliary planes.
 * @returns The equations.
 */
export function plainEquations(
  vertex: Vertex,
  records: ReadonlyArray<BaseRecord | undefined>,
  aux: readonly PlainPlane[],
): PlainEquation[] {
  const out: PlainEquation[] = [];
  const seen: BaseRecord[] = [];
  const same = (a: BaseRecord, b: BaseRecord): boolean =>
    a.kind === b.kind &&
    distance3(a.origin, b.origin) < 1e-9 &&
    distance3(a.z, b.z) < 1e-12 &&
    Math.abs(a.radius - b.radius) < 1e-12 &&
    Math.abs(a.major - b.major) < 1e-12 &&
    Math.abs(a.minor - b.minor) < 1e-12;
  for (const face of vertex.faces) {
    const r = records[face]!;
    if (seen.some((other) => same(other, r))) {
      continue;
    }
    seen.push(r);
    out.push(
      r.kind === 'plane'
        ? planeEquation({ point: r.origin, normal: r.z })
        : {
            f: (x) => implicitOf(r, x),
            quadric: r.kind === 'torus' ? undefined : r,
          },
    );
  }
  for (const [a, b] of vertex.tangentPairs) {
    const contact = plainContact(records[a]!, records[b]!);
    if (contact) {
      out.push(contact);
    }
  }
  for (const face of vertex.seamFaces) {
    const r = records[face]!;
    out.push(planeEquation({ point: r.origin, normal: r.y }));
  }
  for (const index of vertex.aux) {
    out.push(planeEquation(aux[index]!));
  }
  return out;
}

function plainContact(a: BaseRecord, b: BaseRecord): PlainEquation | undefined {
  const pair = (p: BaseRecord, q: BaseRecord): PlainEquation | undefined => {
    if (p.kind === 'cylinder' && q.kind === 'plane') {
      return planeEquation({
        point: p.origin,
        normal: unit3(cross3(p.z, q.z)),
      });
    }
    if (p.kind === 'cylinder' && q.kind === 'cylinder') {
      return planeEquation({
        point: p.origin,
        normal: unit3(cross3(p.z, sub3(q.origin, p.origin))),
      });
    }
    if (p.kind === 'torus') {
      let t: [number, number] | undefined;
      switch (q.kind) {
        case 'plane': {
          t = [1, 0];

          break;
        }
        case 'cylinder': {
          t = [0, dot3(q.z, p.z)];

          break;
        }
        case 'cone': {
          t = [Math.sin(q.semiAngle), Math.cos(q.semiAngle) * dot3(q.z, p.z)];

          break;
        }
        // No default
      }
      if (!t) {
        return undefined;
      }
      const [t0, t1] = t;
      return {
        f: (x) => {
          const l = localOf(p, x);
          return (Math.hypot(l[0], l[1]) - p.major) * t0 + l[2] * t1;
        },
      };
    }
    return undefined;
  };
  return pair(a, b) ?? pair(b, a);
}

/**
 * Whether three or more of the linear equations are independent; the best triple by determinant.
 * @param list - The equations.
 * @returns The triple's indices, or `undefined`.
 */
export function bestLinearTriple(list: readonly PlainEquation[]): [number, number, number] | undefined {
  const linear = list.map((equation, index) => ({ equation, index })).filter((item) => item.equation.linear);
  let best: [number, number, number] | undefined;
  let bestDet = 1e-6;
  for (let i = 0; i < linear.length; i += 1) {
    for (let j = i + 1; j < linear.length; j += 1) {
      for (let k = j + 1; k < linear.length; k += 1) {
        const d = Math.abs(
          dot3(
            linear[i]!.equation.linear!.normal,
            cross3(linear[j]!.equation.linear!.normal, linear[k]!.equation.linear!.normal),
          ),
        );
        if (d > bestDet + 1e-12) {
          bestDet = d;
          best = [linear[i]!.index, linear[j]!.index, linear[k]!.index];
        }
      }
    }
  }
  return best;
}

/**
 * The first pair of independent linear equations and a quadric among a vertex's equations.
 * @param list - The equations.
 * @returns Their indices, or `undefined`.
 */
export function lineQuadricOf(list: readonly PlainEquation[]): [number, number, number] | undefined {
  const linear = list.map((equation, index) => ({ equation, index })).filter((item) => item.equation.linear);
  const quadric = list.findIndex((equation) => equation.quadric);
  if (quadric === -1) {
    return undefined;
  }
  for (let i = 0; i < linear.length; i += 1) {
    for (let j = i + 1; j < linear.length; j += 1) {
      if (length3(cross3(linear[i]!.equation.linear!.normal, linear[j]!.equation.linear!.normal)) > 1e-6) {
        return [linear[i]!.index, linear[j]!.index, quadric];
      }
    }
  }
  return undefined;
}

function conditioning(list: readonly PlainEquation[], x: Vec3): number {
  const m = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  const h = 1e-6 * (1 + length3(x));
  for (const equation of list) {
    const g: number[] = [];
    for (let axis = 0; axis < 3; axis += 1) {
      const step = (sign: number): Vec3 => [
        x[0] + (axis === 0 ? sign * h : 0),
        x[1] + (axis === 1 ? sign * h : 0),
        x[2] + (axis === 2 ? sign * h : 0),
      ];
      const a = step(1);
      const b = step(-1);
      g.push((equation.f(a) - equation.f(b)) / (2 * h));
    }
    for (let i = 0; i < 3; i += 1) {
      for (let j = 0; j < 3; j += 1) {
        m[i]![j]! += g[i]! * g[j]!;
      }
    }
  }
  const det =
    m[0]![0]! * (m[1]![1]! * m[2]![2]! - m[1]![2]! * m[2]![1]!) -
    m[0]![1]! * (m[1]![0]! * m[2]![2]! - m[1]![2]! * m[2]![0]!) +
    m[0]![2]! * (m[1]![0]! * m[2]![1]! - m[1]![1]! * m[2]![0]!);
  const trace = m[0]![0]! + m[1]![1]! + m[2]![2]!;
  return det / (trace * trace * trace || 1);
}

/** Trim end points and midpoints within this distance (mm) are one. */
const joinTolerance = 1e-5;
/** The grid's cell: several tolerances wide, so most points look into one cell. */
const joinCell = 8 * joinTolerance;

/**
 * Join points to the first known point within the tolerance, found through a hash grid.
 * @param points - The known points; a point that joins none is appended.
 * @returns The index of a point's vertex.
 */
export function createJoin(points: Vec3[]): (p: Vec3) => number {
  const grid = new Map<number, number[]>();
  // Cells may share a key: the distance decides, the key only narrows.
  const keyOf = (x: number, y: number, z: number): number =>
    (x * 73_856_093 + y * 19_349_663 + z * 83_492_791) % 2 ** 32;
  const cellOf = (value: number, side = 0): number => Math.floor((value + side * joinTolerance) / joinCell);
  return (p) => {
    // Every cell within the tolerance, and half of it again for the rounding of the division.
    const [x, y, z] = [cellOf(p[0], -1.5), cellOf(p[1], -1.5), cellOf(p[2], -1.5)];
    const [nx, ny, nz] = [cellOf(p[0], 1.5) - x, cellOf(p[1], 1.5) - y, cellOf(p[2], 1.5) - z];
    let found = points.length;
    for (let i = 0; i <= nx; i += 1) {
      for (let j = 0; j <= ny; j += 1) {
        for (let k = 0; k <= nz; k += 1) {
          for (const index of grid.get(keyOf(x + i, y + j, z + k)) ?? []) {
            if (index < found && isNear(points[index]!, p, joinTolerance)) {
              found = index;
            }
          }
        }
      }
    }
    if (found === points.length) {
      points.push(p);
      const key = keyOf(cellOf(p[0]), cellOf(p[1]), cellOf(p[2]));
      const cell = grid.get(key);
      if (cell) {
        cell.push(found);
      } else {
        grid.set(key, [found]);
      }
    }
    return found;
  };
}

/**
 * Read the topology of a part at the base and choose each vertex's method.
 * @param part - The base part.
 * @param records - The record of every face matched to a rule (the kernel's record at the base), `undefined` for
 * unmatched faces.
 * @param aux - Auxiliary planes (construction and profile planes) a vertex may add when its faces do not fix it.
 * @returns The topology.
 */
// oxlint-disable-next-line max-lines-per-function -- the topology pass in one place.
export function* readTopology(
  part: BasePart,
  records: ReadonlyArray<BaseRecord | undefined>,
  aux: readonly PlainPlane[],
): Generator<undefined, Topology> {
  const points: Vec3[] = [];
  const vertexOf = createJoin(points);
  const kernelRecord = (face: number): BaseRecord | undefined => part.faces[face]!.record;
  const at = (face: number, uv: readonly [number, number]): Vec3 | undefined => {
    const r = kernelRecord(face);
    return r ? evaluateRecord(r, uv[0], uv[1]) : undefined;
  };
  const flat: Array<{
    ref: {
      face: number;
      loop: number;
      curve: BaseCurve;
      v0: number;
      v1: number;
      neighbour: number;
    };
    mid?: Vec3;
  }> = [];
  const curves: CurveRef[][][] = [];
  for (const face of part.faces) {
    curves.push(
      face.loops.map((loop, loopIndex) =>
        loop.map((curve) => {
          const start = at(face.index, curve.start);
          const end = at(face.index, curve.end);
          const ref = {
            face: face.index,
            loop: loopIndex,
            curve,
            v0: start ? vertexOf(start) : -1,
            v1: end ? vertexOf(end) : -1,
            neighbour: -1,
          };
          flat.push({ ref, mid: at(face.index, curve.mid) });
          return ref;
        }),
      ),
    );
    yield;
  }
  // Curves by vertex pair, whichever way they run, and by vertex; both in curve order.
  const pairOf = ({ v0, v1 }: { v0: number; v1: number }): number =>
    Math.min(v0, v1) * points.length + Math.max(v0, v1);
  const byPair = Map.groupBy(flat, ({ ref }) => pairOf(ref));
  for (const { ref, mid } of flat) {
    if (mid && ref.v0 >= 0) {
      const twin = byPair
        .get(pairOf(ref))!
        .find((other) => other.ref !== ref && other.mid && isNear(other.mid, mid, joinTolerance));
      ref.neighbour = twin?.ref.face ?? -1;
    }
  }
  yield;
  const byVertex = points.map((): CurveRef[] => []);
  for (const { ref } of flat) {
    for (const id of new Set([ref.v0, ref.v1])) {
      byVertex[id]?.push(ref);
    }
  }
  const vertices: Vertex[] = [];
  for (const [id, point] of points.entries()) {
    yield;
    const incident = byVertex[id]!;
    const faces = [...new Set(incident.map((ref) => ref.face))];
    const seamFaces = [...new Set(incident.filter((ref) => ref.neighbour === ref.face).map((ref) => ref.face))];
    const tangentPairs: Array<[number, number]> = [];
    for (const ref of incident) {
      if (ref.neighbour < 0 || ref.neighbour === ref.face) {
        continue;
      }
      const a = records[ref.face];
      const b = records[ref.neighbour];
      if (!a || !b) {
        continue;
      }
      const na = unit3(gradientOf(a, point));
      const nb = unit3(gradientOf(b, point));
      if (length3(cross3(na, nb)) < 1e-6) {
        const pair: [number, number] = [Math.min(ref.face, ref.neighbour), Math.max(ref.face, ref.neighbour)];
        if (!tangentPairs.some((known) => known[0] === pair[0] && known[1] === pair[1])) {
          tangentPairs.push(pair);
        }
      }
    }
    const vertex: Vertex = { id, point, faces, seamFaces, tangentPairs, aux: [], method: 'none' };
    vertices.push(vertex);
    if (!faces.every((face) => records[face] !== undefined)) {
      continue;
    }
    let list = plainEquations(vertex, records, aux);
    const choose = (): VertexMethod => {
      if (bestLinearTriple(list)) {
        return 'linear';
      }
      const lq = lineQuadricOf(list);
      if (lq) {
        return 'line-quadric';
      }
      return conditioning(list, vertex.point) > 1e-9 ? 'newton' : 'none';
    };
    vertex.method = choose();
    if (vertex.method !== 'linear') {
      // Add the auxiliary planes through the vertex (a split of a face along a construction or profile plane).
      const through = aux
        .map((plane, index) => ({ plane, index }))
        .filter(({ plane }) => Math.abs(dot3(sub3(vertex.point, plane.point), plane.normal)) < 1e-7)
        .map(({ index }) => index);
      if (through.length > 0) {
        vertex.aux = through;
        list = plainEquations(vertex, records, aux);
        const method = choose();
        if (method === 'linear' || vertex.method === 'none') {
          vertex.method = method;
        } else {
          vertex.aux = [];
        }
      }
    }
  }
  return { curves, vertices };
}
