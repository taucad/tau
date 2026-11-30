/* eslint-disable @typescript-eslint/naming-convention -- keys are PostgreSQL column names */
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrationJob } from '#database-migration.js';

/**
 * The Stripe source queue's outcome columns on a freshly migrated database: the billing runtime role may
 * park a source in `attention` and record its outcome, Stripe status and evidence, while the protection
 * trigger still refuses a stale claimant's generation decrease and the CHECK still refuses unknown values.
 */
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error('DATABASE_URL is required');
}

const name = `stripe_source_${randomUUID().slice(0, 8)}`;
const target = new URL(databaseUrl);
target.pathname = `/${name}`;
const quiet = {
  onnotice() {
    /* Expected idempotent DDL notices are not diagnostics. */
  },
};
const owner = postgres(databaseUrl, { max: 1, ...quiet });
let migrated: postgres.Sql | undefined;

/** Runs one statement as the billing runtime role, which is how the worker writes the queue. */
const asRuntime = async (statement: (sql: postgres.TransactionSql) => Promise<unknown>): Promise<void> => {
  await migrated!.begin(async (sql) => {
    await sql`SET LOCAL ROLE tau_billing_runtime`;
    await statement(sql);
  });
};

const insertSource = async (): Promise<string> => {
  const id = randomUUID();
  await migrated!`INSERT INTO billing.billing_stripe_source
    (id, environment, stripe_account_id, livemode, source_type, source_id, generation)
    VALUES (${id}, 'development', 'acct_source_schema', false, 'invoice', ${`in_${id}`}, 3)`;
  return id;
};

beforeAll(async () => {
  await owner.unsafe(`CREATE DATABASE "${name}"`);
  await runMigrationJob(target.toString());
  migrated = postgres(target.toString(), { max: 1, ...quiet });
}, 120_000);

afterAll(async () => {
  await migrated?.end();
  await owner.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await owner.end();
});

describe('billing_stripe_source outcome columns', () => {
  it('should let the runtime role park a source in attention with its outcome, Stripe status and evidence', async () => {
    const id = await insertSource();

    await asRuntime(
      async (sql) => sql`UPDATE billing.billing_stripe_source
        SET state = 'attention', outcome = 'waiting', stripe_status = 'active',
          outcome_evidence = ${sql.json({ reason: 'owner_not_bound', customerId: 'cus_schema' })},
          error_code = 'source_pending', generation = 4
        WHERE id = ${id}`,
    );

    const [row] = await migrated!`SELECT state, outcome, stripe_status, outcome_evidence, generation
      FROM billing.billing_stripe_source WHERE id = ${id}`;
    expect(row).toEqual({
      state: 'attention',
      outcome: 'waiting',
      stripe_status: 'active',
      outcome_evidence: { reason: 'owner_not_bound', customerId: 'cus_schema' },
      generation: '4',
    });
  });

  it('should still refuse a generation decrease from a stale claimant', async () => {
    const id = await insertSource();

    await expect(
      asRuntime(
        async (sql) =>
          sql`UPDATE billing.billing_stripe_source SET generation = 2, outcome = 'settled' WHERE id = ${id}`,
      ),
    ).rejects.toThrow('stale source claim');
  });

  it('should refuse a state or an outcome outside the queue vocabulary', async () => {
    const id = await insertSource();

    await expect(
      asRuntime(async (sql) => sql`UPDATE billing.billing_stripe_source SET state = 'parked' WHERE id = ${id}`),
    ).rejects.toThrow('billing_stripe_source_state');
    await expect(
      asRuntime(async (sql) => sql`UPDATE billing.billing_stripe_source SET outcome = 'open' WHERE id = ${id}`),
    ).rejects.toThrow('billing_stripe_source_state');
  });

  it('should keep the source identity immutable', async () => {
    const id = await insertSource();

    await expect(
      asRuntime(async (sql) => sql`UPDATE billing.billing_stripe_source SET source_id = 'in_other' WHERE id = ${id}`),
    ).rejects.toThrow(/permission denied|immutable payment identity/u);
  });
});
