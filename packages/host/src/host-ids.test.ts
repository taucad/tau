import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { acpRequestIdSchema, hostReleaseIdSchema, runtimeChildRequestIdSchema } from '#host-ids.js';

describe('the ids a host mints for its own wires', () => {
  it.each(Object.entries({ acpRequestIdSchema, hostReleaseIdSchema, runtimeChildRequestIdSchema }))(
    'should take every shape a mint of %s has, up to 1024 characters',
    (_name, schema) => {
      for (const id of [
        'run_0123456789abcdefABCDE:1',
        `close:${randomUUID()}`,
        'probe-0',
        'agent-host-release-3',
        'verify-1',
        '1',
        'x'.repeat(1024),
      ]) {
        expect(schema.parse(id)).toBe(id);
      }
      expect(schema.safeParse('').success).toBe(false);
      expect(schema.safeParse('x'.repeat(1025)).success).toBe(false);
    },
  );
});
