import { createHash } from 'node:crypto';
import type { Auth } from 'better-auth';
import { isNativeClientId, nativeClientIds } from '#config/desktop-oauth.js';
import { signedInOf } from '#auth-identity.js';
import type { AuthSession, AuthUser, BetterAuthSession, BetterAuthUser } from '#auth.type.js';

/**
 * Which kind of client a request authenticated as: a browser (or CLI) Better Auth session, or a native app's OAuth
 * access token (Tau Desktop's or Rev0's, both `desktop`). Account governance stays with `web` (operator ruling D1=A); see `RequireWebSession`.
 */
export type AuthClientKind = 'web' | 'desktop';

type AccessTokenRow = {
  readonly id: string;
  readonly clientId: string;
  readonly userId?: string;
  readonly authorizationCodeId?: unknown;
  readonly expiresAt: Date;
  readonly createdAt: Date;
  readonly revoked?: unknown;
  /** The joined account. */
  // oxlint-disable-next-line typescript/no-restricted-types -- Better Auth's adapter answers a missing joined row with null.
  readonly user?: BetterAuthUser | null;
};

/** A verified desktop access token: the account, and a synthetic session that carries no credential. */
export type DesktopGrant = {
  readonly session: AuthSession;
  readonly user: AuthUser;
};

/**
 * Whether a bearer value could be Tau Desktop's opaque access token rather than a signed Better Auth session token
 * (`<token>.<signature>`, which `bearer({ requireSignature: true })` accepts).
 *
 * @param bearer - The value after `Bearer `.
 * @returns `true` for a value with no signature part.
 */
export const isOpaqueBearer = (bearer: string): boolean => bearer.length >= 16 && !bearer.includes('.');

/** The provider's stored form of a token (`storeTokens: 'hashed'`). */
const storedAccessToken = (token: string): string => createHash('sha256').update(token).digest('base64url');

/** How long a client's `disabled` flag is trusted for before it is read again. Milliseconds. */
const clientStatusTrust = 30_000;

/**
 * Verifies the native apps' OAuth access tokens (Tau Desktop, Rev0) for Tau's own API, gateways and git transport (execution plan E7, E8).
 *
 * The token is checked on its own record: a client of Tau's own, not revoked, not expired, an account that still
 * exists, and a client that is not disabled. The browser session that approved the sign-in is deliberately **not**
 * consulted: once issued, a desktop grant is independent of that session, which may expire or sign out (spike
 * finding 3; the provider's own validation would mark the token inactive then, and keep doing so after refresh).
 */
export class DesktopGrantVerifier {
  private clientStatus: { readonly enabled: ReadonlySet<string>; readonly readAt: number } | undefined;

  public constructor(private readonly auth: Auth) {}

  /**
   * Verify one bearer value.
   *
   * @param bearer - The value after `Bearer `.
   * @returns The grant, or `undefined` when the value is not a live desktop access token.
   */
  public async verify(bearer: string): Promise<DesktopGrant | undefined> {
    if (!isOpaqueBearer(bearer)) {
      return undefined;
    }
    const context = await this.auth.$context;
    /* Side by side, so a sign-in waits for one round trip also when the clients are due to be read again. */
    const [row, enabledClients] = await Promise.all([
      context.adapter.findOne<AccessTokenRow>({
        model: 'oauthAccessToken',
        where: [{ field: 'token', value: storedAccessToken(bearer) }],
        join: { user: true },
      }),
      this.enabledClients(),
    ]);
    if (
      row === null ||
      !isNativeClientId(row.clientId) ||
      (row.revoked !== null && row.revoked !== undefined) ||
      new Date(row.expiresAt).getTime() <= Date.now() ||
      typeof row.userId !== 'string'
    ) {
      return undefined;
    }
    if (!enabledClients.has(row.clientId)) {
      return undefined;
    }
    const { user } = row;
    if (user === null || user === undefined) {
      return undefined;
    }
    const familyId =
      typeof row.authorizationCodeId === 'string' && row.authorizationCodeId !== '' ? row.authorizationCodeId : row.id;
    const session: BetterAuthSession = {
      // One desktop sign-in keeps this id across refreshes: what a GitHub connect attempt binds to.
      id: familyId,
      userId: user.id,
      // Never the bearer: nothing downstream may treat this session as a credential.
      token: '',
      createdAt: new Date(row.createdAt),
      updatedAt: new Date(row.createdAt),
      expiresAt: new Date(row.expiresAt),
      ipAddress: undefined,
      userAgent: undefined,
    };
    return signedInOf(session, user);
  }

  /** The native clients that exist and are not disabled, as read within the last {@link clientStatusTrust}. */
  private async enabledClients(): Promise<ReadonlySet<string>> {
    const now = Date.now();
    if (this.clientStatus !== undefined && now - this.clientStatus.readAt < clientStatusTrust) {
      return this.clientStatus.enabled;
    }
    const context = await this.auth.$context;
    const clients = await context.adapter.findMany<{ clientId: string; disabled?: unknown }>({
      model: 'oauthClient',
      where: [{ field: 'clientId', operator: 'in', value: [...nativeClientIds] }],
    });
    const enabled = new Set(clients.filter((client) => client.disabled !== true).map((client) => client.clientId));
    this.clientStatus = { enabled, readAt: now };
    return enabled;
  }
}
