import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { creditOperationIdSchema } from '@taucad/project-core/credit-operation-id';
import { optionalRecordedBillingId, recordedBillingId, recordedBillingIdOf } from '#recorded-billing-id.js';

/** Shapes no build writes, which a restored or a hand-corrected row could hold. */
const olderShapes = ['a/b', 'with space', 'é', 'x'.repeat(4096)];

describe('recordedBillingId', () => {
  it('reads an id of the kind as that kind', () => {
    const uuid = randomUUID();
    expect(recordedBillingId(creditOperationIdSchema, uuid)).toBe(creditOperationIdSchema.parse(uuid));
  });

  it.each(olderShapes)('keeps an id of another shape as it is: %j', (value) => {
    expect(creditOperationIdSchema.safeParse(value).success).toBe(false);
    expect(recordedBillingId(creditOperationIdSchema, value)).toBe(value);
  });

  it('never throws, not even for an empty column', () => {
    expect(recordedBillingId(creditOperationIdSchema, '')).toBe('');
  });

  it('reads no id as none', () => {
    const columns = z.array(z.string().nullish()).parse(JSON.parse('[null, "a/b"]'));
    expect(columns.map((value) => optionalRecordedBillingId(creditOperationIdSchema, value))).toEqual([
      undefined,
      'a/b',
    ]);
    expect(optionalRecordedBillingId(creditOperationIdSchema, undefined)).toBeUndefined();
  });
});

describe('recordedBillingIdOf', () => {
  const rowSchema = z.object({ operationId: recordedBillingIdOf(creditOperationIdSchema), atoms: z.string() });

  it.each([...olderShapes, '', 'unfunded:abc'])('reads, writes and reads again a row that holds %j', (operationId) => {
    const row = { operationId, atoms: '42' };
    const saved = JSON.stringify(rowSchema.parse(row));
    expect(rowSchema.parse(JSON.parse(saved))).toEqual(row);
  });
});
