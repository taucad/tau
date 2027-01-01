import { planPreview } from '@taucad/scalar-core';
import { describe, expect, it } from 'vitest';

import { applyOutputs } from '#apply.js';
import { readParametricArtifact } from '#artifact-read.js';
import type { TracedArtifact } from '#artifact.js';
import { tracedCubeInput } from '#artifact.test-support.js';
import { encodeParametricArtifact } from '#artifact-write.js';
import { compareOutputs } from '#compare.js';
import { relisted } from '#relisted.test-support.js';
import type { FaceTable } from '#table.js';

const tracedCube = (): TracedArtifact => {
  const read = readParametricArtifact(encodeParametricArtifact(tracedCubeInput()));
  if (!read.ok || read.value.capability !== 'traced') {
    throw new Error('the traced cube does not read');
  }
  return read.value;
};
const planAt = (artifact: TracedArtifact, width: number) => {
  const plan = planPreview(artifact, { '/width': width });
  if (plan.lane !== 'program') {
    throw new Error('the cube is inside its guards');
  }
  return plan;
};
const options = { length: 1e-4, angle: 1e-6, everyWord: true };

describe('compareOutputs', () => {
  it('agrees with the table the same values were applied to, and not with one a step away', () => {
    const artifact = tracedCube();
    const arrived = tracedCube();
    const plan = planAt(artifact, 12);
    applyOutputs({ table: arrived.table, outputs: arrived.outputs, values: plan });

    expect(compareOutputs({ ...artifact, values: plan.outputs }, arrived.table, options)).toMatchObject({
      differing: [],
      unattributed: false,
    });
    const off = compareOutputs({ ...artifact, values: planAt(artifact, 13).outputs }, arrived.table, options);
    expect(off.maxError).toBeCloseTo(1, 5);
    expect(off.differing.length > 0 || off.unattributed).toBe(true);
  });

  it('agrees with a loop of the same lines that starts at another corner, and not with other lines', () => {
    const artifact = tracedCube();
    const plan = planAt(artifact, 12);
    const arrivedWith = (change: (curves: Float32Array) => void) => {
      const arrived = tracedCube();
      applyOutputs({ table: arrived.table, outputs: arrived.outputs, values: plan });
      change(arrived.table.floats(0, 'curves') as Float32Array);
      return compareOutputs({ ...artifact, values: plan.outputs }, arrived.table, options);
    };
    // The first face's loop: four lines of eight words.
    const later = (curves: Float32Array): void => {
      const loop = curves.slice(0, 32);
      for (let line = 0; line < 4; line++) {
        curves.set(loop.subarray(((line + 1) % 4) * 8 + 1, ((line + 1) % 4) * 8 + 5), line * 8 + 1);
      }
    };

    expect(arrivedWith(later)).toMatchObject({ differing: [], unattributed: false });
    // Its error counts as it does where the loop starts at the same corner.
    const near = arrivedWith((curves) => {
      later(curves);
      curves[1]! += 5e-5;
    });
    expect(near).toMatchObject({ differing: [], unattributed: false });
    expect(near.maxError).toBeCloseTo(5e-5, 6);
    const other = arrivedWith((curves) => {
      later(curves);
      curves[1]! += 1;
    });
    expect(other.differing.length > 0 || other.unattributed).toBe(true);
  });

  describe('with the faces listed another way', () => {
    const artifact = tracedCube();
    const plan = planAt(artifact, 12);
    const compareWith = (table: FaceTable, width = 12) =>
      compareOutputs({ ...artifact, values: planAt(artifact, width).outputs }, table, options);
    const arrivedAt = (change?: (table: FaceTable) => void): FaceTable => {
      const { table, outputs } = tracedCube();
      applyOutputs({ table, outputs, values: plan });
      change?.(table);
      return table;
    };

    it.each([
      ['in another order', { faces: true }],
      ['with loops from another corner, the other way round', { loops: true }],
      ['with planes turned by a quarter', { turn: Math.PI / 2 }],
      ['with planes turned by any angle', { turn: 0.7 }],
      ['with corners on straight edges', { split: true }],
      ['in all these ways', { faces: true, loops: true, turn: -2.1, split: true }],
    ] as const)('should agree %s, and still tell another width', (_, how) => {
      const arrived = relisted(arrivedAt(), how);
      expect(compareWith(arrived)).toMatchObject({ differing: [], unattributed: false });
      const other = compareWith(arrived, 12.001);
      expect(other.differing.length > 0 || other.unattributed).toBe(true);
      expect(other.relisted).toBe(false);
    });

    it('should say that the listing changed, and only then', () => {
      expect(compareWith(relisted(arrivedAt(), { faces: true })).relisted).toBe(true);
      expect(compareWith(relisted(arrivedAt(), { split: true })).relisted).toBe(true);
      expect(compareWith(arrivedAt()).relisted).toBe(false);
    });

    it('should differ where one end of an edge slid along it', () => {
      const arrived = arrivedAt((table) => {
        const curves = table.floats(0, 'curves') as Float32Array;
        // The first line's end, a tenth of the way back.
        curves[3]! += (curves[1]! - curves[3]!) / 10;
        curves[4]! += (curves[2]! - curves[4]!) / 10;
      });
      const found = compareWith(arrived);
      expect(found.differing.length > 0 || found.unattributed).toBe(true);
    });

    it('should differ where a face is listed twice and another not at all', () => {
      const arrived = arrivedAt((table) => {
        const [faces, surfaces] = [table.floats(0, 'faces'), table.floats(0, 'surfaces')] as [
          Float32Array,
          Float32Array,
        ];
        const curves = table.floats(0, 'curves') as Float32Array;
        surfaces.copyWithin(12, 0, 12);
        faces.copyWithin(16 + 7, 7, 11);
        curves.copyWithin(32, 0, 32);
      });
      const found = compareWith(arrived);
      expect(found.differing.length > 0 || found.unattributed).toBe(true);
    });
  });

  it('refuses values of another program', () => {
    const artifact = tracedCube();
    expect(() => compareOutputs({ ...artifact, values: [1] }, artifact.table, options)).toThrow(RangeError);
  });
});
