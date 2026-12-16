import type { getSession } from 'better-auth/api';
import type { UserId } from '@taucad/types/user-id';
import type { AuthSessionId } from '#auth-session-id.js';

type UserSession = NonNullable<Awaited<ReturnType<ReturnType<typeof getSession>>>>;

/** A user as Better Auth stores it, before Tau parses its id (`authUserOf`). */
export type BetterAuthUser = UserSession['user'];

/** A session as Better Auth stores it, before Tau parses its ids (`authSessionOf`). */
export type BetterAuthSession = UserSession['session'];

/** The signed-in user, its id parsed as a {@link UserId}. */
export type AuthUser = Omit<BetterAuthUser, 'id'> & { id: UserId };

/** The signed-in session, its own id and its user's parsed. */
export type AuthSession = Omit<BetterAuthSession, 'id' | 'userId'> & { id: AuthSessionId; userId: UserId };
