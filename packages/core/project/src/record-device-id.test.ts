import { describe, expect, it } from 'vitest';

import { recordDeviceIdSchema } from '#record-device-id.js';

describe('record device ids', () => {
  /* Exactly what every build has read from `.git/ops-devices.json`: any lower-case UUID, whatever its version. */
  it.each([
    ['a v4 UUID', '22222222-2222-4222-8222-222222222222'],
    ['a UUID of no version', '00000000-0000-0000-0000-000000000001'],
  ])('should accept %s', (_case, id) => {
    expect(recordDeviceIdSchema.parse(id)).toBe(id);
  });

  it.each([
    ['an empty id', ''],
    ['an upper-case UUID', '0B6F1C1E-6A4E-4A4E-9D55-0C1F3C1E2A4B'],
    ['a host name', 'workstation:sam'],
    ['a path', '../22222222-2222-4222-8222-222222222222'],
    ['a UUID with a suffix', '22222222-2222-4222-8222-222222222222.jsonl'],
  ])('should refuse %s', (_case, id) => {
    const result = recordDeviceIdSchema.safeParse(id);

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.message)).toContain(
      'Expected a record device id: a UUID in lower case.',
    );
  });
});
