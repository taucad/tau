import { describe, expect, it } from 'vitest';

import { faceFlag, faceKind } from '#constants.js';
import { computeFaceBox } from '#derived.js';
import { evaluateSurface, readSurface } from '#surface.js';
import { partOf, sectionsOf, tableInput, withWord } from '#synthetic.test-support.js';
import type { FaceSpec } from '#synthetic.test-support.js';
import { partWordsOf } from '#table.js';
import { readFaceTable } from '#validate.js';
import { roundDown } from '#words.js';
import { writeFaceTable } from '#writer.js';

/** A right-handed frame turned 35° about z, then tilted 50° about the new x, at (3, −2, 7). */
const frame = (): number[] => {
  const [a, b] = [(35 * Math.PI) / 180, (50 * Math.PI) / 180];
  const x = [Math.cos(a), Math.sin(a), 0];
  const y0 = [-Math.sin(a), Math.cos(a), 0];
  const y = y0.map((value, axis) => value * Math.cos(b) + [0, 0, 1][axis]! * Math.sin(b));
  const z = [x[1]! * y[2]! - x[2]! * y[1]!, x[2]! * y[0]! - x[0]! * y[2]!, x[0]! * y[1]! - x[1]! * y[0]!];
  return [3, -2, 7, ...x, ...y, ...z];
};

const surfaces: ReadonlyArray<readonly [string, number, readonly number[], readonly [number, number, number, number]]> =
  [
    ['cylinder', faceKind.cylinder, [30], [0.3, 2.1, 0, 10]],
    ['cone', faceKind.cone, [12, 0.4], [0.5, 4, -2, 5]],
    ['sphere', faceKind.sphere, [20], [0.2, 5, -0.5, 1.2]],
    ['torus', faceKind.torus, [25, 6], [1, 3, -2, 2.5]],
  ];

const strip = (kind: number, parameters: readonly number[], box: FaceSpec['box']): Uint8Array<ArrayBuffer> => {
  const face: FaceSpec = {
    kind,
    surface: [...frame(), ...parameters],
    flags: faceFlag.untrimmed,
    box,
    loops: [],
  };
  const written = writeFaceTable(tableInput([partOf('strip', sectionsOf([face], []), { closed: false })]));
  if (!written.ok) {
    throw new Error(written.issues.map((issue) => issue.message).join('; '));
  }
  return written.value;
};

/** The box of 401 × 401 surface samples over the face's parameter box. */
const sampledExtent = (bytes: Uint8Array<ArrayBuffer>): number[] => {
  const read = readFaceTable(bytes);
  if (!read.ok) {
    throw new Error('unreadable');
  }
  const words = partWordsOf(read.value, 0);
  const surface = readSurface(words, 0)!;
  const [u0, u1, v0, v1] = [...words.faceFloats.subarray(7, 11)] as [number, number, number, number];
  const extent = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  const steps = 400;
  for (let i = 0; i <= steps; i++) {
    for (let j = 0; j <= steps; j++) {
      const point = evaluateSurface(surface, u0 + ((u1 - u0) * i) / steps, v0 + ((v1 - v0) * j) / steps)!;
      for (let axis = 0; axis < 3; axis++) {
        extent[axis] = Math.min(extent[axis]!, point[axis]!);
        extent[axis + 3] = Math.max(extent[axis + 3]!, point[axis]!);
      }
    }
  }
  return extent;
};

describe('derived face boxes of surfaces of revolution (PA-2 question 2, W20-3)', () => {
  it.each(surfaces)(
    'bounds each part axis of a %s in a turned and tilted frame exactly',
    // oxlint-disable-next-line max-params -- One row of the table: name, kind, parameters and box.
    (_name, kind, parameters, box) => {
      const bytes = strip(kind, parameters, box);
      expect(readFaceTable(bytes, { strict: true }).issues).toEqual([]);
      const read = readFaceTable(bytes);
      const written = read.ok ? [...partWordsOf(read.value, 0).faceBoxes.subarray(0, 6)] : [];
      const extent = sampledExtent(bytes);
      for (let axis = 0; axis < 3; axis++) {
        // Contains every sample, and is no wider than the sampling step can miss (0.01 mm at these radii).
        expect(written[axis]!).toBeLessThanOrEqual(extent[axis]! + 1e-9);
        expect(written[axis + 3]!).toBeGreaterThanOrEqual(extent[axis + 3]! - 1e-9);
        expect(extent[axis]! - written[axis]!).toBeLessThan(0.01);
        expect(written[axis + 3]! - extent[axis + 3]!).toBeLessThan(0.01);
      }
    },
  );

  it("is tight on W20-3's repro: a cylinder strip whose frame is turned 45° about z", () => {
    const c = Math.SQRT1_2;
    const face: FaceSpec = {
      kind: faceKind.cylinder,
      surface: [0, 0, 0, c, c, 0, -c, c, 0, 0, 0, 1, 30],
      flags: faceFlag.untrimmed,
      box: [0, 0.5, 0, 10],
      loops: [],
    };
    const written = writeFaceTable(tableInput([partOf('strip', sectionsOf([face], []), { closed: false })]));
    expect(written.ok).toBe(true);
    if (written.ok) {
      const read = readFaceTable(written.value, { strict: true });
      const boxes = read.ok ? [...partWordsOf(read.value, 0).faceBoxes.subarray(0, 6)] : [];
      // Exact: world angle π/4 to π/4 + ½, so x from 30 cos(π/4 + ½) to 30 cos(π/4), y from 30 sin(π/4) to 30 sin(π/4 + ½).
      expect(boxes[0]).toBeCloseTo(30 * Math.cos(Math.PI / 4 + 0.5), 5);
      expect(boxes[3]).toBeCloseTo(30 * Math.SQRT1_2, 5);
      expect(boxes[1]).toBeCloseTo(30 * Math.SQRT1_2, 5);
      expect(boxes[4]).toBeCloseTo(30 * Math.sin(Math.PI / 4 + 0.5), 5);
    }
  });

  it('keeps an end on a zero of an axis exact: an identity-frame cylinder over u ∈ [−½, 0] has y max 0', () => {
    const face: FaceSpec = {
      kind: faceKind.cylinder,
      surface: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 30],
      flags: faceFlag.untrimmed,
      box: [-0.5, 0, 0, 10],
      loops: [],
    };
    const written = writeFaceTable(tableInput([partOf('strip', sectionsOf([face], []), { closed: false })]));
    expect(written.ok).toBe(true);
    if (!written.ok) {
      return;
    }
    const read = readFaceTable(written.value, { strict: true });
    expect(read.issues).toEqual([]);
    if (!read.ok) {
      return;
    }
    const words = partWordsOf(read.value, 0);
    expect(computeFaceBox(words, 0)![4]).toBe(0);
    expect(words.faceBoxes[4]).toBe(0);
    // A table written with the earlier sampling-free bound `0` stays valid under strict V8.
    expect(readFaceTable(withWord(written.value, 'faceBoxes', 0, 4, { f32: 0 }), { strict: true }).issues).toEqual([]);
  });
});

describe('strict V8 allows one f32 rounding step (PA-2)', () => {
  it('accepts a written bound rounded to nearest, one step inside the outward bound, and refuses two', () => {
    const bytes = strip(faceKind.cylinder, [30], [0.3, 2.1, 0, 10]);
    const read = readFaceTable(bytes);
    expect(read.ok).toBe(true);
    if (!read.ok) {
      return;
    }
    const words = partWordsOf(read.value, 0);
    const exact = computeFaceBox(words, 0)![3];
    const written = words.faceBoxes[3]!;
    const inside = roundDown(exact);
    expect(inside).toBeLessThan(written);
    const oneStep = withWord(bytes, 'faceBoxes', 0, 3, { f32: inside });
    expect(readFaceTable(oneStep, { strict: true }).issues).toEqual([]);
    const twoSteps = withWord(bytes, 'faceBoxes', 0, 3, {
      f32: roundDown(inside - Number.EPSILON * 64),
    });
    expect(readFaceTable(twoSteps, { strict: true }).issues.map((issue) => issue.code)).toEqual([
      'TABLE_DERIVED_INVALID',
    ]);
  });
});
