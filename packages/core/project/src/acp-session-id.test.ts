import { describe, expect, it } from 'vitest';

import { acpSessionIdSchema } from '#acp-session-id.js';

/* An external agent mints its session id in whatever shape it chooses; only an empty or over-long one is refused. */
describe('ACP session ids', () => {
  it.each([
    ['a UUID', '0b6f1c1e-6a4e-4a4e-9d55-0c1f3c1e2a4b'],
    ['a short token', 'sess-1'],
    ['an id with a slash and a space', 'thread/abc def'],
    ['1024 characters', 's'.repeat(1024)],
  ])('should accept %s', (_case, sessionId) => {
    expect(acpSessionIdSchema.parse(sessionId)).toBe(sessionId);
  });

  it.each([
    ['an empty id', '', ['too_small']],
    ['1025 characters', 's'.repeat(1025), ['too_big']],
  ])('should refuse %s', (_case, sessionId, codes) => {
    const result = acpSessionIdSchema.safeParse(sessionId);

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.code)).toEqual(codes);
  });
});
