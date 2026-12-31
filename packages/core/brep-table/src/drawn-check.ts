/* oxlint-disable no-bitwise -- Face flags and curve headers are bit fields. */
/* oxlint-disable max-params -- Coordinates are passed as numbers: a step allocates nothing for each curve. */
/**
 * The check of a drawn step: whether the faces a parameter program has just written still have sound outlines. A
 * program is right inside its guards, and a guard someone forgot leaves a picture that is wrong without a word. Four
 * tests on the 32-bit words find what such a picture has in common:
 *
 * - `outside`: a line or an arc leaves its face's parameter box by more than rule V15 allows;
 * - `crossing`: two lines or arcs of a face cross more than {@link endDistance} from their ends;
 * - `hole`: a point of an inner loop lies outside the largest loop, or inside another inner one;
 * - `overlap`: two faces of a part on one surface share an inside point, sampled 5 by 5 in the overlap of their boxes.
 *
 * The tests know outlines, not kernels: a sound shape that is not the kernel's passes, and so do solids that pass
 * through each other without a shared surface. Bézier and intersection curves are skipped, for no program writes them.
 *
 * The rules are proved in `specs/lean/DrawnTable.lean`, `hole` for loops of lines alone, and
 * `src/drawn-check.differential.test.ts` ties them to this file.
 */

import { curveType, faceFlag, faceKind, recordWords } from '#constants.js';
import { joinTolerance, readFrame } from '#records.js';
import type { Frame, ParameterBox, PartWords } from '#records.js';
import { evaluateSurface, readSurface } from '#surface.js';
import { partWordsOf } from '#table.js';
import type { FaceTable } from '#table.js';

/** Closer than this to an end, a crossing is the joint of two curves; as near, two surfaces are one. */
const endDistance = 1e-4;

/** Two lines whose directions differ by less than this sine are parallel. */
const parallelSine = 1e-9;

const turn = 2 * Math.PI;

/** An arc this near a whole turn is one: its two ends are one point, and `f32` words may put them either way round. */
const wholeTurn = turn - 1e-6;

/** Samples of `overlap` in each direction. */
const samples = 5;

/**
 * The most work a step's check may do, about 1 ms: a step that writes more needs the kernel. A count, never a clock, so
 * that one table gives one answer. The unit is a comparison of two boxes, about 24 ns: a face counts 20, a curve 3, a
 * pair of faces 3 and a curve that a ray meets 1. Measured with every face written, median CPU of 300 runs: 222 faces
 * 11,000 and 0.24 ms; 613 faces 42,000 and 0.96 ms; 523 faces with 13,860 curves 83,000 and 1.33 ms.
 */
export const drawnCheckLimit = 40_000;

/**
 * What the check of a drawn step found.
 *
 * @public
 */
export type DrawnFinding = Readonly<{
  /**
   * - `outside`: a trim leaves its face's parameter box.
   * - `crossing`: two trims of a face cross.
   * - `hole`: a hole lies outside its face's outline, or in another hole.
   * - `overlap`: the face and `other` lie over each other on one surface.
   * - `limit`: the step writes too many faces and curves to test them in its time; `face` is the first of them.
   */
  test: 'outside' | 'crossing' | 'hole' | 'overlap' | 'limit';
  part: number;
  face: number;
  /** The second face of an `overlap`. */
  other?: number;
}>;

/**
 * The check of the steps drawn from one table.
 *
 * @public
 */
export type DrawnCheck = Readonly<{
  /** What the table itself has, before any step. */
  base: readonly DrawnFinding[];
  /**
   * Tests the faces that a step wrote.
   *
   * @param table - The drawn table, its derived boxes up to date: the check's own table, or one with other words.
   * @param faces - `[part, face]` of every face the step wrote.
   * @returns The first finding, or undefined. A `crossing` or a `hole` of a face that the base has too is none.
   */
  findingOf: (
    table: FaceTable,
    faces: ReadonlyArray<readonly [part: number, face: number]>,
  ) => DrawnFinding | undefined;
}>;

/** Layout of a curve's record: its type, its box, its ends (an arc's counter-clockwise), its circle and its part of a turn. */
const at = { type: 0, box: 1, start: 5, end: 7, centre: 9, radius: 11, span: 12 } as const;
const stride = 13;

/** How much of its circle an arc covers: at most half, more than half, or all of it. */
const spans = { minor: 0, major: 1, whole: 2 } as const;

/** The records of a part's curves. */
type CheckedCurves = Float64Array<ArrayBuffer>;

/** Whether a point of an arc's circle lies on the arc, by the sides of its two radii; no angle is taken. */
const isOnArc = (curves: CheckedCurves, curve: number, u: number, v: number): boolean => {
  const span = curves[curve + at.span];
  if (span === spans.whole) {
    return true;
  }
  const x = u - curves[curve + at.centre]!;
  const y = v - curves[curve + at.centre + 1]!;
  const startX = curves[curve + at.start]! - curves[curve + at.centre]!;
  const startY = curves[curve + at.start + 1]! - curves[curve + at.centre + 1]!;
  const endX = curves[curve + at.end]! - curves[curve + at.centre]!;
  const endY = curves[curve + at.end + 1]! - curves[curve + at.centre + 1]!;
  return span === spans.minor
    ? startX * y - startY * x >= 0 && x * endY - y * endX >= 0
    : !(endX * y - endY * x > 0 && x * startY - y * startX > 0);
};

/** Reads curve `index` of a part into its record: ends, box, circle. A curve that is no line or arc keeps only its type. */
const loadCurve = (words: PartWords, index: number, curves: CheckedCurves): void => {
  const word = index * recordWords.curve;
  const curve = index * stride;
  const floats = words.curveFloats;
  const type = words.curves[word]! & 0xff;
  curves[curve + at.type] = type;
  if (type === curveType.line) {
    curves[curve + at.start] = floats[word + 1]!;
    curves[curve + at.start + 1] = floats[word + 2]!;
    curves[curve + at.end] = floats[word + 3]!;
    curves[curve + at.end + 1] = floats[word + 4]!;
  } else if (type === curveType.arc) {
    const centreU = floats[word + 1]!;
    const centreV = floats[word + 2]!;
    const radius = floats[word + 3]!;
    const start = floats[word + 4]!;
    const sweep = floats[word + 5]!;
    const low = sweep < 0 ? start + sweep : start;
    const high = sweep < 0 ? start : start + sweep;
    curves[curve + at.centre] = centreU;
    curves[curve + at.centre + 1] = centreV;
    curves[curve + at.radius] = radius;
    curves[curve + at.start] = centreU + radius * Math.cos(low);
    curves[curve + at.start + 1] = centreV + radius * Math.sin(low);
    curves[curve + at.end] = centreU + radius * Math.cos(high);
    curves[curve + at.end + 1] = centreV + radius * Math.sin(high);
    curves[curve + at.span] = high - low >= wholeTurn ? spans.whole : high - low <= Math.PI ? spans.minor : spans.major;
  } else {
    return;
  }
  boxCurve(curves, curve);
};

/** The box of a line or an arc: its ends, and the points of its circle farthest along each axis that it holds. */
const boxCurve = (curves: CheckedCurves, curve: number): void => {
  const isArc = curves[curve + at.type] === curveType.arc;
  for (let axis = 0; axis < 2; axis++) {
    const a = curves[curve + at.start + axis]!;
    const b = curves[curve + at.end + axis]!;
    let low = a < b ? a : b;
    let high = a < b ? b : a;
    if (isArc) {
      const radius = curves[curve + at.radius]!;
      const u = curves[curve + at.centre]!;
      const v = curves[curve + at.centre + 1]!;
      const across = axis === 0 ? radius : 0;
      const along = axis === 0 ? 0 : radius;
      if (isOnArc(curves, curve, u + across, v + along)) {
        high = curves[curve + at.centre + axis]! + radius;
      }
      if (isOnArc(curves, curve, u - across, v - along)) {
        low = curves[curve + at.centre + axis]! - radius;
      }
    }
    curves[curve + at.box + 2 * axis] = low;
    curves[curve + at.box + 2 * axis + 1] = high;
  }
};

/** Whether a point is farther than {@link endDistance} from both ends of a curve. */
const isOffEnds = (curves: CheckedCurves, curve: number, u: number, v: number): boolean => {
  const startU = u - curves[curve + at.start]!;
  const startV = v - curves[curve + at.start + 1]!;
  const endU = u - curves[curve + at.end]!;
  const endV = v - curves[curve + at.end + 1]!;
  const least = endDistance * endDistance;
  return startU * startU + startV * startV > least && endU * endU + endV * endV > least;
};

/** Whether a point that both curves' lines or circles hold is on `arc`, and off the ends of both. */
const isCrossingAt = (curves: CheckedCurves, other: number, arc: number, u: number, v: number): boolean =>
  isOnArc(curves, arc, u, v) && isOffEnds(curves, arc, u, v) && isOffEnds(curves, other, u, v);

const doLinesCross = (curves: CheckedCurves, a: number, b: number): boolean => {
  const u = curves[a + at.start]!;
  const v = curves[a + at.start + 1]!;
  const du = curves[a + at.end]! - u;
  const dv = curves[a + at.end + 1]! - v;
  const wu = curves[b + at.start]! - u;
  const wv = curves[b + at.start + 1]! - v;
  const fu = curves[b + at.end]! - curves[b + at.start]!;
  const fv = curves[b + at.end + 1]! - curves[b + at.start + 1]!;
  const sine = du * fv - dv * fu;
  if (sine * sine <= parallelSine * parallelSine * (du * du + dv * dv) * (fu * fu + fv * fv)) {
    return false;
  }
  const t = (wu * fv - wv * fu) / sine;
  const s = (wu * dv - wv * du) / sine;
  if (t < 0 || t > 1 || s < 0 || s > 1) {
    return false;
  }
  return isOffEnds(curves, a, u + t * du, v + t * dv) && isOffEnds(curves, b, u + t * du, v + t * dv);
};

const doLineAndArcCross = (curves: CheckedCurves, line: number, arc: number): boolean => {
  const u = curves[line + at.start]!;
  const v = curves[line + at.start + 1]!;
  const du = curves[line + at.end]! - u;
  const dv = curves[line + at.end + 1]! - v;
  const wu = curves[arc + at.centre]! - u;
  const wv = curves[arc + at.centre + 1]! - v;
  const radius = curves[arc + at.radius]!;
  const square = du * du + dv * dv;
  const depth = radius - endDistance;
  const side = wu * dv - wv * du;
  // The line passes the circle, or only touches it.
  if (!(square > 0) || depth < 0 || side * side > depth * depth * square) {
    return false;
  }
  const middle = (wu * du + wv * dv) / square;
  const half = Math.sqrt((radius * radius - (side * side) / square) / square);
  for (let sign = -1; sign < 2; sign += 2) {
    const t = middle + sign * half;
    if (t >= 0 && t <= 1 && isCrossingAt(curves, line, arc, u + t * du, v + t * dv)) {
      return true;
    }
  }
  return false;
};

const doArcsCross = (curves: CheckedCurves, a: number, b: number): boolean => {
  const u = curves[a + at.centre]!;
  const v = curves[a + at.centre + 1]!;
  const wu = curves[b + at.centre]! - u;
  const wv = curves[b + at.centre + 1]! - v;
  const p = curves[a + at.radius]!;
  const q = curves[b + at.radius]!;
  const square = wu * wu + wv * wv;
  const far = p + q - endDistance;
  const near = Math.abs(p - q) + endDistance;
  // Apart, one in the other, or only touching.
  if (far < 0 || square > far * far || square < near * near) {
    return false;
  }
  const along = (square + p * p - q * q) / (2 * square);
  const across = Math.sqrt(Math.max(0, (p * p) / square - along * along));
  for (let sign = -1; sign < 2; sign += 2) {
    const x = u + along * wu - sign * across * wv;
    const y = v + along * wv + sign * across * wu;
    if (isOnArc(curves, a, x, y) && isCrossingAt(curves, a, b, x, y)) {
      return true;
    }
  }
  return false;
};

/**
 * Whether two lines or arcs cross more than {@link endDistance} from their ends. Parallel lines, and circles that touch
 * to within that distance, do not.
 *
 * @param curves - The curves' records.
 * @param a - The first word of one.
 * @param b - The first word of the other.
 * @returns True when they cross.
 */
const doCurvesCross = (curves: CheckedCurves, a: number, b: number): boolean => {
  if (curves[a + at.type] === curveType.line) {
    return curves[b + at.type] === curveType.line ? doLinesCross(curves, a, b) : doLineAndArcCross(curves, a, b);
  }
  return curves[b + at.type] === curveType.line ? doLineAndArcCross(curves, b, a) : doArcsCross(curves, a, b);
};

/** The ray's direction in {@link isInCurves}, a unit vector of fractions along no line a person draws. */
const ray = [225 / 353, 272 / 353] as const;

/**
 * Whether a point lies inside a closed run of lines and arcs, by the crossings of one ray.
 *
 * @param curves - The curves' records.
 * @param first - The first word of the first curve.
 * @param end - The word after the last.
 * @param u - The point.
 * @param v - The point.
 * @returns True for an odd number of crossings.
 */
const isInCurves = (curves: CheckedCurves, first: number, end: number, u: number, v: number): boolean => {
  const [rayU, rayV] = ray;
  let isInside = false;
  for (let curve = first; curve < end; curve += stride) {
    if (curves[curve + at.type] === curveType.line) {
      const startU = curves[curve + at.start]! - u;
      const startV = curves[curve + at.start + 1]! - v;
      const endU = curves[curve + at.end]! - u;
      const endV = curves[curve + at.end + 1]! - v;
      const s0 = startU * rayV - startV * rayU;
      const s1 = endU * rayV - endV * rayU;
      if (s0 > 0 !== s1 > 0) {
        // The crossing's place along the ray, times `s0 - s1`.
        const place = s0 * (endU * rayU + endV * rayV) - s1 * (startU * rayU + startV * rayV);
        if (s0 > s1 ? place > 0 : place < 0) {
          isInside = !isInside;
        }
      }
      continue;
    }
    const wu = curves[curve + at.centre]! - u;
    const wv = curves[curve + at.centre + 1]! - v;
    const radius = curves[curve + at.radius]!;
    const side = wu * rayV - wv * rayU;
    const left = radius * radius - side * side;
    if (left <= 0) {
      continue;
    }
    const along = wu * rayU + wv * rayV;
    const half = Math.sqrt(left);
    for (let sign = -1; sign < 2; sign += 2) {
      const t = along + sign * half;
      if (t > 0 && isOnArc(curves, curve, u + t * rayU, v + t * rayV)) {
        isInside = !isInside;
      }
    }
  }
  return isInside;
};

/** Two faces of a part whose surfaces are one; `step` is the step that last compared them. */
type Pair = { readonly face: number; readonly other: number; step: number };

/** What a part's check keeps between steps: the curve and loop records are read afresh for every face it looks at. */
type PartCheck = Readonly<{
  curves: CheckedCurves;
  /** By loop: its box, and whether each of its curves is a line or an arc (1). */
  loops: Float64Array<ArrayBuffer>;
  /** The step that last read a face. */
  read: Uint32Array<ArrayBuffer>;
  /** By face: the pairs it is in. */
  pairs: ReadonlyArray<readonly Pair[] | undefined>;
  /** By face: the work its tests take, counted on the base. */
  work: Float64Array<ArrayBuffer>;
  /** Faces whose outline crosses itself, or a hole of which is out of place, in the base. */
  known: { crossing: Set<number>; hole: Set<number> };
}>;

const loopStride = 5;

/** Words of a part for one step, with the check that reads them. */
type Drawn = Readonly<{ part: PartCheck; words: PartWords; step: number }>;

/** The first step, which reads the base and counts the work. */
const baseStep = 1;

const count = ({ work }: PartCheck, step: number, face: number, more: number): void => {
  if (step === baseStep) {
    work[face]! += more;
  }
};

const loadFace = ({ part, words, step }: Drawn, face: number): void => {
  if (part.read[face] === step) {
    return;
  }
  part.read[face] = step;
  const { curves, loops } = part;
  let work = 20;
  const record = face * recordWords.face;
  const firstLoop = words.faces[record + 2]!;
  for (let loop = firstLoop; loop < firstLoop + words.faces[record + 3]!; loop++) {
    const first = words.loops[loop * recordWords.loop]!;
    const into = loop * loopStride;
    let u0 = Infinity;
    let u1 = -Infinity;
    let v0 = Infinity;
    let v1 = -Infinity;
    let isPlain = 1;
    for (let index = first; index < first + words.loops[loop * recordWords.loop + 1]!; index++) {
      loadCurve(words, index, curves);
      work += 3;
      const curve = index * stride;
      if (curves[curve]! > curveType.arc) {
        isPlain = 0;
        continue;
      }
      u0 = Math.min(u0, curves[curve + at.box]!);
      u1 = Math.max(u1, curves[curve + at.box + 1]!);
      v0 = Math.min(v0, curves[curve + at.box + 2]!);
      v1 = Math.max(v1, curves[curve + at.box + 3]!);
    }
    loops[into] = u0;
    loops[into + 1] = u1;
    loops[into + 2] = v0;
    loops[into + 3] = v1;
    loops[into + 4] = isPlain;
  }
  count(part, step, face, work);
};

const curvesOfLoop = (words: PartWords, loop: number): readonly [first: number, end: number] => {
  const first = words.loops[loop * recordWords.loop]!;
  return [first * stride, (first + words.loops[loop * recordWords.loop + 1]!) * stride];
};

const isInLoop = ({ part, words }: Drawn, loop: number, u: number, v: number): boolean => {
  const box = loop * loopStride;
  const { loops, curves } = part;
  if (u < loops[box]! || u > loops[box + 1]! || v < loops[box + 2]! || v > loops[box + 3]!) {
    return false;
  }
  const [first, end] = curvesOfLoop(words, loop);
  return isInCurves(curves, first, end, u, v);
};

/** The periods of a face's parameters: 2π in a closed direction, 0 in another. */
const isAnyTurn = (flags: number, u: number, v: number, holds: (u: number, v: number) => boolean): boolean => {
  const turnsU = (flags & faceFlag.closedU) === 0 ? 0 : 1;
  const turnsV = (flags & faceFlag.closedV) === 0 ? 0 : 1;
  for (let i = -turnsU; i <= turnsU; i++) {
    for (let j = -turnsV; j <= turnsV; j++) {
      if (holds(u + i * turn, v + j * turn)) {
        return true;
      }
    }
  }
  return false;
};

const loopsOf = (words: PartWords, face: number): readonly [first: number, end: number] => {
  const record = face * recordWords.face;
  return [words.faces[record + 2]!, words.faces[record + 2]! + words.faces[record + 3]!];
};

const boxOf = (words: PartWords, face: number): ParameterBox => {
  const record = face * recordWords.face + 7;
  const floats = words.faceFloats;
  return [floats[record]!, floats[record + 1]!, floats[record + 2]!, floats[record + 3]!];
};

const isOutside = ({ part, words }: Drawn, face: number): boolean => {
  const flags = words.faces[face * recordWords.face + 4]!;
  const box = boxOf(words, face);
  const [slackU, slackV] = joinTolerance(box);
  const isOpenU = (flags & faceFlag.closedU) === 0;
  const isOpenV = (flags & faceFlag.closedV) === 0;
  const [first, end] = loopsOf(words, face);
  const { loops } = part;
  for (let loop = first * loopStride; loop < end * loopStride; loop += loopStride) {
    if (
      (isOpenU && (loops[loop]! < box[0] - slackU || loops[loop + 1]! > box[1] + slackU)) ||
      (isOpenV && (loops[loop + 2]! < box[2] - slackV || loops[loop + 3]! > box[3] + slackV))
    ) {
      return true;
    }
  }
  return false;
};

/** From this many curves on, a face's curves are sorted by their boxes before they are compared. */
const sortedFrom = 24;

const hasCrossing = ({ part, words, step }: Drawn, face: number): boolean => {
  const { curves } = part;
  const [firstLoop, endLoop] = loopsOf(words, face);
  const list: number[] = [];
  for (let loop = firstLoop; loop < endLoop; loop++) {
    const [first, end] = curvesOfLoop(words, loop);
    for (let curve = first; curve < end; curve += stride) {
      if (curves[curve]! <= curveType.arc) {
        list.push(curve);
      }
    }
  }
  const isSorted = list.length > sortedFrom;
  if (isSorted) {
    list.sort((a, b) => curves[a + at.box]! - curves[b + at.box]!);
  }
  let work = 0;
  // Past the limit the answer is not asked for: the face alone is too much.
  for (let i = 0; i < list.length && work <= drawnCheckLimit; i++) {
    const a = list[i]!;
    const high = curves[a + at.box + 1]!;
    for (let j = i + 1; j < list.length; j++) {
      const b = list[j]!;
      work += 1;
      if (curves[b + at.box]! > high) {
        if (isSorted) {
          break;
        }
        continue;
      }
      if (
        curves[a + at.box]! <= curves[b + at.box + 1]! &&
        curves[a + at.box + 2]! <= curves[b + at.box + 3]! &&
        curves[b + at.box + 2]! <= curves[a + at.box + 3]! &&
        doCurvesCross(curves, a, b)
      ) {
        return true;
      }
    }
  }
  count(part, step, face, work);
  return false;
};

/** Where on a hole's first line its point is taken: at no end, and not in the middle, where a drawing puts things. */
const holePlace = 0.37;

/** A point of a loop: on its first line, or the first end of its first arc. */
const pointOf = ({ part: { curves }, words }: Drawn, loop: number): readonly [number, number] => {
  const curve = words.loops[loop * recordWords.loop]! * stride;
  const u = curves[curve + at.start]!;
  const v = curves[curve + at.start + 1]!;
  return curves[curve + at.type] === curveType.arc
    ? [u, v]
    : [u + holePlace * (curves[curve + at.end]! - u), v + holePlace * (curves[curve + at.end + 1]! - v)];
};

const hasMisplacedHole = (drawn: Drawn, face: number): boolean => {
  const { part, words } = drawn;
  const { loops } = part;
  const [first, end] = loopsOf(words, face);
  if (end - first < 2) {
    return false;
  }
  let largest = first;
  let area = -1;
  for (let loop = first; loop < end; loop++) {
    const box = loop * loopStride;
    if (loops[box + 4] !== 1) {
      return false;
    }
    const size = (loops[box + 1]! - loops[box]!) * (loops[box + 3]! - loops[box + 2]!);
    if (size > area) {
      area = size;
      largest = loop;
    }
  }
  const flags = words.faces[face * recordWords.face + 4]!;
  for (let loop = first; loop < end; loop++) {
    if (loop === largest) {
      continue;
    }
    const [u, v] = pointOf(drawn, loop);
    if (!isAnyTurn(flags, u, v, (x, y) => isInLoop(drawn, largest, x, y))) {
      return true;
    }
    for (let other = first; other < end; other++) {
      if (other !== loop && other !== largest && isInLoop(drawn, other, u, v)) {
        return true;
      }
    }
  }
  return false;
};

const dot = (a: readonly number[], b: readonly number[]): number => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;

/** The kinds `overlap` compares: planes, cylinders, cones, spheres and tori. */
const isComparable = (kind: number): boolean => kind <= faceKind.torus;

/** A comparable face's record: its kind, frame and one or two numbers. */
type Placed = Readonly<{ kind: number; frame: Frame; first: number; second: number }>;

const placedOf = (words: PartWords, face: number): Placed => {
  const kind = words.faces[face * recordWords.face]!;
  const record = words.faces[face * recordWords.face + 1]!;
  const floats = words.surfaceFloats;
  return {
    kind,
    frame: readFrame(floats, record),
    first: kind === faceKind.plane ? 0 : floats[record + 12]!,
    second: kind === faceKind.cone || kind === faceKind.torus ? floats[record + 13]! : 0,
  };
};

/** The apex of a cone, along its axis from the frame's origin. */
const apexOf = ({ first, second }: Placed): number => -first / Math.tan(second);

/** Whether two records of one kind describe one surface, to within {@link endDistance}. */
const isOneSurface = (a: Placed, b: Placed): boolean => {
  const { kind } = a;
  const { origin, z } = a.frame;
  const between = [0, 1, 2].map((axis) => b.frame.origin[axis]! - origin[axis]!);
  const cosine = dot(z, b.frame.z);
  if (kind !== faceKind.sphere && Math.abs(Math.abs(cosine) - 1) > 1e-6) {
    return false;
  }
  const along = dot(between, z);
  if (kind === faceKind.plane) {
    return Math.abs(along) < endDistance;
  }
  if (kind === faceKind.cone) {
    // One nappe: a turned axis turns the sign of the angle.
    const slack = endDistance / Math.abs(Math.sin(a.second));
    const apart = between.map((value, axis) => value + apexOf(b) * b.frame.z[axis]! - apexOf(a) * z[axis]!);
    return Math.abs(a.second - Math.sign(cosine) * b.second) < 1e-6 && dot(apart, apart) < slack * slack;
  }
  if (Math.abs(a.first - b.first) > endDistance || Math.abs(a.second - b.second) > endDistance) {
    return false;
  }
  const distance = dot(between, between) - (kind === faceKind.cylinder ? along * along : 0);
  return distance < endDistance * endDistance;
};

/** A number that two records of one surface share: the pairs are found among faces sorted by it. */
const keyOf = ({ kind, frame, first, second }: Placed): number =>
  kind === faceKind.plane ? Math.abs(dot(frame.origin, frame.z)) : kind === faceKind.cone ? Math.abs(second) : first;

/** The most faces compared to list the pairs of a part: some 10 ms, once a table. */
const pairLimit = 200_000;

/** By face, the pairs it is in; undefined for a part with more of them than any step may compare. */
const pairsOf = (words: PartWords): Array<Pair[] | undefined> | undefined => {
  let work = 0;
  const pairs = Array.from<Pair[] | undefined>({ length: words.faces.length / recordWords.face });
  const placed: Array<Readonly<{ face: number; place: Placed; key: number }>> = [];
  for (let face = 0; face < words.faces.length / recordWords.face; face++) {
    if (isComparable(words.faces[face * recordWords.face]!)) {
      const place = placedOf(words, face);
      placed.push({ face, place, key: keyOf(place) });
    }
  }
  placed.sort((a, b) => a.place.kind - b.place.kind || a.key - b.key);
  for (const [index, { face, place, key }] of placed.entries()) {
    // A frame's axis is a unit vector to 1e-5, so a plane's distance from the origin can differ by that share.
    const slack = 2 * endDistance + 2e-5 * key;
    for (let next = index + 1; next < placed.length; next++) {
      const other = placed[next]!;
      if (other.place.kind !== place.kind || other.key - key > slack) {
        break;
      }
      work += 1;
      if (work > pairLimit) {
        return undefined;
      }
      if (isOneSurface(place, other.place)) {
        const pair: Pair = { face, other: other.face, step: 0 };
        (pairs[face] ??= []).push(pair);
        (pairs[other.face] ??= []).push(pair);
      }
    }
  }
  return pairs;
};

/** The overlap of `[low, high]` with `[from, to]`, the second taken at the whole turn that gives the most. */
const overlapOf = (
  [low, high]: readonly [number, number],
  [from, to]: readonly [number, number],
  isPeriodic: boolean,
): readonly [number, number] => {
  const nearest = isPeriodic ? Math.round((low + high - from - to) / (2 * turn)) : 0;
  let best: readonly [number, number] = [0, -Infinity];
  for (let k = nearest - (isPeriodic ? 1 : 0); k <= nearest + (isPeriodic ? 1 : 0); k++) {
    const range = [Math.max(low, from + k * turn), Math.min(high, to + k * turn)] as const;
    if (range[1] - range[0] > best[1] - best[0]) {
      best = range;
    }
  }
  return best;
};

/** `[from, to]` of a coordinate that runs the same way, or the other way, from a start. */
const turned = (from: number, to: number, start: number, isSame: boolean): readonly [number, number] =>
  isSame ? [start + from, start + to] : [start - to, start - from];

/** The part of a face's parameter box that the other face's box can reach. */
const sharedBox = (a: Placed, boxA: ParameterBox, b: Placed, boxB: ParameterBox): ParameterBox => {
  const { frame } = a;
  const { x, y, z } = b.frame;
  const between = [0, 1, 2].map((axis) => b.frame.origin[axis]! - frame.origin[axis]!);
  if (a.kind === faceKind.plane) {
    const reached: ParameterBox = [Infinity, -Infinity, Infinity, -Infinity];
    for (let corner = 0; corner < 4; corner++) {
      const u = boxB[corner & 1]!;
      const v = boxB[2 + (corner >> 1)]!;
      const atU = dot(between, frame.x) + u * dot(x, frame.x) + v * dot(y, frame.x);
      const atV = dot(between, frame.y) + u * dot(x, frame.y) + v * dot(y, frame.y);
      reached[0] = Math.min(reached[0], atU);
      reached[1] = Math.max(reached[1], atU);
      reached[2] = Math.min(reached[2], atV);
      reached[3] = Math.max(reached[3], atV);
    }
    return [
      Math.max(boxA[0], reached[0]),
      Math.min(boxA[1], reached[1]),
      Math.max(boxA[2], reached[2]),
      Math.min(boxA[3], reached[3]),
    ];
  }
  const cosine = dot(z, frame.z);
  if (Math.abs(Math.abs(cosine) - 1) > 1e-6) {
    // Two spheres whose axes differ.
    return boxA;
  }
  const isSame = cosine > 0;
  const ownU = [boxA[0], boxA[1]] as const;
  const ownV = [boxA[2], boxA[3]] as const;
  const rangeU = overlapOf(ownU, turned(boxB[0], boxB[1], Math.atan2(dot(x, frame.y), dot(x, frame.x)), isSame), true);
  const isRound = a.kind === faceKind.sphere || a.kind === faceKind.torus;
  const slant = ({ first, second }: Placed): number => first / Math.sin(second);
  const start =
    a.kind === faceKind.cylinder
      ? dot(between, frame.z)
      : a.kind === faceKind.cone
        ? (isSame ? slant(b) : -slant(b)) - slant(a)
        : 0;
  const rangeV = overlapOf(ownV, turned(boxB[2], boxB[3], start, isSame), isRound);
  return [rangeU[0], rangeU[1], rangeV[0], rangeV[1]];
};

/** The parameters at which a surface comes nearest to a point. */
const parametersOf = ({ kind, frame, first, second }: Placed, point: readonly number[]): readonly [number, number] => {
  const from = [0, 1, 2].map((axis) => point[axis]! - frame.origin[axis]!);
  const x = dot(from, frame.x);
  const y = dot(from, frame.y);
  const z = dot(from, frame.z);
  if (kind === faceKind.plane) {
    return [x, y];
  }
  const u = Math.atan2(y, x);
  const rho = Math.hypot(x, y);
  switch (kind) {
    case faceKind.cylinder: {
      return [u, z];
    }
    case faceKind.cone: {
      return [u, (rho - first) * Math.sin(second) + z * Math.cos(second)];
    }
    case faceKind.sphere: {
      return [u, Math.atan2(z, rho)];
    }
    default: {
      return [u, Math.atan2(z, rho - first)];
    }
  }
};

/** Whether a face holds the parameters of a point, at any whole turn. */
const holds = (drawn: Drawn, face: number, kind: number, u: number, v: number): boolean => {
  const { words } = drawn;
  const box = boxOf(words, face);
  const [first, end] = loopsOf(words, face);
  const turns =
    kind === faceKind.plane ? 0 : kind === faceKind.torus ? faceFlag.closedU | faceFlag.closedV : faceFlag.closedU;
  return isAnyTurn(turns, u, v, (x, y) => {
    if (x < box[0] || x > box[1] || y < box[2] || y > box[3]) {
      return false;
    }
    let isInside = first === end;
    for (let loop = first; loop < end; loop++) {
      isInside = isInLoop(drawn, loop, x, y) !== isInside;
    }
    return isInside;
  });
};

const curveCountOf = (words: PartWords, face: number): number => {
  const [first, end] = loopsOf(words, face);
  let curves = 0;
  for (let loop = first; loop < end; loop++) {
    curves += words.loops[loop * recordWords.loop + 1]!;
  }
  return curves;
};

const isPlainFace = ({ part, words }: Drawn, face: number): boolean => {
  const [first, end] = loopsOf(words, face);
  for (let loop = first; loop < end; loop++) {
    if (part.loops[loop * loopStride + 4] !== 1) {
      return false;
    }
  }
  return true;
};

const doBoxesMeet = ({ faceBoxes }: PartWords, a: number, b: number): boolean => {
  const one = a * recordWords.faceBox;
  const two = b * recordWords.faceBox;
  for (let axis = 0; axis < 3; axis++) {
    if (
      faceBoxes[one + axis]! > faceBoxes[two + axis + 3]! + endDistance ||
      faceBoxes[two + axis]! > faceBoxes[one + axis + 3]! + endDistance
    ) {
      return false;
    }
  }
  return true;
};

const doFacesOverlap = (drawn: Drawn, a: number, b: number): boolean => {
  const { words } = drawn;
  const { part, step } = drawn;
  count(part, step, a, 3);
  count(part, step, b, 3);
  if (!doBoxesMeet(words, a, b)) {
    return false;
  }
  const [placeA, placeB] = [placedOf(words, a), placedOf(words, b)];
  // The parameter may have moved one surface off the other.
  if (!isOneSurface(placeA, placeB)) {
    return false;
  }
  const [u0, u1, v0, v1] = sharedBox(placeA, boxOf(words, a), placeB, boxOf(words, b));
  if (!(u1 - u0 >= endDistance && v1 - v0 >= endDistance)) {
    return false;
  }
  loadFace(drawn, a);
  loadFace(drawn, b);
  if (!isPlainFace(drawn, a) || !isPlainFace(drawn, b)) {
    return false;
  }
  const visits = samples * samples * (curveCountOf(words, a) + curveCountOf(words, b));
  count(part, step, a, visits);
  count(part, step, b, visits);
  const [surfaceA, surfaceB] = [readSurface(words, a)!, readSurface(words, b)!];
  for (let i = 0; i < samples; i++) {
    for (let j = 0; j < samples; j++) {
      // Off the middle and off each other's lines, as a drawing's own points are not.
      const u = u0 + ((u1 - u0) * (i + 1.13)) / (samples + 1.3);
      const v = v0 + ((v1 - v0) * (j + 1.21)) / (samples + 1.3);
      const point = evaluateSurface(surfaceA, u, v)!;
      const [otherU, otherV] = parametersOf(placeB, point);
      if (holds(drawn, b, placeB.kind, otherU, otherV) && holds(drawn, a, placeA.kind, u, v)) {
        const other = evaluateSurface(surfaceB, otherU, otherV)!;
        const apart = other.map((value, axis) => value - point[axis]!);
        if (dot(apart, apart) <= endDistance * endDistance) {
          return true;
        }
      }
    }
  }
  return false;
};

/**
 * Creates the check of the steps that a program draws from a table: call it once a table, and give it to
 * `applyOutputs`, which then refuses a step with a finding as it refuses a value it cannot write.
 *
 * It costs about as much as evaluating the program, and nothing for a step that only moves instances.
 *
 * @param table - The artifact's table, with its own words: the base that the steps start from.
 * @returns The check.
 * @public
 *
 * @example <caption>A drag that shows no crossed outline</caption>
 * ```typescript
 * import { applyOutputs, createDrawnCheck } from '@taucad/brep-table-core';
 * import type { OutputValues, TracedArtifact } from '@taucad/brep-table-core';
 *
 * declare const artifact: TracedArtifact;
 * declare const plans: readonly OutputValues[];
 *
 * const check = createDrawnCheck(artifact.table);
 * for (const plan of plans) {
 *   // Throws a `RangeError` when the step needs the kernel; the table is then as it was.
 *   applyOutputs(artifact.table, artifact.outputs, plan, check);
 * }
 * ```
 */
export function createDrawnCheck(table: FaceTable): DrawnCheck {
  let step = baseStep;
  const parts = table.header.parts.map((_, index): PartCheck => {
    const words = partWordsOf(table, index);
    const pairs = pairsOf(words);
    return {
      // A part with too many pairs to list has none that a step could compare.
      work: new Float64Array(words.faces.length / recordWords.face).fill(pairs ? 0 : Infinity),
      curves: new Float64Array((words.curves.length / recordWords.curve) * stride),
      loops: new Float64Array((words.loops.length / recordWords.loop) * loopStride),
      read: new Uint32Array(words.faces.length / recordWords.face),
      pairs: pairs ?? [],
      known: { crossing: new Set(), hole: new Set() },
    };
  });

  const findIn = (
    drawn: Drawn,
    index: number,
    faces: Iterable<number>,
    report: (finding: DrawnFinding) => boolean,
  ): boolean => {
    const { part } = drawn;
    for (const face of faces) {
      loadFace(drawn, face);
      if (
        (isOutside(drawn, face) && report({ test: 'outside', part: index, face })) ||
        (!part.known.crossing.has(face) &&
          hasCrossing(drawn, face) &&
          report({ test: 'crossing', part: index, face })) ||
        (!part.known.hole.has(face) && hasMisplacedHole(drawn, face) && report({ test: 'hole', part: index, face }))
      ) {
        return true;
      }
      for (const pair of part.pairs[face] ?? []) {
        if (pair.step !== drawn.step) {
          pair.step = drawn.step;
          if (
            doFacesOverlap(drawn, pair.face, pair.other) &&
            report({ test: 'overlap', part: index, face: pair.face, other: pair.other })
          ) {
            return true;
          }
        }
      }
    }
    return false;
  };

  const base: DrawnFinding[] = [];
  for (const [index, part] of parts.entries()) {
    findIn({ part, words: partWordsOf(table, index), step }, index, part.read.keys(), (finding) => {
      base.push(finding);
      return false;
    });
  }
  for (const { test, part, face } of base) {
    if (test === 'crossing' || test === 'hole') {
      parts[part]!.known[test].add(face);
    }
  }

  return {
    base,
    findingOf(drawnTable, faces) {
      step += 1;
      const byPart = new Map<number, number[]>();
      for (const [part, face] of faces) {
        const list = byPart.get(part);
        if (list) {
          list.push(face);
        } else {
          byPart.set(part, [face]);
        }
      }
      let work = 0;
      for (const [part, face] of faces) {
        work += parts[part]!.work[face]!;
      }
      if (work > drawnCheckLimit) {
        const [part, face] = faces[0]!;
        return { test: 'limit', part, face };
      }
      let found: DrawnFinding | undefined;
      const keep = (finding: DrawnFinding): boolean => {
        found = finding;
        return true;
      };
      for (const [index, list] of byPart) {
        const drawn = { part: parts[index]!, words: partWordsOf(drawnTable, index), step };
        if (findIn(drawn, index, list, keep)) {
          break;
        }
      }
      return found;
    },
  };
}
