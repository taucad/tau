import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from '@taucad/api-database/schema';
import { exampleId } from '@taucad/ids/testing';
import { stripeAccountIdSchema } from '@taucad/billing/stripe-ids';
import { createOperationsGaugeSource } from '#cli/billing-command.operations.js';
import { runBillingLifecycleCommand } from '#billing-lifecycle.command.js';
import { createBillingStripeClient } from '#billing-stripe.js';

const databaseUrl = process.env['BILLING_TEST_DATABASE_URL'];
if (databaseUrl === undefined || process.env['BILLING_TEST_OWNED'] === undefined) {
  throw new Error('Use isolated billing launcher');
}
const adminClient = postgres(databaseUrl, { max: 2, prepare: false });
// The lifecycle command runs as the billing runtime role, so its grants are what these operations may write.
const runtimeClient = postgres(databaseUrl, { max: 2, prepare: false, connection: { role: 'tau_billing_runtime' } });
const database = drizzle(adminClient, { schema });
const runtimeDatabase = drizzle(runtimeClient, { schema });
afterAll(async () => Promise.all([adminClient.end(), runtimeClient.end()]));

const scope = {
  environment: 'staging',
  stripeAccountId: exampleId(stripeAccountIdSchema, `acct_sources_${randomUUID()}`),
  livemode: false,
} as const;
const hour = 60 * 60 * 1000;

const lifecycle = async (request: Record<string, unknown>) =>
  runBillingLifecycleCommand({
    database: { database: runtimeDatabase },
    sourceStripe: createBillingStripeClient({ secretKey: 'rk_test_unconfigured' }),
    ...scope,
    request: { environment: scope.environment, ...request },
  });

/** One queued source with one undelivered event Stripe sent `ageHours` ago. */
const queuedSource = async (input: {
  readonly sourceType: string;
  readonly state: string;
  readonly outcome?: string;
  readonly ageHours: number;
}) => {
  const id = randomUUID();
  const sourceId = `${input.sourceType.slice(0, 3)}_${randomUUID().replaceAll('-', '')}`;
  await database.insert(schema.billingStripeSource).values({
    ...scope,
    id,
    sourceType: input.sourceType,
    sourceId,
    state: input.state,
    generation: 5n,
    errorCode: input.state === 'attention' ? 'source_pending' : null,
    outcome: input.outcome ?? null,
    stripeStatus: input.outcome === undefined ? null : 'active',
    outcomeEvidence: input.outcome === undefined ? null : { reason: 'owner_not_bound', stamp: null },
  });
  const inboxId = randomUUID();
  const receivedAt = new Date(Date.now() - input.ageHours * hour);
  await database.insert(schema.stripeEventInbox).values({
    ...scope,
    id: inboxId,
    eventId: `evt_${inboxId}`,
    apiVersion: '2026-07-29.dahlia',
    eventType: 'customer.subscription.updated',
    sourceType: input.sourceType,
    sourceId,
    eventCreatedAt: receivedAt,
    receivedAt,
    payloadDigest: 'a'.repeat(64),
    evidence: {},
    state: input.state === 'done' ? 'done' : 'pending',
  });
  return { id, sourceId };
};

const sourceRow = async (id: string) => {
  const [row] = await database.select().from(schema.billingStripeSource).where(eq(schema.billingStripeSource.id, id));
  return row;
};

describe('Stripe source operator commands', () => {
  it('should list sources in attention with their outcome, Stripe status, evidence and age', async () => {
    const parked = await queuedSource({
      sourceType: 'subscription',
      state: 'attention',
      outcome: 'waiting',
      ageHours: 80,
    });
    await queuedSource({ sourceType: 'invoice', state: 'done', outcome: 'idle', ageHours: 1 });
    await queuedSource({ sourceType: 'cash_charge', state: 'attention', outcome: 'waiting', ageHours: 90 });

    const listed = await lifecycle({ operation: 'list-stripe-sources', state: ['attention'], limit: 100 });

    expect(listed).toMatchObject({
      sources: [
        {
          id: parked.id,
          sourceType: 'subscription',
          sourceId: parked.sourceId,
          state: 'attention',
          outcome: 'waiting',
          stripeStatus: 'active',
          errorCode: 'source_pending',
          outcomeEvidence: { reason: 'owner_not_bound', stamp: null },
          pendingEvents: 1,
        },
      ],
    });
    const [only] = (listed as { sources: Array<{ ageSeconds: number }> }).sources;
    expect(only?.ageSeconds).toBeGreaterThanOrEqual(80 * 60 * 60);
  });

  it('should requeue a source in attention for an immediate claim and record who asked and why', async () => {
    const parked = await queuedSource({
      sourceType: 'subscription',
      state: 'attention',
      outcome: 'waiting',
      ageHours: 80,
    });

    await expect(
      lifecycle({
        operation: 'requeue-stripe-source',
        id: parked.id,
        reviewActorId: 'operator_fixture',
        reason: 'binding restored by hand',
      }),
    ).resolves.toEqual({ id: parked.id, before: 'attention', after: 'pending' });

    const row = await sourceRow(parked.id);
    expect(row).toMatchObject({
      state: 'pending',
      generation: 6n,
      outcome: 'waiting',
      outcomeEvidence: {
        reason: 'owner_not_bound',
        operatorAction: {
          action: 'requeue',
          reviewActorId: 'operator_fixture',
          reason: 'binding restored by hand',
        },
      },
    });
    expect(row?.nextAttemptAt.getTime()).toBeLessThanOrEqual(Date.now());
  });

  it('should dispose of a source in attention as done and finish its undelivered events', async () => {
    const parked = await queuedSource({ sourceType: 'invoice', state: 'attention', outcome: 'waiting', ageHours: 100 });

    await expect(
      lifecycle({
        operation: 'dispose-stripe-source',
        id: parked.id,
        reviewActorId: 'operator_fixture',
        reason: 'orphan test subscription from a deleted local database',
      }),
    ).resolves.toEqual({ id: parked.id, before: 'attention', after: 'done' });

    expect(await sourceRow(parked.id)).toMatchObject({
      state: 'done',
      outcome: 'idle',
      stripeStatus: 'active',
      outcomeEvidence: {
        reason: 'operator_disposed',
        operatorAction: {
          action: 'dispose',
          reviewActorId: 'operator_fixture',
          reason: 'orphan test subscription from a deleted local database',
        },
        previous: { outcome: 'waiting', evidence: { reason: 'owner_not_bound', stamp: null } },
      },
    });
    const events = await database
      .select({ state: schema.stripeEventInbox.state })
      .from(schema.stripeEventInbox)
      .where(eq(schema.stripeEventInbox.sourceId, parked.sourceId));
    expect(events).toEqual([{ state: 'done' }]);
  });

  it('should refuse to requeue or dispose of a source that is not in attention', async () => {
    const finished = await queuedSource({ sourceType: 'invoice', state: 'done', outcome: 'idle', ageHours: 1 });
    const command = { id: finished.id, reviewActorId: 'operator_fixture', reason: 'mistake' };

    const refusal = { name: 'ConflictException', message: 'stripe_source_not_in_attention' };
    await expect(lifecycle({ operation: 'requeue-stripe-source', ...command })).rejects.toMatchObject(refusal);
    await expect(lifecycle({ operation: 'dispose-stripe-source', ...command })).rejects.toMatchObject(refusal);
    expect(await sourceRow(finished.id)).toMatchObject({ state: 'done', outcome: 'idle' });
  });

  it('should refuse a source of another Stripe scope as not found', async () => {
    const [other] = await database
      .insert(schema.billingStripeSource)
      .values({
        id: randomUUID(),
        environment: 'staging',
        stripeAccountId: `acct_other_${randomUUID()}`,
        livemode: false,
        sourceType: 'invoice',
        sourceId: `in_${randomUUID()}`,
        state: 'attention',
        outcome: 'waiting',
      })
      .returning();

    await expect(
      lifecycle({ operation: 'dispose-stripe-source', id: other?.id, reviewActorId: 'operator_fixture', reason: 'x' }),
    ).rejects.toMatchObject({ name: 'ConflictException', message: 'stripe_source_not_found' });
  });

  it('should gauge sources in attention per source type and outcome, with the oldest undelivered event age', async () => {
    await queuedSource({ sourceType: 'payment_intent', state: 'attention', outcome: 'error', ageHours: 75 });

    const rows = await createOperationsGaugeSource(adminClient, 'staging').stripeSourceAttention();

    const row = rows.find((entry) => entry.sourceType === 'payment_intent' && entry.outcome === 'error');
    expect(row?.sources).toBeGreaterThanOrEqual(1);
    expect(row?.oldestAgeSeconds).toBeGreaterThanOrEqual(75 * 60 * 60);
    expect(rows.some((entry) => entry.sourceType === 'cash_charge')).toBe(false);
  });
});
