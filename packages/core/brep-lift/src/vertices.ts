/**
 * The vertex solves (charter step 5): each vertex of the base topology from the scalar records of its faces, by the
 * method the topology chose. Linear: a 3 by 3 solve of planes and contact constructions. Line against quadric: the
 * line of two planes cut by a cylinder, cone or sphere, the root fixed by its index at the base. Gauss-Newton:
 * unrolled from the base vertex, with a residual guard.
 */
import type { BaseRecord } from '#base.js';
import { distance3 } from '#tape.js';
import type { Vec } from '#tape.js';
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
export function solveVertices(input: VertexSolveInput): {
  solved: Array<Vec | undefined>;
  counts: VertexCounts;
} {
  const { eq, part, topology, records, plain, auxPlanes, auxScalar, guard } = input;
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
    counts.vertices += 1;
    const label = `part ${String(part)} vertex ${String(vertex.id)}`;
    if (vertex.method === 'none') {
      counts.unsolved += 1;
      continue;
    }
    const list = scalarEquations(vertex);
    const plainList = plainEquations(vertex, plain, auxPlanes);
    if (vertex.method === 'linear') {
      const [a, b, c] = bestLinearTriple(plainList)!;
      solved[vertex.id] = eq.linear(list[a]!, list[b]!, list[c]!);
      counts.linear += 1;
      continue;
    }
    if (vertex.method === 'line-quadric') {
      const [a, b, c] = lineQuadricOf(plainList)!;
      const point = eq.lineQuadric(list[a]!, list[b]!, list[c]!.quadric!, vertex.point, guard, label);
      if (point) {
        solved[vertex.id] = point;
        counts.lineQuadric += 1;
        continue;
      }
      vertex.method = 'newton';
    }
    solved[vertex.id] = eq.newton(list, vertex.point, guard, label);
    counts.newton += 1;
  }
  return { solved, counts };
}
