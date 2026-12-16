import { describe, expect, it } from 'vitest';

import { generateTabId, tabIdSchema } from '#tab-id.js';

/* A tab names itself `tab_` and 21 letters or digits; a sibling tab on an earlier build names itself by a UUID. */
describe('tab ids', () => {
  it('should mint an id the kind reads', () => {
    const minted = generateTabId();

    expect(minted).toMatch(/^tab_[\dA-Za-z]{21}$/u);
    expect(tabIdSchema.parse(minted)).toBe(minted);
  });

  it('should read the UUID an earlier build names its tab by', () => {
    expect(tabIdSchema.safeParse('0b6f4c1e-6f4b-4f43-9a52-6a7c3c1f2d10').success).toBe(true);
  });

  it.each([
    ['an empty id', ''],
    ['an id with a slash', 'tab/one'],
    ['an over-long id', 'a'.repeat(129)],
  ])('should refuse %s', (_case, tabId) => {
    expect(tabIdSchema.safeParse(tabId).success).toBe(false);
  });
});
