import { describe, expect, it } from 'vitest';
import { revisionRequestIdSchema } from '#revision-request-id.js';

describe('revisionRequestIdSchema (ID3)', () => {
  it('reads a caller-chosen id and a host-minted UUID', () => {
    expect(revisionRequestIdSchema.parse('save-1')).toBe('save-1');
    expect(revisionRequestIdSchema.parse('0f8c5e2a-3b1d-4c6e-9a7b-1d2e3f4a5b6c')).toBe(
      '0f8c5e2a-3b1d-4c6e-9a7b-1d2e3f4a5b6c',
    );
  });

  it('refuses an empty id, one over 128 characters and one with a space or a slash', () => {
    for (const value of ['', 'x'.repeat(129), 'a b', 'a/b']) {
      expect(revisionRequestIdSchema.safeParse(value).success).toBe(false);
    }
  });
});
