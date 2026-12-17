/*
 * The Better Auth session id kind (TypeScript policy § 14; branded ids ID7). It names the sign-in a request presented:
 * a Better Auth `session.id`, or, for Tau Desktop's OAuth access token, the grant's family id (its authorization code
 * id, or the token row's own id), which stays the same across refreshes. A GitHub connect attempt binds to it.
 *
 * Opaque: Tau's `generateId` hook mints `sess_` and 21 letters or digits, but the desktop family id is whatever id the
 * OAuth provider gave the code or token row, and older rows may hold Better Auth's default ids. Any characters, 1 to
 * 256 of them, so no session a client already holds is refused.
 *
 * App-private: no published package names it.
 */
import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/** One sign-in: a Better Auth session, or a Tau Desktop grant's family. */
export type AuthSessionId = Id<'AuthSessionId'>;

/** Validates and brands a session id: any characters, 1 to 256 of them. */
export const authSessionIdSchema: IdSchema<AuthSessionId> = idSchema(
  opaqueIdFormat({ noun: 'session id', maxLength: 256, alphabet: 'any' }),
);
