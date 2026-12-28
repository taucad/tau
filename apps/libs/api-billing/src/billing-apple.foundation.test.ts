import { randomUUID } from 'node:crypto';
import { and, asc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as schema from '@taucad/api-database/schema';
import {
  billingApplePurchase,
  billingFinancialCase,
  creditAccount,
  creditTransaction,
  user,
} from '@taucad/api-database/schema';
import { billingSubjectIdSchema } from '@taucad/billing/billing-ids';
import { recordedBillingId } from '@taucad/billing/recorded-billing-id';
import { stripeAccountIdSchema } from '@taucad/billing/stripe-ids';
import { exampleId } from '@taucad/ids/testing';
import { testUserId } from '@taucad/types/testing/user-id.fixture';
import type { UserId } from '@taucad/types/user-id';
import type { BillingAppleConfig } from '#billing-apple.service.js';
import { BillingAppleService } from '#billing-apple.service.js';
import { BillingJournalReconciliationService } from '#billing-journal-reconciliation.service.js';
import type { FinancialEnvironment } from '#billing-policy.js';
import { BillingPolicyService } from '#billing-policy.service.js';
import { CreditLedgerService } from '#credit-ledger.service.js';
import { createAppleSigner } from '#testing/apple-signing.fixture.js';
import type { AppleSigner } from '#testing/apple-signing.fixture.js';

const databaseUrl = process.env['BILLING_TEST_DATABASE_URL'];
if (databaseUrl === undefined) {
  throw new Error('Use the isolated billing launcher');
}
const adminClient = postgres(databaseUrl, { max: 2, prepare: false });
// The service runs as the API does, so a missing grant on the new table fails here.
const runtimeClient = postgres(databaseUrl, { max: 4, prepare: false, connection: { role: 'tau_billing_runtime' } });
const admin = drizzle(adminClient, { schema });
const runtime = drizzle(runtimeClient, { schema });
const ledger = new CreditLedgerService({ database: runtime }, new BillingPolicyService({ database: runtime }));

const boughtAt = Date.parse('2026-12-26T00:00:00Z');
const day = 86_400_000;
const fiveHundred = 5_000_000n;
let signer: AppleSigner;

const serviceFor = (
  environment: FinancialEnvironment,
  sandboxAccountIds: BillingAppleConfig['sandboxAccountIds'] = [],
) =>
  new BillingAppleService({ database: runtime }, ledger, { environment, sandboxAccountIds, trustedRoot: signer.root });

const createBuyer = async (environment: FinancialEnvironment = 'staging') => {
  const userId: UserId = testUserId(`apple-${randomUUID()}`);
  await admin.insert(user).values({ id: userId, name: 'Buyer', email: `${randomUUID()}@example.test` });
  const { accountToken } = await serviceFor(environment).getProducts(userId);
  return { userId, accountToken };
};

const transactionOf = (accountToken: string | undefined, fields: Record<string, unknown> = {}) => ({
  transactionId: randomUUID(),
  bundleId: 'com.taucad.revzero',
  environment: 'Sandbox',
  type: 'Consumable',
  productId: 'com.taucad.revzero.credits.500',
  quantity: 1,
  purchaseDate: boughtAt,
  signedDate: boughtAt,
  ...(accountToken === undefined ? {} : { appAccountToken: accountToken }),
  ...fields,
});

const notificationOf = async (notificationType: string, transaction: Record<string, unknown>): Promise<string> =>
  signer.sign({
    notificationType,
    // eslint-disable-next-line @typescript-eslint/naming-convention -- Apple owns this field name.
    notificationUUID: randomUUID(),
    signedDate: transaction['signedDate'],
    data: { bundleId: 'com.taucad.revzero', signedTransactionInfo: await signer.sign(transaction) },
  });

const accountState = async (accountId: string) => {
  const [account] = await admin.select().from(creditAccount).where(eq(creditAccount.id, accountId));
  const movements = await admin
    .select()
    .from(creditTransaction)
    .where(eq(creditTransaction.accountId, accountId))
    .orderBy(asc(creditTransaction.revision));
  return {
    purchased: account?.purchasedAtoms,
    debt: account?.debtAtoms,
    movements: movements.map(({ kind, accountDeltaAtoms }) => [kind, accountDeltaAtoms]),
  };
};

/** Every order of a small list. */
const permutations = <T>(items: readonly T[]): T[][] =>
  items.length <= 1
    ? [[...items]]
    : items.flatMap((item, index) =>
        permutations(items.filter((_, other) => other !== index)).map((rest) => [item, ...rest]),
      );

beforeAll(async () => {
  signer = await createAppleSigner();
});
afterAll(async () => Promise.all([adminClient.end(), runtimeClient.end()]));

describe('BillingAppleService', () => {
  it('should add the credit of a purchase once, however often it is offered', async () => {
    const service = serviceFor('staging');
    const { userId, accountToken } = await createBuyer();
    const signed = await signer.sign(transactionOf(accountToken, { quantity: 2 }));
    const answers = await Promise.all(Array.from({ length: 4 }, async () => service.redeem(userId, signed)));
    for (const answer of answers) {
      expect(answer).toMatchObject({ creditAtoms: '10000000', netCreditAtoms: '10000000' });
    }
    expect(await accountState(accountToken)).toEqual({
      purchased: 2n * fiveHundred,
      debt: 0n,
      movements: [['purchase_grant', 2n * fiveHundred]],
    });
  });

  it.each(permutations(['phone', 'refund', 'restored'] as const))(
    'should end where Apple ends when it hears of a purchase, its refund and its return as %s, %s, %s',
    async (...order) => {
      const service = serviceFor('staging');
      const { userId, accountToken } = await createBuyer();
      const purchase = transactionOf(accountToken);
      const refunded = { ...purchase, signedDate: boughtAt + day, revocationDate: boughtAt + day };
      const restored = { ...purchase, signedDate: boughtAt + 2 * day };
      const deliver = {
        phone: async () => service.redeem(userId, await signer.sign(purchase)),
        refund: async () => service.receiveNotification(await notificationOf('REFUND', refunded)),
        restored: async () => service.receiveNotification(await notificationOf('REFUND_REVERSED', restored)),
      };
      // Everything arrives twice, the second time after all the rest.
      for (const step of [...order, ...order]) {
        // eslint-disable-next-line no-await-in-loop -- The order of delivery is what is tested.
        await deliver[step]();
      }
      expect(await accountState(accountToken)).toMatchObject({ purchased: fiveHundred, debt: 0n });
    },
  );

  it('should never credit a refunded purchase from the copy the phone still holds', async () => {
    const service = serviceFor('staging');
    const { userId, accountToken } = await createBuyer();
    const purchase = transactionOf(accountToken);
    await service.receiveNotification(
      await notificationOf('REFUND', { ...purchase, signedDate: boughtAt + day, revocationDate: boughtAt + day }),
    );
    // The answer still lets the phone finish the transaction.
    await expect(service.redeem(userId, await signer.sign(purchase))).resolves.toMatchObject({ netCreditAtoms: '0' });
    expect(await accountState(accountToken)).toEqual({ purchased: 0n, debt: 0n, movements: [] });
  });

  it('should turn refunded credit that is already spent into debt, which the next purchase repays', async () => {
    const service = serviceFor('staging');
    const { userId, accountToken } = await createBuyer();
    const purchase = transactionOf(accountToken);
    await service.redeem(userId, await signer.sign(purchase));
    // Stands in for spending: the account keeps 1,000,000 of the 5,000,000 atoms.
    await admin.update(creditAccount).set({ purchasedAtoms: 1_000_000n }).where(eq(creditAccount.id, accountToken));
    await service.receiveNotification(
      await notificationOf('REFUND', { ...purchase, signedDate: boughtAt + day, revocationDate: boughtAt + day }),
    );
    expect(await accountState(accountToken)).toMatchObject({ purchased: 0n, debt: 4_000_000n });
    await service.redeem(userId, await signer.sign(transactionOf(accountToken)));
    expect(await accountState(accountToken)).toMatchObject({ purchased: 1_000_000n, debt: 0n });
  });

  it('should take back only the refunded part', async () => {
    const service = serviceFor('staging');
    const { accountToken } = await createBuyer();
    const purchase = transactionOf(accountToken);
    // Apple reports the purchase itself when the phone never does.
    await service.receiveNotification(await notificationOf('ONE_TIME_CHARGE', purchase));
    await service.receiveNotification(
      await notificationOf('REFUND', {
        ...purchase,
        signedDate: boughtAt + day,
        revocationDate: boughtAt + day,
        revocationPercentage: 40_000,
      }),
    );
    expect(await accountState(accountToken)).toEqual({
      purchased: 3_000_000n,
      debt: 0n,
      movements: [
        ['purchase_grant', fiveHundred],
        ['reversal', -2_000_000n],
      ],
    });
  });

  it('should credit the account the purchase names, not whoever is signed in', async () => {
    const service = serviceFor('staging');
    const buyer = await createBuyer();
    const other = await createBuyer();
    await service.redeem(other.userId, await signer.sign(transactionOf(buyer.accountToken.toUpperCase())));
    expect(await accountState(buyer.accountToken)).toMatchObject({ purchased: fiveHundred });
    expect(await accountState(other.accountToken)).toMatchObject({ purchased: 0n, movements: [] });
  });

  it('should credit a purchase that names no account to its first caller only', async () => {
    const service = serviceFor('staging');
    const buyer = await createBuyer();
    const other = await createBuyer();
    const signed = await signer.sign(transactionOf(undefined));
    await service.redeem(buyer.userId, signed);
    await service.redeem(other.userId, signed);
    expect(await accountState(buyer.accountToken)).toMatchObject({ purchased: fiveHundred });
    expect(await accountState(other.accountToken)).toMatchObject({ purchased: 0n, movements: [] });
  });

  it('should open no account for a caller who brings a purchase that names another', async () => {
    const buyer = await createBuyer();
    const signed = await signer.sign(transactionOf(buyer.accountToken));
    const service = new BillingAppleService(
      { database: runtime },
      {
        ensureAccountBinding: async () => {
          throw new Error('the caller needs no account');
        },
        applyApplePurchase: async () => ({ netAtoms: fiveHundred }),
      },
      { environment: 'staging', sandboxAccountIds: [], trustedRoot: signer.root },
    );
    await expect(service.redeem(buyer.userId, signed)).resolves.toMatchObject({ netCreditAtoms: '5000000' });
  });

  it('should have Apple repeat a refund that names no account until its purchase is redeemed', async () => {
    const service = serviceFor('staging');
    const { userId, accountToken } = await createBuyer();
    const purchase = transactionOf(undefined);
    const refund = await notificationOf('REFUND', {
      ...purchase,
      signedDate: boughtAt + day,
      revocationDate: boughtAt + day,
    });
    await expect(service.receiveNotification(refund)).rejects.toMatchObject({
      status: 503,
      response: { code: 'apple_purchase_unclaimed' },
    });
    await service.redeem(userId, await signer.sign(purchase));
    await service.receiveNotification(refund);
    expect(await accountState(accountToken)).toMatchObject({ purchased: 0n, debt: 0n });
  });

  it('should take the refund of a Sandbox purchase whose account has left the review list', async () => {
    const { userId, accountToken } = await createBuyer('prod-us');
    const purchase = transactionOf(accountToken);
    const listed = serviceFor('prod-us', [recordedBillingId(billingSubjectIdSchema, accountToken)]);
    await listed.redeem(userId, await signer.sign(purchase));
    await serviceFor('prod-us').receiveNotification(
      await notificationOf('REFUND', { ...purchase, signedDate: boughtAt + day, revocationDate: boughtAt + day }),
    );
    expect(await accountState(accountToken)).toMatchObject({ purchased: 0n, debt: 0n });
  });

  it('should credit free Sandbox purchases in production for the review account alone', async () => {
    const reviewer = await createBuyer('prod-us');
    const stranger = await createBuyer('prod-us');
    const service = serviceFor('prod-us', [recordedBillingId(billingSubjectIdSchema, reviewer.accountToken)]);
    await service.redeem(reviewer.userId, await signer.sign(transactionOf(reviewer.accountToken)));
    expect(await accountState(reviewer.accountToken)).toMatchObject({ purchased: fiveHundred });
    // The reviewer cannot pass the purchase on, and nobody else can use one of their own.
    await expect(
      service.redeem(reviewer.userId, await signer.sign(transactionOf(stranger.accountToken))),
    ).rejects.toMatchObject({ response: { code: 'apple_environment_mismatch' } });
    await service.redeem(
      stranger.userId,
      await signer.sign(transactionOf(stranger.accountToken, { environment: 'Production' })),
    );
    expect(await accountState(stranger.accountToken)).toMatchObject({ purchased: fiveHundred });
  });

  it('should refuse a paid purchase outside production', async () => {
    const { userId, accountToken } = await createBuyer();
    await expect(
      serviceFor('staging').redeem(
        userId,
        await signer.sign(transactionOf(accountToken, { environment: 'Production' })),
      ),
    ).rejects.toMatchObject({ response: { code: 'apple_environment_mismatch' } });
  });

  it.each([
    [{ bundleId: 'com.example.other' }, 'apple_transaction_unsupported'],
    [{ type: 'Auto-Renewable Subscription' }, 'apple_transaction_unsupported'],
    [{ environment: 'Xcode' }, 'apple_transaction_unsupported'],
    [{ productId: 'com.taucad.revzero.credits.9' }, 'apple_product_unknown'],
    [{ appAccountToken: randomUUID() }, 'apple_account_unknown'],
  ])('should refuse a transaction with %o', async (fields, code) => {
    const { userId, accountToken } = await createBuyer();
    await expect(
      serviceFor('staging').redeem(userId, await signer.sign(transactionOf(accountToken, fields))),
    ).rejects.toMatchObject({ response: { code } });
    expect(await accountState(accountToken)).toMatchObject({ purchased: 0n, movements: [] });
  });

  it('should refuse a transaction signed by anyone but Apple', async () => {
    const { userId, accountToken } = await createBuyer();
    const forger = await createAppleSigner();
    await expect(
      serviceFor('staging').redeem(userId, await forger.sign(transactionOf(accountToken))),
    ).rejects.toMatchObject({ response: { code: 'apple_signature_invalid' } });
  });

  it('should acknowledge what a repeat cannot change, and ask Apple to repeat what it can', async () => {
    const service = serviceFor('staging');
    await expect(
      service.receiveNotification(await notificationOf('REFUND', transactionOf(randomUUID()))),
    ).resolves.toBeUndefined();
    await expect(
      service.receiveNotification(await notificationOf('CONSUMPTION_REQUEST', transactionOf(randomUUID()))),
    ).resolves.toBeUndefined();
    const { accountToken } = await createBuyer();
    const newProduct = transactionOf(accountToken, { productId: 'com.taucad.revzero.credits.9' });
    await expect(
      service.receiveNotification(await notificationOf('ONE_TIME_CHARGE', newProduct)),
    ).rejects.toMatchObject({ status: 503, response: { code: 'apple_product_unknown' } });
    const unavailable = new BillingAppleService(
      { database: runtime },
      {
        ensureAccountBinding: async () => accountToken,
        applyApplePurchase: async () => {
          throw new Error('connection lost');
        },
      },
      { environment: 'staging', sandboxAccountIds: [], trustedRoot: signer.root },
    );
    await expect(
      unavailable.receiveNotification(await notificationOf('ONE_TIME_CHARGE', transactionOf(accountToken))),
    ).rejects.toThrow('connection lost');
  });

  it('should add no credit to a closed account but still take a refund from it', async () => {
    const service = serviceFor('staging');
    const { userId, accountToken } = await createBuyer();
    const purchase = transactionOf(accountToken);
    await service.redeem(userId, await signer.sign(purchase));
    await admin.update(creditAccount).set({ status: 'closing' }).where(eq(creditAccount.id, accountToken));
    await service.receiveNotification(await notificationOf('ONE_TIME_CHARGE', transactionOf(accountToken)));
    expect(await accountState(accountToken)).toMatchObject({ purchased: fiveHundred });
    await service.receiveNotification(
      await notificationOf('REFUND', { ...purchase, signedDate: boughtAt + day, revocationDate: boughtAt + day }),
    );
    expect(await accountState(accountToken)).toMatchObject({ purchased: 0n, debt: 0n });
  });

  it('should let the database refuse credit the purchase does not stand for', async () => {
    const { userId, accountToken } = await createBuyer();
    const purchase = transactionOf(accountToken);
    await serviceFor('staging').redeem(userId, await signer.sign(purchase));
    const ofPurchase = and(
      eq(billingApplePurchase.accountId, accountToken),
      eq(billingApplePurchase.transactionId, purchase.transactionId),
    );
    const refused = async (values: Partial<typeof billingApplePurchase.$inferInsert>) =>
      expect(admin.update(billingApplePurchase).set(values).where(ofPurchase)).rejects.toMatchObject({
        cause: { code: '23514' },
      });
    await refused({ netAtoms: 0n, revokedAt: new Date(), signedAt: new Date(boughtAt + day) });
    await refused({ creditAtoms: 1n, signedAt: new Date(boughtAt + day) });
    await refused({ signedAt: new Date(boughtAt - day) });
  });

  it('should leave the journal reconciliation with nothing to report', async () => {
    const service = serviceFor('staging');
    const { userId, accountToken } = await createBuyer();
    const purchase = transactionOf(accountToken);
    await service.redeem(userId, await signer.sign(purchase));
    await service.receiveNotification(
      await notificationOf('REFUND', { ...purchase, signedDate: boughtAt + day, revocationDate: boughtAt + day }),
    );
    const reconciliation = new BillingJournalReconciliationService(
      { database: runtime },
      { billingLedgerDrift: { record: () => undefined }, billingDriftedAccounts: { record: () => undefined } },
      {
        environment: 'staging',
        // A scope of its own starts its sweep at the first account, whatever ran on this database before.
        stripeAccountId: exampleId(stripeAccountIdSchema, `acct_${randomUUID().replaceAll('-', '')}`),
        livemode: false,
      },
    );
    let report = await reconciliation.runSweep({ batchLimit: 500 });
    while (!report.sweepCycleComplete) {
      // eslint-disable-next-line no-await-in-loop -- Each sweep goes on where the last one stopped.
      report = await reconciliation.runSweep({ batchLimit: 500 });
    }
    expect(
      await admin
        .select({ kind: billingFinancialCase.kind })
        .from(billingFinancialCase)
        .where(eq(billingFinancialCase.accountId, accountToken)),
    ).toEqual([]);
  });
});
