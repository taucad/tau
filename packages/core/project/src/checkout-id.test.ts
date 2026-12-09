import { describe, expect, it } from 'vitest';
import { checkoutIdSchema, treeIdSchema } from '#checkout-id.js';

describe('checkout and tree id kinds', () => {
  it('accepts the live checkout, a branch-derived checkout id and git tree ids', () => {
    expect(checkoutIdSchema.parse('live')).toBe('live');
    expect(checkoutIdSchema.parse('0123456789abcdef')).toBe('0123456789abcdef');
    expect(treeIdSchema.parse('a'.repeat(40))).toBe('a'.repeat(40));
    expect(treeIdSchema.parse('b'.repeat(64))).toBe('b'.repeat(64));
  });

  it('refuses empty, over-long and path-like values', () => {
    for (const schema of [checkoutIdSchema, treeIdSchema]) {
      expect(schema.safeParse('').success).toBe(false);
      expect(schema.safeParse('c'.repeat(65)).success).toBe(false);
      expect(schema.safeParse('a/b').success).toBe(false);
      expect(schema.safeParse('..').success).toBe(false);
    }
  });
});
