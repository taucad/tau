import { describe, expect, it } from 'vitest';

import { modelAttemptIdSchema } from '#model-attempt-id.js';

describe('model attempt ids', () => {
  it.each(['run_abcdefghijklmnopqrstu:1:0', 'a', 'a'.repeat(128)])('should accept %s', (id) => {
    expect(modelAttemptIdSchema.parse(id)).toBe(id);
  });

  it.each(['', 'a'.repeat(129), 'run/1', 'run 1'])('should refuse %j', (id) => {
    expect(modelAttemptIdSchema.safeParse(id).success).toBe(false);
  });
});
