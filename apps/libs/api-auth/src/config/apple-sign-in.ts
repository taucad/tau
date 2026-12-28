import { createPrivateKey, sign } from 'node:crypto';
import type { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Environment } from '@taucad/api-core';
import type { DatabaseService } from '@taucad/api-database';
import type { UserId } from '@taucad/types/user-id';
import { account } from '@taucad/api-database/schema';
import { symmetricDecrypt } from 'better-auth/crypto';
import { and, eq } from 'drizzle-orm';

/*
 * Sign in with Apple on Tau's sign-in page. App Review guideline 4.8 asks an app that offers Google or GitHub sign-in
 * to offer a login that can hide the person's email too, and Rev0 signs in through that page.
 */

const appleIssuer = 'https://appleid.apple.com';

/** Seconds a client secret is valid for. One is signed for each use, so it only has to outlive the request. */
const clientSecretLifetime = 5 * 60;

/** Milliseconds a revocation may take: an account deletion never waits longer on Apple. */
const revocationTimeout = 5000;

/** The Services ID a browser signs in with, and the key that signs its client secrets. */
export type AppleSignIn = {
  readonly clientId: string;
  readonly teamId: string;
  readonly keyId: string;
  /** The `.p8` file's PEM text. */
  readonly privateKey: string;
};

/**
 * Reads the Apple configuration. The environment schema admits all four values or none.
 *
 * @param config - The API's configuration.
 * @returns The configuration, or `undefined` where Sign in with Apple is not set up.
 */
export const readAppleSignIn = (config: Pick<ConfigService<Environment, true>, 'get'>): AppleSignIn | undefined => {
  const clientId = config.get('APPLE_CLIENT_ID', { infer: true });
  const teamId = config.get('APPLE_TEAM_ID', { infer: true });
  const keyId = config.get('APPLE_KEY_ID', { infer: true });
  const privateKey = config.get('APPLE_PRIVATE_KEY', { infer: true });
  return clientId && teamId && keyId && privateKey ? { clientId, teamId, keyId, privateKey } : undefined;
};

const encodePart = (part: Readonly<Record<string, unknown>>): string =>
  Buffer.from(JSON.stringify(part)).toString('base64url');

/**
 * Signs a client secret: the ES256 JWT Apple takes in place of a stored secret.
 *
 * @param signIn - The Apple configuration.
 * @returns The compact JWT.
 */
export const appleClientSecret = (signIn: AppleSignIn): string => {
  const issuedAt = Math.floor(Date.now() / 1000);
  const body = `${encodePart({ alg: 'ES256', kid: signIn.keyId })}.${encodePart({
    iss: signIn.teamId,
    iat: issuedAt,
    exp: issuedAt + clientSecretLifetime,
    aud: appleIssuer,
    sub: signIn.clientId,
  })}`;
  const signature = sign('sha256', Buffer.from(body), {
    key: createPrivateKey(signIn.privateKey),
    dsaEncoding: 'ieee-p1363',
  });
  return `${body}.${signature.toString('base64url')}`;
};

/**
 * Better Auth's Apple provider options. The secret is a getter, read at each token request: Apple refuses one older
 * than six months, and a Machine may run for longer than a secret signed at boot would last.
 *
 * @param signIn - The Apple configuration.
 * @returns The provider options.
 */
export const appleProviderOptions = (
  signIn: AppleSignIn,
): { readonly clientId: string; readonly clientSecret: string } => ({
  clientId: signIn.clientId,
  get clientSecret() {
    return appleClientSecret(signIn);
  },
});

/**
 * Withdraws an account's Apple authorization (`POST /auth/revoke`), so Tau leaves the person's list of apps that use
 * their Apple Account. Best effort: Apple being down never keeps an account from being deleted, and the person can
 * remove the app in their Apple settings.
 *
 * @param context - The database, the secret that encrypts stored provider tokens, the configuration and the logger.
 * @param userId - The account being deleted.
 */
export const revokeAppleAuthorization = async (
  context: {
    readonly database: DatabaseService['database'];
    readonly secret: string;
    readonly signIn: AppleSignIn;
    readonly logger: Pick<Logger, 'warn'>;
  },
  userId: UserId,
): Promise<void> => {
  try {
    const [linked] = await context.database
      .select({ refreshToken: account.refreshToken })
      .from(account)
      .where(and(eq(account.userId, userId), eq(account.providerId, 'apple')))
      .limit(1);
    if (!linked?.refreshToken) {
      return;
    }
    const response = await fetch(`${appleIssuer}/auth/revoke`, {
      method: 'POST',
      /* eslint-disable @typescript-eslint/naming-convention -- OAuth wire parameters (RFC 7009) */
      body: new URLSearchParams({
        client_id: context.signIn.clientId,
        client_secret: appleClientSecret(context.signIn),
        token: await symmetricDecrypt({ key: context.secret, data: linked.refreshToken }),
        token_type_hint: 'refresh_token',
      }),
      /* eslint-enable @typescript-eslint/naming-convention -- OAuth wire parameters */
      signal: AbortSignal.timeout(revocationTimeout),
    });
    if (!response.ok) {
      context.logger.warn(`Apple refused to withdraw the authorization of ${userId}: ${String(response.status)}`);
    }
  } catch (error) {
    context.logger.warn(`Apple's authorization of ${userId} was not withdrawn: ${String(error)}`);
  }
};
