import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';

import { describe, expect, it } from 'vitest';

import { faceFlag, faceKind } from '#constants.js';
import { curveExtent, curveInside, polynomialRange, rationalInside } from '#curve-extent.js';
import { curveBox, faceParameterBox, joinTolerance } from '#records.js';
import { cubeFaces, cubePart, partOf, sectionsOf, squareLoop, tableInput } from '#synthetic.test-support.js';
import type { CurveSpec, FaceSpec } from '#synthetic.test-support.js';
import { partWordsOf } from '#table.js';
import { readFaceTable } from '#validate.js';
import { maxArcSweep } from '#validate-records.js';
import { writeFaceTable } from '#writer.js';

const identityFrame = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1];

/** Six-axis-arm part 7 face 4's `v` range and curve 85's poles (PA-2 question 2, measured). */
const faceV0 = 14.282857;
const tangentPoles = [14.29239, 14.28202, 14.2801, 14.28669];

/** A plane face `u ∈ [0, 3]`, `v ∈ [faceV0, 20]` whose outer loop starts with `first` and closes with three lines. */
const planeFace = (first: CurveSpec, start: readonly [number, number], end: readonly [number, number]): FaceSpec => ({
  kind: faceKind.plane,
  surface: identityFrame,
  flags: faceFlag.approximatedTrims,
  box: [0, 3, faceV0, 20],
  loops: [
    [
      first,
      { type: 'line', from: end, to: [3, 20] },
      { type: 'line', from: [3, 20], to: [0, 20] },
      { type: 'line', from: [0, 20], to: start },
    ],
  ],
});

const cubic = (values: readonly number[]): FaceSpec =>
  planeFace({ type: 'bezier', poles: values.map((v, index) => [index, v]) }, [0, values[0]!], [3, values.at(-1)!]);

const rationalDip = (v: number): FaceSpec =>
  planeFace(
    {
      type: 'bezier',
      poles: [
        [0, 15],
        [1.5, v, 3],
        [3, 15],
      ],
    },
    [0, 15],
    [3, 15],
  );

const write = (faces: readonly FaceSpec[]): ReturnType<typeof writeFaceTable> =>
  writeFaceTable(tableInput([partOf('trim', sectionsOf(faces, []), { closed: false })]));

const codesOf = (result: ReturnType<typeof writeFaceTable>): string[] =>
  result.ok ? [] : result.issues.map((issue) => issue.code);

describe('curve extent (V15 tests the curve, not its control polygon; PA-2 question 2)', () => {
  it('bounds a polynomial Bézier exactly', () => {
    const [low, high] = polynomialRange(tangentPoles);
    let sampledLow = Infinity;
    for (let index = 0; index <= 10_000; index++) {
      const t = index / 10_000;
      const value =
        tangentPoles[0]! * (1 - t) ** 3 +
        3 * tangentPoles[1]! * t * (1 - t) ** 2 +
        3 * tangentPoles[2]! * t ** 2 * (1 - t) +
        tangentPoles[3]! * t ** 3;
      sampledLow = Math.min(sampledLow, value);
    }
    expect(low).toBeLessThanOrEqual(sampledLow);
    expect(sampledLow - low).toBeLessThan(1e-9);
    expect(high).toBe(14.29239);
    expect(polynomialRange([0, 1])).toEqual([0, 1]);
    expect(polynomialRange([0, 2, 0])).toEqual([0, 1]);
  });

  it("accepts six-axis-arm's tangent cubic, whose control polygon dips below the face but whose curve does not", () => {
    const written = write([cubic(tangentPoles)]);
    expect(codesOf(written)).toEqual([]);
    const read = readFaceTable(written.ok ? written.value : new Uint8Array(), {
      strict: true,
    });
    expect(read.ok).toBe(true);
    if (read.ok) {
      const words = partWordsOf(read.value, 0);
      const box = faceParameterBox(words, 0);
      const [, tolV] = joinTolerance(box);
      // The control box is outside by more than the tolerance; the curve is inside.
      expect(curveBox(words, 0)[2]).toBeLessThan(box[2] - tolV);
      expect(curveExtent(words, 0)[2]).toBeGreaterThanOrEqual(box[2]);
      // The derived loop box keeps the control box, which contains the curve (the presenter's loop-box skip).
      expect(words.loopBoxes[2]).toBeLessThanOrEqual(curveBox(words, 0)[2]);
    }
  });

  it('refuses a cubic whose curve leaves the face, naming the curve', () => {
    const written = write([cubic([14.29, 14, 14, 14.29])]);
    expect(written.ok).toBe(false);
    expect(written.issues[0]).toMatchObject({
      code: 'TABLE_TRIM_OUTSIDE_FACE',
      face: 0,
      loop: 0,
      curve: 0,
    });
  });

  it('decides a rational Bézier by subdivision: inside when only its hull leaves, refused when the curve does', () => {
    expect(codesOf(write([rationalDip(14.27)]))).toEqual([]);
    expect(codesOf(write([rationalDip(14)]))).toEqual(['TABLE_TRIM_OUTSIDE_FACE']);
  });

  it('refuses a rational piece still undecided at the depth limit, and an end point outside at once', () => {
    const box: [number, number, number, number] = [0, 3, 0, 1];
    // Tangent to the box's top from inside at t = 4/7, not a dyadic parameter: the pieces around the tangent point
    // never fit inside, so the depth limit refuses a curve that touches the boundary.
    const top = polynomialRange([0, 2, 0.5])[1];
    expect(rationalInside([0, 0, 1, 1.5, 2, 1, 3, 0.5, 1], [0, 3, 0, top])).toBe(false);
    expect(rationalInside([0, 0, 1, 1.5, 2, 1, 3, 0.5, 1], [0, 3, 0, top + 0.01])).toBe(true);
    expect(rationalInside([0, -1, 1, 1.5, 0.5, 1, 3, 0.5, 1], box)).toBe(false);
    expect(rationalInside([0, 0.5, 1, 1.5, 0.5, 1, 3, 0.5, 1], box)).toBe(true);
  });

  it('opens the closed direction of a face', () => {
    const written = write([{ ...cubic([14.29, 14, 14, 14.29]), flags: faceFlag.closedV }]);
    expect(codesOf(written)).toEqual([]);
    if (written.ok) {
      const read = readFaceTable(written.value);
      expect(read.ok && curveInside(partWordsOf(read.value, 0), 0, [-1, 4, -Infinity, Infinity])).toBe(true);
    }
  });

  it('refuses the committed trim-outside-face negative by its curves, which are lines (their extent is the curve)', () => {
    const path = join(import.meta.dirname, 'fixtures', 'corpus', 'negative', 'trim-outside-face.tft1.gz');
    const read = readFaceTable(new Uint8Array(gunzipSync(readFileSync(path))));
    expect(read.ok).toBe(false);
    const [first] = read.issues;
    expect(first).toMatchObject({
      code: 'TABLE_TRIM_OUTSIDE_FACE',
      face: 0,
      loop: 0,
    });
    expect(first?.curve).toBeTypeOf('number');
    expect(first?.message).toMatch(/^curve extent/v);
  });
});

describe('arc sweep (V10, PA-2 question 6)', () => {
  const withHole = (sweep: number): ReturnType<typeof writeFaceTable> => {
    const faces = cubeFaces();
    faces[0] = {
      ...faces[0]!,
      loops: [squareLoop(10), [{ type: 'arc', centre: [5, 5], radius: 2, start: 0, sweep }]],
    };
    return writeFaceTable(tableInput([cubePart(faces)]));
  };
  const nextUp = (value: number): number => {
    const view = new Float32Array([value]);
    new Uint32Array(view.buffer)[0]! += 1;
    return view[0]!;
  };

  it('is the f32 value of 2π', () => {
    expect(maxArcSweep).toBe(6.2831854820251465);
  });

  it.each([
    ['a full turn, fround(2π)', maxArcSweep, []],
    ['a full turn backwards', -maxArcSweep, []],
    ['one f32 step over a turn', nextUp(maxArcSweep), ['TABLE_CURVE_INVALID']],
    ['two turns backwards', -4 * Math.PI, ['TABLE_CURVE_INVALID']],
  ] as const)('%s', (_name, sweep, codes) => {
    expect(codesOf(withHole(sweep))).toEqual(codes);
  });
});
