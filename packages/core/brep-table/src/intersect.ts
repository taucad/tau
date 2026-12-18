/* oxlint-disable no-bitwise -- Face flags and curve headers are bit fields. */
/**
 * The CPU reference intersector: the first hit of a ray against a table, in 64-bit floats, for tests and as the
 * reference a presenter's programs must match. Analytic faces are solved in closed form (the torus by bracketing),
 * Bézier sets and `revgen` faces by a seeded Newton solve; trims by an even-odd test against flattened loops.
 */

import { curveType, faceFlag, instanceFlag, recordWords } from '#constants.js';
import { buildFaceHierarchy, instanceTransform } from '#hierarchy.js';
import type { Hierarchy } from '#hierarchy.js';
import { bezierPoles, curveHeader, faceParameterBox } from '#records.js';
import type { PartWords } from '#records.js';
import { evaluatePatch, evaluateSurface, readSurface } from '#surface.js';
import type { Surface, Vector3 } from '#surface.js';
import { partWordsOf } from '#table.js';
import type { FaceTable } from '#table.js';

/**
 * The first hit of a ray.
 *
 * @public
 */
export type RayHit = Readonly<{
  instance: number;
  part: number;
  face: number;
  /** The ray parameter: the hit is `origin + t · direction`. */
  t: number;
  /** The hit in world space. */
  point: Vector3;
  /** The face parameters of the hit. */
  u: number;
  v: number;
}>;

/**
 * Options of {@link intersectRay}.
 *
 * @public
 */
export type IntersectOptions = Readonly<{
  /** Largest `t` considered. Default `Infinity`. */
  tMax?: number;
  /** Include hidden instances. Default false. Operand instances are never drawn on their own. */
  includeHidden?: boolean;
}>;

type Hit = { t: number; u: number; v: number; face: number };

type PartCache = {
  words: PartWords;
  hierarchy: Hierarchy;
  surfaces: Map<number, Surface | undefined>;
  trims: Map<number, Float64Array>;
  grids: WeakMap<Record<string, unknown>, Float64Array>;
};

const caches = new WeakMap<FaceTable, Map<number, PartCache>>();

const partCache = (table: FaceTable, part: number): PartCache => {
  let byPart = caches.get(table);
  if (!byPart) {
    byPart = new Map();
    caches.set(table, byPart);
  }
  let cache = byPart.get(part);
  if (!cache) {
    cache = {
      words: partWordsOf(table, part),
      hierarchy: buildFaceHierarchy(table, part),
      surfaces: new Map(),
      trims: new Map(),
      grids: new WeakMap(),
    };
    byPart.set(part, cache);
  }
  return cache;
};

const tau = Math.PI * 2;
const sub = (a: Vector3, b: Vector3): Vector3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vector3, b: Vector3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const along = (origin: Vector3, direction: Vector3, t: number): Vector3 => [
  origin[0] + direction[0] * t,
  origin[1] + direction[1] * t,
  origin[2] + direction[2] * t,
];

/** Rational Bézier trim at `t`, from homogeneous poles `(u·w, v·w, w)`. */
const evaluateTrim = (homogeneous: readonly number[], degree: number, t: number): [number, number] => {
  let u = 0;
  let v = 0;
  let w = 0;
  let binomial = 1;
  for (let index = 0; index <= degree; index++) {
    const basis = binomial * t ** index * (1 - t) ** (degree - index);
    u += basis * homogeneous[index * 3]!;
    v += basis * homogeneous[index * 3 + 1]!;
    w += basis * homogeneous[index * 3 + 2]!;
    binomial = (binomial * (degree - index)) / (index + 1);
  }
  return [u / w, v / w];
};

/**
 * Flattens a face's loops into segments `u0 v0 u1 v1` for the even-odd test: arcs at 2,048 segments a turn, Béziers
 * at 256, type 3 curves as the chord between their stored ends.
 */
// oxlint-disable-next-line complexity -- One case a curve type.
const flattenTrims = (words: PartWords, face: number): Float64Array => {
  const base = face * recordWords.face;
  const firstLoop = words.faces[base + 2]!;
  const loopCount = words.faces[base + 3]!;
  const out: number[] = [];
  const polyline = (points: Array<[number, number]>): void => {
    for (let index = 0; index + 1 < points.length; index++) {
      out.push(points[index]![0], points[index]![1], points[index + 1]![0], points[index + 1]![1]);
    }
  };
  for (let loop = firstLoop; loop < firstLoop + loopCount; loop++) {
    const first = words.loops[loop * recordWords.loop]!;
    const count = words.loops[loop * recordWords.loop + 1]!;
    for (let curve = first; curve < first + count; curve++) {
      const at = curve * recordWords.curve;
      const { type, degree } = curveHeader(words.curves[at]!);
      const float = (word: number): number => words.curveFloats[at + word]!;
      switch (type) {
        case curveType.line: {
          polyline([
            [float(1), float(2)],
            [float(3), float(4)],
          ]);

          break;
        }
        case curveType.arc: {
          const steps = Math.max(8, Math.ceil((Math.abs(float(5)) / tau) * 2048));
          polyline(
            Array.from({ length: steps + 1 }, (_, step) => {
              const angle = float(4) + (float(5) * step) / steps;
              return [float(1) + float(3) * Math.cos(angle), float(2) + float(3) * Math.sin(angle)] as [number, number];
            }),
          );

          break;
        }
        case curveType.bezier: {
          const poles = bezierPoles(words, curve);
          if (poles) {
            polyline(Array.from({ length: 257 }, (_, step) => evaluateTrim(poles.homogeneous, degree, step / 256)));
          }

          break;
        }
        case curveType.intersection: {
          polyline([
            [float(2), float(3)],
            [float(4), float(5)],
          ]);

          break;
        }
        // No default
      }
    }
  }
  return Float64Array.from(out);
};

// oxlint-disable-next-line max-params -- A face and a parameter pair.
const insideTrim = (cache: PartCache, face: number, u: number, v: number): boolean => {
  const { words } = cache;
  const [u0, u1, v0, v1] = faceParameterBox(words, face);
  const slackU = 1e-7 * Math.max(1, Math.abs(u1 - u0));
  const slackV = 1e-7 * Math.max(1, Math.abs(v1 - v0));
  if (u < u0 - slackU || u > u1 + slackU || v < v0 - slackV || v > v1 + slackV) {
    return false;
  }
  if ((words.faces[face * recordWords.face + 4]! & faceFlag.untrimmed) !== 0) {
    return true;
  }
  let segments = cache.trims.get(face);
  if (!segments) {
    segments = flattenTrims(words, face);
    cache.trims.set(face, segments);
  }
  let inside = false;
  for (let index = 0; index < segments.length; index += 4) {
    const [au, av, bu, bv] = [segments[index]!, segments[index + 1]!, segments[index + 2]!, segments[index + 3]!];
    if (av > v !== bv > v && au + ((v - av) * (bu - au)) / (bv - av) > u) {
      inside = !inside;
    }
  }
  return inside;
};

/** Wraps a periodic parameter into the face's box when one period of it lands there. */
const wrap = (value: number, low: number, high: number): number => {
  let wrapped = low + ((((value - low) % tau) + tau) % tau);
  if (wrapped > high + 1e-9 && wrapped - tau >= low - 1e-6) {
    wrapped -= tau;
  }
  return wrapped;
};

const quadratic = (a: number, b: number, c: number): number[] => {
  if (Math.abs(a) < 1e-300) {
    return Math.abs(b) < 1e-300 ? [] : [-c / b];
  }
  const discriminant = b * b - 4 * a * c;
  if (discriminant < 0) {
    return [];
  }
  const root = Math.sqrt(discriminant);
  return [(-b - root) / (2 * a), (-b + root) / (2 * a)];
};

type Ray = Readonly<{ origin: Vector3; direction: Vector3; tMax: number }>;

const toLocal = (
  frame: Readonly<{ origin: Vector3; x: Vector3; y: Vector3; z: Vector3 }>,
  ray: Ray,
): [Vector3, Vector3] => {
  const relative = sub(ray.origin, frame.origin);
  return [
    [dot(relative, frame.x), dot(relative, frame.y), dot(relative, frame.z)],
    [dot(ray.direction, frame.x), dot(ray.direction, frame.y), dot(ray.direction, frame.z)],
  ];
};

/** Every trimmed hit of a ray with one face. */
// oxlint-disable-next-line max-lines-per-function, complexity -- One case a surface kind.
const intersectFace = (cache: PartCache, face: number, ray: Ray): Hit[] => {
  let surface = cache.surfaces.get(face);
  if (!cache.surfaces.has(face)) {
    surface = readSurface(cache.words, face);
    cache.surfaces.set(face, surface);
  }
  if (!surface) {
    return [];
  }
  const hits: Hit[] = [];
  const [u0, u1, v0, v1] = faceParameterBox(cache.words, face);
  const consider = (t: number, u: number, v: number): void => {
    if (t > 1e-9 && t < ray.tMax && insideTrim(cache, face, u, v)) {
      hits.push({ t, u, v, face });
    }
  };
  switch (surface.kind) {
    case 'plane': {
      const [origin, direction] = toLocal(surface.frame, ray);
      if (Math.abs(direction[2]) > 1e-300) {
        const t = -origin[2] / direction[2];
        consider(t, origin[0] + t * direction[0], origin[1] + t * direction[1]);
      }
      return hits;
    }
    case 'cylinder':
    case 'cone':
    case 'sphere': {
      const [o, d] = toLocal(surface.frame, ray);
      let roots: number[];
      if (surface.kind === 'cylinder') {
        roots = quadratic(
          d[0] ** 2 + d[1] ** 2,
          2 * (o[0] * d[0] + o[1] * d[1]),
          o[0] ** 2 + o[1] ** 2 - surface.radius ** 2,
        );
      } else if (surface.kind === 'sphere') {
        roots = quadratic(dot(d, d), 2 * dot(o, d), dot(o, o) - surface.radius ** 2);
      } else {
        // On the cone's nappe, x² + y² = (R + z·tan α)².
        const slope = Math.tan(surface.semiAngle);
        const { radius } = surface;
        roots = quadratic(
          d[0] ** 2 + d[1] ** 2 - (d[2] * slope) ** 2,
          2 * (o[0] * d[0] + o[1] * d[1]) - 2 * (radius + o[2] * slope) * d[2] * slope,
          o[0] ** 2 + o[1] ** 2 - (radius + o[2] * slope) ** 2,
        );
      }
      for (const t of roots) {
        const p = along(o, d, t);
        const u = wrap(Math.atan2(p[1], p[0]), u0, u1);
        if (surface.kind === 'cylinder') {
          consider(t, u, p[2]);
        } else if (surface.kind === 'sphere') {
          consider(t, u, Math.asin(Math.max(-1, Math.min(1, p[2] / surface.radius))));
        } else if (surface.radius + p[2] * Math.tan(surface.semiAngle) >= -1e-9) {
          consider(t, u, p[2] / Math.cos(surface.semiAngle));
        }
      }
      return hits;
    }
    case 'torus': {
      intersectTorus(surface, ray, (t, p) => {
        const rho = Math.hypot(p[0], p[1]);
        consider(t, wrap(Math.atan2(p[1], p[0]), u0, u1), wrap(Math.atan2(p[2], rho - surface.major), v0, v1));
      });
      return hits;
    }
    case 'bezierSet': {
      for (const patch of surface.patches) {
        intersectDomain(
          cache,
          patch,
          patch.box,
          (s, r) => evaluatePatch(surface.degreeU, surface.degreeV, patch.poles, s, r),
          ray,
          consider,
        );
      }
      return hits;
    }
    case 'revgen': {
      for (let piece = 0; piece < surface.pieces; piece++) {
        const box: [number, number, number, number] = [u0, u1, piece / surface.pieces, (piece + 1) / surface.pieces];
        const key = { piece };
        intersectDomain(
          cache,
          key,
          box,
          (s, r) => evaluateSurface(surface, box[0] + s * (box[1] - box[0]), box[2] + r * (box[3] - box[2]))!,
          ray,
          consider,
        );
      }
      return hits;
    }
  }
};

const intersectTorus = (
  surface: Extract<Surface, { kind: 'torus' }>,
  ray: Ray,
  onRoot: (t: number, local: Vector3) => void,
): void => {
  const [o, d] = toLocal(surface.frame, ray);
  const { major, minor } = surface;
  const value = (t: number): number => {
    const p = along(o, d, t);
    const q = dot(p, p) + major * major - minor * minor;
    return q * q - 4 * major * major * (p[0] ** 2 + p[1] ** 2);
  };
  const span = quadratic(dot(d, d), 2 * dot(o, d), dot(o, o) - (major + minor) ** 2);
  if (span.length < 2) {
    return;
  }
  const start = Math.max(span[0]!, 0);
  const end = Math.min(span[1]!, ray.tMax);
  const steps = 4000;
  let previousT = start;
  let previous = value(start);
  for (let step = 1; step <= steps; step++) {
    const t = start + ((end - start) * step) / steps;
    const current = value(t);
    if (previous === 0 || previous * current < 0) {
      let [a, b, fa] = [previousT, t, previous];
      for (let iteration = 0; iteration < 80; iteration++) {
        const middle = (a + b) / 2;
        const fm = value(middle);
        if (fa * fm <= 0) {
          b = middle;
        } else {
          [a, fa] = [middle, fm];
        }
      }
      const root = (a + b) / 2;
      onRoot(root, along(o, d, root));
    }
    previousT = t;
    previous = current;
  }
};

const grid = 12;

/**
 * Hits of a ray with a parametric domain mapped from `[0, 1]²`: seeds from a triangulated grid, refined by Newton's
 * method on `S(s, r) − (o + t·d)`.
 */
// oxlint-disable-next-line max-lines-per-function -- Seed, then refine.
// oxlint-disable-next-line max-params -- One Newton domain: the surface, its seed box and the ray.
const intersectDomain = (
  cache: PartCache,
  key: Record<string, unknown>,
  box: readonly [number, number, number, number],
  evaluate: (s: number, r: number) => Vector3,
  ray: Ray,
  consider: (t: number, u: number, v: number) => void,
): void => {
  let points = cache.grids.get(key);
  if (!points) {
    points = new Float64Array((grid + 1) * (grid + 1) * 3);
    for (let i = 0; i <= grid; i++) {
      for (let j = 0; j <= grid; j++) {
        points.set(evaluate(i / grid, j / grid), (i * (grid + 1) + j) * 3);
      }
    }
    cache.grids.set(key, points);
  }
  const node = (i: number, j: number): Vector3 => {
    const at = (i * (grid + 1) + j) * 3;
    return [points[at]!, points[at + 1]!, points[at + 2]!];
  };
  const { origin, direction } = ray;
  const seeds: Array<[number, number, number]> = [];
  for (let i = 0; i < grid; i++) {
    for (let j = 0; j < grid; j++) {
      for (const triangle of [
        [
          [i, j],
          [i + 1, j],
          [i + 1, j + 1],
        ],
        [
          [i, j],
          [i + 1, j + 1],
          [i, j + 1],
        ],
      ] as const) {
        const [a, b, c] = triangle.map(([x, y]) => node(x, y)) as [Vector3, Vector3, Vector3];
        const edge1 = sub(b, a);
        const edge2 = sub(c, a);
        const pv: Vector3 = [
          direction[1] * edge2[2] - direction[2] * edge2[1],
          direction[2] * edge2[0] - direction[0] * edge2[2],
          direction[0] * edge2[1] - direction[1] * edge2[0],
        ];
        const determinant = dot(edge1, pv);
        if (Math.abs(determinant) < 1e-300) {
          continue;
        }
        const tv = sub(origin, a);
        const bu = dot(tv, pv) / determinant;
        const qv: Vector3 = [
          tv[1] * edge1[2] - tv[2] * edge1[1],
          tv[2] * edge1[0] - tv[0] * edge1[2],
          tv[0] * edge1[1] - tv[1] * edge1[0],
        ];
        const bv = dot(direction, qv) / determinant;
        const margin = 0.15;
        if (bu < -margin || bv < -margin || bu + bv > 1 + margin) {
          continue;
        }
        const [pa, pb, pc] = triangle;
        seeds.push([
          ((1 - bu - bv) * pa[0] + bu * pb[0] + bv * pc[0]) / grid,
          ((1 - bu - bv) * pa[1] + bu * pb[1] + bv * pc[1]) / grid,
          dot(edge2, qv) / determinant,
        ]);
      }
    }
  }
  const found: number[] = [];
  for (const seed of seeds) {
    const solved = newton(evaluate, ray, seed);
    if (!solved || found.some((t) => Math.abs(t - solved[2]) < 1e-6)) {
      continue;
    }
    found.push(solved[2]);
    consider(solved[2], box[0] + solved[0] * (box[1] - box[0]), box[2] + solved[1] * (box[3] - box[2]));
  }
};

const determinant3 = (a: Vector3, b: Vector3, c: Vector3): number =>
  a[0] * (b[1] * c[2] - b[2] * c[1]) - b[0] * (a[1] * c[2] - a[2] * c[1]) + c[0] * (a[1] * b[2] - a[2] * b[1]);

const newton = (
  evaluate: (s: number, r: number) => Vector3,
  ray: Ray,
  seed: readonly [number, number, number],
): [number, number, number] | undefined => {
  let [s, r, t] = [Math.min(1, Math.max(0, seed[0])), Math.min(1, Math.max(0, seed[1])), seed[2]];
  const step = 1e-7;
  for (let iteration = 0; iteration < 40; iteration++) {
    const residual = sub(evaluate(s, r), along(ray.origin, ray.direction, t));
    if (Math.hypot(...residual) < 1e-10) {
      return s < -1e-7 || s > 1 + 1e-7 || r < -1e-7 || r > 1 + 1e-7 ? undefined : [s, r, t];
    }
    const ds = sub(evaluate(s + step, r), evaluate(s - step, r)).map(
      (value) => value / (2 * step),
    ) as unknown as Vector3;
    const dr = sub(evaluate(s, r + step), evaluate(s, r - step)).map(
      (value) => value / (2 * step),
    ) as unknown as Vector3;
    const dt: Vector3 = [-ray.direction[0], -ray.direction[1], -ray.direction[2]];
    const jacobian = determinant3(ds, dr, dt);
    if (Math.abs(jacobian) < 1e-300) {
      return undefined;
    }
    const negative: Vector3 = [-residual[0], -residual[1], -residual[2]];
    s += determinant3(negative, dr, dt) / jacobian;
    r += determinant3(ds, negative, dt) / jacobian;
    t += determinant3(ds, dr, negative) / jacobian;
    if (s < -0.5 || s > 1.5 || r < -0.5 || r > 1.5) {
      return undefined;
    }
  }
  return undefined;
};

// oxlint-disable-next-line max-params -- The slab test over one stored box, inlined in the walk.
const slab = (ray: Ray, inverse: Vector3, box: Float32Array, at: number, tMax: number): boolean => {
  const pad = 1e-3;
  let near = 0;
  let far = tMax;
  for (let axis = 0; axis < 3; axis++) {
    let a = (box[at + axis]! - pad - ray.origin[axis]!) * inverse[axis]!;
    let b = (box[at + 4 + axis]! + pad - ray.origin[axis]!) * inverse[axis]!;
    if (a > b) {
      [a, b] = [b, a];
    }
    near = Math.max(near, Number.isNaN(a) ? -Infinity : a);
    far = Math.min(far, Number.isNaN(b) ? Infinity : b);
    if (near > far) {
      return false;
    }
  }
  return true;
};

const castPart = (cache: PartCache, ray: Ray): Hit | undefined => {
  const { nodes, refs } = cache.hierarchy;
  const floats = new Float32Array(nodes.buffer, nodes.byteOffset, nodes.length);
  const inverse: Vector3 = [1 / ray.direction[0], 1 / ray.direction[1], 1 / ray.direction[2]];
  let best: Hit | undefined;
  let node = 0;
  while (node * 8 < nodes.length) {
    const at = node * 8;
    if (!slab(ray, inverse, floats, at, best?.t ?? ray.tMax)) {
      node = nodes[at + 3]!;
      continue;
    }
    const count = nodes[at + 7]! >>> 24;
    const first = nodes[at + 7]! & 0xff_ff_ff;
    for (let index = first; index < first + count; index++) {
      for (const hit of intersectFace(cache, refs[index]!, { ...ray, tMax: best?.t ?? ray.tMax })) {
        if (!best || hit.t < best.t) {
          best = hit;
        }
      }
    }
    node = count > 0 ? nodes[at + 3]! : node + 1;
  }
  return best;
};

/** The inverse of an affine transform `p ↦ M·p + c`, applied to a ray: `M⁻¹(o − c)` and `M⁻¹·d` (t unchanged). */
const rayToPart = (
  transform: readonly number[],
  origin: Vector3,
  direction: Vector3,
): [Vector3, Vector3] | undefined => {
  // oxlint-disable-next-line unicorn-js/prevent-abbreviations -- Matrix entries a to k, as in the determinant formula.
  const [a, b, c, d, e, f, g, h, k, tx, ty, tz] = transform as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  // Columns: x axis (a, b, c), y axis (d, e, f), z axis (g, h, k).
  const det = a * (e * k - f * h) - d * (b * k - c * h) + g * (b * f - c * e);
  if (!(Math.abs(det) > 0)) {
    return undefined;
  }
  const inverse = [
    (e * k - h * f) / det,
    (g * f - d * k) / det,
    (d * h - g * e) / det,
    (h * c - b * k) / det,
    (a * k - g * c) / det,
    (g * b - a * h) / det,
    (b * f - e * c) / det,
    (d * c - a * f) / det,
    (a * e - d * b) / det,
  ];
  const apply = (p: Vector3): Vector3 => [
    inverse[0]! * p[0] + inverse[1]! * p[1] + inverse[2]! * p[2],
    inverse[3]! * p[0] + inverse[4]! * p[1] + inverse[5]! * p[2],
    inverse[6]! * p[0] + inverse[7]! * p[1] + inverse[8]! * p[2],
  ];
  return [apply([origin[0] - tx, origin[1] - ty, origin[2] - tz]), apply(direction)];
};

/**
 * The first hit of a ray against every drawn instance of a table.
 *
 * @param table - The table.
 * @param origin - The ray origin in world space.
 * @param direction - The ray direction (any length; `t` is in its units).
 * @param options - Range and instance filter.
 * @returns The nearest hit, or undefined.
 * @public
 */
// oxlint-disable-next-line max-params -- A ray is an origin and a direction; options come last.
export function intersectRay(
  table: FaceTable,
  origin: Vector3,
  direction: Vector3,
  options: IntersectOptions = {},
): RayHit | undefined {
  const words = table.words(-1, 'instances');
  let best: RayHit | undefined;
  for (const [instance, entry] of table.header.instances.entries()) {
    const flags = words[instance * recordWords.instance + 1]!;
    if ((flags & instanceFlag.operand) !== 0 || (!options.includeHidden && (flags & instanceFlag.hidden) !== 0)) {
      continue;
    }
    const local = rayToPart(instanceTransform(table, instance), origin, direction);
    if (!local) {
      continue;
    }
    const hit = castPart(partCache(table, entry.part), {
      origin: local[0],
      direction: local[1],
      tMax: best?.t ?? options.tMax ?? Infinity,
    });
    if (hit && (!best || hit.t < best.t)) {
      best = {
        instance,
        part: entry.part,
        face: hit.face,
        t: hit.t,
        point: along(origin, direction, hit.t),
        u: hit.u,
        v: hit.v,
      };
    }
  }
  return best;
}
