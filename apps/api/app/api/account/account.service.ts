import { Injectable } from '@nestjs/common';
import { and, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { isNativeClientId, nativeClientIds, nativeClientNames } from '@taucad/api-auth';
import type { NativeClientId } from '@taucad/api-auth';
import { DatabaseService } from '@taucad/api-database';
import { oauthAccessToken, oauthRefreshToken } from '@taucad/api-database/schema';
import { Span } from '@taucad/api-observability';
import type { UserId } from '@taucad/types/user-id';
import type { AuthSessionId } from '@taucad/api-auth';

/** Days after the first sign-in at which a desktop sign-in ends however often it refreshes (ruling D3=B, P1). */
const desktopSignInDays = 90;

/** One sign-in of a native app (Tau Desktop or Rev0), as the web's Security settings list it. */
export type DesktopSignIn = {
  /** The refresh family: the same for every token one sign-in rotates through. */
  readonly id: string;
  /** The app's name, as a person knows it. */
  readonly client: (typeof nativeClientNames)[NativeClientId];
  readonly signedInAt: string;
  /** When it last refreshed: about hourly while the app is in use. */
  readonly lastActiveAt: string;
  /** When it ends whatever happens: 90 days after `signedInAt`. */
  readonly endsAt: string;
};

/**
 * The account's native app sign-ins, listed and revoked by refresh family. The provider keeps one consent per account
 * and client, and deleting it revokes nothing, so the family is the unit a person can see and end (spike finding 4).
 */
@Injectable()
export class AccountService {
  public constructor(private readonly databaseService: DatabaseService) {}

  /**
   * The live sign-ins: a family with an unrevoked, unexpired refresh token, inside its 90 days.
   *
   * @param userId - The signed-in account.
   * @returns Newest activity first.
   */
  @Span()
  public async listDesktopSignIns(userId: UserId): Promise<DesktopSignIn[]> {
    const signedInAt = sql<Date>`min(${oauthRefreshToken.createdAt})`;
    const lastActiveAt = sql<Date>`max(${oauthRefreshToken.createdAt})`;
    const rows = await this.databaseService.database
      .select({
        id: oauthRefreshToken.authorizationCodeId,
        clientId: oauthRefreshToken.clientId,
        signedInAt,
        lastActiveAt,
      })
      .from(oauthRefreshToken)
      .where(
        and(
          eq(oauthRefreshToken.userId, userId),
          inArray(oauthRefreshToken.clientId, [...nativeClientIds]),
          isNotNull(oauthRefreshToken.authorizationCodeId),
        ),
      )
      .groupBy(oauthRefreshToken.authorizationCodeId, oauthRefreshToken.clientId)
      .having(
        and(
          sql`bool_or(${oauthRefreshToken.revoked} is null and ${oauthRefreshToken.expiresAt} > now())`,
          sql`min(${oauthRefreshToken.createdAt}) > now() - make_interval(days => ${desktopSignInDays})`,
        ),
      )
      .orderBy(desc(lastActiveAt));
    return rows.flatMap((row): DesktopSignIn[] => {
      if (row.id === null || !isNativeClientId(row.clientId)) {
        return [];
      }
      const started = new Date(row.signedInAt);
      return [
        {
          id: row.id,
          client: nativeClientNames[row.clientId],
          signedInAt: started.toISOString(),
          lastActiveAt: new Date(row.lastActiveAt).toISOString(),
          endsAt: new Date(started.getTime() + desktopSignInDays * 24 * 60 * 60 * 1000).toISOString(),
        },
      ];
    });
  }

  /**
   * End one sign-in: its refresh tokens are revoked and its access tokens deleted, so the desktop is refused on its
   * next request and cannot refresh.
   *
   * @param userId - The signed-in account; another account's family is not found.
   * @param signInId - The family id from {@link listDesktopSignIns}.
   * @returns `false` when the account has no such sign-in.
   */
  @Span()
  public async revokeDesktopSignIn(userId: UserId, signInId: AuthSessionId): Promise<boolean> {
    const family = and(
      eq(oauthRefreshToken.userId, userId),
      inArray(oauthRefreshToken.clientId, [...nativeClientIds]),
      eq(oauthRefreshToken.authorizationCodeId, signInId),
    );
    return this.databaseService.database.transaction(async (tx) => {
      const found = await tx.select({ id: oauthRefreshToken.id }).from(oauthRefreshToken).where(family).limit(1);
      if (found.length === 0) {
        return false;
      }
      await tx
        .update(oauthRefreshToken)
        .set({ revoked: new Date() })
        .where(and(family, isNull(oauthRefreshToken.revoked)));
      await tx
        .delete(oauthAccessToken)
        .where(
          and(
            eq(oauthAccessToken.userId, userId),
            inArray(oauthAccessToken.clientId, [...nativeClientIds]),
            eq(oauthAccessToken.authorizationCodeId, signInId),
          ),
        );
      return true;
    });
  }
}
