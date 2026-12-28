import { bigint, index, integer, pgTable, primaryKey, text, timestamp } from 'drizzle-orm/pg-core';
import { user } from '#schema/auth.schema.js';
import { githubConnection } from '#schema/github.schema.js';

/* oxlint-disable @typescript-eslint/no-unsafe-return -- Drizzle `references(() => …)` FK factories defer table symbols */

/**
 * The public halves of the keys a person's devices sign with. The private halves never leave the device.
 *
 * A removed device keeps its row: what it signed must still be told apart from what a stranger signed, and its keys
 * must never come back.
 */
export const signingDevice = pgTable(
  'signing_device',
  {
    /** The OpenPGP fingerprint of the key that seals, in small hex. It also names the device's branch of seals. */
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    label: text('label').notNull(),
    /** When the device made its keys, in seconds since 1970. Part of both fingerprints. */
    keysMadeAt: integer('keys_made_at').notNull(),
    /** The OpenPGP fingerprint of the key that signs versions, in small hex. */
    versionFingerprint: text('version_fingerprint').notNull().unique(),
    /** P-256, the two coordinates, in base64. */
    versionKey: text('version_key').notNull(),
    /** Ed25519 followed by ML-DSA-65, in base64. */
    sealKey: text('seal_key').notNull(),
    addedAt: timestamp('added_at', { withTimezone: true }).defaultNow().notNull(),
    removedAt: timestamp('removed_at', { withTimezone: true }),
  },
  (table) => [index('signing_device_user_idx').on(table.userId)],
);

/**
 * The key a device signs with for one GitHub account, as Tau added it there. The row is written before GitHub is asked,
 * so that a key whose number was never heard can still be found and taken away.
 */
export const githubSigningKey = pgTable(
  'github_signing_key',
  {
    connectionId: text('connection_id')
      .notNull()
      .references(() => githubConnection.id, { onDelete: 'cascade' }),
    deviceId: text('device_id')
      .notNull()
      .references(() => signingDevice.id, { onDelete: 'cascade' }),
    /** The OpenPGP fingerprint of the key, in small hex. */
    fingerprint: text('fingerprint').notNull(),
    /** What GitHub calls the key. Null until GitHub has answered. */
    githubKeyId: bigint('github_key_id', { mode: 'number' }),
    /** When Tau noticed that the person deleted the key on GitHub. It is not put back unless they ask. */
    deletedThereAt: timestamp('deleted_there_at', { withTimezone: true }),
  },
  (table) => [
    primaryKey({ columns: [table.connectionId, table.deviceId] }),
    index('github_signing_key_device_idx').on(table.deviceId),
  ],
);

/* oxlint-enable @typescript-eslint/no-unsafe-return -- see file-leading disable */
