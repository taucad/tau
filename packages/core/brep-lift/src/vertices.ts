/**
 * The vertex solves (charter step 5): each vertex of the base topology from the scalar records of its faces, by the
 * method the topology chose. Linear: a 3 by 3 solve of planes and contact constructions. Line against quadric: the
 * line of two planes cut by a cylinder, cone or sphere, the root fixed by its index at the base. Gauss-Newton:
 * unrolled from the base vertex, with a residual guard.
 */
import type { BaseRecord } from '#base.js';
import { distance3, dot3, length3, scale3, sub3 } from '#tape.js';
import type { Term, Vec, Vec3 } from '#tape.js';
import type { Equation, equations } from '#solve.js';
import type { GuardSink, ScalarRecord } from '#surfaces.js';
import { bestLinearTriple, lineQuadricOf, plainEquations } from '#topology.js';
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
  auxScalar: ReadonlyArray<Readonly<{ n: Vec; p: Vec }>>;
  guard: GuardSink;
  /**
   * Receives a value that is zero at the base and must stay zero for the solve to be the kernel's vertex: an equation
   * of an over-determined vertex the solve does not use, or a tangency read from the base geometry. The lift proves
   * each an identity at generic points, or marks its slots `equality`.
   */
  coincidence?: (value: Term, detail: string) => void;
}>;

/** Vertex counts by method. */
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
  const { eq, part, topology, records, plain, auxPlanes, auxScalar, guard, coincidence } = input;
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
    const seen: BaseRecord[] = [];
    for (const face of vertex.faces) {
      const r = plain[face]!;
      if (
        seen.some(
          (other) =>
            other.kind === r.kind &&
            distance3(other.origin, r.origin) < 1e-9 &&
            distance3(other.z, r.z) < 1e-12 &&
            Math.abs(other.radius - r.radius) < 1e-12 &&
            Math.abs(other.major - r.major) < 1e-12 &&
            Math.abs(other.minor - r.minor) < 1e-12,
        )
      ) {
        continue;
      }
      seen.push(r);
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
  for (const vertex of topology.vertices) {
    yield;
    counts.vertices += 1;
    const label = `part ${String(part)} vertex ${String(vertex.id)}`;
    if (vertex.method === 'none') {
      counts.unsolved += 1;
      continue;
    }
    const list = scalarEquations(vertex);
    const plainList = plainEquations(vertex, plain, auxPlanes);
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
    solved[vertex.id] = eq.newton(
      list,
      vertex.point,
      guard,
      label,
      curvatureRadius(
        vertex.faces.map((face) => plain[face]!),
        vertex.point,
      ),
    );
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
