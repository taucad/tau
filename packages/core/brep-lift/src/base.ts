/* oxlint-disable no-bitwise -- Curve headers pack the type and degree into one word. */
/**
 * The kernel's table at the base, read in 64-bit floats: face kinds, surface records, loops and trim curves with their
 * end points, from the table's `u32` words and the part's shadows (face-table-v1.md §§ 5, 6 and 12).
 */
import { curveType, faceKind } from '@taucad/brep-table-core';
import type { FaceTable, PartShadows } from '@taucad/brep-table-core';

import { add3, cross3, dot3, length3, scale3, sub3 } from '#tape.js';
import type { Vec3 } from '#tape.js';

/** An analytic surface record in 64-bit floats. */
export type BaseRecord = Readonly<{
  kind: 'plane' | 'cylinder' | 'cone' | 'sphere' | 'torus';
  origin: Vec3;
  x: Vec3;
  y: Vec3;
  z: Vec3;
  radius: number;
  semiAngle: number;
  major: number;
  minor: number;
}>;

/** A trim curve of a base face. */
export type BaseCurve = Readonly<{
  index: number;
  type: 'line' | 'arc' | 'bezier' | 'intersection';
  /** Shadow values of words 1 to 5. */
  words: readonly number[];
  start: readonly [number, number];
  end: readonly [number, number];
  mid: readonly [number, number];
}>;

/** A face of the base table. */
export type BaseFace = Readonly<{
  index: number;
  kind: number;
  /** Word offset of the surface record in the part's `surfaces`. */
  offset: number;
  record: BaseRecord | undefined;
  box: readonly [number, number, number, number];
  loops: ReadonlyArray<readonly BaseCurve[]>;
}>;

/** A part of the base table. */
export type BasePart = Readonly<{
  index: number;
  faces: readonly BaseFace[];
  words: Readonly<{
    faces: Uint32Array;
    surfaces: Uint32Array;
    curves: Uint32Array;
  }>;
  shadows: PartShadows;
}>;

const kindNames = new Map<number, BaseRecord['kind']>([
  [faceKind.plane, 'plane'],
  [faceKind.cylinder, 'cylinder'],
  [faceKind.cone, 'cone'],
  [faceKind.sphere, 'sphere'],
  [faceKind.torus, 'torus'],
]);

/** Words of an analytic record by kind. */
export const recordLength: Readonly<Record<BaseRecord['kind'], number>> = {
  plane: 12,
  cylinder: 13,
  cone: 14,
  sphere: 13,
  torus: 14,
};

// oxlint-disable-next-line max-params -- the pole array, the first pole, the degree and the parameter.
function bezierPoint(poles: Float64Array, first: number, degree: number, t: number): [number, number] {
  const points: Array<[number, number, number]> = [];
  for (let index = 0; index <= degree; index += 1) {
    const at = (first + index) * 3;
    points.push([poles[at]!, poles[at + 1]!, poles[at + 2]!]);
  }
  for (let level = degree; level > 0; level -= 1) {
    for (let index = 0; index < level; index += 1) {
      const a = points[index]!;
      const b = points[index + 1]!;
      points[index] = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
    }
  }
  const [u, v, w] = points[0]!;
  return [u / w, v / w];
}

// oxlint-disable-next-line max-params -- the curve words, their shadows, the poles and the curve index.
function readCurve(words: Uint32Array, shadow: Float64Array, poles: Float64Array, index: number): BaseCurve {
  const header = words[index * 8]!;
  const type = header & 0xff;
  const value = (word: number): number => shadow[index * 8 + word]!;
  const values = [1, 2, 3, 4, 5].map((word) => value(word));
  if (type === curveType.line) {
    const start: [number, number] = [value(1), value(2)];
    const end: [number, number] = [value(3), value(4)];
    return {
      index,
      type: 'line',
      words: values,
      start,
      end,
      mid: [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2],
    };
  }
  if (type === curveType.arc) {
    const [cu, cv, r, a0, sweep] = values as [number, number, number, number, number];
    const at = (t: number): [number, number] => [cu + r * Math.cos(a0 + t * sweep), cv + r * Math.sin(a0 + t * sweep)];
    return {
      index,
      type: 'arc',
      words: values,
      start: at(0),
      end: at(1),
      mid: at(0.5),
    };
  }
  if (type === curveType.bezier) {
    const degree = (header >> 8) & 0xf;
    const first = words[index * 8 + 1]!;
    return {
      index,
      type: 'bezier',
      words: values,
      start: bezierPoint(poles, first, degree, 0),
      end: bezierPoint(poles, first, degree, 1),
      mid: bezierPoint(poles, first, degree, 0.5),
    };
  }
  const start: [number, number] = [value(2), value(3)];
  const end: [number, number] = [value(4), value(5)];
  return { index, type: 'intersection', words: values, start, end, mid: start };
}

/**
 * Read every part of a table at the base.
 * @param table - The table.
 * @param shadows - Its shadows.
 * @returns The parts.
 */
export function* readBase(table: FaceTable, shadows: readonly PartShadows[]): Generator<undefined, BasePart[]> {
  const parts: BasePart[] = [];
  for (const part of table.header.parts.keys()) {
    const faces = table.words(part, 'faces');
    const surfaces = table.words(part, 'surfaces');
    const loops = table.words(part, 'loops');
    const curves = table.words(part, 'curves');
    const shadow = shadows[part];
    if (!shadow) {
      throw new TypeError(
        `Part ${String(part)} has no shadows; a traced producer requires them (face-table-v1.md § 12).`,
      );
    }
    const poles = Float64Array.from(table.floats(part, 'trimPoles'));
    for (let index = 0; index < poles.length; index += 1) {
      const value = shadow.trimPoles[index] ?? Number.NaN;
      poles[index] = Number.isNaN(value) ? poles[index]! : value;
    }
    const count = faces.length / 16;
    const baseFaces: BaseFace[] = [];
    for (let face = 0; face < count; face += 1) {
      yield;
      const kind = faces[face * 16]!;
      const offset = faces[face * 16 + 1]!;
      const firstLoop = faces[face * 16 + 2]!;
      const loopCount = faces[face * 16 + 3]!;
      const name = kindNames.get(kind);
      const s = (word: number): number => shadow.surfaces[offset + word]!;
      const record: BaseRecord | undefined = name
        ? {
            kind: name,
            origin: [s(0), s(1), s(2)],
            x: [s(3), s(4), s(5)],
            y: [s(6), s(7), s(8)],
            z: [s(9), s(10), s(11)],
            radius: name === 'cylinder' || name === 'cone' || name === 'sphere' ? s(12) : 0,
            semiAngle: name === 'cone' ? s(13) : 0,
            major: name === 'torus' ? s(12) : 0,
            minor: name === 'torus' ? s(13) : 0,
          }
        : undefined;
      const faceLoops: BaseCurve[][] = [];
      for (let loop = firstLoop; loop < firstLoop + loopCount; loop += 1) {
        const first = loops[loop * 4]!;
        const n = loops[loop * 4 + 1]!;
        const items: BaseCurve[] = [];
        for (let curve = first; curve < first + n; curve += 1) {
          items.push(readCurve(curves, shadow.curves, poles, curve));
        }
        faceLoops.push(items);
      }
      baseFaces.push({
        index: face,
        kind,
        offset,
        record,
        box: [
          shadow.faces[face * 16 + 7]!,
          shadow.faces[face * 16 + 8]!,
          shadow.faces[face * 16 + 9]!,
          shadow.faces[face * 16 + 10]!,
        ],
        loops: faceLoops,
      });
    }
    parts.push({
      index: part,
      faces: baseFaces,
      words: { faces, surfaces, curves },
      shadows: shadow,
    });
  }
  return parts;
}

/**
 * A point of a record at `(u, v)`.
 * @param r - The record.
 * @param u - First parameter.
 * @param v - Second parameter.
 * @returns The point in part space.
 */
export function evaluateRecord(r: BaseRecord, u: number, v: number): Vec3 {
  const at = (x: number, y: number, z: number): Vec3 =>
    add3(add3(add3(r.origin, scale3(r.x, x)), scale3(r.y, y)), scale3(r.z, z));
  switch (r.kind) {
    case 'plane': {
      return at(u, v, 0);
    }
    case 'cylinder': {
      return at(r.radius * Math.cos(u), r.radius * Math.sin(u), v);
    }
    case 'cone': {
      const rho = r.radius + v * Math.sin(r.semiAngle);
      return at(rho * Math.cos(u), rho * Math.sin(u), v * Math.cos(r.semiAngle));
    }
    case 'sphere': {
      const rho = r.radius * Math.cos(v);
      return at(rho * Math.cos(u), rho * Math.sin(u), r.radius * Math.sin(v));
    }
    case 'torus': {
      const rho = r.major + r.minor * Math.cos(v);
      return at(rho * Math.cos(u), rho * Math.sin(u), r.minor * Math.sin(v));
    }
  }
}

/**
 * Coordinates of a point in a record's frame.
 * @param r - The record.
 * @param p - The point.
 * @returns `[x, y, z]` in the frame.
 */
export function localOf(r: Pick<BaseRecord, 'origin' | 'x' | 'y' | 'z'>, p: Vec3): Vec3 {
  const q = sub3(p, r.origin);
  return [dot3(q, r.x), dot3(q, r.y), dot3(q, r.z)];
}

/**
 * The implicit function of a record: zero on the surface, gradient of unit order.
 * @param r - The record.
 * @param p - The point.
 * @returns The value.
 */
export function implicitOf(r: BaseRecord, p: Vec3): number {
  const l = localOf(r, p);
  switch (r.kind) {
    case 'plane': {
      return l[2];
    }
    case 'cylinder': {
      return Math.hypot(l[0], l[1]) - r.radius;
    }
    case 'cone': {
      return (Math.hypot(l[0], l[1]) - r.radius) * Math.cos(r.semiAngle) - l[2] * Math.sin(r.semiAngle);
    }
    case 'sphere': {
      return length3(l) - r.radius;
    }
    case 'torus': {
      return Math.hypot(Math.hypot(l[0], l[1]) - r.major, l[2]) - Math.abs(r.minor);
    }
  }
}

/**
 * The gradient of a record's implicit function, by central differences.
 * @param r - The record.
 * @param p - The point.
 * @returns The gradient.
 */
export function gradientOf(r: BaseRecord, p: Vec3): Vec3 {
  const h = 1e-6 * (1 + length3(p));
  const out: number[] = [];
  for (let axis = 0; axis < 3; axis += 1) {
    const step = (sign: number): Vec3 => [
      p[0] + (axis === 0 ? sign * h : 0),
      p[1] + (axis === 1 ? sign * h : 0),
      p[2] + (axis === 2 ? sign * h : 0),
    ];
    const a = step(1);
    const b = step(-1);
    out.push((implicitOf(r, a) - implicitOf(r, b)) / (2 * h));
  }
  return out as unknown as Vec3;
}

/**
 * The handedness sign of a frame: +1 right-handed.
 * @param r - The record.
 * @returns +1 or −1.
 */
export function handedness(r: Pick<BaseRecord, 'x' | 'y' | 'z'>): number {
  return Math.sign(dot3(r.y, cross3(r.z, r.x))) || 1;
}
