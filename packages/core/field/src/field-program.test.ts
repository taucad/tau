import { describe, expect, it } from 'vitest';

import { fieldLimits, fieldMarchProfile } from '#field-program.js';

describe('fieldMarchProfile', () => {
  it('holds the march the live viewer runs', () => {
    expect(fieldMarchProfile).toStrictEqual({
      maxSteps: 256,
      hitDistance: 0.002,
      march: { bisections: 12, unresolved: 'surface', relaxation: 1.4, normalOffset: 0.02 },
    });
  });

  it('marches the default step cap, within the highest one', () => {
    expect(fieldMarchProfile.maxSteps).toBe(fieldLimits.defaultSteps);
    expect(fieldMarchProfile.maxSteps).toBeLessThanOrEqual(fieldLimits.maximumSteps);
  });

  it('relaxes at least 1 and below 2 safe radii, and offsets the normal taps beyond the hit distance', () => {
    expect(fieldMarchProfile.march.relaxation).toBeGreaterThanOrEqual(1);
    expect(fieldMarchProfile.march.relaxation).toBeLessThan(2);
    expect(fieldMarchProfile.march.normalOffset).toBeGreaterThan(fieldMarchProfile.hitDistance);
  });
});
