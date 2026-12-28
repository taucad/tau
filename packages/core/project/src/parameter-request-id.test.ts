import { describe, expect, it } from 'vitest';

import { parameterRequestIdSchema } from '#parameter-request-id.js';

/* The proposer chooses the id, so chat history holds it in every shape; only an empty or over-long one is refused. */
describe('parameter request ids', () => {
  it.each([
    ['a word', 'agent:1'],
    ['an id with a path', 'set wall/thickness #2'],
    ['256 characters', 'r'.repeat(256)],
  ])('should accept %s', (_case, requestId) => {
    expect(parameterRequestIdSchema.parse(requestId)).toBe(requestId);
  });

  it.each([
    ['an empty id', '', ['too_small']],
    ['257 characters', 'r'.repeat(257), ['too_big']],
  ])('should refuse %s', (_case, requestId, codes) => {
    const result = parameterRequestIdSchema.safeParse(requestId);

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.code)).toEqual(codes);
  });
});
