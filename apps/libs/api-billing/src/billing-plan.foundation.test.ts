import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type Stripe from 'stripe';
import type { DatabaseService } from '@taucad/api-database';
import * as schema from '@taucad/api-database/schema';
import {
  billingOwnerBinding,
  billingStripeCustomer,
  subscription,
  subscriptionExtension,
  user,
} from '@taucad/api-database/schema';
import type { Environment } from '@taucad/api-core';
import { testUserId } from '@taucad/types/testing/user-id.fixture';
import { BillingPolicyService } from '#billing-policy.service.js';
import { BillingService } from '#billing.service.js';
import type { Plan } from '#billing.service.js';
import { CreditLedgerService } from '#credit-ledger.service.js';

/**
 * `getPlan` answers with one statement what `getEntitlements` answers with several, so the two must agree about what
 * a plan allows for every state a subscription can be in: a Git push is admitted or refused on it.
 */

const databaseUrl = process.env['BILLING_TEST_DATABASE_URL'];
if (databaseUrl === undefined) {
  throw new Error('Use the isolated billing launcher');
}
const environment = 'development';
const adminClient = postgres(databaseUrl, { max: 2, prepare: false });
// The service runs as the API does, so a missing grant fails here.
const runtimeClient = postgres(databaseUrl, { max: 2, prepare: false, connection: { role: 'tau_billing_runtime' } });
const admin = drizzle(adminClient, { schema });
const runtime = drizzle(runtimeClient, { schema });
const ledger = new CreditLedgerService({ database: runtime }, new BillingPolicyService({ database: runtime }));

const serviceIn = (billingEnvironment: string | undefined) =>
  new BillingService(
    { database: admin } as unknown as DatabaseService,
    new ConfigService<Environment, true>(Object.fromEntries([['BILLING_ENVIRONMENT', billingEnvironment]])),
    mock<Stripe>(),
  );
const billing = serviceIn(environment);

const day = 86_400_000;
const inDays = (days: number) => new Date(Date.now() + days * day);

type Subscribed = Partial<typeof subscription.$inferInsert> & {
  overrides?: Record<string, number | boolean>;
};

const createOwner = async (subscriptions: readonly Subscribed[], bound = true) => {
  const authUserId = testUserId(`plan-${randomUUID()}`);
  await admin.insert(user).values({ id: authUserId, name: 'Owner', email: `${randomUUID()}@example.test` });
  if (!bound) {
    return authUserId;
  }
  const accountId = await ledger.ensureAccountBinding({ environment, authUserId });
  const customerBindingId = randomUUID();
  await admin.insert(billingStripeCustomer).values({
    id: customerBindingId,
    accountId,
    environment,
    stripeAccountId: 'acct_fixture',
    livemode: false,
    stripeCustomerId: `cus_${customerBindingId}`,
  } as typeof billingStripeCustomer.$inferInsert);
  for (const { overrides, ...fields } of subscriptions) {
    const id = randomUUID();
    // oxlint-disable-next-line no-await-in-loop -- one account's rows, in the order the case lists them
    await admin.insert(subscription).values({
      id,
      plan: 'pro',
      status: 'active',
      accountId,
      environment,
      customerBindingId,
      stripeSubscriptionId: `sub_${id}`,
      requestId: randomUUID(),
      requestHash: 'e'.repeat(64),
      offerSnapshot: {},
      slotState: 'current',
      paidThrough: inDays(20),
      ...fields,
    } as typeof subscription.$inferInsert);
    if (overrides) {
      // oxlint-disable-next-line no-await-in-loop -- as above
      await admin.insert(subscriptionExtension).values({ subscriptionId: id, overrides });
    }
  }
  return authUserId;
};

/** The keys `Plan` leaves out: the account's own facts, which a tier alone cannot tell. */
const planOf = (entitlements: Plan): Plan => {
  const accountFacts = new Set([
    'asOf',
    'hasPaymentMethod',
    'lifecycle',
    'nextTransitionAt',
    'paymentCollectionAvailable',
    'paymentMethod',
    'trainingConsent',
  ]);
  return Object.fromEntries(Object.entries(entitlements).filter(([key]) => !accountFacts.has(key))) as Plan;
};

afterAll(async () => Promise.all([adminClient.end(), runtimeClient.end()]));

const failedRenewal = (startedDaysAgo: number): Subscribed => {
  const dunningStartedAt = inDays(-startedDaysAgo);
  return {
    status: 'past_due',
    paidThrough: dunningStartedAt,
    failedRenewalInvoiceId: 'in_failed',
    dunningStartedAt,
    graceEndsAt: new Date(dunningStartedAt.getTime() + 7 * day),
  };
};
const ended: Subscribed = { status: 'canceled', slotState: 'ended', paidThrough: inDays(-3) };

describe('getPlan', () => {
  it.each([
    { name: 'never subscribed', subscriptions: [], tier: 'free' },
    { name: 'active', subscriptions: [{}], tier: 'pro' },
    {
      name: 'canceled and still paid for',
      subscriptions: [{ status: 'canceled', cancelAtPeriodEnd: true }],
      tier: 'pro',
    },
    { name: 'ended', subscriptions: [ended], tier: 'free' },
    {
      name: 'never paid',
      subscriptions: [{ status: 'incomplete', slotState: 'pending', paidThrough: null }],
      tier: 'free',
    },
    { name: 'in grace', subscriptions: [failedRenewal(2)], tier: 'pro' },
    { name: 'past its grace', subscriptions: [failedRenewal(9)], tier: 'free' },
    { name: 'renewed after an earlier one ended', subscriptions: [ended, {}], tier: 'pro' },
    { name: 'of an unknown plan', subscriptions: [{ plan: 'legacy' }], tier: 'free' },
    { name: 'enterprise', subscriptions: [{ plan: 'enterprise' }], tier: 'enterprise' },
    {
      name: 'enterprise with its own terms, beside an ended deal with others',
      subscriptions: [
        { ...ended, plan: 'enterprise', overrides: { canSyncFiles: true, geospecConcurrentRuns: 1 } },
        { plan: 'enterprise', overrides: { canSyncFiles: false, geospecConcurrentRuns: 7, unknownTerm: 3 } },
      ],
      tier: 'enterprise',
      terms: { canSyncFiles: false, geospecConcurrentRuns: 7 },
    },
    {
      name: 'pro with terms only a deal may hold',
      subscriptions: [{ overrides: { canSyncFiles: false } }],
      tier: 'pro',
      terms: { canSyncFiles: true },
    },
  ] as ReadonlyArray<{ name: string; subscriptions: Subscribed[]; tier: string; terms?: Record<string, unknown> }>)(
    'agrees with getEntitlements about an account that is $name',
    async ({ subscriptions, tier, terms = {} }) => {
      const owner = await createOwner(subscriptions);

      const plan = await billing.getPlan(runtime, owner);

      expect(plan).toMatchObject({ tier, ...terms });
      expect(plan).not.toHaveProperty('unknownTerm');
      expect(planOf(plan)).toEqual(planOf(await billing.getEntitlements(owner)));
    },
  );

  it('grants nothing to an account with no binding, or one whose binding was revoked', async () => {
    const unbound = await createOwner([], false);
    const revoked = await createOwner([{}]);
    expect(await billing.getPlan(runtime, revoked)).toMatchObject({ tier: 'pro' });
    await admin
      .update(billingOwnerBinding)
      .set({ revokedAt: new Date() })
      .where(eq(billingOwnerBinding.authUserId, revoked));

    expect(await billing.getPlan(runtime, unbound)).toMatchObject({ tier: 'free' });
    expect(await billing.getPlan(runtime, revoked)).toMatchObject({ tier: 'free' });
  });

  it('grants nothing without a financial environment, as getEntitlements does', async () => {
    const owner = await createOwner([{}]);
    const unset = serviceIn(undefined);

    const plan = await unset.getPlan(runtime, owner);

    expect(plan).toMatchObject({ tier: 'free' });
    expect(planOf(plan)).toEqual(planOf(await unset.getEntitlements(owner)));
  });

  it('takes an expression for the owner', async () => {
    const owner = await createOwner([{}]);

    expect(
      await billing.getPlan(runtime, sql<string>`(select ${user.id} from ${user} where ${user.id} = ${owner})`),
    ).toMatchObject({ tier: 'pro' });
  });
});
