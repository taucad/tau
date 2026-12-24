import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { DatabaseService } from '@taucad/api-database';
import { oauthAccessToken, oauthRefreshToken } from '@taucad/api-database/schema';
import { nativeClientIds } from '#config/desktop-oauth.js';
import type { BetterAuthUser } from '#auth.type.js';

/**
 * Ends every native app sign-in an account holds (Tau Desktop, Rev0): its refresh tokens are revoked and its access tokens deleted, so
 * each desktop is refused on its next request and cannot refresh.
 *
 * A password reset or change calls it. Better Auth ends the account's sessions then, but a desktop sign-in is not a
 * session: its `offline_access` refresh token outlives the browser session that approved it, by design (spike finding
 * 3). A new password is the moment the owner takes the account back, so the desktops sign in again too.
 *
 * It takes the account as Better Auth handed it, unparsed: the password has already changed when the hooks call it, so
 * no parse may stand between the change and the revocation (branded ids ID7).
 *
 * @param database - The API's Drizzle database.
 * @param account - The account, its id as Better Auth stores it.
 */
export const revokeDesktopSignIns = async (
  database: DatabaseService['database'],
  account: Pick<BetterAuthUser, 'id'>,
): Promise<void> => {
  await database
    .update(oauthRefreshToken)
    .set({ revoked: new Date() })
    .where(
      and(
        eq(oauthRefreshToken.userId, account.id),
        inArray(oauthRefreshToken.clientId, [...nativeClientIds]),
        isNull(oauthRefreshToken.revoked),
      ),
    );
  await database
    .delete(oauthAccessToken)
    .where(and(eq(oauthAccessToken.userId, account.id), inArray(oauthAccessToken.clientId, [...nativeClientIds])));
};
