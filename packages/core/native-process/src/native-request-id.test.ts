import { describe, expect, it } from 'vitest';
import { nativeRequestIdSchema } from '#native-request-id.js';

describe('nativeRequestIdSchema', () => {
  it('admits what a session mints and what a worker may echo, up to 256 characters', () => {
    for (const id of ['1', '2:17', 'a request/é', 'x'.repeat(256)]) {
      expect(nativeRequestIdSchema.parse(id)).toBe(id);
    }
  });

  it('refuses an empty id and one over 256 characters', () => {
    expect(nativeRequestIdSchema.safeParse('').success).toBe(false);
    expect(nativeRequestIdSchema.safeParse('x'.repeat(257)).success).toBe(false);
  });
});
