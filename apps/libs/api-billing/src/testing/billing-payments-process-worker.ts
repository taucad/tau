import { BillingCashService } from '#billing-cash.service.js';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from '@taucad/api-database/schema';
import { BillingPaymentsService } from '#billing-payments.service.js';
import { BillingPolicyService } from '#billing-policy.service.js';
import { CreditLedgerService } from '#credit-ledger.service.js';
import { createBillingStripeClient } from '#billing-stripe.js';
import { userIdSchema } from '@taucad/types/user-id';
import type { UserId } from '@taucad/types/user-id';
import { exampleId } from '@taucad/ids/testing';
import { stripeAccountIdSchema, stripePriceIdSchema, stripeProductIdSchema } from '@taucad/billing/stripe-ids';
import { paymentActionIdSchema } from '@taucad/billing/billing-ids';

type Command =
  | { readonly stripeUrl: string; readonly operation: 'recover'; readonly limit: number }
  | { readonly stripeUrl: string; readonly operation: 'reload'; readonly limit: number }
  | {
      readonly stripeUrl: string;
      readonly operation: 'confirm' | 'recover-action';
      readonly userId: UserId;
      readonly actionId: string;
    };

const send = (state: string, detail?: unknown): void => {
  process.send?.({ state, detail });
};
const command = await new Promise<Command>((resolve) => {
  process.once('message', (value: unknown) => {
    if (
      value === null ||
      typeof value !== 'object' ||
      !('stripeUrl' in value) ||
      typeof value.stripeUrl !== 'string' ||
      !value.stripeUrl.startsWith('http://127.0.0.1:') ||
      !('operation' in value) ||
      !['recover', 'reload', 'confirm', 'recover-action'].includes(String(value.operation))
    ) {
      throw new Error('Invalid payment process command');
    }
    if (
      (value.operation === 'recover' || value.operation === 'reload') &&
      'limit' in value &&
      typeof value.limit === 'number' &&
      Number.isSafeInteger(value.limit) &&
      value.limit >= 1 &&
      value.limit <= 100
    ) {
      resolve({ stripeUrl: value.stripeUrl, operation: value.operation, limit: value.limit });
      return;
    }
    if (
      (value.operation === 'confirm' || value.operation === 'recover-action') &&
      'userId' in value &&
      typeof value.userId === 'string' &&
      'actionId' in value &&
      typeof value.actionId === 'string'
    ) {
      resolve({
        stripeUrl: value.stripeUrl,
        operation: value.operation,
        userId: userIdSchema.parse(value.userId),
        actionId: value.actionId,
      });
      return;
    }
    throw new Error('Invalid payment process operation arguments');
  });
});
// oxlint-disable-next-line typescript/dot-notation -- test-only key is outside the application's parsed environment shape.
const databaseUrl = process.env['BILLING_TEST_DATABASE_URL'];
// oxlint-disable-next-line typescript/dot-notation -- launcher ownership marker is intentionally test-only.
if (databaseUrl === undefined || process.env['BILLING_TEST_OWNED'] === undefined) {
  throw new Error('Use the isolated billing launcher');
}
const client = postgres(databaseUrl, { max: 1, prepare: false, connection: { role: 'tau_billing_runtime' } });
const database = drizzle(client, { schema });
const policy = new BillingPolicyService({ database });
const ledger = new CreditLedgerService({ database }, policy);
const stripe = createBillingStripeClient({ secretKey: 'sk_test_process', fixtureUrl: command.stripeUrl });
const service = new BillingPaymentsService(
  { database },
  stripe,
  stripe,
  {
    environment: 'development',
    stripeAccountId: exampleId(stripeAccountIdSchema, 'acct_fixture'),
    livemode: false,
    uiOrigin: 'http://127.0.0.1:3000',
    webhookSecret: 'whsec_process',
    collection: {
      kind: 'local_fixture',
      monthlyPriceId: exampleId(stripePriceIdSchema, 'price_monthly'),
      topupProductId: exampleId(stripeProductIdSchema, 'prod_topup'),
    },
  },
  policy,
  ledger,
  new BillingCashService({ database }, stripe, ledger, {
    environment: 'development',
    stripeAccountId: exampleId(stripeAccountIdSchema, 'acct_fixture'),
    livemode: false,
  }),
);
send('ready');
try {
  const result =
    command.operation === 'reload'
      ? await service.processReloadWork({ environment: 'development', limit: command.limit })
      : command.operation === 'recover'
        ? await service.recoverPayments({ environment: 'development', limit: command.limit })
        : command.operation === 'confirm'
          ? await service.confirmAction(command.userId, exampleId(paymentActionIdSchema, command.actionId))
          : await service.recoverAction(command.userId, exampleId(paymentActionIdSchema, command.actionId));
  send('complete', result);
} catch (error) {
  send('failed', error instanceof Error ? error.message : String(error));
} finally {
  await client.end();
}
