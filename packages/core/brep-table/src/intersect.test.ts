import { describe, expect, it } from 'vitest';

import { posedTransform } from '#corpus.test-support.js';
import { identityTransform } from '#input.js';
import { intersectRay } from '#intersect.js';
import {
  booleansInput,
  cubeFaces,
  cubePart,
  encode,
  spherePart,
  squareLoop,
  tableInput,
} from '#synthetic.test-support.js';
import type { CurveSpec } from '#synthetic.test-support.js';
import type { FaceTable } from '#table.js';
import { readFaceTable } from '#validate.js';
import type { FaceTableInput } from '#input.js';

const tableOf = (input: FaceTableInput): FaceTable => {
  const read = readFaceTable(encode(input), { strict: true });
  if (!read.ok) {
    throw new Error(read.issues.map((issue) => issue.message).join('; '));
  }
  return read.value;
};

const down = [0, 0, -1] as const;

describe('intersectRay', () => {
  it('hits the top face of the cube at its face parameters', () => {
    const hit = intersectRay(tableOf(tableInput()), [5, 3, 50], down);
    expect(hit).toMatchObject({ instance: 0, part: 0, face: 1 });
    expect(hit?.t).toBeCloseTo(40, 9);
    expect(hit?.u).toBeCloseTo(5, 9);
    expect(hit?.v).toBeCloseTo(3, 9);
  });

  it('reports a miss outside the trim and beyond tMax', () => {
    const table = tableOf(tableInput());
    expect(intersectRay(table, [15, 5, 50], down)).toBeUndefined();
    expect(intersectRay(table, [5, 5, 50], down, { tMax: 39 })).toBeUndefined();
  });

  it('passes through an inner loop to the face behind it', () => {
    const faces = cubeFaces();
    const hole: CurveSpec[] = squareLoop(2).map((curve) =>
      curve.type === 'line'
        ? {
            ...curve,
            from: [curve.from[0] + 4, curve.from[1] + 4],
            to: [curve.to[0] + 4, curve.to[1] + 4],
          }
        : curve,
    );
    faces[1] = {
      ...faces[1]!,
      loops: [
        squareLoop(10),
        hole
          .toReversed()
          .map((curve) => (curve.type === 'line' ? { ...curve, from: curve.to, to: curve.from } : curve)),
      ],
    };
    const table = tableOf(tableInput([cubePart(faces)]));
    const hit = intersectRay(table, [5, 5, 50], down);
    expect(hit).toMatchObject({ face: 0 });
    expect(hit?.t).toBeCloseTo(50, 9);
    expect(intersectRay(table, [3, 5, 50], down)).toMatchObject({ face: 1 });
  });

  it('maps a ray into a posed instance', () => {
    const table = tableOf(
      tableInput([cubePart()], {
        instances: [
          { part: 0, transform: identityTransform },
          { part: 0, transform: posedTransform },
        ],
      }),
    );
    const hit = intersectRay(table, [25, 3, 50], down);
    expect(hit).toMatchObject({ instance: 1, part: 0, face: 1 });
    expect(hit?.point[0]).toBeCloseTo(25, 5);
    expect(hit?.point[1]).toBeCloseTo(3, 5);
    expect(hit?.point[2]).toBeCloseTo(10, 5);
    // Part point (3, 5, 10): the instance turned x into y.
    expect(hit?.u).toBeCloseTo(3, 5);
    expect(hit?.v).toBeCloseTo(5, 5);
    const side = intersectRay(table, [25, -50, 5], [0, 1, 0]);
    expect(side).toMatchObject({ instance: 1, face: 4 });
    expect(side?.t).toBeCloseTo(50, 5);
  });

  it('hits an untrimmed sphere over its whole parameter box', () => {
    const table = tableOf(tableInput([spherePart()]));
    for (const direction of [down, [0, 0, 1], [1, 0, 0], [-0.6, 0.8, 0]] as const) {
      const origin = direction.map((value) => -value * 50) as [number, number, number];
      const hit = intersectRay(table, origin, direction);
      expect(hit?.t).toBeCloseTo(45, 6);
      expect(Math.hypot(...hit!.point)).toBeCloseTo(5, 6);
    }
  });

  it('skips hidden instances unless asked, and never draws operands on their own', () => {
    const hidden = tableOf(
      tableInput([cubePart()], {
        instances: [{ part: 0, transform: identityTransform, hidden: true }],
      }),
    );
    expect(intersectRay(hidden, [5, 5, 50], down)).toBeUndefined();
    expect(intersectRay(hidden, [5, 5, 50], down, { includeHidden: true })).toMatchObject({ instance: 0 });
    const booleans = tableOf(booleansInput());
    // The sphere operand (radius 5) sits at (10, 10, 10); only the result cube (instance 0) is drawn at rest.
    // (10, 10) itself is the cube's corner, a trim boundary, so the rays stay off it.
    expect(intersectRay(booleans, [5, 5, 50], down)).toMatchObject({
      instance: 0,
      face: 1,
    });
    expect(intersectRay(booleans, [12, 12, 50], down)).toBeUndefined();
    expect(intersectRay(booleans, [14, 10, 50], down)).toBeUndefined();
    expect(intersectRay(booleans, [12, 12, 50], down, { includeHidden: true })).toBeUndefined();
  });
});
