import { describe, expect, it } from 'vitest';

import { pairedDeviceIdSchema } from '#paired-device-id.js';

describe('paired device ids', () => {
  it.each([
    ['an id the API mints', 'agent_0123456789abcdef0123456789abcdef'],
    ['an id an older credential may hold', 'check-device'],
  ])('should accept %s', (_case, id) => {
    expect(pairedDeviceIdSchema.parse(id)).toBe(id);
  });

  it.each([
    ['an empty id', '', ['too_small']],
    ['257 characters', 'd'.repeat(257), ['too_big']],
  ])('should refuse %s', (_case, id, codes) => {
    const result = pairedDeviceIdSchema.safeParse(id);

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.code)).toEqual(codes);
  });
});
