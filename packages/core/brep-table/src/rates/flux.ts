/* oxlint-disable no-bitwise -- Face flags are bit fields. */
import { curveType, faceFlag, faceKind, recordWords } from '#constants.js';
import { curveHeader } from '#records.js';
import { bernstein } from '#surface.js';
import type { Vector3 } from '#surface.js';

/**
 * The integrals over the boundary of a part that its volume, its first moments and their rates come from.
 *
 * By the divergence theorem the volume is a third of the flux of the position through the boundary, and the moment
 * along an axis half the flux of that coordinate squared. By Reynolds' theorem a part's volume changes at the flux of
 * the boundary's own velocity, and its moments at that flux weighted with the position. A point `P(u, v)` of an
 * analytic face is linear in the frame words of its record, and one of a free-form face in the words of its poles, so
 * each word has one weight, and a rate of the part is the sum of the rates of its words by these weights. The weights of
 * the poles, the fourth word of each, are taken for fixed: no program writes them. Where a trim curve goes does not matter: along it the faces that meet
 * there move together.
 */

/** Words of a part's sections in 64-bit floats, and as the integers they also are. */
export type PartNumbers = Readonly<{
  /** Whether a program writes a word of `surfaces`: without one no weight is asked for. */
  moves: boolean;
  faces: Uint32Array;
  loops: Uint32Array;
  curves: Uint32Array;
  faceWords: Float64Array;
  surfaces: Uint32Array;
  surfaceWords: Float64Array;
  curveWords: Float64Array;
  trimPoles: Float64Array;
}>;

/** What the boundary of one part gives. */
export type PartFlux = {
  volume: number;
  /** The volume times its centre. */
  moment: [number, number, number];
  /** What one unit of each word of `surfaces` adds to the volume. */
  volumeWeights: Float64Array<ArrayBuffer>;
  /** The same for each moment. */
  momentWeights: readonly [Float64Array<ArrayBuffer>, Float64Array<ArrayBuffer>, Float64Array<ArrayBuffer>];
  /**
   * How far the boundary is from closed, as a share: 0 for a closed one. The largest of the vector area by the area and
   * the disagreement of the three volumes the three axes give.
   */
  gap: number;
};

/** Gauss-Legendre nodes and weights on [0, 1], by Newton's method on the Legendre polynomial. */
const gauss = (count: number): ReadonlyArray<readonly [number, number]> =>
  Array.from({ length: count }, (_, index) => {
    let x = Math.cos((Math.PI * (index + 0.75)) / (count + 0.5));
    let slope = 0;
    for (let step = 0; step < 100; step += 1) {
      let previous = 1;
      let value = x;
      for (let degree = 2; degree <= count; degree += 1) {
        [previous, value] = [value, ((2 * degree - 1) * x * value - (degree - 1) * previous) / degree];
      }
      slope = (count * (x * value - previous)) / (x * x - 1);
      const change = value / slope;
      x -= change;
      if (Math.abs(change) < 1e-16) {
        break;
      }
    }
    return [(1 + x) / 2, 1 / ((1 - x * x) * slope * slope)] as const;
  });
const nodes = gauss(12);
/** Exact across a plane, where the integrands are polynomials of degree 2. */
const flatNodes = gauss(2);

/** The point of a trim curve at `t`, and its derivative along `v`. */
type TrimCurve = Readonly<{ at: (t: number) => readonly [u: number, v: number, dv: number]; pieces: number }>;

const readTrim = (part: PartNumbers, curve: number): TrimCurve | undefined => {
  const base = curve * recordWords.curve;
  const { type, degree } = curveHeader(part.curves[base]!);
  const word = (index: number): number => part.curveWords[base + index]!;
  // A line has its two ends; an arc its centre, radius, first angle and turn.
  const [a, b, c, d, turn] = [word(1), word(2), word(3), word(4), word(5)];
  switch (type) {
    case curveType.line: {
      return { pieces: 1, at: (t) => [a + (c - a) * t, b + (d - b) * t, d - b] };
    }
    case curveType.arc: {
      return {
        pieces: Math.ceil(Math.abs(turn) / (Math.PI / 2)),
        at: (t) => [a + c * Math.cos(d + turn * t), b + c * Math.sin(d + turn * t), c * turn * Math.cos(d + turn * t)],
      };
    }
    case curveType.bezier: {
      const first = part.curves[base + 1]! * recordWords.trimPole;
      const poles = part.trimPoles.subarray(first, first + (degree + 1) * recordWords.trimPole);
      return {
        pieces: 2,
        at(t) {
          // De Casteljau, whose last step holds the derivative.
          const row = Float64Array.from(poles);
          let [dv, dw] = [0, 0];
          for (let level = degree; level > 0; level -= 1) {
            if (level === 1) {
              [dv, dw] = [row[4]! - row[1]!, row[5]! - row[2]!];
            }
            for (let index = 0; index < level * 3; index += 1) {
              row[index]! += (row[index + 3]! - row[index]!) * t;
            }
          }
          const w = row[2]!;
          const v = row[1]! / w;
          return [row[0]! / w, v, (degree * (dv - v * dw)) / w];
        },
      };
    }
    default: {
      return undefined;
    }
  }
};

/** The part of a record after its frame: local coordinates at `(u, v)`, their derivatives, and by words 12 and 13. */
type Local = Readonly<{
  /** Local x, y, z. */
  point: Vector3;
  alongU: Vector3;
  alongV: Vector3;
  first?: Vector3;
  second?: Vector3;
}>;

/** An analytic record in its own frame, or undefined for a kind that has none. */
// oxlint-disable-next-line max-params -- a kind with its two numbers, and where on it.
const localAt = (kind: number, p: number, q: number, [u, v]: readonly [number, number]): Local | undefined => {
  const [cu, su, cv, sv] = [Math.cos(u), Math.sin(u), Math.cos(v), Math.sin(v)];
  switch (kind) {
    case faceKind.plane: {
      return { point: [u, v, 0], alongU: [1, 0, 0], alongV: [0, 1, 0] };
    }
    case faceKind.cylinder: {
      return { point: [p * cu, p * su, v], alongU: [-p * su, p * cu, 0], alongV: [0, 0, 1], first: [cu, su, 0] };
    }
    case faceKind.cone: {
      const [s, c] = [Math.sin(q), Math.cos(q)];
      const rho = p + v * s;
      return {
        point: [rho * cu, rho * su, v * c],
        alongU: [-rho * su, rho * cu, 0],
        alongV: [s * cu, s * su, c],
        first: [cu, su, 0],
        second: [v * c * cu, v * c * su, -v * s],
      };
    }
    case faceKind.sphere: {
      return {
        point: [p * cv * cu, p * cv * su, p * sv],
        alongU: [-p * cv * su, p * cv * cu, 0],
        alongV: [-p * sv * cu, -p * sv * su, p * cv],
        first: [cv * cu, cv * su, sv],
      };
    }
    case faceKind.torus: {
      const rho = p + q * cv;
      return {
        point: [rho * cu, rho * su, q * sv],
        alongU: [-rho * su, rho * cu, 0],
        alongV: [-q * sv * cu, -q * sv * su, q * cv],
        first: [cu, su, 0],
        second: [cv * cu, cv * su, sv],
      };
    }
    default: {
      return undefined;
    }
  }
};

/** A free-form face: its patches and where they meet. */
type Patches = Readonly<{
  /** Where patches begin and end along `u` and `v`, in order. */
  breaks: readonly [readonly number[], readonly number[]];
  /** The patch that holds a point: its box and the word of its first pole. */
  holding: (u: number, v: number) => Readonly<{ box: Float64Array; pole: number }> | undefined;
  degrees: readonly [number, number];
}>;

/** The patches of a free-form record, or undefined for another kind. */
const readPatches = (
  integers: Uint32Array,
  words: Float64Array,
  { kind, offset }: Readonly<{ kind: number; offset: number }>,
): Patches | undefined => {
  if (kind !== faceKind.bezierSet) {
    return undefined;
  }
  const [degreeU, degreeV, , count] = integers.subarray(offset + 12, offset + 16) as unknown as [
    number,
    number,
    number,
    number,
  ];
  const length = 4 + 4 * (degreeU + 1) * (degreeV + 1);
  const patches = Array.from({ length: count }, (_, index) => {
    const at = offset + 16 + index * length;
    return { box: words.subarray(at, at + 4), pole: at + 4 };
  });
  const along = (first: 0 | 2): number[] =>
    [...new Set(patches.flatMap(({ box }) => [box[first]!, box[first + 1]!]))].toSorted((a, b) => a - b);
  // Patches lie in a grid, so its rows and columns name them.
  const breaks = [along(0), along(2)] as const;
  const cell = (values: readonly number[], at: number): number => {
    let index = 0;
    while (index < values.length - 2 && values[index + 1]! <= at) {
      index += 1;
    }
    return index;
  };
  const byCell = new Map(
    patches.map((patch) => [
      cell(breaks[0], (patch.box[0]! + patch.box[1]!) / 2) * breaks[1].length +
        cell(breaks[1], (patch.box[2]! + patch.box[3]!) / 2),
      patch,
    ]),
  );
  return {
    breaks,
    degrees: [degreeU, degreeV],
    holding: (u, v) => byCell.get(cell(breaks[0], u) * breaks[1].length + cell(breaks[1], v)),
  };
};

/** The basis of a Bézier curve at `t`, and its derivative. */
const basisAt = (degree: number, t: number): readonly [readonly number[], readonly number[]] => {
  const values = bernstein(degree, t);
  const lower = bernstein(degree - 1, t);
  return [values, values.map((_, index) => degree * ((lower[index - 1] ?? 0) - (lower[index] ?? 0)))];
};

/** A point of a patch with its derivatives, and what a unit of each pole's words moves it by. */
const patchAt = (
  words: Float64Array,
  { box, pole }: Readonly<{ box: Float64Array; pole: number }>,
  {
    degrees: [degreeU, degreeV],
    at: [u, v],
  }: Readonly<{ degrees: readonly [number, number]; at: readonly [number, number] }>,
): Readonly<{ point: Vector3; alongU: Vector3; alongV: Vector3; shares: readonly number[] }> => {
  const [width, height] = [box[1]! - box[0]!, box[3]! - box[2]!];
  const [bu, du] = basisAt(degreeU, (u - box[0]!) / width);
  const [bv, dv] = basisAt(degreeV, (v - box[2]!) / height);
  const sums = [0, 1, 2].map(() => [0, 0, 0, 0]) as unknown as Array<[number, number, number, number]>;
  const shares: number[] = [];
  for (let j = 0; j <= degreeV; j += 1) {
    for (let index = 0; index <= degreeU; index += 1) {
      const by = [bu[index]! * bv[j]!, (du[index]! * bv[j]!) / width, (bu[index]! * dv[j]!) / height];
      shares.push(by[0]!);
      const first = pole + 4 * (index + j * (degreeU + 1));
      for (const [row, share] of by.entries()) {
        for (let k = 0; k < 4; k += 1) {
          sums[row]![k]! += share * words[first + k]!;
        }
      }
    }
  }
  const [value, byU, byV] = sums as unknown as [number[], number[], number[]];
  const w = value[3]!;
  const point = [0, 1, 2].map((k) => value[k]! / w) as unknown as Vector3;
  const slope = (of: readonly number[]): Vector3 =>
    [0, 1, 2].map((k) => (of[k]! - point[k]! * of[3]!) / w) as unknown as Vector3;
  return { point, alongU: slope(byU), alongV: slope(byV), shares: shares.map((share) => share / w) };
};

/** Where along a trim curve `v` passes one of some values: the ends of the stretches between. */
const stretches = (curve: TrimCurve, breaks: readonly number[]): readonly number[] => {
  const ends = [0];
  const steps = 8 * curve.pieces;
  for (let step = 0; step < steps; step += 1) {
    const [from, to] = [step / steps, (step + 1) / steps];
    const [a, b] = [curve.at(from)[1], curve.at(to)[1]];
    const passed = breaks
      .filter((value) => (value - a) * (value - b) < 0)
      .map((value) => {
        let [low, high] = [from, to];
        for (let halving = 0; halving < 48; halving += 1) {
          const middle = (low + high) / 2;
          if ((curve.at(middle)[1] - value) * (a - value) > 0) {
            low = middle;
          } else {
            high = middle;
          }
        }
        return (low + high) / 2;
      });
    ends.push(...passed.toSorted((c, d) => c - d));
    if ((step + 1) % 8 === 0) {
      ends.push(to);
    }
  }
  return ends;
};

const dot = (a: Vector3, b: Vector3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vector3, b: Vector3): [number, number, number] => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

/**
 * Integrate over the boundary of one part.
 *
 * An integral over a face is one along its trim curves (Green's theorem), of the integral across the face from a fixed
 * `u` to the curve. Both are by Gauss-Legendre with 12 nodes on pieces of at most a quarter turn, where the integrands
 * are polynomials and sines.
 * @param part - The words of the part.
 * @param about - The point the axes are compared about: one near the part, so that a distant one loses no digits.
 * @returns The integrals, or undefined when a face or a trim has no form here.
 */
// oxlint-disable-next-line max-lines-per-function, complexity -- one integral, from the faces down to a point.
export function partFlux(part: PartNumbers, about: Vector3): PartFlux | undefined {
  const size = part.surfaceWords.length;
  const volumeWeights = new Float64Array(size);
  const momentWeights = [new Float64Array(size), new Float64Array(size), new Float64Array(size)] as const;
  const byAxis: [number, number, number] = [0, 0, 0];
  const squares: [number, number, number] = [0, 0, 0];
  const vector: [number, number, number] = [0, 0, 0];
  let area = 0;

  for (let face = 0; face * recordWords.face < part.faces.length; face += 1) {
    const record = face * recordWords.face;
    const [kind, offset, firstLoop, loopCount, flags] = part.faces.subarray(record, record + 5) as unknown as [
      number,
      number,
      number,
      number,
      number,
    ];
    const word = (index: number): number => part.surfaceWords[offset + index]!;
    const axis = (index: number): Vector3 => [word(index), word(index + 1), word(index + 2)];
    const [origin, x, y, z] = [axis(0), axis(3), axis(6), axis(9)];
    const [p, q] = [kind === faceKind.plane ? 0 : word(12), offset + 13 < size ? word(13) : 0];
    const patches = readPatches(part.surfaces, part.surfaceWords, { kind, offset });
    if (!patches && !localAt(kind, p, q, [0, 0])) {
      return undefined;
    }
    const toPart = (l: Vector3): Vector3 => [
      x[0] * l[0] + y[0] * l[1] + z[0] * l[2],
      x[1] * l[0] + y[1] * l[1] + z[1] * l[2],
      x[2] * l[0] + y[2] * l[1] + z[2] * l[2],
    ];
    const [u0, u1, v0, v1] = part.faceWords.subarray(record + 7, record + 11) as unknown as [
      number,
      number,
      number,
      number,
    ];

    // The nodes over the face, with the sign its loops run by; the face's own area in (u, v) then gives the sign.
    const samples: Array<readonly [u: number, v: number, weight: number]> = [];
    let turned = 0;
    const strip = (u: number, v: number, weight: number): void => {
      const width = u - u0;
      turned += width * weight;
      if (patches) {
        const ends = [u0, ...patches.breaks[0].filter((value) => (value - u0) * (value - u) < 0), u];
        for (const [index, end] of ends.entries()) {
          const from = ends[index - 1];
          if (from !== undefined && end !== from) {
            for (const [node, share] of nodes) {
              samples.push([from + (end - from) * node, v, weight * (end - from) * share]);
            }
          }
        }
        return;
      }
      const pieces = kind === faceKind.plane ? 1 : Math.max(1, Math.ceil(Math.abs(width) / (Math.PI / 2) - 1e-9));
      for (let piece = 0; piece < pieces; piece += 1) {
        for (const [node, share] of kind === faceKind.plane ? flatNodes : nodes) {
          samples.push([u0 + (width * (piece + node)) / pieces, v, (weight * width * share) / pieces]);
        }
      }
    };
    const along = (curve: TrimCurve): void => {
      if (patches) {
        const ends = stretches(curve, patches.breaks[1]);
        for (const [index, end] of ends.entries()) {
          const from = ends[index - 1];
          if (from !== undefined && end > from) {
            for (const [node, share] of nodes) {
              const [u, v, dv] = curve.at(from + (end - from) * node);
              if (dv !== 0) {
                strip(u, v, dv * share * (end - from));
              }
            }
          }
        }
        return;
      }
      for (let piece = 0; piece < curve.pieces; piece += 1) {
        for (const [node, share] of nodes) {
          const [u, v, dv] = curve.at((piece + node) / curve.pieces);
          if (dv !== 0) {
            strip(u, v, (dv * share) / curve.pieces);
          }
        }
      }
    };
    if ((flags & faceFlag.untrimmed) === 0) {
      for (let loop = firstLoop; loop < firstLoop + loopCount; loop += 1) {
        const first = part.loops[loop * recordWords.loop]!;
        const count = part.loops[loop * recordWords.loop + 1]!;
        for (let index = first; index < first + count; index += 1) {
          const curve = readTrim(part, index);
          if (!curve) {
            return undefined;
          }
          // A line on a round face may run a whole turn in `v`.
          const isWide = kind === faceKind.torus || kind === faceKind.sphere;
          along(isWide ? { ...curve, pieces: Math.max(curve.pieces, 4) } : curve);
        }
      }
    } else {
      along({ pieces: 4, at: (t) => [u1, v0 + (v1 - v0) * t, v1 - v0] });
    }
    const outward = (Math.sign(turned) || 1) * ((flags & faceFlag.reversed) === 0 ? 1 : -1);

    for (const [u, v, weight] of samples) {
      const cell = patches?.holding(u, v);
      const free = patches && cell && patchAt(part.surfaceWords, cell, { degrees: patches.degrees, at: [u, v] });
      const local = free ?? localAt(kind, p, q, [u, v]);
      if (!local) {
        return undefined;
      }
      const inPart = toPart(local.point);
      const point: Vector3 = free ? free.point : [origin[0] + inPart[0], origin[1] + inPart[1], origin[2] + inPart[2]];
      const patch = free ? cross(free.alongU, free.alongV) : cross(toPart(local.alongU), toPart(local.alongV));
      for (let k = 0; k < 3; k += 1) {
        patch[k]! *= weight * outward;
        const from = point[k]! - about[k]!;
        vector[k]! += patch[k]!;
        byAxis[k]! += from * patch[k]!;
        squares[k]! += (from * from * patch[k]!) / 2;
      }
      area += Math.sign(weight * turned) * Math.hypot(...patch);
      if (!part.moves) {
        continue;
      }
      /** Add what one unit of a word moves the boundary through here. */
      const put = (index: number, through: number): void => {
        volumeWeights[offset + index]! += through;
        for (let k = 0; k < 3; k += 1) {
          momentWeights[k]![offset + index]! += point[k]! * through;
        }
      };
      if (free) {
        for (const [index, share] of free.shares.entries()) {
          for (let k = 0; k < 3; k += 1) {
            put(cell.pole - offset + 4 * index + k, share * patch[k]!);
          }
        }
        continue;
      }
      for (let k = 0; k < 3; k += 1) {
        put(k, patch[k]!);
        put(3 + k, local.point[0] * patch[k]!);
        put(6 + k, local.point[1] * patch[k]!);
        put(9 + k, local.point[2] * patch[k]!);
      }
      if ('first' in local && local.first) {
        put(12, dot(toPart(local.first), patch));
      }
      if ('second' in local && local.second) {
        put(13, dot(toPart(local.second), patch));
      }
    }
  }

  const volume = (byAxis[0] + byAxis[1] + byAxis[2]) / 3;
  const spread = Math.max(...byAxis) - Math.min(...byAxis);
  return {
    volume,
    moment: [squares[0] + about[0] * volume, squares[1] + about[1] * volume, squares[2] + about[2] * volume],
    volumeWeights,
    momentWeights,
    gap: volume > 0 && area > 0 ? Math.max(Math.hypot(...vector) / area, spread / volume) : Number.POSITIVE_INFINITY,
  };
}
