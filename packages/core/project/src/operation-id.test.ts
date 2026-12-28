import { describe, expect, it } from 'vitest';

import { generateOperationId, operationIdSchema, storedOperationIdSchema } from '#operation-id.js';

describe('operation ids', () => {
  it('should mint an id its own kind accepts', () => {
    const minted = generateOperationId();

    expect(minted).toMatch(/^op_[\dA-Za-z]{21}$/u);
    expect(operationIdSchema.parse(minted)).toBe(minted);
    expect(storedOperationIdSchema.parse(minted)).toBe(minted);
  });

  it.each([
    ['one minted under the request prefix', 'req_0123456789abcdefghijk'],
    ['a plain token', 'import-1'],
  ])('should read %s from a store and refuse it as a new id', (_case, id) => {
    expect(storedOperationIdSchema.parse(id)).toBe(id);
    expect(operationIdSchema.safeParse(id).success).toBe(false);
  });

  it.each([
    ['an empty id', ''],
    ['a path', '../op_0123456789abcdefghijk'],
    ['a name with a dot', 'op.1'],
    ['129 characters', 'o'.repeat(129)],
  ])('should refuse %s even from a store', (_case, id) => {
    expect(storedOperationIdSchema.safeParse(id).success).toBe(false);
  });
});
