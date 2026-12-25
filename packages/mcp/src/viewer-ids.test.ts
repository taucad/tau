import { createHash, randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { viewerCaptureIdSchema, viewerModelIdSchema } from '#viewer-ids.js';

describe('the ids of the viewer page protocol', () => {
  it('should take the ids a server mints', () => {
    const modelId = createHash('sha256').update('plate.glb').digest('base64url').slice(0, 22);
    const captureId = randomUUID();

    expect(viewerModelIdSchema.parse(modelId)).toBe(modelId);
    expect(viewerCaptureIdSchema.parse(captureId)).toBe(captureId);
  });

  it.each(Object.entries({ viewerModelIdSchema, viewerCaptureIdSchema }))(
    'should bound %s to 64 characters',
    (_name, schema) => {
      expect(schema.safeParse('x'.repeat(64)).success).toBe(true);
      expect(schema.safeParse('x'.repeat(65)).success).toBe(false);
      expect(schema.safeParse('').success).toBe(false);
    },
  );

  it('should tell a client no more than the bounds in a tool’s input schema', () => {
    expect(z.toJSONSchema(viewerModelIdSchema)).toMatchObject({ type: 'string', minLength: 1, maxLength: 64 });
    expect(z.toJSONSchema(viewerModelIdSchema)).not.toHaveProperty('pattern');
  });
});
