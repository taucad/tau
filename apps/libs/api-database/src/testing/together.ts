import type postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import * as schema from '#schema/index.js';
import type { DatabaseService, DatabaseType } from '#database.service.js';
import { collect, collecting } from '#statement-batch.js';

type Item = (database: DatabaseType) => Promise<unknown>;

/**
 * `DatabaseService.together` over a stubbed handle: every item runs on the stub itself.
 *
 * @param database - The stub.
 * @returns The method, for a stubbed `DatabaseService`.
 */
export const stubbedTogether = (database: unknown): DatabaseService['together'] =>
  (async (items: readonly Item[]) =>
    Promise.all(items.map(async (item) => item(database as DatabaseType)))) as unknown as DatabaseService['together'];

/**
 * A `DatabaseService` over a suite's own client: its handles and the real `together`, without the Nest container.
 *
 * @param client - The postgres.js client, which the suite ends.
 * @returns The parts of the service that run statements.
 */
export const databaseServiceOn = (client: postgres.Sql): Pick<DatabaseService, 'database' | 'together'> => {
  const batched = drizzle(collecting(client), { schema });
  return {
    database: drizzle(client, { schema }),
    together: (async (items: readonly Item[]) =>
      collect(
        client,
        'request',
        items.map((item) => async () => item(batched)),
      )) as unknown as DatabaseService['together'],
  };
};
