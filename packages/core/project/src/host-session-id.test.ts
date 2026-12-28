import { describe, expect, it } from 'vitest';

import { hostSessionIdSchema } from '#host-session-id.js';

describe('host session ids', () => {
  it.each([
    ['an id the API mints', 'as_0123456789abcdef0123456789abcdef'],
    ['an id another API may mint', 'session-1'],
  ])('should accept %s', (_case, id) => {
    expect(hostSessionIdSchema.parse(id)).toBe(id);
  });

  it.each([
    ['an empty id', '', ['too_small']],
    ['257 characters', 'd'.repeat(257), ['too_big']],
  ])('should refuse %s', (_case, id, codes) => {
    const result = hostSessionIdSchema.safeParse(id);

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.code)).toEqual(codes);
  });
});
