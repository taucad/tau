import { describe, expect, it } from 'vitest';

import { hostDeviceIdSchema } from '#host-device-id.js';

describe('host device ids', () => {
  it.each([
    ["a browser's UUID", '0b6f1c1e-6a4e-4a4e-9d55-0c1f3c1e2a4b'],
    ['a machine and account', 'workstation.local:sam'],
    ['an account name with a space and other letters', 'WERKSTATT:Jörg Müller'],
    ['the longest host and account names', `${'h'.repeat(253)}:${'u'.repeat(256)}`],
  ])('should accept %s', (_case, id) => {
    expect(hostDeviceIdSchema.parse(id)).toBe(id);
  });

  it.each([
    ['an empty id', '', ['too_small']],
    ['513 characters', 'd'.repeat(513), ['too_big']],
  ])('should refuse %s', (_case, id, codes) => {
    const result = hostDeviceIdSchema.safeParse(id);

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.code)).toEqual(codes);
  });
});
