import { relations } from 'drizzle-orm';
import { account, oauthAccessToken, session, user } from '#schema/auth.schema.js';

/*
 * What Better Auth may join (`advanced.database.joins`), so signing a request in is one statement: the session or
 * the native app's token together with its account. The Drizzle adapter finds a relation by its name: the model for
 * one row, the model with an `s` for many.
 */

export const sessionRelations = relations(session, ({ one }) => ({
  user: one(user, { fields: [session.userId], references: [user.id] }),
}));

export const accountRelations = relations(account, ({ one }) => ({
  user: one(user, { fields: [account.userId], references: [user.id] }),
}));

export const oauthAccessTokenRelations = relations(oauthAccessToken, ({ one }) => ({
  user: one(user, { fields: [oauthAccessToken.userId], references: [user.id] }),
}));

export const userRelations = relations(user, ({ many }) => ({
  accounts: many(account),
}));
