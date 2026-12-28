import process from 'node:process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { drizzle } from 'drizzle-orm/postgres-js';
import { integer, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import { eq, sql } from 'drizzle-orm';
import postgres from 'postgres';
import { collect, collecting, keepPrepared } from '#statement-batch.js';
import { databaseReachable } from '#testing/database-reachable.js';

const databaseUrl = process.env.DATABASE_URL;

const name = `statement_batch_${String(process.pid)}`;
const entry = pgTable(name, {
  id: text('id').primaryKey(),
  count: integer('count').notNull(),
  at: timestamp('at', { withTimezone: true }),
});

describe.skipIf(!(await databaseReachable(databaseUrl)))('statement batches', () => {
  const client = postgres(databaseUrl, { max: 1, prepare: true });
  const database = drizzle(client);
  const batched = drizzle(collecting(client));
  const together = async (items: ReadonlyArray<(handle: typeof batched) => Promise<unknown>>): Promise<unknown[]> =>
    collect(
      client,
      'request',
      items.map((item) => async () => item(batched)),
    );

  beforeAll(async () => {
    await database.execute(sql`create table ${entry} (id text primary key, count integer not null, at timestamptz)`);
  });
  afterAll(async () => {
    await database.execute(sql`drop table if exists ${entry}`);
    await client.end();
  });

  it('runs every statement in one transaction, in order, and maps rows as Drizzle does', async () => {
    const at = new Date('2026-12-28T00:00:00.000Z');
    const xid = async (handle: typeof batched) =>
      handle.execute<{ xid: string }>(sql`select pg_current_xact_id()::text as xid`);
    const [first, , rows, last] = (await together([
      xid,
      async (handle) => handle.insert(entry).values({ id: 'a', count: 1, at }),
      async (handle) => handle.select().from(entry).where(eq(entry.id, 'a')).limit(1),
      xid,
    ])) as [ReadonlyArray<{ xid: string }>, unknown, unknown, ReadonlyArray<{ xid: string }>];

    expect(rows).toEqual([{ id: 'a', count: 1, at }]);
    expect(first[0]!.xid).toBe(last[0]!.xid);
  });

  it('sends statements by position however long an item takes to issue its own', async () => {
    const slow = async (handle: typeof batched) => {
      for (let turn = 0; turn < 50; turn += 1) {
        // oxlint-disable-next-line no-await-in-loop -- issues its statement many microtasks after the next item
        await Promise.resolve();
      }
      return handle.insert(entry).values({ id: 'ordered', count: 7 });
    };
    const [, rows] = await together([
      slow,
      async (handle) => handle.select({ count: entry.count }).from(entry).where(eq(entry.id, 'ordered')),
    ]);

    expect(rows).toEqual([{ count: 7 }]);
  });

  it('commits nothing when one statement fails, and every item gets that statement’s error', async () => {
    const settled = await Promise.allSettled([
      together([
        async (handle) => handle.insert(entry).values({ id: 'lost', count: 1 }),
        async (handle) => handle.execute(sql`select 1 / ${0}::int`),
      ]),
    ]);

    expect(settled[0]).toMatchObject({ status: 'rejected', reason: { cause: { code: '22012' } } });
    expect(await database.select().from(entry).where(eq(entry.id, 'lost'))).toEqual([]);
  });

  it('refuses a transaction inside a batch', async () => {
    await expect(together([async (handle) => handle.transaction(async () => undefined)])).rejects.toThrow(
      'already one transaction',
    );
  });

  it('keeps a statement prepared on its connection, only through the prepared client', async () => {
    const kept = async (marker: string) => {
      const [row] = await client<Array<{ count: number }>>`
        select count(*)::int as count from pg_prepared_statements where statement like ${`%${marker}%`} and statement not like '%pg_prepared%'
      `;
      return row!.count;
    };
    const prepared = drizzle(keepPrepared(client));
    await database
      .select({ id: entry.id })
      .from(entry)
      .where(sql`${entry.id} <> ${'x'} /* plain-one */`);
    await prepared
      .select({ id: entry.id })
      .from(entry)
      .where(sql`${entry.id} <> ${'x'} /* kept-one */`);

    expect(await kept('plain-one')).toBe(0);
    expect(await kept('kept-one')).toBe(1);
  });
});
