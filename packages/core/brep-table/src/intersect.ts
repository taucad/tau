/* oxlint-disable no-bitwise -- Face flags and curve headers are bit fields. */
/**
 * The CPU reference intersector: the first hit of a ray against a table, in 64-bit floats, for tests and as the
 * reference a presenter's programs must match. Analytic faces are solved in closed form (the torus by bracketing),
 * Bézier sets by subdivision (no seed to miss; a ray it cannot decide throws), `revgen` faces by a seeded Newton solve;
 * trims by an even-odd test against flattened loops.
 */

import { curveType, faceFlag, instanceFlag, recordWords } from '#constants.js';
import { buildFaceHierarchy, instanceTransform } from '#hierarchy.js';
import type { Hierarchy } from '#hierarchy.js';
import { bezierPoles, curveHeader, faceParameterBox } from '#records.js';
import type { PartWords } from '#records.js';
import { bernstein, evaluatePatch, evaluateSurface, readSurface } from '#surface.js';
import type { BezierPatch, Surface, Vector3 } from '#surface.js';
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
  /** Set for a part of a face the search could not settle: a hit there, if there is one, is at `t` or behind it. */
  isUndecided?: true;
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
  /**
   * Takes a hit or passes it by, so the nearest one taken is the answer. Called in no order, and also with hits that lie
   * behind the nearest. One with `isUndecided` set stands for a part of a face, not a point: pass it by only if no hit in
   * it could be taken.
   */
  accept?: (hit: RayHit) => boolean;
}>;

/** A hit, or with `isUndecided` the nearest place where a search that reached its limit may have left one. */
type Hit = { t: number; u: number; v: number; face: number; isUndecided?: boolean };

/** Whether a place where a ray meets a face, or where a search that reached its limit may have left one, counts. */
type Accept = (hit: Hit) => boolean;

type ParameterBox = readonly [number, number, number, number];

/** A face's segments `u0 v0 u1 v1`, and the least and the largest `v` of each run of {@link segmentRun} of them. */
type TrimSegments = Readonly<{ segments: Float64Array; runs: Float64Array }>;

/** Segments a run holds: a ray's test in a face of many thousand segments reads the few runs its `v` is in. */
const segmentRun = 32;

type PartCache = {
  words: PartWords;
  hierarchy: Hierarchy;
  surfaces: Map<number, Surface | undefined>;
  trims: Map<number, TrimSegments>;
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

const surfaceOf = (cache: PartCache, face: number): Surface | undefined => {
  if (!cache.surfaces.has(face)) {
    cache.surfaces.set(face, readSurface(cache.words, face));
  }
  return cache.surfaces.get(face);
};

const tau = Math.PI * 2;
const sub = (a: Vector3, b: Vector3): Vector3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vector3, b: Vector3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vector3, b: Vector3): Vector3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = (a: Vector3): Vector3 => {
  const length = Math.hypot(...a);
  return [a[0] / length, a[1] / length, a[2] / length];
};
/** The least and the largest of an array's values. */
const extent = (values: Float64Array): [number, number] => {
  let low = Number.POSITIVE_INFINITY;
  let high = Number.NEGATIVE_INFINITY;
  for (const value of values) {
    low = Math.min(low, value);
    high = Math.max(high, value);
  }
  return [low, high];
};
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

const trimSegments = (cache: PartCache, face: number): TrimSegments => {
  let trims = cache.trims.get(face);
  if (!trims) {
    const segments = flattenTrims(cache.words, face);
    const runs = new Float64Array(Math.ceil(segments.length / (segmentRun * 4)) * 2);
    for (let run = 0; run * 2 < runs.length; run++) {
      const [first, last] = [run * segmentRun * 4, Math.min((run + 1) * segmentRun * 4, segments.length)];
      let [low, high] = [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
      for (let at = first + 1; at < last; at += 2) {
        low = Math.min(low, segments[at]!);
        high = Math.max(high, segments[at]!);
      }
      runs.set([low, high], run * 2);
    }
    trims = { segments, runs };
    cache.trims.set(face, trims);
  }
  return trims;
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
  const { segments, runs } = trimSegments(cache, face);
  let inside = false;
  for (let run = 0; run * 2 < runs.length; run++) {
    // Every `v` of the run is on one side: none of its segments crosses.
    if (runs[run * 2]! > v || runs[run * 2 + 1]! <= v) {
      continue;
    }
    const last = Math.min((run + 1) * segmentRun * 4, segments.length);
    for (let index = run * segmentRun * 4; index < last; index += 4) {
      const av = segments[index + 1]!;
      const bv = segments[index + 3]!;
      if (av > v === bv > v) {
        continue;
      }
      const au = segments[index]!;
      if (au + ((v - av) * (segments[index + 2]! - au)) / (bv - av) > u) {
        inside = !inside;
      }
    }
  }
  return inside;
};

/** Whether a parameter box lies wholly in the trimmed-away part of a face: no loop comes near it, and its middle is out. */
const isTrimmedAway = (cache: PartCache, face: number, [u0, u1, v0, v1]: ParameterBox): boolean => {
  if (insideTrim(cache, face, (u0 + u1) / 2, (v0 + v1) / 2)) {
    return false;
  }
  const [faceU0, faceU1, faceV0, faceV1] = faceParameterBox(cache.words, face);
  if (u1 < faceU0 || u0 > faceU1 || v1 < faceV0 || v0 > faceV1) {
    return true;
  }
  const { segments } = trimSegments(cache, face);
  for (let index = 0; index < segments.length; index += 4) {
    const [au, av, bu, bv] = [segments[index]!, segments[index + 1]!, segments[index + 2]!, segments[index + 3]!];
    if (Math.max(au, bu) >= u0 && Math.min(au, bu) <= u1 && Math.max(av, bv) >= v0 && Math.min(av, bv) <= v1) {
      return false;
    }
  }
  return segments.length > 0;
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

/** The slope and the distance in millimetres within which a ray is taken to run along a surface. */
const [lineSlope, lineDistance] = [1e-9, 1e-9] as const;

type Ray = Readonly<{ origin: Vector3; direction: Vector3; tMax: number; accept?: Accept }>;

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

/** The least `t` that counts as a hit: a surface the ray starts on is not one. */
const minimumT = 1e-9;

/** Trimmed hits of a ray with one face, the nearest among them. One on an edge two pieces share may be there twice. */
const intersectFace = (cache: PartCache, face: number, ray: Ray): Hit[] => {
  const surface = surfaceOf(cache, face);
  if (!surface) {
    return [];
  }
  const hits: Hit[] = [];
  const consider = (t: number, u: number, v: number): boolean => {
    const hit = { t, u, v, face };
    const isHit = t > minimumT && t < ray.tMax && insideTrim(cache, face, u, v) && ray.accept?.(hit) !== false;
    if (isHit) {
      hits.push(hit);
    }
    return isHit;
  };
  const undecided = onSurface(cache, { face, surface }, ray, consider);
  for (const { t, box } of undecided) {
    const hit = { t, u: (box[0] + box[1]) / 2, v: (box[2] + box[3]) / 2, face, isUndecided: true };
    if (!isTrimmedAway(cache, face, box) && ray.accept?.(hit) !== false) {
      hits.push(hit);
    }
  }
  return hits;
};

/** A part of a patch where a search ended without an answer: its least `t` and its box in the face's parameters. */
type Undecided = Readonly<{ t: number; box: ParameterBox }>;

/**
 * Where a ray meets the surface of a face, trimmed or not: each place goes to `consider`, which says whether it is a hit.
 * On a Bézier set the search leaves out what lies behind a hit.
 *
 * @returns The places the search could not settle. `onAlong` is told of a piece the ray runs along, which it crosses at no
 *   one place and which is not among them.
 */
// oxlint-disable-next-line max-params, complexity -- The face, the ray and where its crossings go; one case a surface kind.
const onSurface = (
  cache: PartCache,
  { face, surface }: Readonly<{ face: number; surface: Surface }>,
  ray: Ray,
  consider: (t: number, u: number, v: number) => boolean,
  onAlong?: () => void,
): readonly Undecided[] => {
  const [u0, u1, v0, v1] = faceParameterBox(cache.words, face);
  switch (surface.kind) {
    case 'plane': {
      const [origin, direction] = toLocal(surface.frame, ray);
      if (Math.abs(direction[2]) > 1e-300) {
        const t = -origin[2] / direction[2];
        consider(t, origin[0] + t * direction[0], origin[1] + t * direction[1]);
      }
      if (Math.abs(direction[2]) <= lineSlope * Math.hypot(...direction) && Math.abs(origin[2]) <= lineDistance) {
        onAlong?.();
      }
      return [];
    }
    case 'cylinder':
    case 'cone':
    case 'sphere': {
      const [o, d] = toLocal(surface.frame, ray);
      let terms: readonly [number, number, number];
      if (surface.kind === 'cylinder') {
        terms = [d[0] ** 2 + d[1] ** 2, 2 * (o[0] * d[0] + o[1] * d[1]), o[0] ** 2 + o[1] ** 2 - surface.radius ** 2];
      } else if (surface.kind === 'sphere') {
        terms = [dot(d, d), 2 * dot(o, d), dot(o, o) - surface.radius ** 2];
      } else {
        // On the cone's nappe, x² + y² = (R + z·tan α)².
        const slope = Math.tan(surface.semiAngle);
        const { radius } = surface;
        terms = [
          d[0] ** 2 + d[1] ** 2 - (d[2] * slope) ** 2,
          2 * (o[0] * d[0] + o[1] * d[1]) - 2 * (radius + o[2] * slope) * d[2] * slope,
          o[0] ** 2 + o[1] ** 2 - (radius + o[2] * slope) ** 2,
        ];
      }
      // A straight line of the surface: how far the ray is off it neither changes nor is anything.
      const [speed, size] = [Math.hypot(...d), surface.radius + Math.hypot(...o)];
      if (
        Math.abs(terms[0]) <= lineSlope * speed ** 2 &&
        Math.abs(terms[1]) <= lineSlope * speed * size &&
        Math.abs(terms[2]) <= lineDistance * size
      ) {
        onAlong?.();
      }
      for (const t of quadratic(...terms)) {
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
      return [];
    }
    case 'torus': {
      intersectTorus(surface, ray, {
        onRoot(t, p) {
          const rho = Math.hypot(p[0], p[1]);
          consider(t, wrap(Math.atan2(p[1], p[0]), u0, u1), wrap(Math.atan2(p[2], rho - surface.major), v0, v1));
        },
        onAlong,
      });
      return [];
    }
    case 'bezierSet': {
      const degrees = [surface.degreeU, surface.degreeV] as const;
      return surface.patches.flatMap((patch) => intersectPatch(degrees, patch, ray, consider, onAlong));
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
      return [];
    }
  }
};

/** The real roots of `c[0] + c[1]·x + …` on an interval, where it changes sign; it goes one way between its turns. */
const signChanges = (coefficients: readonly number[], low: number, high: number): number[] => {
  const value = (x: number): number => {
    let sum = 0;
    for (let index = coefficients.length - 1; index >= 0; index--) {
      sum = sum * x + coefficients[index]!;
    }
    return sum;
  };
  if (coefficients.length < 2) {
    return [];
  }
  const slope = coefficients.slice(1).map((coefficient, index) => coefficient * (index + 1));
  const ends = [low, ...signChanges(slope, low, high), high];
  const roots: number[] = [];
  for (const [index, to] of ends.slice(1).entries()) {
    let [a, b] = [ends[index]!, to];
    const isUp = value(a) < 0;
    if (isUp === value(b) < 0) {
      continue;
    }
    for (let iteration = 0; iteration < 100; iteration++) {
      const middle = (a + b) / 2;
      if (value(middle) < 0 === isUp) {
        a = middle;
      } else {
        b = middle;
      }
    }
    roots.push((a + b) / 2);
  }
  return roots;
};

/** Every place where a ray goes through a torus. `onAlong` is told when it comes too near to touching one to say. */
const intersectTorus = (
  surface: Extract<Surface, { kind: 'torus' }>,
  ray: Ray,
  { onRoot, onAlong }: Readonly<{ onRoot: (t: number, local: Vector3) => void; onAlong?: () => void }>,
): void => {
  const [o, d] = toLocal(surface.frame, ray);
  const { major, minor } = surface;
  const speed = Math.hypot(...d);
  // From the place nearest to the centre, by arc length: (|p|² + R² − r²)² = 4R²(x² + y²) is a quartic with no cube.
  const nearest = -dot(o, d) / speed ** 2;
  const p = along(o, d, nearest);
  const [x, y] = [d[0] / speed, d[1] / speed];
  const reach = major + minor;
  const half = reach * reach - dot(p, p);
  if (half <= 0) {
    return;
  }
  const constant = dot(p, p) + major * major - minor * minor;
  const four = 4 * major * major;
  const quartic = [
    constant * constant - four * (p[0] ** 2 + p[1] ** 2),
    -2 * four * (p[0] * x + p[1] * y),
    2 * constant - four * (x * x + y * y),
    0,
    1,
  ];
  // Past the sphere around the torus, so that a crossing on it is between the ends.
  const end = Math.sqrt(half) + reach * 1e-6;
  if (onAlong !== undefined) {
    const turns = signChanges([quartic[1]!, 2 * quartic[2]!, 0, 4], -end, end);
    const doubt = 1e-12 * reach ** 4;
    if (turns.some((s) => Math.abs(quartic[0]! + s * (quartic[1]! + s * (quartic[2]! + s * s))) <= doubt)) {
      onAlong();
    }
  }
  for (const s of signChanges(quartic, -end, end)) {
    const t = nearest + s / speed;
    onRoot(t, along(o, d, t));
  }
};

/**
 * A sub-patch in the ray's own axes: its homogeneous poles across the ray (`x`, `y`) and along it (`z`, in millimetres
 * from the origin), their weights, and its box in the patch's `(s, r)`.
 */
type NetNode = Readonly<{
  x: Float64Array;
  y: Float64Array;
  z: Float64Array;
  w: Float64Array;
  box: ParameterBox;
}>;

/** The parameter slack at a patch edge: a root this far outside still counts, so two neighbours leave no gap. */
const edgeSlack = 1e-7;

/** The distance across the ray, in millimetres, under which a sub-patch is a point on the ray. */
const rayWidth = 1e-9;

/**
 * The slope against the ray, in radians, under which a sub-patch thinner than {@link rayWidth} runs along the ray. The
 * ray crosses such a piece at no single point, so it reports none, as for a ray that lies in a plane face.
 */
const alongSlope = 1e-6;

/**
 * Sub-patches visited for one ray and patch before the search stops, checked once a level. A crossing takes tens and a
 * silhouette hundreds. A ray that holds a curve of the surface other than a parameter line takes more than any limit:
 * the search is then undecided, and {@link intersectRay} throws unless a hit nearer than the pending pieces settles it.
 */
const maximumNodes = 10_000;

/**
 * Halves a net along one direction (de Casteljau at one half).
 *
 * @param net - One coordinate's poles, `u` fastest.
 * @param degrees - The net's degrees.
 * @param isAlongU - Whether to halve along `u`.
 * @returns The two halves.
 */
const halveNet = (
  net: Float64Array,
  degrees: readonly [number, number],
  isAlongU: boolean,
): [Float64Array, Float64Array] => {
  const low = Float64Array.from(net);
  const high = Float64Array.from(net);
  const columns = degrees[0] + 1;
  const [degree, lines, step, lineStep] = isAlongU
    ? [degrees[0], degrees[1] + 1, 1, columns]
    : [degrees[1], columns, columns, 1];
  for (let line = 0; line < lines; line++) {
    const first = line * lineStep;
    // `low` runs the triangle in place from the far end; the pole each level leaves at the far end belongs to `high`.
    for (let level = 1; level <= degree; level++) {
      for (let index = degree; index >= level; index--) {
        const at = first + index * step;
        low[at] = (low[at]! + low[at - step]!) / 2;
      }
      high[first + (degree - level) * step] = low[first + degree * step]!;
    }
  }
  return [low, high];
};

/**
 * The range of directions of a net's pole differences along `u` or `v`: a middle, a half width and the longest one. A
 * difference of `shortest` or less has no direction, so a net that holds one, such as a collapsed edge, has no range.
 */
// oxlint-disable-next-line max-params -- The net, its layout and direction, and the rounding under which none is left.
const directionCone = (
  node: NetNode,
  degrees: readonly [number, number],
  isAlongU: boolean,
  shortest: number,
): { middle: [number, number]; low: number; high: number; longest: number } => {
  const columns = degrees[0] + 1;
  const step = isAlongU ? 1 : columns;
  const [countU, countV] = isAlongU ? [degrees[0], degrees[1] + 1] : [columns, degrees[1]];
  let [sumX, sumY, longest] = [0, 0, 0];
  for (let j = 0; j < countV; j++) {
    for (let at = j * columns; at < j * columns + countU; at++) {
      const x = node.x[at + step]! - node.x[at]!;
      const y = node.y[at + step]! - node.y[at]!;
      sumX += x;
      sumY += y;
      longest = Math.max(longest, x * x + y * y);
    }
  }
  let low = 0;
  let high = 0;
  for (let j = 0; j < countV; j++) {
    for (let at = j * columns; at < j * columns + countU; at++) {
      const x = node.x[at + step]! - node.x[at]!;
      const y = node.y[at + step]! - node.y[at]!;
      const along = sumX * x + sumY * y;
      const angle = along > 0 && Math.hypot(x, y) > shortest ? Math.atan2(sumX * y - sumY * x, along) : Number.NaN;
      low = Math.min(low, angle);
      high = Math.max(high, angle);
    }
  }
  return { middle: [sumX, sumY], low, high, longest: Math.sqrt(longest) * degrees[isAlongU ? 0 : 1] };
};

/**
 * Newton's method for the zero of a net's two coordinates, from the middle of the node.
 *
 * @param node - The node.
 * @param degrees - The net's degrees.
 * @param tolerance - The residual to reach.
 * @returns The node's local `(s, r)`, or undefined when it does not converge.
 */
const solveNet = (
  node: NetNode,
  degrees: readonly [number, number],
  tolerance: number,
): [number, number] | undefined => {
  const [degreeU, degreeV] = degrees;
  let [s, r] = [0.5, 0.5];
  for (let iteration = 0; iteration < 20; iteration++) {
    const [basisU, basisV] = [bernstein(degreeU, s), bernstein(degreeV, r)];
    const [lowerU, lowerV] = [bernstein(degreeU - 1, s), bernstein(degreeV - 1, r)];
    let [x, y, xs, ys, xr, yr] = [0, 0, 0, 0, 0, 0];
    for (let j = 0, at = 0; j <= degreeV; j++) {
      // One row's value and derivative along `u`, then the row's own basis values.
      let [rowX, rowY, rowXs, rowYs] = [0, 0, 0, 0];
      for (let i = 0; i <= degreeU; i++, at++) {
        const derivative = (i > 0 ? lowerU[i - 1]! : 0) - (i < degreeU ? lowerU[i]! : 0);
        rowX += basisU[i]! * node.x[at]!;
        rowY += basisU[i]! * node.y[at]!;
        rowXs += derivative * node.x[at]!;
        rowYs += derivative * node.y[at]!;
      }
      const derivative = (j > 0 ? lowerV[j - 1]! : 0) - (j < degreeV ? lowerV[j]! : 0);
      x += basisV[j]! * rowX;
      y += basisV[j]! * rowY;
      xs += degreeU * basisV[j]! * rowXs;
      ys += degreeU * basisV[j]! * rowYs;
      xr += degreeV * derivative * rowX;
      yr += degreeV * derivative * rowY;
    }
    if (Math.hypot(x, y) <= tolerance) {
      return [s, r];
    }
    const jacobian = xs * yr - ys * xr;
    s -= (x * yr - y * xr) / jacobian;
    r -= (xs * y - ys * x) / jacobian;
    if (!(s > -1 && s < 2 && r > -1 && r < 2)) {
      return undefined;
    }
  }
  return undefined;
};

/** A patch in a ray's axes. The scale of the direction is taken out first, so a very short one does not underflow. */
const projectPatch = (patch: BezierPatch, origin: Vector3, axisZ: Vector3): NetNode => {
  const count = patch.poles.length / 4;
  const axisX = unit(cross(axisZ, Math.abs(axisZ[0]) < 0.6 ? [1, 0, 0] : [0, 1, 0]));
  const axisY = cross(axisZ, axisX);
  const node: NetNode = {
    x: new Float64Array(count),
    y: new Float64Array(count),
    z: new Float64Array(count),
    w: new Float64Array(count),
    box: [0, 1, 0, 1],
  };
  for (let pole = 0; pole < count; pole++) {
    const w = patch.poles[pole * 4 + 3]!;
    const p: Vector3 = [
      patch.poles[pole * 4]! - w * origin[0],
      patch.poles[pole * 4 + 1]! - w * origin[1],
      patch.poles[pole * 4 + 2]! - w * origin[2],
    ];
    node.x[pole] = dot(p, axisX);
    node.y[pole] = dot(p, axisY);
    node.z[pole] = dot(p, axisZ);
    node.w[pole] = w;
  }
  return node;
};

/** The two halves of a node along `u` or `v`. */
const halveNode = (node: NetNode, degrees: readonly [number, number], isAlongU: boolean): [NetNode, NetNode] => {
  const [s0, s1, r0, r1] = node.box;
  const [x, y] = [halveNet(node.x, degrees, isAlongU), halveNet(node.y, degrees, isAlongU)];
  const [z, w] = [halveNet(node.z, degrees, isAlongU), halveNet(node.w, degrees, isAlongU)];
  const middle = isAlongU ? (s0 + s1) / 2 : (r0 + r1) / 2;
  return [
    { x: x[0], y: y[0], z: z[0], w: w[0], box: isAlongU ? [s0, middle, r0, r1] : [s0, s1, r0, middle] },
    { x: x[1], y: y[1], z: z[1], w: w[1], box: isAlongU ? [middle, s1, r0, r1] : [s0, s1, middle, r1] },
  ];
};

/** The range of a node's poles across the ray, perpendicular to one direction. */
const extentBeside = (node: NetNode, [directionX, directionY]: readonly [number, number]): [number, number] => {
  const length = Math.hypot(directionX, directionY);
  let low = Number.POSITIVE_INFINITY;
  let high = Number.NEGATIVE_INFINITY;
  for (let pole = 0; pole < node.x.length; pole++) {
    const value = (node.x[pole]! * directionY - node.y[pole]! * directionX) / length;
    low = Math.min(low, value);
    high = Math.max(high, value);
  }
  return [low, high];
};

/** The range of distances along the ray that a node's poles span, in millimetres. */
const depthRange = (node: NetNode): [number, number] => {
  let near = Number.POSITIVE_INFINITY;
  let far = Number.NEGATIVE_INFINITY;
  for (let pole = 0; pole < node.z.length; pole++) {
    const depth = node.z[pole]! / node.w[pole]!;
    near = Math.min(near, depth);
    far = Math.max(far, depth);
  }
  return [near, far];
};

/**
 * Crossings of a ray with a rational Bézier patch, the nearest that `consider` accepts among them (Bézier subdivision).
 * The homogeneous poles are projected on two axes across the ray, so a crossing is a common zero of two polynomials. A
 * sub-patch whose poles all lie on one side of the ray holds none (the convex hull); the sides are taken along both axes
 * and along the sub-patch's own mean `u` and `v` directions, because near a silhouette it is a sliver at any angle. One
 * whose `u` and `v` differences point into two separate ranges of directions is one to one across the ray, so it holds
 * at most one, which Newton's method finds. Any other sub-patch is halved. No step starts from a sampled seed, so a
 * ribbon narrower than the sag of its own curve loses no crossing. Pieces are visited breadth first, so one that never
 * resolves does not keep the search from the others.
 *
 * @param degrees - The patch's degrees.
 * @param patch - The patch.
 * @param ray - The ray.
 * @param consider - Takes a crossing, and returns whether it is a hit.
 * @param onAlong - Told of a piece the ray runs along.
 * @returns The pieces that may still hold a nearer crossing when the search reached its limit, by their least `t` and
 *   their box in the face's parameters; none when it is complete.
 */
// oxlint-disable-next-line max-params, complexity -- The patch, the ray and where its crossings go; one search loop.
const intersectPatch = (
  degrees: readonly [number, number],
  patch: BezierPatch,
  ray: Ray,
  consider: (t: number, u: number, v: number) => boolean,
  onAlong?: () => void,
): Undecided[] => {
  const length = Math.hypot(...ray.direction);
  const axisZ = unit(ray.direction);
  const [u0, u1, v0, v1] = patch.box;
  let nearest = ray.tMax;
  const report = (s: number, r: number): void => {
    const t = dot(sub(evaluatePatch(degrees[0], degrees[1], patch.poles, s, r), ray.origin), axisZ) / length;
    // A root on an edge may round to just outside it, where the trim test of a closed face rejects both of its sides.
    const [insideS, insideR] = [Math.min(1, Math.max(0, s)), Math.min(1, Math.max(0, r))];
    if (consider(t, u0 + insideS * (u1 - u0), v0 + insideR * (v1 - v0))) {
      nearest = Math.min(nearest, t);
    }
  };
  /** Whether a node may hold a crossing nearer than the nearest hit, by its box in the ray's axes. */
  const isPending = (node: NetNode): boolean => {
    const margin = rayWidth * extent(node.w)[1];
    const [lowX, highX] = extent(node.x);
    const [lowY, highY] = extent(node.y);
    if (lowX > margin || highX < -margin || lowY > margin || highY < -margin) {
      return false;
    }
    const [near, far] = depthRange(node);
    return far / length > minimumT && near / length < nearest;
  };
  let level = [projectPatch(patch, ray.origin, axisZ)];
  for (let visited = 0; level.length > 0 && visited < maximumNodes; ) {
    visited += level.length;
    const next: NetNode[] = [];
    for (const node of level) {
      if (!isPending(node)) {
        continue;
      }
      const [lightest, heaviest] = extent(node.w);
      // The sub-patch's own weights turn a homogeneous length into at least that many millimetres.
      const point = rayWidth * lightest;
      const residual = point / 10;
      const alongU = directionCone(node, degrees, true, residual);
      const alongV = directionCone(node, degrees, false, residual);
      const sides = [extent(node.x), extent(node.y)];
      for (const { middle } of [alongU, alongV]) {
        if (middle[0] !== 0 || middle[1] !== 0) {
          sides.push(extentBeside(node, middle));
        }
      }
      if (sides.some(([low, high]) => low > rayWidth * heaviest || high < -rayWidth * heaviest)) {
        continue;
      }
      const widths = sides.map(([low, high]) => high - low);
      // Thin and nearly parallel to the ray: it runs along the ray.
      const thinnest = Math.min(...widths);
      const [near, far] = depthRange(node);
      if (thinnest <= point && thinnest < alongSlope * (far - near) * lightest) {
        onAlong?.();
        continue;
      }
      const [s0, s1, r0, r1] = node.box;
      if (Math.max(...widths) <= point) {
        report((s0 + s1) / 2, (r0 + r1) / 2);
        continue;
      }
      const turn = Math.atan2(
        alongU.middle[0] * alongV.middle[1] - alongU.middle[1] * alongV.middle[0],
        alongU.middle[0] * alongV.middle[0] + alongU.middle[1] * alongV.middle[1],
      );
      const [least, most] = [turn + alongV.low - alongU.high, turn + alongV.high - alongU.low];
      const isOneToOne = (least > 0 && most < Math.PI) || (most < 0 && least > -Math.PI);
      const local = isOneToOne ? solveNet(node, degrees, residual) : undefined;
      if (local) {
        const [s, r] = [s0 + local[0] * (s1 - s0), r0 + local[1] * (r1 - r0)];
        if (s >= s0 - edgeSlack && s <= s1 + edgeSlack && r >= r0 - edgeSlack && r <= r1 + edgeSlack) {
          report(s, r);
          continue;
        }
      }
      // A one-to-one piece whose crossing lies outside it. A slack in its own size, not in millimetres, keeps a sheet at
      // a small angle to the ray from being halved over the whole length it stays within `rayWidth`.
      if (
        isOneToOne &&
        sides.some(([low, high]) => low > edgeSlack * (high - low) || high < -edgeSlack * (high - low))
      ) {
        continue;
      }
      next.push(...halveNode(node, degrees, alongU.longest >= alongV.longest));
    }
    level = next;
  }
  return level
    .filter((node) => isPending(node))
    .map((node) => {
      const [s0, s1, r0, r1] = node.box;
      const box = [u0 + s0 * (u1 - u0), u0 + s1 * (u1 - u0), v0 + r0 * (v1 - v0), v0 + r1 * (v1 - v0)] as const;
      return { t: Math.max(0, depthRange(node)[0] / length), box };
    });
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
 * A ray that runs along a surface, such as one in a plane face or tangent to a cylinder, crosses it nowhere and passes.
 * On a Bézier-set face (kind 7) "along" means within 1e-9 mm of the ray at a slope under 1e-6. Where a ray holds a curve
 * of such a face that is not one of its parameter lines, the search cannot tell the first hit. It then throws, because
 * an answer from this reference is taken as the truth.
 *
 * @param table - The table.
 * @param origin - The ray origin in world space.
 * @param direction - The ray direction (any length; `t` is in its units).
 * @param options - Range and instance filter.
 * @returns The nearest hit, or undefined.
 * @throws RangeError when the first hit is undecided: no known hit lies nearer than the part the search could not settle.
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
  const { accept } = options;
  let best: RayHit | undefined;
  let isUndecided = false;
  for (const [instance, entry] of table.header.instances.entries()) {
    const flags = words[instance * recordWords.instance + 1]!;
    if ((flags & instanceFlag.operand) !== 0 || (!options.includeHidden && (flags & instanceFlag.hidden) !== 0)) {
      continue;
    }
    const local = rayToPart(instanceTransform(table, instance), origin, direction);
    if (!local) {
      continue;
    }
    const rayHitOf = ({ face, t, u, v, isUndecided: isUnsettled }: Hit): RayHit => ({
      instance,
      part: entry.part,
      face,
      t,
      point: along(origin, direction, t),
      u,
      v,
      ...(isUnsettled && { isUndecided: true }),
    });
    const hit = castPart(partCache(table, entry.part), {
      origin: local[0],
      direction: local[1],
      tMax: best?.t ?? options.tMax ?? Infinity,
      ...(accept && { accept: (candidate: Hit) => accept(rayHitOf(candidate)) }),
    });
    if (hit && (!best || hit.t < best.t)) {
      isUndecided = hit.isUndecided ?? false;
      best = rayHitOf(hit);
    }
  }
  if (best && isUndecided) {
    throw new RangeError(
      `The first hit of the ray from (${origin.join(', ')}) along (${direction.join(', ')}) is undecided: from t = ${best.t} it runs along a curve of instance ${best.instance}, part ${best.part}, face ${best.face}, near (u, v) = (${best.u}, ${best.v}).`,
    );
  }
  return best;
}

/**
 * A place where a ray crosses the surface of a face.
 *
 * @public
 */
export type SurfaceCrossing = Readonly<{ t: number; u: number; v: number }>;

/**
 * Every place where a ray crosses the surface of a face, for a caller that counts them.
 *
 * The trims are not looked at: a crossing at parameters the face does not reach is among them. One on the border of two
 * patches, or where the search halves one, is there once for each. The caller decides which of them are on the face.
 *
 * @param table - The table.
 * @param place - The part and its face.
 * @param origin - The ray origin in the part's frame.
 * @param direction - The ray direction (any length; `t` is in its units).
 * @returns The crossings, in no order; `undefined` when the ray runs along the surface or the search reached its limit, so
 *   that no list is known to be whole.
 * @public
 */
// oxlint-disable-next-line max-params -- A ray is an origin and a direction, as in intersectRay.
export function crossSurface(
  table: FaceTable,
  { part, face }: Readonly<{ part: number; face: number }>,
  origin: Vector3,
  direction: Vector3,
): readonly SurfaceCrossing[] | undefined {
  const cache = partCache(table, part);
  const surface = surfaceOf(cache, face);
  // A `revgen` face is searched from seeds, which proves no list whole.
  if (!surface || surface.kind === 'revgen') {
    return undefined;
  }
  // Every limit of the search is a length, so the search goes by length.
  const size = Math.hypot(...direction);
  const crossings: SurfaceCrossing[] = [];
  const state = { isAlong: false };
  const undecided = onSurface(
    cache,
    { face, surface },
    { origin, direction: [direction[0] / size, direction[1] / size, direction[2] / size], tMax: Infinity },
    (t, u, v) => {
      crossings.push({ t: t / size, u, v });
      return false;
    },
    () => {
      state.isAlong = true;
    },
  );
  return state.isAlong || undecided.length > 0 ? undefined : crossings.filter(({ t }) => t * size > minimumT);
}
