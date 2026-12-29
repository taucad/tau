/* oxlint-disable no-bitwise -- Face flags are bit fields. */
import { curveType, faceFlag, faceKind, recordWords } from '#constants.js';
import { curveHeader } from '#records.js';
import type { Vector3 } from '#surface.js';

/**
 * The integrals over the boundary of a part that its volume, its first moments and their rates come from.
 *
 * By the divergence theorem the volume is a third of the flux of the position through the boundary, and the moment
 * along an axis half the flux of that coordinate squared. By Reynolds' theorem a part's volume changes at the flux of
 * the boundary's own velocity, and its moments at that flux weighted with the position. A point `P(u, v)` of an
 * analytic face is linear in the frame words of its record, so each word has one weight, and a rate of the part is the
 * sum of the rates of its words by these weights. Where a trim curve goes does not matter: along it the faces that meet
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
 * @returns The integrals, or undefined when a face has no analytic record or a trim no form here.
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
    if (!localAt(kind, p, q, [0, 0])) {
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
      const pieces = kind === faceKind.plane ? 1 : Math.max(1, Math.ceil(Math.abs(width) / (Math.PI / 2) - 1e-9));
      for (let piece = 0; piece < pieces; piece += 1) {
        for (const [node, share] of kind === faceKind.plane ? flatNodes : nodes) {
          samples.push([u0 + (width * (piece + node)) / pieces, v, (weight * width * share) / pieces]);
        }
      }
    };
    const along = (curve: TrimCurve): void => {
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
      const local = localAt(kind, p, q, [u, v])!;
      const inPart = toPart(local.point);
      const point: Vector3 = [origin[0] + inPart[0], origin[1] + inPart[1], origin[2] + inPart[2]];
      const patch = cross(toPart(local.alongU), toPart(local.alongV));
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
      for (let k = 0; k < 3; k += 1) {
        put(k, patch[k]!);
        put(3 + k, local.point[0] * patch[k]!);
        put(6 + k, local.point[1] * patch[k]!);
        put(9 + k, local.point[2] * patch[k]!);
      }
      if (local.first) {
        put(12, dot(toPart(local.first), patch));
      }
      if (local.second) {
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
