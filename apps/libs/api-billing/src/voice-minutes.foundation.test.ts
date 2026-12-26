import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ConfigService } from '@nestjs/config';
import { asc, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as schema from '@taucad/api-database/schema';
import { creditAccount, creditOperation, creditTransaction, user } from '@taucad/api-database/schema';
import type { Environment } from '@taucad/api-core';
import { testUserId } from '@taucad/types/testing/user-id.fixture';
import { registerBillableModelMeterContracts } from '#billable-model-qualification.js';
import { BillingPolicyService } from '#billing-policy.service.js';
import { composeTariff, parseCommercialOverlay } from '#billing-policy.sync.js';
import { BillingUsageService } from '#billing-usage.service.js';
import { CreditLedgerService } from '#credit-ledger.service.js';
import { seedBillingFixturePolicy } from '#testing/billing-policy.fixture.js';
import { VoiceMinutesService } from '#voice-minutes.service.js';
import type { VoiceHold } from '#voice-minutes.service.js';

const databaseUrl = process.env['BILLING_TEST_DATABASE_URL'];
if (databaseUrl === undefined) {
  throw new Error('Use the isolated billing launcher');
}
const environment = 'development';
const adminClient = postgres(databaseUrl, { max: 2, prepare: false });
// The service runs as the API does, so a missing grant fails here.
const runtimeClient = postgres(databaseUrl, { max: 4, prepare: false, connection: { role: 'tau_billing_runtime' } });
const admin = drizzle(adminClient, { schema });
const runtime = drizzle(runtimeClient, { schema });
const ledger = new CreditLedgerService({ database: runtime }, new BillingPolicyService({ database: runtime }));
const config = new ConfigService<Environment, true>(
  Object.fromEntries([
    ['BILLING_ENVIRONMENT', environment],
    ['BILLING_REQUEST_DIGEST_SECRET', 'voice-test-digest-secret-of-32-bytes'],
    ['BILLING_USAGE_CURSOR_SECRET', 'voice-test-cursor-secret-of-32-bytes'],
  ]),
);
const voice = new VoiceMinutesService(ledger, config);
const usage = new BillingUsageService({ database: runtime }, config, ledger);

/** US$0.05 with the published 30% markup, in millionths of a US dollar. */
const minute = 65_000n;

const createTalker = async (purchasedAtoms: bigint) => {
  const authUserId = testUserId(`voice-${randomUUID()}`);
  await admin.insert(user).values({ id: authUserId, name: 'Talker', email: `${randomUUID()}@example.test` });
  const accountId = await ledger.ensureAccountBinding({ environment, authUserId });
  await admin.update(creditAccount).set({ purchasedAtoms }).where(eq(creditAccount.id, accountId));
  const conversationKey = randomUUID();
  const hold = async (block: number) => voice.hold({ authUserId, conversationKey, block, seconds: 60 });
  const held = async (block: number): Promise<VoiceHold> => {
    const answer = await hold(block);
    if (typeof answer === 'string') {
      throw new TypeError(`Block ${block} was refused: ${answer}`);
    }
    return answer;
  };
  const account = async () => {
    const [row] = await admin.select().from(creditAccount).where(eq(creditAccount.id, accountId));
    const movements = await admin
      .select()
      .from(creditTransaction)
      .where(eq(creditTransaction.accountId, accountId))
      .orderBy(asc(creditTransaction.revision));
    return {
      purchased: row?.purchasedAtoms,
      held: row?.purchasedHeldAtoms,
      charges: movements.map(({ accountDeltaAtoms }) => accountDeltaAtoms).filter((atoms) => atoms !== 0n),
    };
  };
  return { authUserId, hold, held, account };
};

const makeDue = async (hold: VoiceHold, minutes: number): Promise<void> => {
  await admin
    .update(creditOperation)
    .set({ dueAt: sql`clock_timestamp() - make_interval(mins => ${minutes})` })
    .where(eq(creditOperation.id, hold.operationId));
};

beforeAll(async () => {
  registerBillableModelMeterContracts();
  const file = path.resolve(import.meta.dirname, '../../../../infra/billing/development.commercial.json');
  const overlay = parseCommercialOverlay(
    { ...(JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>), environment, series: 'voice-foundation' },
    environment,
  );
  await seedBillingFixturePolicy({
    database: admin,
    policy: composeTariff({ overlay }).policy,
    activationId: `voice-${randomUUID()}`,
  });
});
afterAll(async () => Promise.all([adminClient.end(), runtimeClient.end()]));

describe('VoiceMinutesService', () => {
  it('should hold a minute, charge the seconds talked and give the rest back', async () => {
    const { authUserId, held, account } = await createTalker(1_000_000n);
    const whole = await held(1);
    expect(await account()).toEqual({ purchased: 1_000_000n, held: minute, charges: [] });
    const part = await held(2);
    const unused = await held(3);
    await voice.settle(whole, 60);
    await voice.settle(part, 12);
    await voice.settle(unused, undefined);
    expect(await account()).toEqual({
      purchased: 1_000_000n - minute - minute / 5n,
      held: 0n,
      charges: [-minute, -minute / 5n],
    });

    const receipt = await usage.getOperationReceipt({ authUserId, operationId: whole.operationId, rawQuery: {} });
    // The receipt names the voice model and counts no tokens.
    expect(receipt).toMatchObject({
      receipt: { model: { id: 'gpt-live-1.2' }, tokens: { status: 'complete', output: '0' } },
    });
    const snapshot = await usage.getUsage({ authUserId, rawQuery: {} });
    expect(JSON.stringify(snapshot)).toContain('gpt-live-1.2');
  });

  it('should refuse a block the account cannot pay for in full', async () => {
    const { hold, held, account } = await createTalker(minute + minute / 2n);
    const first = await held(1);
    expect(await hold(2)).toBe('credit');
    await voice.settle(first, 60);
    expect(await account()).toEqual({ purchased: minute / 2n, held: 0n, charges: [-minute] });
  });

  it('should charge once when the sweep reaches a block first', async () => {
    const { held, account } = await createTalker(1_000_000n);
    const [recorded, lost] = [await held(1), await held(2)];
    // One process stopped after it stored the seconds, the other before it.
    await ledger.recordInvocationEvidence({
      operationId: recorded.operationId,
      accountId: recorded.accountId,
      requestDigest: recorded.requestDigest,
      evidence: {
        kind: 'final_usage',
        executionStatus: 'succeeded',
        usageOccurredAt: new Date(),
        meterItems: [{ dimension: 'output', tier: 'voice-second', quantity: 30n }],
      },
    });
    await makeDue(recorded, 10);
    await makeDue(lost, 10);
    const { accountId } = recorded;
    await ledger.recoverDueLlmOperations({ environment, limit: 10, accountId });
    const swept = { purchased: 1_000_000n - minute / 2n, held: 0n, charges: [-minute / 2n] };
    expect(await account()).toEqual(swept);
    await voice.settle(recorded, 30);
    expect(await account()).toEqual(swept);
  });
});
