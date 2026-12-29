import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { setTimeout } from 'node:timers/promises';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import type postgres from 'postgres';
import { installBillingProtections } from '#billing-protections.js';
import { installMaintenanceRole, installMirrorRole } from '#service-roles.js';
import { applicationNameOf } from '#application-name.js';
import { createPostgresClient } from '#postgres-client.js';

/** Drizzle's generated journal; `when` is the millisecond stamp the migrator stores as `created_at`. */
type MigrationJournal = { entries: Array<{ readonly tag: string; readonly when: number }> };

/** Schema head the running build was generated against. */
export type MigrationHead = { readonly count: number; readonly when: number; readonly tag: string };

/** Applied-migration marker read from the migrator's own bookkeeping table. */
export type AppliedMigrations = { readonly count: number; readonly when: number };

/**
 * Migrations ship beside the entry bundle (`viteStaticCopy` flattens them to `dist/migrations`),
 * so the folder resolves identically from source and from the built API/billing images.
 */
const migrationsFolder = path.join(import.meta.dirname, 'migrations');

/** Reads the schema head this build expects from the generated Drizzle journal. */
export async function readMigrationHead(): Promise<MigrationHead> {
  const journal = JSON.parse(
    await readFile(path.join(migrationsFolder, 'meta', '_journal.json'), 'utf8'),
  ) as MigrationJournal;
  const last = journal.entries.at(-1);
  if (!last) {
    throw new Error('Migration journal is empty');
  }
  return { count: journal.entries.length, when: last.when, tag: last.tag };
}

/** Reads the migrator's applied-migration marker; an absent bookkeeping table means nothing is applied. */
export async function readAppliedMigrations(client: postgres.Sql): Promise<AppliedMigrations> {
  const [marker] = await client<Array<{ present: boolean }>>`
    SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS present`;
  if (!marker?.present) {
    return { count: 0, when: 0 };
  }
  const [row] = await client<Array<{ applied_count: number; applied_at: string }>>`
    SELECT count(*)::int AS applied_count, coalesce(max(created_at), 0)::text AS applied_at
    FROM drizzle.__drizzle_migrations`;
  return { count: row?.applied_count ?? 0, when: Number(row?.applied_at ?? 0) };
}

/**
 * Fails closed when the database schema does not match the build's journal head.
 *
 * Ordinary API replicas must never run DDL (B7 R8): a replica whose image is older
 * or newer than the deployed schema refuses readiness instead of migrating or writing
 * against a schema it was not generated for.
 */
export async function assertSchemaCompatibility(client: postgres.Sql): Promise<void> {
  const expected = await readMigrationHead();
  const applied = await readAppliedMigrations(client);
  const state =
    applied.count < expected.count || applied.when < expected.when
      ? 'behind'
      : applied.count > expected.count || applied.when > expected.when
        ? 'ahead'
        : 'current';
  if (state !== 'current') {
    throw new Error(
      `Database schema is ${state === 'behind' ? 'behind' : 'ahead of'} this build: ` +
        `applied ${applied.count} migration(s) at ${applied.when}, ` +
        `build expects ${expected.count} through ${expected.tag} at ${expected.when}. ` +
        'Run the protected migration job before deploying this image.',
    );
  }
}

/**
 * Installs the de-privileged role every API request connection runs as.
 *
 * `tau_api_runtime` owns nothing and is granted `tau_billing_runtime`, so the request
 * path inherits exactly the column-scoped billing grants installed by
 * `installBillingProtections` and can never exceed them. The two protected `public`
 * tables are revoked so they too reach the runtime only through those grants.
 */
export async function installApiRuntimeRole(client: postgres.Sql): Promise<void> {
  await client.begin(async (transaction) => {
    await transaction`DO $$ BEGIN
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'tau_billing_runtime') THEN CREATE ROLE tau_billing_runtime NOLOGIN; END IF;
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'tau_api_runtime') THEN CREATE ROLE tau_api_runtime NOLOGIN; END IF;
    END $$`;
    await transaction`GRANT tau_billing_runtime TO tau_api_runtime`;
    // The migration login must be able to SET ROLE into the runtime roles (Supabase withholds this from
    // its owner login), without inheriting their privileges.
    await transaction`GRANT tau_api_runtime, tau_billing_runtime TO CURRENT_USER WITH INHERIT FALSE, SET TRUE`;
    // PostgreSQL 15+ already withholds this; stating it keeps an adopted older database fail-closed.
    await transaction`REVOKE CREATE ON SCHEMA public FROM PUBLIC`;
    await transaction`GRANT USAGE ON SCHEMA public TO tau_api_runtime`;
    await transaction`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO tau_api_runtime`;
    await transaction`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO tau_api_runtime`;
    await transaction`REVOKE ALL ON public.subscription, public.subscription_extension FROM tau_api_runtime`;
    // Every replica proves schema compatibility at boot by reading the migrator's bookkeeping table.
    await transaction`GRANT USAGE ON SCHEMA drizzle TO tau_api_runtime`;
    await transaction`GRANT SELECT ON drizzle.__drizzle_migrations TO tau_api_runtime`;
  });
}

/**
 * Withdraws everything Supabase grants its Data API roles by default.
 *
 * Supabase grants `anon` and `authenticated` every privilege on `public`, now and by default
 * for future tables, and PostgREST serves those roles to anyone holding the project's
 * publishable key. Tau uses Postgres as plain Postgres, so the roles keep no schema usage, no
 * table, sequence or function privilege, and no default privilege from the migration login.
 * It re-runs after every migration and is a no-op where the roles do not exist (local and CI
 * clusters).
 */
export async function installDataApiLockdown(client: postgres.Sql): Promise<void> {
  await client.begin(async (transaction) => {
    await transaction`DO $$
    DECLARE
      grantee text;
      target text;
    BEGIN
      FOREACH grantee IN ARRAY ARRAY['anon', 'authenticated'] LOOP
        CONTINUE WHEN NOT EXISTS (SELECT FROM pg_roles WHERE rolname = grantee);
        FOREACH target IN ARRAY ARRAY['public', 'billing', 'drizzle'] LOOP
          CONTINUE WHEN NOT EXISTS (SELECT FROM pg_namespace WHERE nspname = target);
          EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA %I FROM %I', target, grantee);
          EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA %I FROM %I', target, grantee);
          EXECUTE format('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA %I FROM %I', target, grantee);
          EXECUTE format('REVOKE ALL ON SCHEMA %I FROM %I', target, grantee);
          EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA %I REVOKE ALL ON TABLES FROM %I', target, grantee);
          EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA %I REVOKE ALL ON SEQUENCES FROM %I', target, grantee);
          EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA %I REVOKE ALL ON FUNCTIONS FROM %I', target, grantee);
        END LOOP;
      END LOOP;
    END $$`;
  });
}

/**
 * Protected one-shot migration job: the only identity permitted to run DDL.
 *
 * Runs on its own `max: 1` connection under the migration identity, then reinstalls the
 * billing protections and refreshes the runtime role grants (`GRANT … ON ALL TABLES` is a
 * snapshot and the trigger list is explicit, so new tables need both after every migration)
 * and the private service apps' logins (`tau_mirror`'s column grants, W13 B4, and
 * `tau_maintenance`, DC4; each password is optional), and proves the result matches the
 * build's journal head. This is the release command, so a
 * fresh database is never left without its financial triggers or runtime roles.
 * Re-running it applies nothing: the migrator's own bookkeeping table is the fence.
 */
/** SQLSTATE `lock_not_available`: a statement waited longer than `lock_timeout`. */
const lockNotAvailable = '55P03';

/** SQLSTATE `deadlock_detected`: PostgreSQL chose this transaction to give way, and rolled it back. */
const deadlockDetected = '40P01';

/** The migrator wraps PostgreSQL's error and keeps it as the `cause`. */
const isLockConflict = (error: unknown): boolean => {
  const { code, cause } = (error ?? {}) as { code?: unknown; cause?: unknown };
  return code === lockNotAvailable || code === deadlockDetected || (cause !== undefined && isLockConflict(cause));
};

export type MigrationJobOptions = {
  readonly mirrorPassword?: string;
  readonly maintenancePassword?: string;
  /**
   * How long one statement may wait for a lock before the attempt is abandoned
   * (`lock_timeout`). Default 5 s: a DDL statement queued behind a long transaction
   * holds every later write to that table behind itself, so it must give way fast.
   */
  readonly lockTimeoutMilliseconds?: number;
  /** Attempts in all, each on a fresh connection. Default 5. */
  readonly attempts?: number;
  /** Wait before attempt n + 1 is n times this. Default 2 s. */
  readonly retryDelayMilliseconds?: number;
};

const migrateOnce = async (
  databaseUrl: string,
  options: MigrationJobOptions,
): Promise<{ count: number; head: MigrationHead }> => {
  const client = createPostgresClient(databaseUrl, {
    max: 1,
    prepare: false,
    connection: {
      // eslint-disable-next-line @typescript-eslint/naming-convention -- PostgreSQL startup parameter name
      application_name: applicationNameOf('release'),
      // eslint-disable-next-line @typescript-eslint/naming-convention -- PostgreSQL startup parameter name
      lock_timeout: options.lockTimeoutMilliseconds ?? 5000,
    },
    onnotice() {
      /* Expected idempotent GRANT/REVOKE notices are not diagnostics. */
    },
  });
  try {
    await migrate(drizzle(client), { migrationsFolder });
    await installBillingProtections(client);
    await installApiRuntimeRole(client);
    await installMirrorRole(client, options.mirrorPassword);
    await installMaintenanceRole(client, options.maintenancePassword);
    await installDataApiLockdown(client);
    await assertSchemaCompatibility(client);
    const after = await readAppliedMigrations(client);
    return { count: after.count, head: await readMigrationHead() };
  } finally {
    await client.end();
  }
};

const countApplied = async (databaseUrl: string): Promise<number> => {
  const client = createPostgresClient(databaseUrl, { max: 1, prepare: false });
  try {
    const applied = await readAppliedMigrations(client);
    return applied.count;
  } finally {
    await client.end();
  }
};

/**
 * Protected one-shot migration job: the only identity permitted to run DDL.
 *
 * Runs on its own `max: 1` connection under the migration identity, then reinstalls the
 * billing protections and refreshes the runtime role grants (`GRANT … ON ALL TABLES` is a
 * snapshot and the trigger list is explicit, so new tables need both after every migration)
 * and the private service apps' logins (`tau_mirror`'s column grants, W13 B4, and
 * `tau_maintenance`, DC4; each password is optional), and proves the result matches the
 * build's journal head. This is the release command, so a
 * fresh database is never left without its financial triggers or runtime roles.
 * Re-running it applies nothing: the migrator's own bookkeeping table is the fence.
 *
 * Every statement waits at most `lockTimeoutMilliseconds` for a lock. An attempt that
 * times out or loses a deadlock has rolled back its statement (the migrator applies all pending migrations
 * in one transaction, and each install is its own transaction), so it is retried on a
 * fresh connection, a bounded number of times, and then the deploy fails.
 */
export async function runMigrationJob(
  databaseUrl: string,
  options: MigrationJobOptions = {},
): Promise<{ applied: number; head: MigrationHead }> {
  const attempts = Math.max(1, options.attempts ?? 5);
  const before = await countApplied(databaseUrl);
  for (let attempt = 1; ; attempt += 1) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- attempts are sequential by design
      const after = await migrateOnce(databaseUrl, options);
      return { applied: after.count - before, head: after.head };
    } catch (error) {
      if (!isLockConflict(error) || attempt >= attempts) {
        throw error;
      }
      // oxlint-disable-next-line no-await-in-loop -- the backoff between attempts
      await setTimeout(attempt * (options.retryDelayMilliseconds ?? 2000));
    }
  }
}
