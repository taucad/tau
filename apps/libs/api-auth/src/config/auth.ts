import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
// oxlint-disable-next-line tau-lint/no-postgres-client-outside-api-database -- The schema generator's client never connects.
import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { staticAuthConfig } from '#config/auth-static.config.js';

/**
 * Better Auth instance for CLI schema generation (`nx run api-auth:auth-schema-generate`).
 *
 * Creating it logs Better Auth's warnings for the missing secret and base URL, so only the
 * CLI may import this module. The runtime and tests import `#config/auth-static.config.js`.
 * Mock database connection - the CLI only needs the config structure, not a real connection.
 * @see https://www.better-auth.com/docs/concepts/cli#generate
 */
const client = postgres('');
const db = drizzle(client);

export const auth = betterAuth({
  database: drizzleAdapter(db, { provider: 'pg' }),
  ...staticAuthConfig,
});
