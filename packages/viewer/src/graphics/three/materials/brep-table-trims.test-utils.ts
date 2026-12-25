/* oxlint-disable no-bitwise -- Curve headers and group words are bit fields. */
/*
 * The trim test of `brep-table-wgsl.ts` (`tb_inside_loops` and `tb_inside_index`) on the CPU, one f32 operation at a
 * time, so both walks can be compared at points no picture samples: on a joint's own `v`, on a band's edge, a few steps
 * off a curve. What a device may do its own way is a parameter: WGSL lets `sin` and `cos` be off by 2⁻¹¹.
 */
import {
  brepTrimIndexCountShift,
  brepTrimIndexHeaderWords,
  brepTrimBezierSegments,
  brepTrimEdgeRounding,
  brepTrimReach,
} from '#graphics/three/materials/brep-table-wgsl.js';

const f = Math.fround;
const tau = f(2 * Math.PI);
/** `tb_turn`: an angle within a half turn of 0. WGSL rounds halves to even, which only picks the sign of a half turn. */
export const turned = (angle: number): number => f(angle - f(tau * Math.round(f(angle / tau))));
type Point = readonly [number, number];

/** What the walks read: the `surface` block, the host block with its trim directory, and the device's trigonometry. */
export type TrimWalk = Readonly<{
  words: Uint32Array;
  /** The trim directory and indices (`BrepTrimPlan.words`). */
  trims: Uint32Array;
  cos: (angle: number) => number;
  sin: (angle: number) => number;
  /** Whether the compiler multiplies out `(v - low) * scale`, as fast arithmetic may. */
  isReassociated: boolean;
}>;

/** A face as the shader reads it (`TbFace`). */
type Face = Readonly<{
  firstLoop: number;
  loopCount: number;
  loops: number;
  loopBoxes: number;
  curves: number;
  poles: number;
}>;

export const trimFaceOf = (words: Uint32Array, part: number, face: number): Face => {
  const at = 16 + 16 * part;
  const record = words[at + 1]! + face * 16;
  return {
    firstLoop: words[record + 2]!,
    loopCount: words[record + 3]!,
    loopBoxes: words[at + 3]!,
    loops: words[at + 5]!,
    curves: words[at + 6]!,
    poles: words[at + 7]!,
  };
};

/**
 * Where `tb_trim` tests a face's parameter: off the edge of the face's parameter box by its rounding, or undefined for a
 * point the box rejects.
 */
// oxlint-disable-next-line max-params -- The block, a face of it and the point.
export const heldInBox = (words: Uint32Array, part: number, face: number, point: Point): Point | undefined => {
  const record = words[16 + 16 * part + 1]! + face * 16;
  const box = new Float32Array(words.buffer, words.byteOffset, words.length).subarray(record + 7, record + 11);
  const held = [0, 1].map((axis) => {
    const [low, high] = [box[axis * 2]!, box[axis * 2 + 1]!];
    const edge = Math.min(f(brepTrimEdgeRounding * Math.max(Math.abs(low), Math.abs(high))), f(0.25 * f(high - low)));
    const reach = Math.max(f(brepTrimReach * Math.max(1, f(high - low))), edge);
    return point[axis]! < f(low - reach) || point[axis]! > f(high + reach)
      ? Number.NaN
      : Math.min(Math.max(point[axis]!, f(low + edge)), f(high - edge));
  });
  return held.some((value) => Number.isNaN(value)) ? undefined : [held[0]!, held[1]!];
};

/** What a walk answers: whether the point is inside the face, and how many curves it tested. */
type TrimAnswer = Readonly<{ inside: boolean; tested: number }>;

/** The two walks of one table. */
export const trimWalker = ({
  words,
  trims,
  cos,
  sin,
  isReassociated,
}: TrimWalk): Readonly<{
  whole: (part: number, face: number, uv: Point) => TrimAnswer;
  /** The walk the shader takes: by the index where the directory names one. */
  // oxlint-disable-next-line max-params -- A face, its word in the directory and the point.
  indexed: (part: number, face: number, globalFace: number, uv: Point) => TrimAnswer;
}> => {
  const floats = new Float32Array(words.buffer, words.byteOffset, words.length);
  const trimFloats = new Float32Array(trims.buffer, trims.byteOffset, trims.length);
  let tested = 0;

  const crossSegment = (a: Point, b: Point, uv: Point): number => {
    if (a[1] > uv[1] !== b[1] > uv[1]) {
      const x = f(a[0] + f(f(f(uv[1] - a[1]) * f(b[0] - a[0])) / f(b[1] - a[1])));
      return x > uv[0] ? 1 : 0;
    }
    return 0;
  };

  // oxlint-disable-next-line max-params -- As the shader's.
  const crossArc = (at: number, uv: Point, start: Point, end: Point): number => {
    const [cu, cv, r, a0, sweep] = floats.subarray(at + 1, at + 6) as unknown as [
      number,
      number,
      number,
      number,
      number,
    ];
    const dv = f(uv[1] - cv);
    if (uv[1] < Math.min(f(cv - r), start[1], end[1]) || uv[1] > Math.max(f(cv + r), start[1], end[1])) {
      return 0;
    }
    if (uv[0] > f(cu + r)) {
      return 0;
    }
    const dx = f(Math.sqrt(Math.max(f(f(r * r) - f(dv * dv)), 0)));
    const d = sweep >= 0 ? 1 : -1;
    const span = Math.abs(sweep);
    const pi = f(Math.PI);
    const phase = f(d * f(f(0.5 * pi) - a0));
    let next = f(phase - f(pi * Math.floor(f(phase / pi))));
    if (next < 1e-5) {
      next = f(next + pi);
    }
    let s0 = 0;
    let ps = start;
    let n = 0;
    for (let piece = 0; piece < 4; piece++) {
      const isLast = next >= f(span - f(1e-5));
      const s1 = isLast ? span : next;
      const angle = turned(f(a0 + f(d * s1)));
      const pe: Point = isLast ? end : [f(cu + f(r * f(cos(angle)))), f(cv + f(r * f(sin(angle))))];
      if (ps[1] > uv[1] !== pe[1] > uv[1]) {
        const middle = turned(f(a0 + f(f(d * 0.5) * f(s0 + s1))));
        const x = f(cu + (f(cos(middle)) >= 0 ? dx : -dx));
        n += x > uv[0] ? 1 : 0;
      }
      if (isLast) {
        break;
      }
      s0 = s1;
      ps = pe;
      next = f(next + pi);
    }
    return n;
  };

  const trimPoint = (pole: number, degree: number, t: number): Point => {
    const s = f(1 - t);
    const h = [0, 0, 0];
    let binomial = 1;
    for (let i = 0; i <= degree; i++) {
      let basis = binomial;
      for (let k = 0; k < i; k++) {
        basis = f(basis * t);
      }
      for (let k = i; k < degree; k++) {
        basis = f(basis * s);
      }
      for (let axis = 0; axis < 3; axis++) {
        h[axis] = f(h[axis]! + f(basis * floats[pole + i * 3 + axis]!));
      }
      binomial = f(f(binomial * (degree - i)) / (i + 1));
    }
    return [f(h[0]! / h[2]!), f(h[1]! / h[2]!)];
  };

  const degreeOf = (at: number): number => Math.min(Math.max((words[at]! >>> 8) & 15, 1), 3);
  const poleAt = (at: number): Point => [f(floats[at]! / floats[at + 2]!), f(floats[at + 1]! / floats[at + 2]!)];

  // oxlint-disable-next-line max-params -- As the shader's.
  const crossBezier = (at: number, poles: number, uv: Point, start: Point, end: Point): number => {
    const degree = degreeOf(at);
    const first = poles + words[at + 1]! * 3;
    const hull = [start, end, ...Array.from({ length: degree + 1 }, (_, i) => poleAt(first + i * 3))];
    const vs = hull.map((point) => point[1]);
    if (uv[1] < Math.min(...vs) || uv[1] > Math.max(...vs) || uv[0] > Math.max(...hull.map((point) => point[0]))) {
      return 0;
    }
    let n = 0;
    let a = start;
    for (let k = 1; k <= brepTrimBezierSegments; k++) {
      const b = k === brepTrimBezierSegments ? end : trimPoint(first, degree, f(k / brepTrimBezierSegments));
      n += crossSegment(a, b, uv);
      a = b;
    }
    return n;
  };

  const curveEnd = (at: number, poles: number): Point => {
    const kind = words[at]! & 255;
    if (kind === 0) {
      return [floats[at + 3]!, floats[at + 4]!];
    }
    if (kind === 1) {
      const angle = turned(f(floats[at + 4]! + floats[at + 5]!));
      return [
        f(floats[at + 1]! + f(floats[at + 3]! * f(cos(angle)))),
        f(floats[at + 2]! + f(floats[at + 3]! * f(sin(angle)))),
      ];
    }
    return poleAt(poles + (words[at + 1]! + degreeOf(at)) * 3);
  };

  // oxlint-disable-next-line max-params -- As the shader's.
  const crossCurve = (at: number, poles: number, uv: Point, start: Point, end: Point): number => {
    tested += 1;
    const kind = words[at]! & 255;
    if (kind === 0) {
      return crossSegment(start, end, uv);
    }
    return kind === 1 ? crossArc(at, uv, start, end) : crossBezier(at, poles, uv, start, end);
  };

  const isInLoopBox = (face: Face, loop: number, uv: Point): boolean => {
    const at = face.loopBoxes + loop * 4;
    return !(uv[0] < floats[at]! || uv[0] > floats[at + 1]! || uv[1] < floats[at + 2]! || uv[1] > floats[at + 3]!);
  };

  /** `tb_inside_loops`: every curve of every loop whose box holds the point. */
  const insideLoops = (face: Face, uv: Point): boolean => {
    let crossings = 0;
    for (let l = 0; l < face.loopCount; l++) {
      const loop = face.firstLoop + l;
      const first = face.curves + words[face.loops + loop * 4]! * 8;
      const count = words[face.loops + loop * 4 + 1]!;
      if (!isInLoopBox(face, loop, uv) || count === 0) {
        continue;
      }
      let start = curveEnd(first + (count - 1) * 8, face.poles);
      for (let c = 0; c < count; c++) {
        const end = curveEnd(first + c * 8, face.poles);
        crossings += crossCurve(first + c * 8, face.poles, uv, start, end);
        start = end;
      }
    }
    return crossings % 2 === 1;
  };

  /** `tb_inside_index`: the curves the point's band lists. */
  const insideIndex = (face: Face, index: number, uv: Point): boolean => {
    const [low, scale] = [trimFloats[index + 1]!, trimFloats[index + 2]!];
    const place = isReassociated ? f(f(uv[1] * scale) - f(low * scale)) : f(f(uv[1] - low) * scale);
    const list = index + brepTrimIndexHeaderWords + Math.min(Math.max(Math.floor(place), 0), trims[index]! - 1);
    let entry = index + trims[list]!;
    const last = index + trims[list + 1]!;
    let crossings = 0;
    while (entry < last) {
      const group = trims[entry]!;
      const count = group >>> brepTrimIndexCountShift;
      const loop = face.firstLoop + (group & (2 ** brepTrimIndexCountShift - 1));
      if (isInLoopBox(face, loop, uv)) {
        const first = face.curves + words[face.loops + loop * 4]! * 8;
        const curves = words[face.loops + loop * 4 + 1]!;
        for (let k = 1; k <= count; k++) {
          const c = trims[entry + k]!;
          const start = curveEnd(first + ((c === 0 ? curves : c) - 1) * 8, face.poles);
          const end = curveEnd(first + c * 8, face.poles);
          crossings += crossCurve(first + c * 8, face.poles, uv, start, end);
        }
      }
      entry += count + 1;
    }
    return crossings % 2 === 1;
  };

  /** Runs a walk and reports its answer with the curves it tested. */
  const counted = (walk: () => boolean): TrimAnswer => {
    tested = 0;
    const inside = walk();
    return { inside, tested };
  };
  return {
    whole: (part: number, face: number, uv: Point) => counted(() => insideLoops(trimFaceOf(words, part, face), uv)),
    // oxlint-disable-next-line max-params -- A face, its word in the directory and the point.
    indexed: (part: number, face: number, globalFace: number, uv: Point) =>
      counted(() => {
        const at = trims.length > 0 ? trims[globalFace]! : 0;
        return at === 0
          ? insideLoops(trimFaceOf(words, part, face), uv)
          : insideIndex(trimFaceOf(words, part, face), at, uv);
      }),
  };
};
