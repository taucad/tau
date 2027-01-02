/**
 * The vertex solves, over the tape (charter "Lift rules and verification", step 5). Three planes: a linear
 * solve. Two planes and a quadric: the quadratic along their line with the root fixed by its ordinal at the base.
 * Otherwise: Gauss-Newton with analytic gradients, seeded at the base vertex and unrolled to a fixed number of
 * iterations inside the program, with a residual guard. Each base-time choice that can flip gets a guard.
 */
import { divisorRoom } from '#room.js';
import { valuesOf } from '#tape.js';
import type { Arithmetic, Term, Vec, Vec3 } from '#tape.js';
import type { GuardSink, ScalarRecord } from '#surfaces.js';

/** One equation of a vertex over the tape: `f(X) = 0`, with its gradient; linear ones carry `n·X = c`. */
export type Equation = Readonly<{
  f: (x: Vec) => Term;
  g: (x: Vec) => Vec;
  linear?: Readonly<{ n: Vec; c: Term }>;
  /** For a cylinder, cone or sphere: the record, whose algebraic form is exactly quadratic along a line. */
  quadric?: ScalarRecord;
  /** For a plane through two parallel axes: how far apart they are. Of axes that meet, its normal is what rounding leaves. */
  apart?: Term;
}>;

/**
 * Gauss-Newton iterations unrolled into the program: with 8, `rootResidualLimit` would refuse good drags.
 */
export const newtonIterations = 9;

/**
 * The most a Gauss-Newton root may leave of its equations, in mm. Less than the contract's `solveResidualLimit`, for the
 * error of a point is its residual over the root's isolation: beside that guard this holds it, to first order, to 7e-7 of
 * the vertex's least curvature radius for three equations and 9.8e-7 for six (`specs/lean/Root.lean`). The check at release
 * allows a turn of 1e-6. More than six have to leave less: see `newton`.
 */
export const rootResidualLimit = 4e-11;

/**
 * Where a line crosses a quadric: the roots `(-b ∓ s·√disc) / 2a` of `a t² + b t + c`, with `s` the sign of `b` at the base.
 *
 * Written like that, one of them is a difference of two numbers that may be equal but for rounding. Which one it is turns
 * round with the sign of `b`: for a circle, where its centre comes to the other side of the origin. So the sign is asked for
 * at every value, and each root is a quotient with `|b| + √disc`, where nothing cancels (`specs/lean/Line.lean`).
 * @param math - The arithmetic.
 * @param coefficients - `a`, `b` and `c`.
 * @param root - The root of the discriminant.
 * @returns Both roots, or `undefined` where `b` and the root are zero at the base.
 */
export function crossings(
  math: Arithmetic,
  [a, b, c]: readonly [Term, Term, Term],
  root: Term,
): readonly [Term, Term] | undefined {
  const { add, mul, div, neg, abs, sel } = math;
  const sum = add(abs(b), root);
  if (sum.v < 1e-300) {
    return undefined;
  }
  const side = Math.sign(b.v) || 1;
  const turned = mul(b, -side);
  const far = div(sum, mul(a, 2));
  const near = div(mul(c, 2), sum);
  return [mul(sel(turned, near, neg(far)), side), mul(sel(turned, far, neg(near)), side)];
}

/**
 * Equation helpers bound to one tape.
 * @param math - The arithmetic.
 * @returns The helpers.
 */
// oxlint-disable-next-line max-lines-per-function, typescript/explicit-module-boundary-types -- the equations of every record kind together; an internal helper bag whose type is inferred.
export function equations(math: Arithmetic) {
  const { add, sub, mul, div, sqrt, sin, cos, tan, hypot, vadd, vsub, vmul, vdot, vcross, vunit, term, abs, max } =
    math;
  const local = (r: ScalarRecord, x: Vec): Vec => {
    const q = vsub(x, r.origin);
    return [vdot(q, r.x), vdot(q, r.y), vdot(q, r.z)];
  };
  const radial = (r: ScalarRecord, l: Vec): { rho: Term; direction: Vec } => {
    const rho = hypot(l[0], l[1]);
    return {
      rho,
      direction: vmul(vadd(vmul(r.x, l[0]), vmul(r.y, l[1])), div(1, rho)),
    };
  };
  const plane = (n: Vec, o: Vec): Equation => ({
    f: (x) => vdot(vsub(x, o), n),
    g: () => n,
    linear: { n, c: vdot(n, o) },
  });
  const surface = (r: ScalarRecord): Equation => {
    switch (r.kind) {
      case 'plane': {
        return plane(r.z, r.origin);
      }
      case 'cylinder': {
        return {
          f: (x) => sub(radial(r, local(r, x)).rho, r.radius!),
          g: (x) => radial(r, local(r, x)).direction,
          quadric: r,
        };
      }
      case 'cone': {
        const ca = cos(r.semiAngle!);
        const sa = sin(r.semiAngle!);
        return {
          f: (x) => {
            const l = local(r, x);
            return sub(mul(sub(hypot(l[0], l[1]), r.radius!), ca), mul(l[2], sa));
          },
          g: (x) => vsub(vmul(radial(r, local(r, x)).direction, ca), vmul(r.z, sa)),
          quadric: r,
        };
      }
      case 'torus': {
        return {
          f: (x) => {
            const l = local(r, x);
            return sub(hypot(sub(hypot(l[0], l[1]), r.major!), l[2]), abs(r.minor!));
          },
          g: (x) => {
            const l = local(r, x);
            const rd = radial(r, l);
            const q = sub(rd.rho, r.major!);
            const d = hypot(q, l[2]);
            return vadd(vmul(rd.direction, div(q, d)), vmul(r.z, div(l[2], d)));
          },
        };
      }
      case 'sphere': {
        return {
          f: (x) => sub(math.vlen(local(r, x)), r.radius!),
          g: (x) => {
            const q = vsub(x, r.origin);
            return vmul(q, div(1, math.vlen(q)));
          },
          quadric: r,
        };
      }
    }
  };
  /** The contact construction of two tangent records, or `undefined` when the pair has none. */
  const tangent = (a: ScalarRecord, b: ScalarRecord): Equation | undefined => {
    const pair = (p: ScalarRecord, q: ScalarRecord): Equation | undefined => {
      if (p.kind === 'cylinder' && q.kind === 'plane') {
        return plane(vunit(vcross(p.z, q.z)), p.origin);
      }
      if (p.kind === 'cylinder' && q.kind === 'cylinder') {
        const across = vcross(p.z, vsub(q.origin, p.origin));
        return { ...plane(vunit(across), p.origin), apart: math.vlen(across) };
      }
      if (p.kind === 'torus' && q.kind === 'plane') {
        // The circle at the top of the tube.
        return surface({ ...p, kind: 'cylinder', radius: p.major });
      }
      if (p.kind === 'torus' && q.kind === 'cylinder') {
        // About one axis, or a blend that goes round an upright edge and on along a level one.
        return plane(q.z, p.origin);
      }
      if (p.kind === 'torus' && q.kind === 'cone') {
        const [t0, t1] = [sin(q.semiAngle!), mul(cos(q.semiAngle!), vdot(q.z, p.z))];
        return {
          f: (x) => {
            const l = local(p, x);
            return add(mul(sub(hypot(l[0], l[1]), p.major!), t0), mul(l[2], t1));
          },
          g: (x) => vadd(vmul(radial(p, local(p, x)).direction, t0), vmul(p.z, t1)),
        };
      }
      return undefined;
    };
    return pair(a, b) ?? pair(b, a);
  };
  const det3 = (rows: ReadonlyArray<readonly Term[]>): Term => {
    const [a, b, c] = rows as readonly [Vec, Vec, Vec];
    return vdot(a, vcross(b, c));
  };
  /** A 3 by 3 solve by Cramer's rule. */
  const solve3 = (a: ReadonlyArray<readonly Term[]>, b: readonly Term[]): Vec => {
    const d = det3(a);
    const column = (c: number): Term[][] => a.map((row, i) => row.map((value, j) => (j === c ? b[i]! : value)));
    return [div(det3(column(0)), d), div(det3(column(1)), d), div(det3(column(2)), d)];
  };
  const divided = new Set<number>();
  /** Keep a divisor off zero, once for all the vertices it is of. */
  const holdDivisor = (guard: GuardSink, label: string, divisor: Term): void => {
    if (!divided.has(divisor.r)) {
      divided.add(divisor.r);
      guard(`${label}: its planes keep apart`, divisorRoom(math, divisor), 'topology');
    }
  };
  /** Keep the axes apart that the planes of a solve go through. */
  const holdAxes = (guard: GuardSink, label: string, list: readonly Equation[]): void => {
    for (const { apart } of list) {
      if (apart && !divided.has(apart.r)) {
        divided.add(apart.r);
        guard(`${label}: the axes of its round faces keep apart`, apart, 'topology');
      }
    }
  };
  // oxlint-disable-next-line max-params -- three planes, the guard sink and the label.
  const linear = (a: Equation, b: Equation, c: Equation, guard: GuardSink, label: string): Vec => {
    const normals = [a.linear!.n, b.linear!.n, c.linear!.n];
    holdAxes(guard, label, [a, b, c]);
    holdDivisor(guard, label, det3(normals));
    return solve3(normals, [a.linear!.c, b.linear!.c, c.linear!.c]);
  };

  /**
   * Coefficients `A t² + B t + C` of a quadric's algebraic form along `x0 + t·d`.
   */
  const alongLine = (r: ScalarRecord, x0: Vec, d: Vec): [Term, Term, Term] => {
    const l0 = local(r, x0);
    const l1: Vec = [vdot(d, r.x), vdot(d, r.y), vdot(d, r.z)];
    if (r.kind === 'sphere') {
      return [vdot(l1, l1), mul(vdot(l0, l1), 2), sub(vdot(l0, l0), mul(r.radius!, r.radius!))];
    }
    const flatA = add(mul(l1[0], l1[0]), mul(l1[1], l1[1]));
    const flatB = mul(add(mul(l0[0], l1[0]), mul(l0[1], l1[1])), 2);
    const flatC = add(mul(l0[0], l0[0]), mul(l0[1], l0[1]));
    if (r.kind === 'cylinder') {
      return [flatA, flatB, sub(flatC, mul(r.radius!, r.radius!))];
    }
    const k = tan(r.semiAngle!);
    const rho0 = add(r.radius!, mul(l0[2], k));
    const rho1 = mul(l1[2], k);
    return [sub(flatA, mul(rho1, rho1)), sub(flatB, mul(mul(rho0, rho1), 2)), sub(flatC, mul(rho0, rho0))];
  };

  /**
   * The line of two planes cut by a quadric, with the root fixed at the base.
   * @returns The vertex, or `undefined` when the base vertex is not a root of this construction.
   */
  // oxlint-disable-next-line max-params -- the construction's three equations, the base vertex and the guard sink.
  const lineQuadric = (
    p: Equation,
    q: Equation,
    quadric: ScalarRecord,
    base: Vec3,
    guard: GuardSink,
    label: string,
  ): Vec | undefined => {
    const n1 = p.linear!.n;
    const n2 = q.linear!.n;
    const d = vunit(vcross(n1, n2));
    const n11 = vdot(n1, n1);
    const n12 = vdot(n1, n2);
    const n22 = vdot(n2, n2);
    const det = sub(mul(n11, n22), mul(n12, n12));
    const alpha = div(sub(mul(p.linear!.c, n22), mul(q.linear!.c, n12)), det);
    const beta = div(sub(mul(q.linear!.c, n11), mul(p.linear!.c, n12)), det);
    const x0 = vadd(vmul(n1, alpha), vmul(n2, beta));
    const [a, b, c] = alongLine(quadric, x0, d);
    // A line nearly parallel to the quadric's axis: `a` small against the other coefficients (scale-free).
    if (Math.abs(a.v) < 1e-12 * (Math.abs(b.v) + Math.abs(c.v))) {
      return undefined;
    }
    const disc = sub(mul(b, b), mul(mul(a, c), 4));
    if (disc.v < 0) {
      return undefined;
    }
    const root = sqrt(disc);
    const candidates = crossings(math, [a, b, c], root);
    if (!candidates) {
      return undefined;
    }
    const points = candidates.map((t) => vadd(x0, vmul(d, t)));
    const distance = (x: Vec): number => Math.hypot(x[0].v - base[0], x[1].v - base[1], x[2].v - base[2]);
    const pick = distance(points[0]!) <= distance(points[1]!) ? 0 : 1;
    const chosen = points[pick]!;
    if (distance(chosen) > 1e-5 * (1 + Math.hypot(...base))) {
      return undefined;
    }
    holdAxes(guard, label, [p, q]);
    // The square of the sine between the planes: the foot of the line is divided by it, and not by the sine.
    holdDivisor(guard, label, det);
    // The root is told by its place along the line, so the line must not turn round.
    guard(`${label}: the line keeps its direction`, vdot(d, math.kv(valuesOf(d))), 'topology');
    guard(`${label}: the two roots stay apart`, div(root, abs(mul(a, 2))), 'topology');
    if (quadric.kind === 'cone') {
      const l = local(quadric, chosen);
      const rho = add(quadric.radius!, mul(l[2], tan(quadric.semiAngle!)));
      guard(`${label}: the root stays on its nappe`, math.held(rho), 'topology');
    }
    return chosen;
  };

  /**
   * Gauss-Newton from the base vertex, unrolled. Two guards. The residual (`limit − max |f|`, source
   * `solve`) says that it found a root. The root's isolation (source `topology`) says that it is near no other, and
   * which one it is: `± radius · √λ`.
   *
   * λ = det / (sum of principal 2 by 2 minors) of the final JᵀJ, a lower bound on its least eigenvalue. Near a tangency
   * two roots merge, and for unit gradients this estimates half their distance in mm at a curvature radius `radius`, so
   * it fires before the merge by the margin, as the line-against-quadric solve's "two roots stay apart" does.
   *
   * The sign is that of the gradients' determinant against its base value. The start is a fixed point, so a drag longer
   * than the way to the nearest other root can end there, with no residual and well isolated. The surfaces of a vertex
   * solved here have a section in common, across parallel axes or on one side of a shared axis, in which each is a line
   * or a circle. Two of those cross twice at most, once each way: the determinant is zero only where they touch, and of
   * one sign at each crossing. The caller keeps the root on its side of the axis.
   */
  // oxlint-disable-next-line max-params -- the equations, the seed, the guard sink, the label and the curvature radius.
  const newton = (list: readonly Equation[], base: Vec3, guard: GuardSink, label: string, radius = 1): Vec => {
    holdAxes(guard, label, list);
    let x: Vec = [term(base[0]), term(base[1]), term(base[2])];
    for (let iteration = 0; iteration < newtonIterations; iteration += 1) {
      const jtj: Term[][] = [
        [term(0), term(0), term(0)],
        [term(0), term(0), term(0)],
        [term(0), term(0), term(0)],
      ];
      const jtf: Term[] = [term(0), term(0), term(0)];
      for (const equation of list) {
        const f = equation.f(x);
        const g = equation.g(x);
        for (let i = 0; i < 3; i += 1) {
          jtf[i] = add(jtf[i]!, mul(g[i]!, f));
          for (let j = i; j < 3; j += 1) {
            jtj[i]![j] = add(jtj[i]![j]!, mul(g[i]!, g[j]!));
          }
        }
      }
      for (let i = 0; i < 3; i += 1) {
        for (let j = 0; j < i; j += 1) {
          jtj[i]![j] = jtj[j]![i]!;
        }
      }
      x = vadd(
        x,
        solve3(
          jtj,
          jtf.map((value) => math.neg(value)),
        ),
      );
    }
    let residual: Term = term(0);
    const normal: Term[][] = [
      [term(0), term(0), term(0)],
      [term(0), term(0), term(0)],
      [term(0), term(0), term(0)],
    ];
    const gradients = list.map((equation) => equation.g(x));
    for (const [index, equation] of list.entries()) {
      residual = max(residual, abs(equation.f(x)));
      const g = gradients[index]!;
      for (let i = 0; i < 3; i += 1) {
        for (let j = 0; j < 3; j += 1) {
          normal[i]![j] = add(normal[i]![j]!, mul(g[i]!, g[j]!));
        }
      }
    }
    // The bound grows with the number of equations, and from six on the limit falls with it instead.
    const limit = rootResidualLimit * Math.min(1, 6 / list.length);
    const most = term(limit);
    guard(`${label}: Gauss-Newton residual < ${String(limit)} mm`, sub(most, residual), 'solve');
    const minor = (i: number, j: number): Term =>
      sub(mul(normal[i]![i]!, normal[j]![j]!), mul(normal[i]![j]!, normal[j]![i]!));
    const least = div(det3(normal), add(add(minor(0, 1), minor(0, 2)), minor(1, 2)));
    let side = term(0);
    for (const [i, a] of gradients.entries()) {
      for (const [j, b] of gradients.slice(0, i).entries()) {
        for (const c of gradients.slice(0, j)) {
          const volume = det3([a, b, c]);
          side = Math.abs(volume.v) > Math.abs(side.v) + 1e-12 ? volume : side;
        }
      }
    }
    const sameSide = math.held(div(side, abs(side)));
    const isolation = sqrt(max(least, term(0)));
    guard(`${label}: Gauss-Newton root stays isolated`, mul(mul(isolation, radius), sameSide), 'topology');
    math.tape.name({
      name: 'solved',
      point: [x[0].r, x[1].r, x[2].r],
      limit: most.r,
      residual: residual.r,
      isolation: isolation.r,
      equations: list.length,
    });
    return x;
  };

  /** |n_a × n_b| of two records' unit normals at a point: zero while they stay tangent there. */
  const tangency = (a: ScalarRecord, b: ScalarRecord, x: Vec): Term =>
    math.vlen(vcross(vunit(surface(a).g(x)), vunit(surface(b).g(x))));

  return {
    math,
    local,
    plane,
    surface,
    tangent,
    tangency,
    holdDivisor,
    linear,
    lineQuadric,
    newton,
  };
}
