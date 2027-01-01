/* oxlint-disable no-bitwise -- A curve header packs its type and degree. */
/**
 * The faces of a part as a set. A kernel may list the same faces in another order after an edit, and may start a loop
 * at another corner, run it the other way, turn a plane's frame, put a corner on a straight edge or cut a whole circle
 * or tube open at another angle. Where two faces lie on each other it may write either surface: a plane looked at from
 * behind, an axis that points the other way, a cone counted from elsewhere on its axis. None of these changes what is
 * drawn. Two parts are the same when their faces pair off, one to one, on the same surface with the same outside and the
 * same trims.
 */
import type { WritableSection } from '#artifact.js';
import { angularU, angularV, dot, frameWords, lengthV, placed, placeFrame, tau, twoSteps } from '#compare-numbers.js';
import type { Numbers } from '#compare-numbers.js';
import { curveType, faceFlag, faceKind } from '#constants.js';
import { surfaceRecordLength } from '#records.js';
import type { PartWords } from '#records.js';
import { isSameOutside, roundMap, senseOf } from '#writings.js';
import type { ParameterMap } from '#writings.js';

/** One part of a table, with the numbers it is drawn with. */
export type PartSide = Readonly<{
  words: PartWords;
  values: Readonly<Record<WritableSection, Numbers>>;
  /** Where its instance puts it, and the size that gives it. */
  pose: Numbers;
  scale: number;
}>;

/** Numbers of a curve here: its type; then a line's two ends, or an arc's centre, radius, start and sweep. */
const stride = 6;

/** A run of curves that closes, in the parameters of one frame. */
type Loop = Readonly<{
  /** Its curves, from word `from` for `length` words. A Bézier curve's word 1 is where its poles start. */
  curves: Float64Array;
  from: number;
  length: number;
  /** The poles of the Bézier curves, `u, v, w` each, from one weight on. */
  poles: Float64Array;
  /** The least and the most `u` and `v` of its ends and centres: the same from any start and either way round. */
  lowU: number;
  lowV: number;
  highU: number;
  highV: number;
}>;

/** A direction no model is built on, along which few faces end at one place. */
const probe = [0.5377, 0.2683, 0.7993] as const;

/** What a key takes of its second number, so that two faces or loops seldom share the sum. */
const mix = 0.618;

/** How near a whole turn an angle is one, in radians. */
const wholeTurn = 1e-5;

const unmoved: ParameterMap = [1, 0, 0, 0, 1, 0];

/** Room for the trims of a part, each curve and pole at its own place in the part. */
const roomFor = ({ words, values }: PartSide) => ({
  curves: new Float64Array((words.curves.length / 8) * stride),
  poles: new Float64Array(values.trimPoles.length),
});

/** Write the loops of a face through a map. */
// oxlint-disable-next-line max-params -- a part, its face, the map and where to write.
const mapLoops = (
  { words, values }: PartSide,
  face: number,
  [xu, yu, du, xv, yv, dv]: ParameterMap,
  { curves, poles }: ReturnType<typeof roomFor>,
): Loop[] => {
  // A map that turns a plane over reverses its angles. A plane's scale is a radius's too.
  const sense = senseOf([xu, yu, du, xv, yv, dv]);
  const size = Math.hypot(xu, xv);
  const turn = Math.atan2(xv, xu);
  let [lowU, lowV, highU, highV] = [0, 0, 0, 0];
  // oxlint-disable-next-line max-params -- where to write a point, and the point.
  const place = (out: Float64Array, at: number, u: number, v: number): void => {
    const x = xu * u + yu * v + du;
    const y = xv * u + yv * v + dv;
    out[at] = x;
    out[at + 1] = y;
    lowU = x < lowU ? x : lowU;
    lowV = y < lowV ? y : lowV;
    highU = x > highU ? x : highU;
    highV = y > highV ? y : highV;
  };
  const read = values.curves;
  const loops: Loop[] = [];
  const first = words.faces[face * 16 + 2]!;
  for (let loop = first; loop < first + words.faces[face * 16 + 3]!; loop++) {
    const start = words.loops[loop * 4]!;
    const count = words.loops[loop * 4 + 1]!;
    [lowU, lowV] = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY];
    [highU, highV] = [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY];
    for (let curve = start; curve < start + count; curve++) {
      const [at, word] = [curve * stride, curve * 8];
      const header = words.curves[word]!;
      const type = header & 0xff;
      curves[at] = type;
      switch (type) {
        case curveType.line: {
          place(curves, at + 1, read[word + 1]!, read[word + 2]!);
          place(curves, at + 3, read[word + 3]!, read[word + 4]!);
          break;
        }
        case curveType.arc: {
          place(curves, at + 1, read[word + 1]!, read[word + 2]!);
          curves[at + 3] = read[word + 3]! * size;
          curves[at + 4] = turn + sense * read[word + 4]!;
          curves[at + 5] = sense * read[word + 5]!;
          break;
        }
        case curveType.bezier: {
          const pole = words.curves[word + 1]! * 3;
          curves[at + 1] = pole;
          curves[at + 2] = ((header >>> 8) & 15) * 3;
          for (let next = pole; next <= pole + curves[at + 2]!; next += 3) {
            const w = values.trimPoles[next + 2]!;
            place(poles, next, values.trimPoles[next]! / w, values.trimPoles[next + 1]! / w);
            poles[next + 2] = w;
          }
          break;
        }
        default: {
          // An intersection curve names its neighbour by its place in the list: it pairs with none.
          curves[at] = Number.NaN;
        }
      }
    }
    loops.push({ curves, from: start * stride, length: count * stride, poles, lowU, lowV, highU, highV });
  }
  return loops;
};

/**
 * A part's frames where they are drawn, twelve words a face, and a number for each face, its key: one that is the same
 * for every frame the comparison takes for one surface and from every start of a loop, and that few faces share.
 */
const readerOf = (side: PartSide, faces: readonly number[]) => {
  const { words, values, pose, scale } = side;
  const frames = new Float64Array((words.faces.length / 16) * frameWords);
  const place = (face: number): number => {
    placeFrame(frames, pose, scale, values.surfaces, words.faces[face * 16 + 1]!, face * frameWords);
    return face;
  };
  const keyOf = (face: number): number => {
    const at = face * 16;
    const own = words.faces[at + 1]!;
    const isOffset = words.faces[at] === faceKind.offsetOf;
    // An offset face is drawn in the frame of its base, which may sit elsewhere in the same surface.
    const base = place(isOffset ? words.surfaces[own + frameWords]! : face);
    const by = isOffset ? values.surfaces[own + frameWords + 1]! * scale : 0;
    const kind = words.faces[base * 16]!;
    const record = words.faces[base * 16 + 1]!;
    const frame = base * frameWords;
    const o = dot(frames, frame, probe, 0);
    const x = dot(frames, frame + 3, probe, 0);
    const y = dot(frames, frame + 6, probe, 0);
    const z = dot(frames, frame + 9, probe, 0);
    if (kind === faceKind.bezierSet) {
      // Its frame is the identity and its poles are in part space, after two headers of four words: many patches may
      // start at one point, and few end at one too.
      const poleAt = (pole: number): number => {
        const w = values.surfaces[pole + 3]!;
        const row = (axis: number): number => placed(pose, axis, values.surfaces, pole, w) / w;
        return row(0) * probe[0] + row(1) * probe[1] + row(2) * probe[2];
      };
      const first = record + frameWords + 8;
      const count = (words.surfaces[record + frameWords]! + 1) * (words.surfaces[record + frameWords + 1]! + 1);
      return poleAt(first) + mix * poleAt(first + 4 * (count - 1)) + by;
    }
    if (kind !== faceKind.plane) {
      const [u, v] = [values.faces[at + 7]!, values.faces[at + 9]!];
      const [end, top] = [values.faces[at + 8]!, values.faces[at + 10]!];
      if (kind === faceKind.revgen) {
        // Many may turn about one origin: the first pole of the meridian tells them apart.
        const pole = record + frameWords + 4;
        const rise = (values.surfaces[pole]! + mix * values.surfaces[pole + 1]!) / values.surfaces[pole + 2]!;
        return o + Math.cos(u) * x + Math.sin(u) * y + top * z + rise * scale + by;
      }
      const [radius, second] = [
        values.surfaces[record + frameWords]! * scale,
        values.surfaces[record + frameWords + 1]!,
      ];
      // A tube may be cut open anywhere.
      const middle = (u + end) / 2;
      const around = end - u > tau - wholeTurn ? 1 : Math.cos(middle) * x + Math.sin(middle) * y;
      /** The point half way round at one end: the same whichever way the axis points and wherever it counts from. */
      const pointAt = (to: number): number => {
        if (angularV.has(kind)) {
          const [tube, ring] = kind === faceKind.torus ? [second * scale, radius] : [radius, 0];
          return o + (ring + tube * Math.cos(to)) * around + tube * Math.sin(to) * z;
        }
        const lean = kind === faceKind.cone ? second : 0;
        return o + (radius + to * scale * Math.sin(lean)) * around + to * scale * Math.cos(lean) * z;
      };
      const [one, other] = [pointAt(v), pointAt(top)];
      return Math.max(one, other) + mix * Math.min(one, other) + by;
    }
    // A plane reaches from its nearest to its farthest corner or side of a circle.
    const across = Math.hypot(x, y);
    let [near, far] = [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
    const reach = (u: number, v: number, radius = 0): void => {
      const [to, round] = [u * x + v * y, radius * across];
      far = to + round > far ? to + round : far;
      near = to - round < near ? to - round : near;
    };
    if (words.faces[at + 3] === 0) {
      for (const u of [7, 8]) {
        for (const v of [9, 10]) {
          reach(values.faces[at + u]!, values.faces[at + v]!);
        }
      }
    }
    const { curves, trimPoles } = values;
    const first = words.faces[at + 2]!;
    for (let loop = first; loop < first + words.faces[at + 3]!; loop++) {
      const start = words.loops[loop * 4]! * 8;
      for (let word = start; word < start + words.loops[loop * 4 + 1]! * 8; word += 8) {
        const header = words.curves[word]!;
        if ((header & 0xff) === curveType.bezier) {
          const pole = words.curves[word + 1]! * 3;
          for (const end of [pole, pole + ((header >>> 8) & 15) * 3]) {
            const w = trimPoles[end + 2]!;
            reach(trimPoles[end]! / w, trimPoles[end + 1]! / w);
          }
        } else {
          // A whole circle, or the start of a line: its end is where the next curve starts.
          reach(curves[word + 1]!, curves[word + 2]!, (header & 0xff) === curveType.arc ? curves[word + 3] : 0);
        }
      }
    }
    // The sides of a pyramid all reach its apex, and each has its own nearest corner. Seen from behind, `by` and `z` are
    // both the other way.
    return o + far * scale + mix * (o + near * scale) + by * z;
  };
  return { ...side, frames, keys: faces.map((face) => keyOf(face)) };
};

/** A surface of revolution about its frame's axis, whose `u` is the angle. */
const isRound = (kind: number): boolean => kind >= faceKind.cylinder && kind <= faceKind.torus;

/**
 * Pair items off with others, each with the first left that is the same: at its own place, most often.
 * @param keys - A number for each item.
 * @param others - The same number for each of the others.
 * @param reach - The most by which the numbers of two that are the same differ.
 * @param same - Whether an item and one of the others are the same.
 * @returns What finds an item's partner and takes it: its place, or -1.
 */
// oxlint-disable-next-line max-params -- two lists by their keys, and how they are compared.
const pairing = (
  keys: readonly number[],
  others: readonly number[],
  reach: number,
  same: (item: number, other: number) => boolean,
): ((item: number) => number) => {
  const taken = new Uint8Array(others.length);
  const cellOf = (key: number): number => Math.floor(key / (4 * reach));
  let cells: Map<number, number[]> | undefined;
  return (item) => {
    const key = keys[item]!;
    const takes = (other: number): boolean => {
      // Numbers that are none pair with none.
      if (taken[other] !== 0 || !(Math.abs(key - others[other]!) <= reach) || !same(item, other)) {
        return false;
      }
      taken[other] = 1;
      return true;
    };
    if (takes(item)) {
      return item;
    }
    cells ??= Map.groupBy(others.keys(), (other) => cellOf(others[other]!));
    for (const cell of new Set([cellOf(key - reach), cellOf(key + reach)])) {
      const found = cells.get(cell)?.find((other) => takes(other));
      if (found !== undefined) {
        return found;
      }
    }
    return -1;
  };
};

/**
 * Whether two parts draw the same faces, whatever order they are listed in.
 * @param from - One part, as a program draws it.
 * @param to - The other, as a kernel built it.
 * @param faces - The faces of each to pair off.
 * @param tolerances - The largest difference of a length and of an angle.
 * @returns The largest difference of the pairs' numbers, or undefined when a face has no partner; and whether a face
 *   with none has trims the kernel's writer only came near to.
 */
// oxlint-disable-next-line max-lines-per-function, max-params -- two parts, their faces and the tolerances; the tests of a pair of faces, from their surface to their curves.
export function matchFaces(
  from: PartSide,
  to: PartSide,
  faces: Readonly<Record<'from' | 'to', readonly number[]>>,
  tolerances: Readonly<{ length: number; angle: number }>,
): Readonly<{ error: number | undefined; approximatedTrims: boolean }> {
  const [a, b] = [readerOf(from, faces.from), readerOf(to, faces.to)];
  /** The largest difference seen since a pair began, and `size` its coordinates' magnitude. */
  let [error, size] = [0, 0];
  /** Try a pair, and forget its differences when it is none. */
  const attempt = (test: () => boolean): boolean => {
    const before = error;
    const isSame = test();
    error = isSame ? error : before;
    return isSame;
  };
  const near = (x: number, y: number, tolerance: number): boolean => {
    const by = Math.abs(x - y);
    if (!(by <= tolerance)) {
      return false;
    }
    error = Math.max(error, by);
    return true;
  };
  const sameLength = (x: number, y: number, magnitude = x): boolean =>
    near(x, y, Math.abs(x - y) <= tolerances.length ? tolerances.length : twoSteps(magnitude));
  const sameAngle = (x: number, y: number): boolean => near(x - Math.round((x - y) / tau) * tau, y, tolerances.angle);

  /** Whether two coordinates of a point in part space are one, where an instance moved the part by `by`. */
  const samePlace = (x: number, y: number, by: number): boolean => sameLength(x, y, Math.abs(x) + Math.abs(by));
  /** Whether two poles are one point, each coordinate as the length it is; `count` coordinates come before the weight. */
  const samePole = (pole: number, twin: number, count: 2 | 3): boolean => {
    const [some, others] = [a.values.surfaces, b.values.surfaces];
    const [w, z] = [some[pole + count]!, others[twin + count]!];
    if (!near(w, z, Math.max(tolerances.length, twoSteps(w)))) {
      return false;
    }
    for (let row = 0; row < count; row++) {
      // A Bézier set is in part space, a meridian in the plane of its face's axis.
      const isSame =
        count === 3
          ? samePlace(
              placed(a.pose, row, some, pole, w) / w,
              placed(b.pose, row, others, twin, z) / z,
              a.pose[9 + row]!,
            )
          : sameLength((some[pole + row]! * a.scale) / w, (others[twin + row]! * b.scale) / z);
      if (!isSame) {
        return false;
      }
    }
    return true;
  };
  /** Whether two Bézier sets have the same patches. */
  const samePatches = (first: number, second: number): boolean => {
    const [words, twins] = [a.words.surfaces, b.words.surfaces];
    // Degrees, flags and the count of patches.
    for (let word = frameWords; word < frameWords + 4; word++) {
      if (words[first + word] !== twins[second + word]) {
        return false;
      }
    }
    const poles = 4 * (words[first + 12]! + 1) * (words[first + 13]! + 1);
    const end = 16 + words[first + 15]! * (4 + poles);
    for (let patch = 16; patch < end; patch += 4 + poles) {
      for (let word = patch; word < patch + 4; word++) {
        if (!sameLength(a.values.surfaces[first + word]!, b.values.surfaces[second + word]!)) {
          return false;
        }
      }
      for (let pole = patch + 4; pole < patch + 4 + poles; pole += 4) {
        if (!samePole(first + pole, second + pole, 3)) {
          return false;
        }
      }
    }
    return true;
  };
  /** Whether two surfaces of revolution have the same meridian. */
  const sameMeridian = (first: number, second: number): boolean => {
    const [words, twins] = [a.words.surfaces, b.words.surfaces];
    const length = surfaceRecordLength(faceKind.revgen, words, first)!;
    // Pieces, degree, offset, a reserved word, then the poles.
    if (
      words[first + 12] !== twins[second + 12] ||
      words[first + 13] !== twins[second + 13] ||
      !sameLength(a.values.surfaces[first + 14]! * a.scale, b.values.surfaces[second + 14]! * b.scale)
    ) {
      return false;
    }
    for (let pole = 16; pole < length; pole += 3) {
      if (!samePole(first + pole, second + pole, 2)) {
        return false;
      }
    }
    return true;
  };

  /** How a face's parameters read in those of another on the same surface; undefined on different surfaces. */
  const mapBetween = (face: number, other: number): ParameterMap | undefined => {
    const [p, q] = [a.frames, b.frames];
    const [f, g] = [face * frameWords, other * frameWords];
    const kind = a.words.faces[face * 16]!;
    const first = a.words.faces[face * 16 + 1]!;
    const second = b.words.faces[other * 16 + 1]!;
    const [some, others] = [a.values.surfaces, b.values.surfaces];
    if (kind === faceKind.offsetOf) {
      // It is drawn, and its trims are read, in the frame of its base (face-table-v1.md § 6).
      const [base, twin] = [a.words.surfaces[first + frameWords]!, b.words.surfaces[second + frameWords]!];
      const between = a.words.faces[base * 16] === b.words.faces[twin * 16] ? mapBetween(base, twin) : undefined;
      // The other side of a plane counts the distance the other way.
      return between && sameLength(some[first + 13]! * a.scale, others[second + 13]! * b.scale * senseOf(between))
        ? between
        : undefined;
    }
    if (kind === faceKind.bezierSet) {
      size = 0;
      return samePatches(first, second) ? unmoved : undefined;
    }
    const isSpun = isRound(kind);
    const isPlain = kind === faceKind.plane || isSpun;
    /** -1 where the two normals of a plane, or the two axes, are opposite. */
    const sense = isPlain && dot(p, f + 9, q, g + 9) < 0 ? -1 : 1;
    for (let word = isPlain ? 9 : 3; word < frameWords; word++) {
      if (!near(p[f + word]!, sense * q[g + word]!, tolerances.angle)) {
        return undefined;
      }
    }
    // How far the frame is turned about the axis.
    const [cosine, sine] = isSpun ? [dot(p, f + 3, q, g + 3), dot(p, f + 3, q, g + 6)] : [1, 0];
    if (
      isSpun &&
      !(
        near(Math.hypot(cosine, sine), 1, tolerances.angle) &&
        near(dot(p, f + 3, q, g + 9), 0, tolerances.angle) &&
        near(dot(p, f + 6, q, g + 9), 0, tolerances.angle) &&
        near(dot(p, f + 6, q, g + 6), sense * cosine, tolerances.angle) &&
        near(dot(p, f + 6, q, g + 3), -sense * sine, tolerances.angle)
      )
    ) {
      return undefined;
    }
    size = 0;
    for (let row = 0; row < 3; row++) {
      size = Math.max(size, Math.abs(p[f + row]!), Math.abs(q[g + row]!));
    }
    if (kind === faceKind.plane) {
      const isUnit = (is: number, ought: number): boolean => near(is, ought, tolerances.angle);
      return isUnit(dot(p, f + 3, q, g + 9), 0) &&
        isUnit(dot(p, f + 6, q, g + 9), 0) &&
        isUnit(dot(p, f + 3, p, f + 6), 0) &&
        isUnit(dot(p, f + 3, p, f + 3), 1) &&
        isUnit(dot(p, f + 6, p, f + 6), 1) &&
        sameLength(dot(p, f, p, f + 9), dot(q, g, p, f + 9), size)
        ? [
            dot(p, f + 3, q, g + 3) * a.scale,
            dot(p, f + 6, q, g + 3) * a.scale,
            dot(p, f, q, g + 3) - dot(q, g, q, g + 3),
            dot(p, f + 3, q, g + 6) * a.scale,
            dot(p, f + 6, q, g + 6) * a.scale,
            dot(p, f, q, g + 6) - dot(q, g, q, g + 6),
          ]
        : undefined;
    }
    /** How far along the axis the one frame sits from the other: a cone's radius there tells whether it is the same. */
    const slid = dot(p, f, q, g + 9) - dot(q, g, q, g + 9);
    const isSlid = kind === faceKind.cone && Math.abs(slid) > Math.max(tolerances.length, twoSteps(size));
    const along = kind === faceKind.cylinder || isSlid ? slid : 0;
    for (let row = 0; row < 3; row++) {
      if (!sameLength(p[f + row]! - along * q[g + 9 + row]!, q[g + row]!, size)) {
        return undefined;
      }
    }
    const lean = kind === faceKind.cone ? others[second + 13]! : 0;
    const isSame =
      kind === faceKind.revgen
        ? sameMeridian(first, second)
        : sameLength(some[first + 12]! * a.scale - along * Math.tan(lean), others[second + 12]! * b.scale) &&
          (kind !== faceKind.cone || sameAngle(sense * some[first + 13]!, lean)) &&
          (kind !== faceKind.torus || sameLength(some[first + 13]! * a.scale, others[second + 13]! * b.scale));
    const turn = Math.atan2(sine, cosine);
    return isSame
      ? roundMap({ sense, turn, along: along / Math.cos(lean), scale: lengthV.has(kind) ? a.scale : 1 })
      : undefined;
  };

  /** What `u` and `v` are on the present face. */
  let [isAngleU, isAngleV, isPlane] = [false, false, false];
  const [roomA, roomB] = [roomFor(a), roomFor(b)];
  const drawnLoops = new Map<number, Loop[]>();
  const sameU = (x: number, y: number): boolean =>
    isAngleU ? near(x, y, tolerances.angle) : sameLength(x, y, size + Math.abs(y));
  const sameV = (x: number, y: number): boolean =>
    isAngleV ? near(x, y, tolerances.angle) : sameLength(x, y, size + Math.abs(y));
  /** Whole turns from the present face or loop to its twin, one way and the other. */
  let [turnsU, turnsV] = [0, 0];
  // oxlint-disable-next-line max-params -- the least `u` and `v` of one, then of the other.
  const setTurns = (u: number, v: number, twinU: number, twinV: number): void => {
    turnsU = isAngleU ? Math.round((twinU - u) / tau) * tau : 0;
    turnsV = isAngleV ? Math.round((twinV - v) / tau) * tau : 0;
  };
  /** Whether two Bézier curves have the same poles. */
  // oxlint-disable-next-line max-params -- two loops, a curve of each, and whether the first runs backwards.
  const samePoles = (p: Loop, i: number, q: Loop, j: number, isBack: boolean): boolean => {
    const [first, last, twin] = [p.curves[i + 1]!, p.curves[i + 2]!, q.curves[j + 1]!];
    if (last !== q.curves[j + 2]!) {
      return false;
    }
    for (let pole = 0; pole <= last; pole += 3) {
      const own = first + (isBack ? last - pole : pole);
      if (
        !sameU(p.poles[own]! + turnsU, q.poles[twin + pole]!) ||
        !sameV(p.poles[own + 1]! + turnsV, q.poles[twin + pole + 1]!) ||
        !sameLength(p.poles[own + 2]!, q.poles[twin + pole + 2]!)
      ) {
        return false;
      }
    }
    return true;
  };
  // oxlint-disable-next-line max-params -- two loops, a curve of each, and whether the first runs backwards.
  const sameCurve = (p: Loop, i: number, q: Loop, j: number, isBack: boolean): boolean => {
    const [x, y] = [p.curves, q.curves];
    const type = x[i]!;
    if (type !== y[j]!) {
      return false;
    }
    if (type === curveType.line) {
      const start = isBack ? i + 3 : i + 1;
      const end = isBack ? i + 1 : i + 3;
      return (
        sameU(x[start]! + turnsU, y[j + 1]!) &&
        sameV(x[start + 1]! + turnsV, y[j + 2]!) &&
        sameU(x[end]! + turnsU, y[j + 3]!) &&
        sameV(x[end + 1]! + turnsV, y[j + 4]!)
      );
    }
    if (type === curveType.arc) {
      const [radius, start, sweep] = [x[i + 3]!, x[i + 4]!, x[i + 5]!];
      return (
        sameU(x[i + 1]! + turnsU, y[j + 1]!) &&
        sameV(x[i + 2]! + turnsV, y[j + 2]!) &&
        // On a cylinder or cone its radius is an angle one way and a length, which scales, the other.
        (isPlane ? sameLength(radius, y[j + 3]!) : a.scale === b.scale && near(radius, y[j + 3]!, tolerances.angle)) &&
        // Where a whole circle starts is the kernel's choice.
        (Math.abs(sweep) > tau - wholeTurn || sameAngle(isBack ? start + sweep : start, y[j + 4]!)) &&
        // A sweep is no angle modulo a turn: a full circle is not an empty arc.
        near(isBack ? -sweep : sweep, y[j + 5]!, tolerances.angle)
      );
    }
    return samePoles(p, i, q, j, isBack);
  };
  /** Whether two loops are the same curves in turn, from any start and either way round. */
  const sameRound = (p: Loop, q: Loop): boolean => {
    const { length } = p;
    if (length !== q.length) {
      return false;
    }
    const before = error;
    for (const isBack of [false, true]) {
      for (let start = 0; start < length; start += stride) {
        let at = 0;
        while (
          at < length &&
          sameCurve(p, p.from + ((isBack ? start - at + length : start + at) % length), q, q.from + at, isBack)
        ) {
          at += stride;
        }
        if (at === length) {
          return true;
        }
        error = before;
      }
    }
    return false;
  };
  /** Whether two points of a loop are one, each off by half of what a corner may be: two loops may differ both ways. */
  // oxlint-disable-next-line max-params -- two points.
  const meet = (u: number, v: number, p: number, q: number): boolean => {
    const within = (x: number, y: number, isAngle: boolean): boolean => {
      const by = 2 * Math.abs(x - y);
      return isAngle ? by <= tolerances.angle : by <= tolerances.length || by <= twoSteps(size + Math.abs(y));
    };
    return within(u, p, isAngleU) && within(v, q, isAngleV);
  };
  /** A loop with neighbouring lines of one line joined. */
  const straightened = (loop: Loop): Loop => {
    const { curves, from } = loop;
    const count = loop.length / stride;
    const place = (index: number): number => from + (index % count) * stride;
    const isLine = (index: number): boolean => curves[place(index)] === curveType.line;
    /** Whether lines `first` to `last` are one: each starts where the one before it ends, on the line of them all. */
    const joins = (first: number, last: number): boolean => {
      const [start, end] = [place(first) + 1, place(last) + 3];
      const [u0, v0] = [curves[start]!, curves[start + 1]!];
      const [u, v] = [curves[end]! - u0, curves[end + 1]! - v0];
      for (let index = first; index < last; index++) {
        const [p, next] = [place(index) + 3, place(index + 1) + 1];
        const [pu, pv] = [curves[p]!, curves[p + 1]!];
        const t = ((pu - u0) * u + (pv - v0) * v) / (u * u + v * v);
        if (
          !(t > 0 && t < 1 && meet(u0 + t * u, v0 + t * v, pu, pv) && meet(curves[next]!, curves[next + 1]!, pu, pv))
        ) {
          return false;
        }
      }
      return true;
    };
    const isCorner = (index: number): boolean =>
      !isLine(index) || !isLine(index + count - 1) || !joins(index + count - 1, index + count);
    let first = 0;
    while (first < count && !isCorner(first)) {
      first++;
    }
    if (first === count) {
      return loop;
    }
    const kept = new Float64Array(loop.length);
    let length = 0;
    for (let index = first; index < first + count; index++) {
      const run = index;
      while (isLine(run) && index + 1 < first + count && isLine(index + 1) && joins(run, index + 1)) {
        index++;
      }
      kept.set(curves.subarray(place(run), place(run) + stride), length);
      if (index > run) {
        kept.set(curves.subarray(place(index) + 3, place(index) + 5), length + 3);
      }
      length += stride;
    }
    return { ...loop, curves: kept, from: 0, length };
  };
  /** A number few loops of the present face share, the same whole turns away: an angle counts as the length it may err by. */
  const keyOf = ({ lowU, highU, lowV, highV }: Loop): number => {
    const asLength = tolerances.length / tolerances.angle;
    const of = (x: number, isAngle: boolean): number => (isAngle ? Math.sin(x) * asLength : x);
    return of(lowU, isAngleU) + mix * of(highU, isAngleU) + mix ** 3 * (of(lowV, isAngleV) + mix * of(highV, isAngleV));
  };
  const sameLoop = (p: Loop, q: Loop): boolean => {
    setTurns(p.lowU, p.lowV, q.lowU, q.lowV);
    return sameRound(p, q) || sameRound(straightened(p), straightened(q));
  };
  /** Whether a face goes once round its axis with nothing on its boundary but two circles, and so looks the same turned. */
  const isTube = (face: number): boolean => {
    const { words, values } = a;
    const at = face * 16;
    const [u0, u1, v0, v1] = [7, 8, 9, 10].map((word) => values.faces[at + word]!) as [number, number, number, number];
    if (!isRound(words.faces[at]!) || u1 - u0 < tau - wholeTurn || words.faces[at + 3]! > 1) {
      return false;
    }
    // oxlint-disable-next-line max-params -- a coordinate of both ends, the side and how near it is.
    const isOn = (x: number, y: number, side: number, tolerance: number): boolean =>
      Math.abs(x - side) <= tolerance && Math.abs(y - side) <= tolerance;
    return mapLoops(a, face, unmoved, roomA).every(({ curves, from: first, length }) => {
      for (let curve = first; curve < first + length; curve += stride) {
        const [u, v, p, q] = [curves[curve + 1]!, curves[curve + 2]!, curves[curve + 3]!, curves[curve + 4]!];
        const isOnSide =
          curves[curve] === curveType.line &&
          (isOn(u, p, u0, wholeTurn) ||
            isOn(u, p, u1, wholeTurn) ||
            isOn(v, q, v0, tolerances.length) ||
            isOn(v, q, v1, tolerances.length));
        if (!isOnSide) {
          return false;
        }
      }
      return true;
    });
  };
  const sameFace = (face: number, other: number): boolean => {
    const [at, twin] = [face * 16, other * 16];
    // Kind, loop count and material.
    if ([0, 3, 6].some((word) => a.words.faces[at + word] !== b.words.faces[twin + word])) {
      return false;
    }
    // How well the writer came near to the trims is no part of what is drawn.
    const [flags, twinFlags] = [a.words.faces[at + 4]!, b.words.faces[twin + 4]!];
    if (((flags ^ twinFlags) & ~(faceFlag.approximatedTrims | faceFlag.reversed)) !== 0) {
      return false;
    }
    const between = mapBetween(face, other);
    if (!between || !isSameOutside(between, flags & faceFlag.reversed, twinFlags & faceFlag.reversed)) {
      return false;
    }
    const ownKind = a.words.faces[at]!;
    // An `offsetOf` face is trimmed in the frame and the parameters of its base.
    const kind =
      ownKind === faceKind.offsetOf
        ? a.words.faces[a.words.surfaces[a.words.faces[at + 1]! + frameWords]! * 16]!
        : ownKind;
    [isAngleU, isAngleV, isPlane] = [angularU.has(kind), angularV.has(kind), kind === faceKind.plane];
    const map: ParameterMap = isTube(face)
      ? [1, 0, b.values.faces[twin + 7]! - a.values.faces[at + 7]!, 0, between[4], between[5]]
      : between;
    const [xu, yu, du, xv, yv, dv] = map;
    const scaleV = lengthV.has(kind) ? b.scale : 1;
    const scaleU = isPlane ? b.scale : 1;

    // The box bounds the same region in both frames only where their axes are the same lines.
    const isStraight = (x: number, y: number): boolean =>
      Math.max(Math.abs(x), Math.abs(y)) <= tolerances.angle * a.scale;
    if (isStraight(xv, yu) || isStraight(xu, yv)) {
      const [box, twinBox] = [a.values.faces, b.values.faces];
      const [u0, u1, v0, v1] = [box[at + 7]!, box[at + 8]!, box[at + 9]!, box[at + 10]!];
      const [uFrom, uTo] = [xu * u0 + yu * v0 + du, xu * u1 + yu * v1 + du];
      const [vFrom, vTo] = [xv * u0 + yv * v0 + dv, xv * u1 + yv * v1 + dv];
      const [lowU, lowV] = [Math.min(uFrom, uTo), Math.min(vFrom, vTo)];
      setTurns(lowU, lowV, twinBox[twin + 7]!, twinBox[twin + 9]!);
      const isSame =
        sameU(lowU + turnsU, twinBox[twin + 7]! * scaleU) &&
        sameU(Math.max(uFrom, uTo) + turnsU, twinBox[twin + 8]! * scaleU) &&
        sameV(lowV + turnsV, twinBox[twin + 9]! * scaleV) &&
        sameV(Math.max(vFrom, vTo) + turnsV, twinBox[twin + 10]! * scaleV);
      if (!isSame) {
        return false;
      }
    } else if (a.words.faces[at + 3] === 0) {
      return false;
    }

    let loops = drawnLoops.get(other);
    if (!loops) {
      loops = mapLoops(b, other, [scaleU, 0, 0, 0, scaleV, 0], roomB);
      drawnLoops.set(other, loops);
    }
    const own = mapLoops(a, face, map, roomA);
    if (own.length < 2) {
      return own.every((loop, index) => sameLoop(loop, loops[index]!));
    }
    let far = size;
    for (const { lowU, highU, lowV, highV } of loops) {
      far = Math.max(far, size + Math.max(-lowU, highU, -lowV, highV));
    }
    const partnerOf = pairing(
      own.map((loop) => keyOf(loop)),
      loops.map((loop) => keyOf(loop)),
      4 * Math.max(tolerances.length, twoSteps(far)),
      (loop, other) => sameLoop(own[loop]!, loops[other]!),
    );
    return own.every((_, loop) => partnerOf(loop) !== -1);
  };

  // As far as a coordinate or a key goes: a key is a sum that may cancel.
  let extent = 0;
  for (const { frames, keys } of [a, b]) {
    for (let frame = 0; frame < frames.length; frame += frameWords) {
      extent = Math.max(extent, Math.abs(frames[frame]!), Math.abs(frames[frame + 1]!), Math.abs(frames[frame + 2]!));
    }
    for (const key of keys) {
      extent = Math.max(extent, Math.abs(key));
    }
  }
  const partnerOf = pairing(
    a.keys,
    b.keys,
    8 * Math.max(tolerances.length, tolerances.angle * extent, twoSteps(extent)),
    (index, other) => attempt(() => sameFace(faces.from[index]!, faces.to[other]!)),
  );
  const partners = new Set<number>();
  const without = faces.from.filter((_, index) => {
    const partner = partnerOf(index);
    partners.add(partner);
    return partner === -1;
  });
  const others = faces.to.filter((_, index) => !partners.has(index));
  const isApproximated = ({ words }: PartSide, face: number): boolean =>
    (words.faces[face * 16 + 4]! & faceFlag.approximatedTrims) !== 0;
  return {
    error: without.length + others.length === 0 ? error : undefined,
    approximatedTrims:
      without.some((face) => isApproximated(from, face)) || others.some((face) => isApproximated(to, face)),
  };
}
