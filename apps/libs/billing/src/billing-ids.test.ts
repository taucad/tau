import { randomUUID, createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { creditOperationIdSchema } from '@taucad/project-core/credit-operation-id';
import * as billingIds from '#billing-ids.js';
import { reloadConsentIdSchema, setupActionIdOf, supplierModelIdSchema } from '#billing-ids.js';
import { financialIdentitySchema } from '#financial-wire.js';
import * as ledgerIds from '#ledger-ids.js';
import * as stripeIds from '#stripe-ids.js';

/** Every kind schema a module exports, by its name. */
const kindSchemas = (module: Readonly<Record<string, unknown>>, ...besides: readonly string[]) =>
  Object.entries(module).flatMap(([name, schema]) =>
    schema instanceof z.ZodType && !besides.includes(name) ? [[name, schema] as const] : [],
  );

/** Kinds whose id is one of Tau's own rows, or a name in Tau's own policy. */
const financialKinds = [
  ...kindSchemas(billingIds, 'supplierModelIdSchema'),
  ...kindSchemas(ledgerIds, 'supplierRequestIdSchema'),
  ['creditOperationIdSchema', creditOperationIdSchema] as const,
];

describe('financial id kinds', () => {
  it.each(financialKinds)('%s admits every id the ledger mints', (_kind, schema) => {
    const uuid = randomUUID();
    expect(schema.parse(uuid)).toBe(uuid);
    const unfunded = `unfunded:${createHash('sha256').update('owner').digest('hex')}`;
    expect(schema.parse(unfunded)).toBe(unfunded);
  });

  it.each(financialKinds)('%s checks an id exactly as the financial identity format always did', (_kind, schema) => {
    for (const value of ['a', '.', '..', 'a.b:c_d-e', 'x'.repeat(128), '', 'x'.repeat(129), 'a/b', 'a b', 'é']) {
      expect(schema.safeParse(value).success).toBe(financialIdentitySchema.safeParse(value).success);
    }
  });
});

describe('supplier kinds', () => {
  it("admits a supplier's model id with namespace segments and refuses an empty segment", () => {
    for (const value of ['claude-haiku-4-5', 'zai-org/GLM-5.2', 'x'.repeat(128)]) {
      expect(supplierModelIdSchema.parse(value)).toBe(value);
    }
    for (const value of ['', '/a', 'a/', 'a//b', 'x'.repeat(129)]) {
      expect(supplierModelIdSchema.safeParse(value).success).toBe(false);
    }
  });

  it("admits any request id a supplier's header may hold, up to 256 characters", () => {
    for (const value of ['req_011CS', 'a/b c', 'x'.repeat(256)]) {
      expect(ledgerIds.supplierRequestIdSchema.parse(value)).toBe(value);
    }
    expect(ledgerIds.supplierRequestIdSchema.safeParse('x'.repeat(257)).success).toBe(false);
  });
});

it("names a card setup's action by its consent", () => {
  const consent = randomUUID();
  expect(setupActionIdOf(reloadConsentIdSchema.parse(consent))).toBe(consent);
});

describe('Stripe id kinds', () => {
  it.each(kindSchemas(stripeIds))(
    '%s admits any 1 to 255 characters, as the evidence schemas always did',
    (_, schema) => {
      const recorded = z.string().min(1).max(255);
      for (const value of ['evt_1Nk2', 'x', 'not a stripe shape/é', 'x'.repeat(255), '', 'x'.repeat(256)]) {
        expect(schema.safeParse(value).success).toBe(recorded.safeParse(value).success);
      }
    },
  );
});
