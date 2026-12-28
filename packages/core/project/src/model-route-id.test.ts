import { describe, expect, it } from 'vitest';

import { modelRouteIdSchema } from '#model-route-id.js';

/* A local provider names its models in whatever shape it chooses; only an empty or over-long name is refused. */
describe('model route ids', () => {
  it.each([
    ['a plain name', 'model-4-mini'],
    ['a routed name', 'vendor/model:free'],
    ['a versioned resource name', 'projects/p/locations/l/publishers/v/models/m@20260101'],
    ['a name with a space', 'Local model'],
    ['256 characters', 'm'.repeat(256)],
  ])('should accept %s', (_case, modelId) => {
    expect(modelRouteIdSchema.parse(modelId)).toBe(modelId);
  });

  it.each([
    ['an empty name', '', ['too_small']],
    ['257 characters', 'm'.repeat(257), ['too_big']],
  ])('should refuse %s', (_case, modelId, codes) => {
    const result = modelRouteIdSchema.safeParse(modelId);

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.code)).toEqual(codes);
  });
});
