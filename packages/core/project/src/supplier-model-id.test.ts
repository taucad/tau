import { describe, expect, it } from 'vitest';

import { supplierModelIdSchema } from '#supplier-model-id.js';

/* A supplier names its models in whatever shape it chooses; only an empty or over-long name is refused. */
describe('supplier model ids', () => {
  it.each([
    ['a plain name', 'model-4-mini'],
    ['a routed name', 'vendor/model:free'],
    ['a versioned resource name', 'projects/p/locations/l/publishers/v/models/m@20260101'],
    ['a name with a space', 'Local model'],
    ['256 characters', 'm'.repeat(256)],
  ])('should accept %s', (_case, modelId) => {
    expect(supplierModelIdSchema.parse(modelId)).toBe(modelId);
  });

  it.each([
    ['an empty name', '', ['too_small']],
    ['257 characters', 'm'.repeat(257), ['too_big']],
  ])('should refuse %s', (_case, modelId, codes) => {
    const result = supplierModelIdSchema.safeParse(modelId);

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.code)).toEqual(codes);
  });
});
