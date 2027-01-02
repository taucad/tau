/**
 * The vertex solves (charter step 5): each vertex of the base topology from the scalar records of its faces, and where
 * those leave it free from a shape of its own (`placeVertex`). A corner of a profile: the line it sweeps, cut by a
 * plane; of the crossings of two walls it is the one the outline turns at. Any other vertex: linear: a 3 by 3 solve of planes and contact constructions. Line against
 * quadric: the line of two planes cut by a cylinder, cone or sphere, the root fixed by its index at the base.
 * Gauss-Newton: unrolled from the base vertex, with guards on the residual and on which root it found.
 */
import type { BaseRecord } from '#base.js';
import { cross3, dot3, length3, scale3, sub3, valuesOf } from '#tape.js';
import type { Term, Vec, Vec3 } from '#tape.js';
import type { Equation, equations } from '#solve.js';
import type { Corner } from '#rules/interpret.js';
import type { GuardSink, RuleSurface, ScalarRecord } from '#surfaces.js';
import { placeVertex } from '#owner.js';
import { bestLinearTriple, distinctFaces, lineQuadricOf, methodOf, plainEquations } from '#topology.js';
import type { PlainPlane, Topology, Vertex } from '#topology.js';

/** What `solveVertices` reads. */
export type VertexSolveInput = Readonly<{
  eq: ReturnType<typeof equations>;
  part: number;
  topology: Topology;
  /** Scalar records by face; `undefined` for a face with no record. */
  records: ReadonlyArray<ScalarRecord | undefined>;
  /** Their base values. */
  plain: ReadonlyArray<BaseRecord | undefined>;
  auxPlanes: readonly PlainPlane[];
  auxScalar: ReadonlyArray<Readonly<{ n: Vec; p: Vec; maker?: symbol | undefined; surface?: RuleSurface }>>;
  /** The corners of the profiles of the build. */
  corners: ReadonlyArray<Pick<Corner, 'p' | 'd' | 'maker'>>;
  /** The extrusions and revolutions that made each face. */
  makers: ReadonlyArray<ReadonlySet<symbol | undefined>>;
  /** The surfaces on each face. */
  surfaces?: ReadonlyArray<readonly RuleSurface[]>;
  /** Whether a value that is zero at the base is zero for every slot value. */
  identical: (value: Term) => boolean;
  guard: GuardSink;
  /**
   * Receives a value that is zero at the base and must stay zero for the solve to be the kernel's vertex: an equation
   * of an over-determined vertex the solve does not use, or a tangency read from the base geometry. The lift proves
   * each an identity at generic points, or marks its slots `equality`.
   */
  coincidence?: (value: Term, detail: string) => void;
}>;

/** Vertex counts by method. Linear ones include the corners of profiles. */
export type VertexCounts = {
  vertices: number;
  linear: number;
  lineQuadric: number;
  newton: number;
  unsolved: number;
};

/**
 * Solve every vertex of a part.
 * @param input - The equations, topology, records and auxiliary planes.
 * @returns The solved vertices by id and the counts by method.
 */
export function* solveVertices(
  input: VertexSolveInput,
): Generator<undefined, { solved: Array<Vec | undefined>; counts: VertexCounts }> {
  const {
    eq,
    part,
    topology,
    records,
    plain,
    auxPlanes,
    auxScalar,
    corners,
    makers,
    surfaces = [],
    identical,
    guard,
    coincidence,
  } = input;
  const sweeps = corners.map(({ p, d, maker }) => ({ p, d, maker, at: valuesOf(p), along: valuesOf(d) }));
  const counts: VertexCounts = {
    vertices: 0,
    linear: 0,
    lineQuadric: 0,
    newton: 0,
    unsolved: 0,
  };
  const solved: Array<Vec | undefined> = topology.vertices.map(() => undefined);
  const scalarEquations = (vertex: Vertex): Equation[] => {
    const out: Equation[] = [];
    for (const face of distinctFaces(vertex, plain)) {
      out.push(eq.surface(records[face]!));
    }
    for (const [a, b] of vertex.tangentPairs) {
      const contact = eq.tangent(records[a]!, records[b]!);
      if (contact) {
        out.push(contact);
      }
    }
    for (const face of vertex.seamFaces) {
      out.push(eq.plane(records[face]!.y, records[face]!.origin));
    }
    for (const index of vertex.aux) {
      out.push(eq.plane(auxScalar[index]!.n, auxScalar[index]!.p));
    }
    return out;
  };
  /**
   * The corners of profiles a vertex is at the base, where the line each sweeps meets one of the vertex's planes. Every
   * other equation must hold there for every slot value. Two circles cross twice, and so do a line and a circle: the corner
   * says which crossing the outline turns at, however far a drag goes, and also past a drag that makes it turn the
   * other way, which swaps the two. One of another solid is there by chance.
   */
  const cornersAt = (
    { point }: Vertex,
    own: ReadonlySet<symbol | undefined>,
    [list, plainList]: readonly [readonly Equation[], ReturnType<typeof plainEquations>],
  ): Array<Readonly<{ x: Vec; plane: number; isOwn: boolean; holds: boolean }>> =>
    sweeps.flatMap(({ p, d, maker, at, along }) => {
      if (length3(cross3(sub3(point, at), along)) > 1e-7) {
        return [];
      }
      const plane = plainList.findIndex(({ linear }) => linear && Math.abs(dot3(linear.normal, along)) > 1e-6);
      if (plane === -1) {
        return [];
      }
      const { f, linear } = list[plane]!;
      const x = eq.math.vsub(p, eq.math.vmul(d, eq.math.div(f(p), eq.math.vdot(linear!.n, d))));
      const holds = list.every((equation) => {
        const value = equation.f(x);
        return Math.abs(value.v) < 1e-6 && identical(value);
      });
      return [{ x, plane, isOwn: own.has(maker), holds }];
    });
  /** Whether a plane holds the axis of a round face of a vertex, for every slot value. */
  const isDiameter = ({ faces }: Vertex, index: number): boolean =>
    faces.some((face) => {
      const { kind, origin, z } = records[face]!;
      const { n, p } = auxScalar[index]!;
      return (
        kind !== 'plane' &&
        [eq.plane(n, p).f(origin), eq.math.vdot(n, z)].every((value) => Math.abs(value.v) < 1e-6 && identical(value))
      );
    });
  /** The faces of the vertices at the other ends of each vertex's edges. */
  const beside = new Map<number, Set<number>>();
  // The curves of every loop of every face.
  for (const { v0, v1 } of topology.curves.flatMap((loops) => loops.flat())) {
    for (const [from, to] of [
      [v0, v1],
      [v1, v0],
    ] as const) {
      const faces = beside.get(from) ?? new Set();
      beside.set(from, faces);
      for (const face of topology.vertices[to]?.faces ?? []) {
        faces.add(face);
      }
    }
  }
  /**
   * Whether a plane is a wall that a blend at a vertex was made from. A blend that stops at a floor leaves the end of its
   * edge there as a vertex of its own, one edge away from it: that one is on the other wall of the blend.
   */
  const isReplaced = ({ id, faces }: Vertex, wall: RuleSurface | undefined): boolean => {
    const isMadeOf = (face: number): RuleSurface[] =>
      (surfaces[face] ?? []).flatMap(({ from = [] }) => (from.some((item) => item === wall) ? from : []));
    return (
      faces.some((face) => isMadeOf(face).length > 0) ||
      [...(beside.get(id) ?? [])].some((next) =>
        isMadeOf(next).some((other) => other !== wall && faces.some((face) => surfaces[face]?.includes(other))),
      )
    );
  };
  for (const vertex of topology.vertices) {
    yield;
    counts.vertices += 1;
    const label = `part ${String(part)} vertex ${String(vertex.id)}`;
    if (!vertex.faces.every((face) => records[face])) {
      counts.unsolved += 1;
      continue;
    }
    const through = vertex.aux;
    vertex.aux = [];
    let list = scalarEquations(vertex);
    let plainList = plainEquations(vertex, plain, auxPlanes);
    const own = new Set(vertex.faces.flatMap((face) => [...(makers[face] ?? [])]));
    own.delete(undefined);
    const points = vertex.method === 'linear' ? [] : cornersAt(vertex, own, [list, plainList]);
    const isFree = vertex.method === 'none' && !points.some(({ isOwn, holds }) => isOwn && holds);
    const placed = placeVertex({
      faces: vertex.method === 'linear' ? 'one' : vertex.method === 'none' ? 'line' : 'several',
      points,
      planes: isFree
        ? through.map((index) => ({
            isOwn: own.has(auxScalar[index]!.maker),
            isDiameter: isDiameter(vertex, index),
            isReplaced: isReplaced(vertex, auxScalar[index]!.surface),
          }))
        : [],
    });
    if ('planes' in placed) {
      vertex.aux = placed.planes.map((at) => through[at]!);
      list = scalarEquations(vertex);
      plainList = plainEquations(vertex, plain, auxPlanes);
      vertex.method = methodOf(plainList, vertex.point);
      if (placed.by === 'marked' && vertex.method !== 'none') {
        const [x, y, z] = vertex.point;
        for (const at of placed.marks) {
          const { n, p } = auxScalar[through[at]!]!;
          coincidence?.(
            eq.plane(n, p).f([eq.math.term(x), eq.math.term(y), eq.math.term(z)]),
            `${label}: only a plane that goes through it at the base places it`,
          );
        }
      }
    }
    if (vertex.method === 'none' && placed.by !== 'point') {
      counts.unsolved += 1;
      continue;
    }
    // The equations a three-equation solve leaves out, and the tangencies read at the base, must keep holding.
    const unused = (x: Vec, used: readonly number[]): void => {
      if (!coincidence) {
        return;
      }
      for (const [index, equation] of list.entries()) {
        if (!used.includes(index)) {
          coincidence(equation.f(x), `${label}: equation ${String(index)} holds at the vertex`);
        }
      }
      for (const [a, b] of vertex.tangentPairs) {
        coincidence(
          eq.tangency(records[a]!, records[b]!, x),
          `${label}: faces ${String(a)} and ${String(b)} stay tangent`,
        );
      }
    };
    if (placed.by === 'point') {
      const { x, plane } = points[placed.at]!;
      vertex.method = 'linear';
      solved[vertex.id] = x;
      unused(x, [plane]);
      for (const other of placed.marks) {
        for (const value of eq.math.vsub(points[other]!.x, x)) {
          coincidence?.(value, `${label}: two points of its outlines are one`);
        }
      }
      counts.linear += 1;
      continue;
    }
    if (vertex.method === 'linear') {
      const triple = bestLinearTriple(plainList)!;
      const point = eq.linear(list[triple[0]]!, list[triple[1]]!, list[triple[2]]!);
      solved[vertex.id] = point;
      unused(point, triple);
      counts.linear += 1;
      continue;
    }
    if (vertex.method === 'line-quadric') {
      const triple = lineQuadricOf(plainList)!;
      const [a, b, c] = triple;
      const point = eq.lineQuadric(list[a]!, list[b]!, list[c]!.quadric!, vertex.point, guard, label);
      if (point) {
        solved[vertex.id] = point;
        unused(point, triple);
        counts.lineQuadric += 1;
        continue;
      }
      vertex.method = 'newton';
    }
    const root = eq.newton(
      list,
      vertex.point,
      guard,
      label,
      curvatureRadius(
        vertex.faces.map((face) => plain[face]!),
        vertex.point,
      ),
    );
    solved[vertex.id] = root;
    // Across the axis lies the same section again, turned half round, where the root's own guard reads the same.
    for (const face of vertex.seamFaces) {
      const [out] = eq.local(records[face]!, root);
      guard(`${label}: Gauss-Newton root keeps its side of the axis`, eq.math.held(out), 'topology');
    }
    counts.newton += 1;
  }
  return { solved, counts };
}

/**
 * The least curvature radius of a vertex's curved faces at the base, for the isolation guard of a Gauss-Newton root:
 * a cylinder's or sphere's radius, a torus's minor radius, a cone's radius at the vertex over the cosine of its angle.
 * @param faces - The faces' base records.
 * @param point - The vertex.
 * @returns The radius in mm; 1 when every face is a plane.
 */
function curvatureRadius(faces: readonly BaseRecord[], point: Vec3): number {
  let out = Number.POSITIVE_INFINITY;
  for (const r of faces) {
    const q = sub3(point, r.origin);
    const along = dot3(q, r.z);
    const rho = length3(sub3(q, scale3(r.z, along)));
    const radius =
      r.kind === 'cylinder' || r.kind === 'sphere'
        ? Math.abs(r.radius)
        : r.kind === 'torus'
          ? Math.abs(r.minor)
          : r.kind === 'cone'
            ? rho / Math.cos(r.semiAngle)
            : Number.POSITIVE_INFINITY;
    if (radius > 0) {
      out = Math.min(out, radius);
    }
  }
  return Number.isFinite(out) ? out : 1;
}
