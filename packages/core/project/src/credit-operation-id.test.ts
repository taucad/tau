import { describe, expect, it } from 'vitest';

import { creditOperationIdSchema } from '#credit-operation-id.js';

describe('credit operation ids', () => {
  it.each([
    ['the UUID the API mints', '0b9d0a3e-6f0a-4a55-9b0f-0d6f3f5b7c11'],
    ['any id the financial wires have accepted', 'op:1_a.b'],
    ['128 characters', 'a'.repeat(128)],
  ])('should accept %s', (_case, id) => {
    expect(creditOperationIdSchema.parse(id)).toBe(id);
  });

  it.each([
    ['an empty id', '', ['too_small', 'invalid_format']],
    ['129 characters', 'a'.repeat(129), ['too_big']],
    ['a character outside the alphabet', 'op/1', ['invalid_format']],
  ])('should refuse %s', (_case, id, codes) => {
    const result = creditOperationIdSchema.safeParse(id);

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.code)).toEqual(codes);
  });
});
