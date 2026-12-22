import { randomUUID, createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { creditOperationIdSchema } from '@taucad/project-core/credit-operation-id';
import { billingSubjectIdSchema, creditTransactionIdSchema } from '#billing-ids.js';
import { financialIdentitySchema } from '#financial-wire.js';
import { stripeEventIdSchema } from '#stripe-ids.js';
import { creditOperationIdSchema } from '@taucad/project-core/credit-operation-id';

const creditKinds = [
  ['billing subject', billingSubjectIdSchema],
  ['credit operation', creditOperationIdSchema],
  ['credit transaction', creditTransactionIdSchema],
] as const;

describe('credit ledger id kinds', () => {
  it.each(creditKinds)('admits every %s id the ledger mints', (_kind, schema) => {
    const uuid = randomUUID();
    expect(schema.parse(uuid)).toBe(uuid);
    const unfunded = `unfunded:${createHash('sha256').update('owner').digest('hex')}`;
    expect(schema.parse(unfunded)).toBe(unfunded);
  });

  it.each(creditKinds)('checks a %s id exactly as the financial identity format always did', (_kind, schema) => {
    for (const value of ['a', '.', '..', 'a.b:c_d-e', 'x'.repeat(128), '', 'x'.repeat(129), 'a/b', 'a b', 'é']) {
      expect(schema.safeParse(value).success).toBe(financialIdentitySchema.safeParse(value).success);
    }
  });
});

describe('Stripe id kinds', () => {
  it('admits any 1 to 255 characters, assuming no prefix', () => {
    for (const value of ['evt_1Nk2', 'x', 'not a stripe shape/é', 'x'.repeat(255)]) {
      expect(stripeEventIdSchema.parse(value)).toBe(value);
    }
  });

  it('refuses an empty or over-long id', () => {
    expect(stripeEventIdSchema.safeParse('').success).toBe(false);
    expect(stripeEventIdSchema.safeParse('x'.repeat(256)).success).toBe(false);
  });
});
