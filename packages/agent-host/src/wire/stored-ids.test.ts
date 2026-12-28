import { describe, expect, it } from 'vitest';

import { v1RequestSchema } from '#channel/wire-v1.js';
import { testChatId, testRunId } from '#test/wire-ids.fixture.js';
import { agentWorkerIdSchema, interruptIdSchema, segmentDeviceIdSchema } from '#wire/ids.js';
import {
  legacyStoredIdSchema,
  storedChatIdSchema,
  storedCheckoutIdSchema,
  storedCommandIdSchema,
  storedCreditOperationIdSchema,
  storedModelRouteIdSchema,
  storedProjectIdSchema,
  storedRevisionIdSchema,
  storedRunIdSchema,
  storedTreeIdSchema,
  storedTurnIdSchema,
} from '#wire/stored-ids.js';

const storedSchemas = {
  storedChatIdSchema,
  storedCheckoutIdSchema,
  storedCommandIdSchema,
  storedCreditOperationIdSchema,
  storedModelRouteIdSchema,
  storedProjectIdSchema,
  storedRevisionIdSchema,
  storedRunIdSchema,
  storedTreeIdSchema,
  storedTurnIdSchema,
};

describe('stored ids', () => {
  it.each(Object.entries(storedSchemas))(
    'should read any text that is not empty with %s, and never change it',
    (_name, schema) => {
      for (const text of ['x', ' padded ', 'req_0123456789abcdefABCDE', 'an id\nof two lines', 'é'.repeat(5000)]) {
        expect(schema.parse(text)).toBe(text);
      }
      expect(schema.safeParse('').success).toBe(false);
      expect(schema.safeParse(undefined).success).toBe(false);
    },
  );

  it('should read a current run id as one', () => {
    const runId = testRunId('run-1');

    expect(storedRunIdSchema.parse(runId)).toBe(runId);
  });
});

/* The ids below reach this build from other builds, other tabs and external agents: none is refused for its length. */
describe('ids other parties choose', () => {
  it.each(Object.entries({ interruptIdSchema, agentWorkerIdSchema, legacyStoredIdSchema }))(
    'should bound %s by nothing but being text',
    (_name, schema) => {
      expect(schema.parse('ü /\n'.repeat(5000))).toBe('ü /\n'.repeat(5000));
      expect(schema.safeParse('').success).toBe(false);
    },
  );

  it('should read a record device and a host device as the device of a segment', () => {
    for (const device of [
      'dev_0123456789abcdefABCDE',
      'build-box:ada',
      'Ada’s MacBook Pro.local:ada lovelace',
      'x'.repeat(249),
    ]) {
      expect(segmentDeviceIdSchema.parse(device)).toBe(device);
    }
  });

  it('should take a request of a v1 client that names a run of its own', () => {
    const request = { chatId: testChatId('chat-1'), type: 'cancel', runId: '9b2c7a2e-5c1d-4f5e-8a5b-0c3d2e1f4a6b' };

    expect(v1RequestSchema.parse(request)).toStrictEqual(request);
  });
});
