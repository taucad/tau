/**
 * SolidCraft Code edge selectors (`edges.vertical()`, `edges.top().and(edges.circles())`, ...). Mirrors the upstream
 * `solidcraft` TypeScript client (MIT OR Apache-2.0, tangency-labs/solidcraft `typescript/src/select.ts`): the
 * same terms and the same geometric tests, read from an edge's ends, midpoint and length.
 */

/** A coordinate axis. @public */
export type Axis = 'x' | 'y' | 'z';

/** A point. @public */
export type Vec3 = [number, number, number];

/** One edge of a body, as a selector reads it. @public */
export type ModelEdge = Readonly<{
  index: number;
  start: Vec3 | undefined;
  end: Vec3 | undefined;
  mid: Vec3;
  length: number;
}>;

/** One selector term. @public */
export type Term =
  | { op: 'all' }
  | { op: 'none' }
  | { op: 'parallel'; axis: Axis }
  | { op: 'perpendicular'; axis: Axis }
  | { op: 'circles'; axis: Axis }
  | { op: 'radius'; r: number }
  | { op: 'max'; axis: Axis }
  | { op: 'min'; axis: Axis }
  | { op: 'within'; min: Vec3; max: Vec3 }
  | { op: 'index'; indices: number[] }
  | { op: 'and'; of: Term[] }
  | { op: 'or'; of: Term[] }
  | { op: 'not'; of: Term };

/** An edge selector. @public */
export class Sel {
  // oxlint-disable-next-line typescript/parameter-properties -- erasable syntax only: no parameter properties.
  public readonly term: Term | undefined;

  public constructor(term: Term | undefined) {
    this.term = term;
  }

  /** Every edge. */
  public all(): Sel {
    return this.with({ op: 'all' });
  }

  public none(): Sel {
    return this.with({ op: 'none' });
  }

  /** Edges lying wholly at the body's highest Z. */
  public top(): Sel {
    return this.with({ op: 'max', axis: 'z' });
  }

  /** Edges lying wholly at the body's lowest Z. */
  public bottom(): Sel {
    return this.with({ op: 'min', axis: 'z' });
  }

  /** Straight edges along Z. */
  public vertical(): Sel {
    return this.with({ op: 'parallel', axis: 'z' });
  }

  /** Straight edges along the axis. */
  public parallel(axis: Axis): Sel {
    return this.with({ op: 'parallel', axis });
  }

  /** Straight edges square to the axis. */
  public perpendicular(axis: Axis): Sel {
    return this.with({ op: 'perpendicular', axis });
  }

  /** Circles and arcs about the axis. */
  public circles(axis: Axis = 'z'): Sel {
    return this.with({ op: 'circles', axis });
  }

  /** Circles and arcs of this radius. */
  public radius(r: number): Sel {
    return this.with({ op: 'radius', r });
  }

  public max(axis: Axis): Sel {
    return this.with({ op: 'max', axis });
  }

  public min(axis: Axis): Sel {
    return this.with({ op: 'min', axis });
  }

  /** Edges whose points all lie in the box. */
  public within(min: Vec3, max: Vec3): Sel {
    return this.with({ op: 'within', min, max });
  }

  /** Edges by their index in the body: they change when the body is built differently. */
  public index(...indices: Array<number | number[]>): Sel {
    return this.with({ op: 'index', indices: indices.flat() });
  }

  public and(other: Sel): Sel {
    return new Sel({ op: 'and', of: [this.term ?? { op: 'all' }, other.term ?? { op: 'all' }] });
  }

  public or(other: Sel): Sel {
    return new Sel({ op: 'or', of: [this.term ?? { op: 'all' }, other.term ?? { op: 'all' }] });
  }

  public not(): Sel {
    return new Sel({ op: 'not', of: this.term ?? { op: 'all' } });
  }

  // eslint-disable-next-line @typescript-eslint/naming-convention -- JSON.stringify calls `toJSON`.
  public toJSON(): unknown {
    return this.term ?? { op: 'all' };
  }

  private with(term: Term): Sel {
    return new Sel(this.term ? { op: 'and', of: [this.term, term] } : term);
  }
}

/** The root edge selector. @public */
export const edges: Sel = new Sel(undefined);

const axisIndex: Record<Axis, 0 | 1 | 2> = { x: 0, y: 1, z: 2 };

type EdgeKind = { kind: 'line'; dir: Vec3 } | { kind: 'arc'; radius: number } | { kind: 'curve' };

const distance = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

const circumradius = (a: Vec3, b: Vec3, c: Vec3): number => {
  const u: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const v: Vec3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const cross = Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]);
  return cross < 1e-12 ? Number.POSITIVE_INFINITY : (distance(a, b) * distance(b, c) * distance(c, a)) / (2 * cross);
};

/** What an edge is, from its ends, midpoint and length. */
function classify(edge: ModelEdge, tolerance: number): EdgeKind {
  const { start: a, end: b, mid: m, length } = edge;
  if (!a || !b) {
    return { kind: 'curve' };
  }
  const chord = distance(a, b);
  if (chord > tolerance && Math.abs(chord - length) < 1e-6 * Math.max(1, length)) {
    return { kind: 'line', dir: [(b[0] - a[0]) / chord, (b[1] - a[1]) / chord, (b[2] - a[2]) / chord] };
  }
  if (chord <= tolerance) {
    const r = length / (2 * Math.PI);
    return Math.abs(distance(a, m) - 2 * r) < 1e-4 * Math.max(1, r) ? { kind: 'arc', radius: r } : { kind: 'curve' };
  }
  const r = circumradius(a, m, b);
  if (!Number.isFinite(r)) {
    return { kind: 'curve' };
  }
  const half = Math.asin(Math.min(1, chord / (2 * r)));
  const long = distance(a, m) > Math.SQRT2 * r + tolerance;
  const theta = long ? 2 * Math.PI - 2 * half : 2 * half;
  return Math.abs(r * theta - length) < 1e-4 * Math.max(1, length) ? { kind: 'arc', radius: r } : { kind: 'curve' };
}

const samples = (edge: ModelEdge): Vec3[] =>
  [edge.start, edge.end, edge.mid].filter((point): point is Vec3 => point !== undefined);

/**
 * The edges a selector chooses.
 * @param sel - The selector; all edges when absent.
 * @param list - Every edge of the body.
 * @returns The chosen edges.
 * @public
 */
export function resolveEdges(sel: Sel | undefined, list: readonly ModelEdge[]): ModelEdge[] {
  const points = list.flatMap((edge) => samples(edge));
  if (points.length === 0) {
    return [];
  }
  const lo = [0, 1, 2].map((i) => Math.min(...points.map((p) => p[i]!))) as Vec3;
  const hi = [0, 1, 2].map((i) => Math.max(...points.map((p) => p[i]!))) as Vec3;
  const size = Math.max(...hi.map((h, i) => h - lo[i]!), 1);
  const tolerance = 1e-6 * size + 1e-7;
  const test = (term: Term, edge: ModelEdge): boolean => {
    const kind = classify(edge, tolerance);
    switch (term.op) {
      case 'all': {
        return true;
      }
      case 'none': {
        return false;
      }
      case 'parallel': {
        return kind.kind === 'line' && Math.abs(Math.abs(kind.dir[axisIndex[term.axis]]) - 1) < 1e-6;
      }
      case 'perpendicular': {
        return kind.kind === 'line' && Math.abs(kind.dir[axisIndex[term.axis]]) < 1e-6;
      }
      case 'circles': {
        const i = axisIndex[term.axis];
        return kind.kind === 'arc' && samples(edge).every((p) => Math.abs(p[i] - edge.mid[i]) < tolerance);
      }
      case 'radius': {
        return kind.kind === 'arc' && Math.abs(kind.radius - term.r) < 1e-4 * Math.max(1, term.r);
      }
      case 'max': {
        const i = axisIndex[term.axis];
        return samples(edge).every((p) => Math.abs(p[i] - hi[i]) < tolerance);
      }
      case 'min': {
        const i = axisIndex[term.axis];
        return samples(edge).every((p) => Math.abs(p[i] - lo[i]) < tolerance);
      }
      case 'within': {
        return samples(edge).every((p) =>
          p.every((c, i) => c >= term.min[i]! - tolerance && c <= term.max[i]! + tolerance),
        );
      }
      case 'index': {
        return term.indices.includes(edge.index);
      }
      case 'and': {
        return term.of.every((inner) => test(inner, edge));
      }
      case 'or': {
        return term.of.some((inner) => test(inner, edge));
      }
      case 'not': {
        return !test(term.of, edge);
      }
    }
  };
  const term = sel?.term ?? { op: 'all' };
  return list.filter((edge) => test(term, edge));
}
