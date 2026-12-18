/* oxlint-disable no-bitwise -- Record flags are bit fields. */
/**
 * Surface records of face-table-v1.md § 6 read into 64-bit form and evaluated: the definitions the reference
 * intersector, the derived boxes and the containment tests share. `offsetOf` faces are resolved against their base as
 * § 6 says a host does when packing.
 */

import { faceKind, none, recordWords } from '#constants.js';
import { readFrame, surfaceRecordLength } from '#records.js';
import type { Frame, PartWords } from '#records.js';

/**
 * A point or vector in part space.
 *
 * @public
 */
export type Vector3 = readonly [number, number, number];

/**
 * One Bézier patch: its box in the face's `(u, v)` and its homogeneous poles, u fastest.
 *
 * @public
 */
export type BezierPatch = Readonly<{ box: readonly [number, number, number, number]; poles: Float64Array }>;

/**
 * A surface record in 64-bit form. `offsetOf` never appears: it is resolved into its base's kind.
 *
 * @public
 */
export type Surface =
  | Readonly<{ kind: 'plane'; frame: Frame }>
  | Readonly<{ kind: 'cylinder'; frame: Frame; radius: number }>
  | Readonly<{ kind: 'cone'; frame: Frame; radius: number; semiAngle: number }>
  | Readonly<{ kind: 'sphere'; frame: Frame; radius: number }>
  | Readonly<{ kind: 'torus'; frame: Frame; major: number; minor: number }>
  | Readonly<{ kind: 'bezierSet'; degreeU: number; degreeV: number; patches: readonly BezierPatch[] }>
  | Readonly<{
      kind: 'revgen';
      frame: Frame;
      degree: number;
      pieces: number;
      offset: number;
      /** Homogeneous meridian poles `(ρ·w, ζ·w, w)`, `pieces × (degree + 1)` of them. */
      poles: Float64Array;
    }>;

/**
 * Reads the surface record of a face. Returns undefined for a kind with no record or a record that does not fit.
 *
 * @param words - The part's views.
 * @param face - The face ordinal.
 * @returns The surface in 64-bit form.
 * @public
 */
export function readSurface(words: PartWords, face: number): Surface | undefined {
  return readSurfaceAt(words, face, 0);
}

// oxlint-disable-next-line complexity -- One case a face kind.
const readSurfaceAt = (words: PartWords, face: number, depth: number): Surface | undefined => {
  const kind = words.faces[face * recordWords.face];
  const offset = words.faces[face * recordWords.face + 1] ?? none;
  if (kind === undefined || offset === none) {
    return undefined;
  }
  const length = surfaceRecordLength(kind, words.surfaces, offset);
  if (length === undefined || offset + length > words.surfaces.length) {
    return undefined;
  }
  const floats = words.surfaceFloats;
  const float = (at: number): number => floats[offset + at]!;
  const frame = readFrame(floats, offset);
  switch (kind) {
    case faceKind.plane: {
      return { kind: 'plane', frame };
    }
    case faceKind.cylinder: {
      return { kind: 'cylinder', frame, radius: float(12) };
    }
    case faceKind.cone: {
      return { kind: 'cone', frame, radius: float(12), semiAngle: float(13) };
    }
    case faceKind.sphere: {
      return { kind: 'sphere', frame, radius: float(12) };
    }
    case faceKind.torus: {
      return { kind: 'torus', frame, major: float(12), minor: float(13) };
    }
    case faceKind.bezierSet: {
      const degreeU = words.surfaces[offset + 12]!;
      const degreeV = words.surfaces[offset + 13]!;
      const count = words.surfaces[offset + 15]!;
      const poleWords = 4 * (degreeU + 1) * (degreeV + 1);
      const patches: BezierPatch[] = [];
      for (let patch = 0; patch < count; patch++) {
        const at = offset + 16 + patch * (4 + poleWords);
        patches.push({
          box: [floats[at]!, floats[at + 1]!, floats[at + 2]!, floats[at + 3]!],
          poles: Float64Array.from(floats.subarray(at + 4, at + 4 + poleWords)),
        });
      }
      return { kind: 'bezierSet', degreeU, degreeV, patches };
    }
    case faceKind.revgen: {
      const pieces = words.surfaces[offset + 12]!;
      const degree = words.surfaces[offset + 13]!;
      return {
        kind: 'revgen',
        frame,
        pieces,
        degree,
        offset: float(14),
        poles: Float64Array.from(floats.subarray(offset + 16, offset + 16 + 3 * pieces * (degree + 1))),
      };
    }
    case faceKind.offsetOf: {
      const base = words.surfaces[offset + 12]!;
      if (depth > 0 || base === face || base >= words.faces.length / recordWords.face) {
        return undefined;
      }
      const resolved = readSurfaceAt(words, base, depth + 1);
      return resolved ? offsetSurface(resolved, float(13)) : undefined;
    }
    default: {
      return undefined;
    }
  }
};

/**
 * Resolves an `offsetOf` record against its base (face-table-v1.md § 6): a plane moves along `z`, a cylinder or sphere
 * adds to its radius, a torus to its minor radius, a `revgen` to its offset. Other bases have no offset form.
 *
 * @param base - The base surface.
 * @param distance - The signed offset distance.
 * @returns The offset surface, or undefined for a base kind without one.
 */
export function offsetSurface(base: Surface, distance: number): Surface | undefined {
  switch (base.kind) {
    case 'plane': {
      const { origin, z } = base.frame;
      return {
        kind: 'plane',
        frame: {
          ...base.frame,
          origin: [origin[0] + distance * z[0], origin[1] + distance * z[1], origin[2] + distance * z[2]],
        },
      };
    }
    case 'cylinder':
    case 'sphere': {
      return { ...base, radius: base.radius + distance };
    }
    case 'torus': {
      return { ...base, minor: base.minor + distance };
    }
    case 'revgen': {
      return { ...base, offset: base.offset + distance };
    }
    default: {
      return undefined;
    }
  }
}

/**
 * Maps local frame coordinates to part space.
 *
 * @param frame - The frame.
 * @param x - Along the frame's `x`.
 * @param y - Along the frame's `y`.
 * @param z - Along the frame's `z`.
 * @returns The point in part space.
 */
// oxlint-disable-next-line max-params -- A frame and the three local coordinates.
export function fromFrame(frame: Frame, x: number, y: number, z: number): Vector3 {
  const { origin, x: ax, y: ay, z: az } = frame;
  return [
    origin[0] + ax[0] * x + ay[0] * y + az[0] * z,
    origin[1] + ax[1] * x + ay[1] * y + az[1] * z,
    origin[2] + ax[2] * x + ay[2] * y + az[2] * z,
  ];
}

/**
 * Binomial-weighted Bernstein basis of degree `degree` at `t`.
 *
 * @param degree - The degree.
 * @param t - The parameter in `[0, 1]`.
 * @returns `degree + 1` basis values.
 */
export function bernstein(degree: number, t: number): number[] {
  const values: number[] = [];
  let binomial = 1;
  for (let index = 0; index <= degree; index++) {
    values.push(binomial * t ** index * (1 - t) ** (degree - index));
    binomial = (binomial * (degree - index)) / (index + 1);
  }
  return values;
}

/**
 * A rational Bézier patch at local parameters `(s, r)` in `[0, 1]²`.
 *
 * @param degreeU - Degree in `u`.
 * @param degreeV - Degree in `v`.
 * @param poles - Homogeneous poles `(x·w, y·w, z·w, w)`, u fastest.
 * @param s - Local `u`.
 * @param r - Local `v`.
 * @returns The point.
 */
// oxlint-disable-next-line max-params -- Two degrees, the poles and a parameter pair.
export function evaluatePatch(degreeU: number, degreeV: number, poles: Float64Array, s: number, r: number): Vector3 {
  const basisU = bernstein(degreeU, s);
  const basisV = bernstein(degreeV, r);
  let x = 0;
  let y = 0;
  let z = 0;
  let w = 0;
  for (let j = 0; j <= degreeV; j++) {
    for (let index = 0; index <= degreeU; index++) {
      const weight = basisU[index]! * basisV[j]!;
      const at = (index + j * (degreeU + 1)) * 4;
      x += weight * poles[at]!;
      y += weight * poles[at + 1]!;
      z += weight * poles[at + 2]!;
      w += weight * poles[at + 3]!;
    }
  }
  return [x / w, y / w, z / w];
}

/**
 * The meridian of a `revgen` record at `s ∈ [0, 1]`, offset along its right normal: `(ρ', ζ')`.
 *
 * @param surface - The `revgen` surface.
 * @param s - The meridian parameter, spread uniformly over the pieces.
 * @returns `[ρ', ζ']`.
 */
export function revgenMeridian(surface: Extract<Surface, { kind: 'revgen' }>, s: number): [number, number] {
  const { pieces, degree, poles, offset } = surface;
  const scaled = Math.min(Math.max(s, 0), 1) * pieces;
  const piece = Math.min(Math.floor(scaled), pieces - 1);
  const t = scaled - piece;
  const at = (k: number): [number, number, number] => {
    const base = (piece * (degree + 1) + k) * 3;
    return [poles[base]!, poles[base + 1]!, poles[base + 2]!];
  };
  // Value and derivative of the homogeneous curve (de Casteljau would do; the Bernstein form is enough here).
  const basis = bernstein(degree, t);
  const derivative = degree > 0 ? bernstein(degree - 1, t) : [];
  let rho = 0;
  let zeta = 0;
  let weight = 0;
  let dRho = 0;
  let dZeta = 0;
  let dWeight = 0;
  for (let k = 0; k <= degree; k++) {
    const [a, b, c] = at(k);
    rho += basis[k]! * a;
    zeta += basis[k]! * b;
    weight += basis[k]! * c;
  }
  for (let k = 0; k < degree; k++) {
    const [a0, b0, c0] = at(k);
    const [a1, b1, c1] = at(k + 1);
    dRho += degree * derivative[k]! * (a1 - a0);
    dZeta += degree * derivative[k]! * (b1 - b0);
    dWeight += degree * derivative[k]! * (c1 - c0);
  }
  const pointRho = rho / weight;
  const pointZeta = zeta / weight;
  if (offset === 0) {
    return [pointRho, pointZeta];
  }
  const tangentRho = (dRho - pointRho * dWeight) / weight;
  const tangentZeta = (dZeta - pointZeta * dWeight) / weight;
  const length = Math.hypot(tangentRho, tangentZeta) || 1;
  // The right normal n = (T.y, −T.x) of face-table-v1.md § 6.
  return [pointRho + (offset * tangentZeta) / length, pointZeta - (offset * tangentRho) / length];
}

/**
 * Evaluates a surface at face parameters `(u, v)`. A Bézier set evaluates the patch whose box holds `(u, v)`.
 *
 * @param surface - The surface.
 * @param u - The face's `u`.
 * @param v - The face's `v`.
 * @returns The point, or undefined when no patch holds `(u, v)`.
 * @public
 */
export function evaluateSurface(surface: Surface, u: number, v: number): Vector3 | undefined {
  switch (surface.kind) {
    case 'plane': {
      return fromFrame(surface.frame, u, v, 0);
    }
    case 'cylinder': {
      return fromFrame(surface.frame, surface.radius * Math.cos(u), surface.radius * Math.sin(u), v);
    }
    case 'cone': {
      const rho = surface.radius + v * Math.sin(surface.semiAngle);
      return fromFrame(surface.frame, rho * Math.cos(u), rho * Math.sin(u), v * Math.cos(surface.semiAngle));
    }
    case 'sphere': {
      const rho = surface.radius * Math.cos(v);
      return fromFrame(surface.frame, rho * Math.cos(u), rho * Math.sin(u), surface.radius * Math.sin(v));
    }
    case 'torus': {
      const rho = surface.major + surface.minor * Math.cos(v);
      return fromFrame(surface.frame, rho * Math.cos(u), rho * Math.sin(u), surface.minor * Math.sin(v));
    }
    case 'revgen': {
      const [rho, zeta] = revgenMeridian(surface, v);
      return fromFrame(surface.frame, rho * Math.cos(u), rho * Math.sin(u), zeta);
    }
    case 'bezierSet': {
      for (const patch of surface.patches) {
        const [u0, u1, v0, v1] = patch.box;
        const slackU = 1e-9 * Math.max(1, Math.abs(u1 - u0));
        const slackV = 1e-9 * Math.max(1, Math.abs(v1 - v0));
        if (u >= u0 - slackU && u <= u1 + slackU && v >= v0 - slackV && v <= v1 + slackV) {
          const s = u1 === u0 ? 0 : (u - u0) / (u1 - u0);
          const r = v1 === v0 ? 0 : (v - v0) / (v1 - v0);
          return evaluatePatch(surface.degreeU, surface.degreeV, patch.poles, s, r);
        }
      }
      return undefined;
    }
  }
}
