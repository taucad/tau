import { planPreview } from '@taucad/scalar-core';
import { describe, expect, it } from 'vitest';

import { applyOutputs } from '#apply.js';
import { readParametricArtifact } from '#artifact-read.js';
import type { TracedArtifact } from '#artifact.js';
import { tracedCubeInput } from '#artifact.test-support.js';
import { encodeParametricArtifact } from '#artifact-write.js';
import { compareOutputs } from '#compare.js';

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
    applyOutputs(arrived.table, arrived.outputs, plan);

    expect(compareOutputs({ ...artifact, values: plan.outputs }, arrived.table, options)).toMatchObject({
      differing: [],
      unattributed: false,
    });
    const off = compareOutputs({ ...artifact, values: planAt(artifact, 13).outputs }, arrived.table, options);
    expect(off.maxError).toBeCloseTo(1, 5);
    expect(off.differing.length > 0 || off.unattributed).toBe(true);
  });

  it('refuses values of another program', () => {
    const artifact = tracedCube();
    expect(() => compareOutputs({ ...artifact, values: [1] }, artifact.table, options)).toThrow(RangeError);
  });
});
