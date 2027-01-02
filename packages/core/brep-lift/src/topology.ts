/**
 * Topology read from the kernel's table at the base (charter step 4): vertices are clusters of trim end points within
 * 1e-5 mm; an edge's other face holds the twin curve (same vertex pair, same midpoint); seams are curves whose twin is
 * on the same face; tangent edges are those where the two faces' normals are parallel at a vertex. Then each vertex
 * gets the solve method its faces allow: linear, line against quadric, Gauss-Newton or none.
 */
import { evaluateRecord, gradientOf, implicitOf, localOf } from '#base.js';
import type { BaseCurve, BasePart, BaseRecord } from '#base.js';
import { leastDivisor } from '#room.js';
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
  /** Indices of the auxiliary planes that pass through it, where its faces leave it more than one place. */
  aux: number[];
  method: VertexMethod;
};

/** The topology of a part. */
export type Topology = Readonly<{
  curves: ReadonlyArray<ReadonlyArray<readonly CurveRef[]>>;
  vertices: readonly Vertex[];
  /** The first face with an edge that no face shares, which no solid has; undefined where a trim says too little. */
  open: number | undefined;
  /**
   * Of each face, the first face it hangs together with through edges that two trims share. Such faces are of one solid;
   * those of one solid may be several pieces.
   */
  pieces: readonly number[];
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
 * A vertex's faces, one for each distinct surface among them.
 * @param vertex - The vertex.
 * @param records - The face records.
 * @returns The faces whose record repeats no earlier one's.
 */
export function distinctFaces(
  { faces }: Pick<Vertex, 'faces'>,
  records: ReadonlyArray<BaseRecord | undefined>,
): number[] {
  const out: number[] = [];
  for (const face of faces) {
    const a = records[face]!;
    const repeats = out.some((other) => {
      const b = records[other]!;
      return (
        a.kind === b.kind &&
        // Two pieces of one cylinder may start at different places along its axis.
        (a.kind === 'cylinder'
          ? length3(cross3(sub3(a.origin, b.origin), a.z)) < 1e-9
          : distance3(a.origin, b.origin) < 1e-9) &&
        distance3(a.z, b.z) < 1e-12 &&
        Math.abs(a.radius - b.radius) < 1e-12 &&
        Math.abs(a.major - b.major) < 1e-12 &&
        Math.abs(a.minor - b.minor) < 1e-12
      );
    });
    if (!repeats) {
      out.push(face);
    }
  }
  return out;
}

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
  for (const face of distinctFaces(vertex, records)) {
    const r = records[face]!;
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
    if (p.kind === 'torus' && q.kind === 'plane') {
      const quadric: BaseRecord = { ...p, kind: 'cylinder', radius: p.major };
      return { f: (x) => implicitOf(quadric, x), quadric };
    }
    if (p.kind === 'torus' && q.kind === 'cylinder') {
      return planeEquation({ point: p.origin, normal: q.z });
    }
    if (p.kind === 'torus' && q.kind === 'cone') {
      const [t0, t1] = [Math.sin(q.semiAngle), Math.cos(q.semiAngle) * dot3(q.z, p.z)];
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
 * The linear equations with their indices, one for each normal. Every equation holds at the vertex, so planes of one
 * normal are one plane, and the solves read a plane's normal alone: the first of them answers for all.
 */
const linearOf = (list: readonly PlainEquation[]): Array<Readonly<{ normal: Vec3; index: number }>> => {
  const out: Array<Readonly<{ normal: Vec3; index: number }>> = [];
  for (const [index, { linear }] of list.entries()) {
    if (linear) {
      const { normal } = linear;
      const [x, y, z] = normal;
      const isKnown = out.some(
        ({ normal: [a, b, c] }) => (a === x && b === y && c === z) || (a === -x && b === -y && c === -z),
      );
      if (!isKnown) {
        out.push({ normal, index });
      }
    }
  }
  return out;
};

/**
 * Whether three or more of the linear equations are independent; the best triple by determinant.
 * @param list - The equations.
 * @returns The triple's indices, or `undefined`.
 */
export function bestLinearTriple(list: readonly PlainEquation[]): [number, number, number] | undefined {
  const linear = linearOf(list);
  let best: [number, number, number] | undefined;
  let bestDet = leastDivisor;
  for (let i = 0; i < linear.length; i += 1) {
    for (let j = i + 1; j < linear.length; j += 1) {
      for (let k = j + 1; k < linear.length; k += 1) {
        const d = Math.abs(dot3(linear[i]!.normal, cross3(linear[j]!.normal, linear[k]!.normal)));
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
  const linear = linearOf(list);
  const quadric = list.findIndex((equation) => equation.quadric);
  if (quadric === -1) {
    return undefined;
  }
  for (let i = 0; i < linear.length; i += 1) {
    for (let j = i + 1; j < linear.length; j += 1) {
      if (length3(cross3(linear[i]!.normal, linear[j]!.normal)) > 1e-6) {
        return [linear[i]!.index, linear[j]!.index, quadric];
      }
    }
  }
  return undefined;
}

function conditioning(list: readonly PlainEquation[], x: Vec3): number {
  const gradients = list.map((equation) => gradientOf(equation.f, x));
  const row = (i: 0 | 1 | 2): Vec3 => {
    const sum = (j: 0 | 1 | 2): number => gradients.reduce((total, g) => total + g[i] * g[j], 0);
    return [sum(0), sum(1), sum(2)];
  };
  const [a, b, c] = [row(0), row(1), row(2)];
  const det = dot3(a, cross3(b, c));
  const trace = a[0] + b[1] + c[2];
  return det / (trace * trace * trace || 1);
}

/**
 * How a point is solved from its equations.
 * @param list - The equations.
 * @param point - The point.
 * @returns The method; `none` where they leave it a line or a surface.
 */
export function methodOf(list: readonly PlainEquation[], point: Vec3): VertexMethod {
  if (bestLinearTriple(list)) {
    return 'linear';
  }
  const triple = lineQuadricOf(list);
  if (triple) {
    const [a, b, quadric] = triple;
    const along = unit3(cross3(list[a]!.linear!.normal, list[b]!.linear!.normal));
    // A line that lies in the quadric, as where a wall meets its blend, or only touches it, is cut nowhere.
    if (Math.abs(dot3(unit3(gradientOf(list[quadric]!.f, point)), along)) > 1e-6) {
      return 'line-quadric';
    }
  }
  return conditioning(list, point) > 1e-9 ? 'newton' : 'none';
}

/** Trim end points and midpoints within this distance (mm) are one. */
const joinTolerance = 1e-5;
/** The grid's cell: several tolerances wide, so most points look into one cell. */
const joinCell = 8 * joinTolerance;
/**
 * The unit direction the grid divides space along. Two points are never farther apart along it than they are, and it
 * is no direction a model is built on, so few points share a cell that are not one vertex.
 */
const joinDirection = unit3([0.5377, 0.2683, 0.7993]);

/**
 * Join points to the first known point within the tolerance, found through a hash grid.
 * @param points - The known points; a point that joins none is appended.
 * @returns The index of a point's vertex.
 */
export function createJoin(points: Vec3[]): (p: Vec3) => number {
  const grid = new Map<number, number[]>();
  return (p) => {
    const cellOf = (side: number): number => Math.floor((dot3(p, joinDirection) + side * joinTolerance) / joinCell);
    let found = points.length;
    // The cells within the tolerance, and half of it again for rounding: two at most, for a cell is wider than both sides.
    for (const cell of new Set([cellOf(-1.5), cellOf(1.5)])) {
      for (const index of grid.get(cell) ?? []) {
        if (index < found && isNear(points[index]!, p, joinTolerance)) {
          found = index;
        }
      }
    }
    if (found === points.length) {
      points.push(p);
      const cell = cellOf(0);
      grid.set(cell, [...(grid.get(cell) ?? []), found]);
    }
    return found;
  };
}

/**
 * Read the topology of a part at the base and choose each vertex's method.
 * @param part - The base part.
 * @param records - The record of every face matched to a rule (the kernel's record at the base), `undefined` for
 * unmatched faces.
 * @param aux - Auxiliary planes: of construction and of profiles.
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
  const pieces = part.faces.map((_, index) => index);
  const pieceOf = (face: number): number => {
    let first = face;
    while (pieces[first] !== first) {
      first = pieces[first]!;
    }
    return first;
  };
  for (const { ref, mid } of flat) {
    if (mid && ref.v0 >= 0) {
      const twins = byPair
        .get(pairOf(ref))!
        .filter((other) => other.ref !== ref && other.mid && isNear(other.mid, mid, joinTolerance));
      ref.neighbour = twins[0]?.ref.face ?? -1;
      if (twins.length === 1) {
        // Where two solids touch in an edge, four trims share it.
        const [a, b] = [pieceOf(ref.face), pieceOf(ref.neighbour)];
        pieces[Math.max(a, b)] = Math.min(a, b);
      }
    }
  }
  // Halfway along a trim that is no line or arc may be another place than on its twin: such a part is not judged. An edge
  // of no length, at a pole or an apex, is on one face alone.
  const open = flat.every(({ ref, mid }) => mid && (ref.curve.type === 'line' || ref.curve.type === 'arc'))
    ? flat.find(({ ref, mid }) => ref.neighbour < 0 && !isNear(points[ref.v0]!, mid!, joinTolerance))?.ref.face
    : undefined;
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
      const na = unit3(gradientOf((x) => implicitOf(a, x), point));
      const nb = unit3(gradientOf((x) => implicitOf(b, x), point));
      const pair: [number, number] = [Math.min(ref.face, ref.neighbour), Math.max(ref.face, ref.neighbour)];
      if (
        length3(cross3(na, nb)) < 1e-6 &&
        // The two halves of a circle are on one cylinder, which is no contact.
        distinctFaces({ faces: pair }, records).length > 1 &&
        !tangentPairs.some((known) => known[0] === pair[0] && known[1] === pair[1])
      ) {
        tangentPairs.push(pair);
      }
    }
    const vertex: Vertex = { id, point, faces, seamFaces, tangentPairs, aux: [], method: 'none' };
    vertices.push(vertex);
    if (!faces.every((face) => records[face] !== undefined)) {
      continue;
    }
    vertex.method = methodOf(plainEquations(vertex, records, aux), point);
    if (vertex.method !== 'linear') {
      vertex.aux = aux.flatMap((plane, index) =>
        Math.abs(dot3(sub3(point, plane.point), plane.normal)) < 1e-7 ? [index] : [],
      );
    }
  }
  return { curves, vertices, open, pieces: pieces.map((face) => pieceOf(face)) };
}
