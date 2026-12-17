import { describe, expect, it } from 'vitest';
import { fieldMarchProfile } from '@taucad/field-core';

import { fieldBisections, fieldRelaxation } from '#graphics/three/materials/field-trace.js';
import { fieldPresenterDefaults } from '#graphics/three/materials/field-presenter.node.js';

describe('fieldMarchProfile', () => {
  it('should match the trace constants, so the viewer and a capture march alike', () => {
    expect(fieldBisections).toBe(fieldMarchProfile.march.bisections);
    expect(fieldRelaxation).toBe(fieldMarchProfile.march.relaxation);
  });

  it('should give the presenter its hit distance, normal offset and step cap', () => {
    expect(fieldPresenterDefaults).toStrictEqual({
      maxSteps: fieldMarchProfile.maxSteps,
      hitEpsilon: fieldMarchProfile.hitDistance,
      normalEpsilon: fieldMarchProfile.march.normalOffset,
    });
  });
});
