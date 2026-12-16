/*
 * Where Better Auth hands Tau a user or a session (branded ids ID7): the resolver and the desktop grant verifier parse
 * its ids here, once, so every handler after the guard carries `UserId` and `AuthSessionId`.
 *
 * Every user id either mint produces (`user_<21>` from Tau's `generateId` hook, 32 letters and digits from Better
 * Auth's default) is a `UserId`, so a parse never refuses a stored account; one that did would be an id no mint made,
 * and it fails loudly rather than reaching a handler as text: the request answers 500, and the log names the session,
 * never the id that failed.
 */
import { Logger } from '@nestjs/common';
import { userIdSchema } from '@taucad/types/user-id';
import type { UserId } from '@taucad/types/user-id';
import { authSessionIdSchema } from '#auth-session-id.js';
import type { AuthSession, AuthUser, BetterAuthSession, BetterAuthUser } from '#auth.type.js';

/**
 * A user id Better Auth handed Tau: a hook's `user.id`, a session's `userId`, a token row's `userId`.
 *
 * @param value - The id as Better Auth stores it.
 * @returns The user id.
 * @throws ZodError - When the value is not a user id, which no mint produces.
 */
export const authUserIdOf = (value: string): UserId => userIdSchema.parse(value);

/**
 * The signed-in user, its id parsed.
 *
 * @param user - The user as Better Auth returned it.
 * @returns The same user, its id a {@link UserId}.
 */
export const authUserOf = (user: BetterAuthUser): AuthUser => ({ ...user, id: authUserIdOf(user.id) });

/**
 * The signed-in session, its ids parsed.
 *
 * @param session - The session as Better Auth returned it.
 * @returns The same session, its id an `AuthSessionId` and its user's a {@link UserId}.
 */
export const authSessionOf = (session: BetterAuthSession): AuthSession => ({
  ...session,
  id: authSessionIdSchema.parse(session.id),
  userId: authUserIdOf(session.userId),
});

const logger = new Logger('AuthIdentity');

/**
 * A signed-in session and its user, their ids parsed: what the resolver and the desktop grant verifier hand on.
 *
 * An id that does not parse is one no mint made. It still fails the request loudly, but the error log names the
 * session first, so the account can be found; it never carries the value that failed.
 *
 * @param session - The session as Better Auth returned it.
 * @param user - Its user as Better Auth returned it.
 * @returns Both, their ids parsed.
 * @throws ZodError - When an id does not parse, after the error is logged.
 */
export const signedInOf = (
  session: BetterAuthSession,
  user: BetterAuthUser,
): Readonly<{ session: AuthSession; user: AuthUser }> => {
  try {
    return { session: authSessionOf(session), user: authUserOf(user) };
  } catch (error) {
    const sessionId = authSessionIdSchema.safeParse(session.id);
    logger.error(
      sessionId.success ? { sessionId: sessionId.data } : {},
      "A signed-in session's ids do not parse, so the request fails",
    );
    throw error;
  }
};
