import { describe, expect, it } from 'vitest';

import { revisionVersionIdSchema } from '#revision-version-id.js';
import { newVersionId } from '#version-numbers.js';

describe('version ids', () => {
  it('should mint a fresh id its own schema accepts', () => {
    const minted = newVersionId();

    expect(revisionVersionIdSchema.parse(minted)).toBe(minted);
    expect(newVersionId()).not.toBe(minted);
  });

  it.each([
    ['nothing', ''],
    ['a tag name', 'v2'],
    ['a short id', 'a'.repeat(31)],
    ['a revision id', 'a'.repeat(40)],
    ['upper case', 'A'.repeat(32)],
  ])('should refuse %s', (_case, id) => {
    expect(revisionVersionIdSchema.safeParse(id).success).toBe(false);
  });
});
