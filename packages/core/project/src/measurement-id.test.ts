import { describe, expect, it } from 'vitest';

import { measurementIdSchema } from '#measurement-id.js';

describe('measurement ids', () => {
  it.each([
    ['one the viewer mints', 'meas_0123456789abcdefghijk'],
    ['a nanoid an older record holds', 'V1StGXR8_Z5jdHi6B-myT'],
    ['one an agent chose', 'hole spacing'],
  ])('should accept %s', (_case, id) => {
    expect(measurementIdSchema.parse(id)).toBe(id);
  });

  it.each([
    ['an empty id', '', ['too_small']],
    ['65 characters', 'm'.repeat(65), ['too_big']],
  ])('should refuse %s', (_case, id, codes) => {
    const result = measurementIdSchema.safeParse(id);

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.code)).toEqual(codes);
  });
});
