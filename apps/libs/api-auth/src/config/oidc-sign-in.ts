import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Environment } from '@taucad/api-core';
import type { BetterAuthPlugin } from 'better-auth';
import { createAuthMiddleware } from 'better-auth/api';
import type { GenericOAuthConfig, GenericOAuthUserInfo } from 'better-auth/plugins';

/*
 * Sign in with ChatGPT and Sign in with Claude: plain OpenID Connect providers that Better Auth has no built-in for.
 * Each is on only where this deployment has a client, which the vendor issues per environment. Both ask for identity
 * scopes only: neither lets Tau use the person's ChatGPT or Claude plan.
 *
 * OpenAI: https://developers.openai.com/siwc/website
 * Anthropic (beta): https://platform.claude.com/docs/en/manage-claude/oauth-apps/sign-in-with-claude
 */

/** One vendor: where it publishes its discovery document and how a confidential client authenticates to it. */
type OidcVendor = {
  /** The Better Auth provider id; the callback is `/v1/auth/callback/<id>`. The UI repeats it (`social-providers.tsx`). */
  readonly id: 'chatgpt' | 'claude';
  readonly name: string;
  readonly issuer: string;
  readonly clientIdKey: 'CHATGPT_CLIENT_ID' | 'CLAUDE_CLIENT_ID';
  readonly clientSecretKey: 'CHATGPT_CLIENT_SECRET' | 'CLAUDE_CLIENT_SECRET';
  readonly secretMethod: 'client_secret_basic' | 'client_secret_post';
};

const claudeVendor: OidcVendor = {
  id: 'claude',
  name: 'Claude',
  issuer: 'https://identity.anthropic.com/users',
  clientIdKey: 'CLAUDE_CLIENT_ID',
  clientSecretKey: 'CLAUDE_CLIENT_SECRET',
  // Anthropic reads the secret from the body only and may refuse a request with a Basic header.
  secretMethod: 'client_secret_post',
};

const oidcVendors: readonly OidcVendor[] = [
  {
    id: 'chatgpt',
    name: 'ChatGPT',
    issuer: 'https://auth.openai.com',
    clientIdKey: 'CHATGPT_CLIENT_ID',
    clientSecretKey: 'CHATGPT_CLIENT_SECRET',
    secretMethod: 'client_secret_basic',
  },
  claudeVendor,
];

const discoveryUrlOf = (vendor: OidcVendor): string => `${vendor.issuer}/.well-known/openid-configuration`;

/** One discovery attempt's budget. Milliseconds. */
const discoveryTimeout = 5000;
/** How many discovery attempts boot makes before going without a provider. */
const discoveryAttempts = 3;

/** The ID token claims Tau reads. */
type IdTokenClaims = {
  readonly sub?: unknown;
  readonly email?: unknown;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- OIDC claim
  readonly email_verified?: unknown;
  readonly name?: unknown;
  readonly picture?: unknown;
};

/**
 * The identity a sign-in may use, or `null` to refuse it.
 *
 * Better Auth calls this only after it has verified the ID token's signature, issuer, audience and nonce, so the
 * payload is decoded here, not verified again. Refusing here, before Better Auth creates or links anything, means no
 * Tau user or account row is ever written for:
 *
 * - a response without an ID token, rather than reading the userinfo endpoint;
 * - an email the vendor has not verified (Claude leaves the claim out, for example after a sign-in with Apple);
 * - an email outside ASCII. Better Auth lowercases addresses with Unicode rules, which can turn one address into
 *   another person's (the Kelvin sign becomes `k`), and links accounts by the result.
 *
 * @param tokens - The token endpoint's response.
 * @param tokens.idToken - The vendor's ID token.
 * @returns The profile, or `null`.
 */
// oxlint-disable-next-line typescript/no-restricted-types -- Better Auth's getUserInfo contract answers null.
export const oidcUserInfo = (tokens: { readonly idToken?: string | undefined }): GenericOAuthUserInfo | null => {
  const payload = tokens.idToken?.split('.')[1];
  if (payload === undefined) {
    return null;
  }
  let claims: IdTokenClaims;
  try {
    claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as IdTokenClaims;
  } catch {
    return null;
  }
  const { sub, email, email_verified: emailVerified, name, picture } = claims;
  if (
    typeof sub !== 'string' ||
    sub === '' ||
    typeof email !== 'string' ||
    !/^[\u0021-\u007E]+$/u.test(email) ||
    emailVerified !== true
  ) {
    return null;
  }
  return {
    id: sub,
    sub,
    email,
    emailVerified: true,
    name: typeof name === 'string' ? name : '',
    image: typeof picture === 'string' ? picture : undefined,
  };
};

const providerConfig = (
  vendor: OidcVendor,
  config: Pick<ConfigService<Environment, true>, 'get'>,
): GenericOAuthConfig | undefined => {
  const clientId = config.get(vendor.clientIdKey, { infer: true });
  if (!clientId) {
    return undefined;
  }
  const clientSecret = config.get(vendor.clientSecretKey, { infer: true });
  return {
    providerId: vendor.id,
    name: vendor.name,
    // Discovery supplies the endpoints and the keys every ID token is verified against; without them, no provider.
    discoveryUrl: discoveryUrlOf(vendor),
    requireIdTokenVerification: true,
    clientId,
    // A public client sends no secret and relies on PKCE alone.
    ...(clientSecret
      ? { clientSecret, tokenEndpointAuth: { method: vendor.secretMethod } }
      : { tokenEndpointAuth: { method: 'none' } }),
    scopes: ['openid', 'profile', 'email'],
    pkce: true,
    getUserInfo: async (tokens) => oidcUserInfo(tokens),
    requireEmailVerification: true,
  };
};

const hasUsableDiscovery = async (vendor: OidcVendor, logger: Pick<Logger, 'error'>): Promise<boolean> => {
  let failure = '';
  for (let attempt = 1; attempt <= discoveryAttempts; attempt += 1) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- attempts are sequential retries
      const response = await fetch(discoveryUrlOf(vendor), { signal: AbortSignal.timeout(discoveryTimeout) });
      // oxlint-disable-next-line no-await-in-loop -- reads the attempt that answered
      const document = (response.ok ? await response.json() : undefined) as
        | { readonly issuer?: unknown; readonly jwks_uri?: unknown }
        | undefined;
      if (document?.issuer === vendor.issuer && typeof document.jwks_uri === 'string') {
        return true;
      }
      failure = response.ok ? 'unexpected issuer or no jwks_uri' : `HTTP ${response.status}`;
    } catch (error) {
      failure = String(error);
    }
  }
  logger.error(
    `Sign in with ${vendor.name} is off on this Machine: discovery failed ${discoveryAttempts} times (${failure}). Restart to retry.`,
  );
  return false;
};

/**
 * The OpenID Connect providers this process can serve.
 *
 * Better Auth fetches each discovery document while it builds the auth context, with no timeout, and every auth
 * request waits for that context; a failed fetch drops the provider for the life of the process. Checking discovery
 * here first, bounded and retried, keeps an unreachable vendor from stalling sign-in of every kind: the API boots
 * without that provider and says so.
 *
 * @param config - The API's configuration.
 * @returns The configured providers whose discovery answered.
 */
export const resolveOidcProviders = async (
  config: Pick<ConfigService<Environment, true>, 'get'>,
): Promise<GenericOAuthConfig[]> => {
  const logger = new Logger('BetterAuth');
  const providers = await Promise.all(
    oidcVendors.map(async (vendor) => {
      const provider = providerConfig(vendor, config);
      return provider !== undefined && (await hasUsableDiscovery(vendor, logger)) ? provider : undefined;
    }),
  );
  return providers.filter((provider) => provider !== undefined);
};

/**
 * Refuses a Claude callback that does not name its issuer. Anthropic always sends `iss` (RFC 9207) and asks clients to
 * stop without it; Better Auth checks a wrong `iss` but lets a missing one through.
 *
 * @param signInUrl - Tau's sign-in page, which explains the refusal.
 * @returns The plugin.
 */
export const requireClaudeIssuer = (signInUrl: string): BetterAuthPlugin => ({
  id: 'tau-claude-issuer',
  hooks: {
    before: [
      {
        matcher: (context) => context.path === '/callback/:id' && context.params?.['id'] === claudeVendor.id,
        handler: createAuthMiddleware(async (context) => {
          const query = context.query as Readonly<Record<string, unknown>> | undefined;
          if (query?.['iss'] !== claudeVendor.issuer) {
            throw context.redirect(`${signInUrl}?error=issuer_mismatch`);
          }
        }),
      },
    ],
  },
});
