import type { BetterAuthOptions, LogLevel as BetterAuthLogLevel, ModelNames } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { APIError, createAuthMiddleware, createEmailVerificationToken } from 'better-auth/api';
import { apiKey } from '@better-auth/api-key';
import { bearer, genericOAuth, magicLink, oneTimeToken } from 'better-auth/plugins';
import type { GenericOAuthConfig } from 'better-auth/plugins';
import type { ConfigService } from '@nestjs/config';
import type { LogLevel } from '@nestjs/common';
import { ConflictException, Logger } from '@nestjs/common';
import { wirePaymentActionSchema } from '@taucad/billing';
import type { WirePaymentAction } from '@taucad/billing';
import type { IdPrefix } from '@taucad/types';
import { idPrefix } from '@taucad/types/constants';
import { generatePrefixedId } from '@taucad/utils/id';
import type { DatabaseService } from '@taucad/api-database';
import { eq } from 'drizzle-orm';
import { storageTombstone, user as userTable } from '@taucad/api-database/schema';
import type { Environment } from '@taucad/api-core';
import { staticAuthConfig } from '#config/auth-static.config.js';
import { cliDeviceAuthorization } from '#config/cli-device-authorization.js';
import { desktopOauthProvider, desktopTokenPolicy } from '#config/desktop-oauth.js';
import { appleProviderOptions, readAppleSignIn, revokeAppleAuthorization } from '#config/apple-sign-in.js';
import { requireClaudeIssuer } from '#config/oidc-sign-in.js';
import { revokeDesktopSignIns } from '#desktop-sign-ins.js';
import { authUserIdOf } from '#auth-identity.js';
import type { UserId } from '@taucad/types/user-id';
import { emailDomainNotAllowed, isEmailDomainAllowed } from '#email-domain-allowlist.js';
import type { EmailService } from '@taucad/api-email';
import type { AccountDeletionGate, AccountDeletionHook, AuthRateLimitStore } from '#auth-extensions.js';
import {
  buildFrontendForgotPasswordUrl,
  buildFrontendMagicLinkVerifyUrl,
  buildFrontendResetPasswordUrl,
  buildFrontendSignInUrl,
  buildFrontendVerificationUrl,
  deviceFromRequest,
  tokenLifetimeSeconds,
} from '@taucad/api-email';

/** D10: thirty days between a deletion and the purge that may follow it. Milliseconds. */
const storageTombstoneGrace = 30 * 24 * 60 * 60 * 1000;

// The recipient's timezone is not knowable from the reset request, so the row states UTC explicitly
// rather than implying a local time the reader would have to second-guess.
const formatChangedAt = (at: Date): string =>
  `${new Intl.DateTimeFormat('en-NZ', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }).format(at)} UTC`;

/** A refused deletion as Better Auth answers it: the billing closure endpoint's `code` and pending payment `action`. */
type DeletionRefusalBody = {
  readonly code: string;
  readonly message: string;
  readonly action?: WirePaymentAction;
};

/**
 * Rethrows the financial closure's refusal as Better Auth's own error type.
 *
 * Better Auth answers anything else a hook throws with an empty 500, so a deletion refused while a payment
 * was still pending reached the customer as an internal error. The conflict keeps the `code`, the message
 * and the pending payment `action` that the billing closure endpoint answers the same refusal with.
 *
 * @param error - What `prepareForAuthDeletion` threw.
 * @returns A Better Auth 409 for a closure conflict; any other error unchanged.
 */
const deletionRefusal = (error: unknown): unknown => {
  if (!(error instanceof ConflictException)) {
    return error;
  }
  const response = error.getResponse();
  const fields = typeof response === 'object' ? response : {};
  const message =
    typeof response === 'string'
      ? response
      : 'message' in fields && typeof fields.message === 'string'
        ? fields.message
        : error.message;
  const action = wirePaymentActionSchema.safeParse('action' in fields ? fields.action : undefined);
  const body: DeletionRefusalBody = {
    code: 'code' in fields && typeof fields.code === 'string' ? fields.code : 'CONFLICT',
    message,
    ...(action.success ? { action: action.data } : {}),
  };
  return new APIError('CONFLICT', body);
};

/** The `callbackURL` a sign-up request carried, read from a clone so the request itself is untouched. */
const callbackFromRequest = async (request: Request | undefined): Promise<string> => {
  try {
    const body: unknown = await request?.clone().json();
    if (typeof body === 'object' && body !== null && 'callbackURL' in body && typeof body.callbackURL === 'string') {
      return body.callbackURL;
    }
  } catch {
    // No body or not JSON: the verification link falls back to the home page.
  }
  return '/';
};

/**
 * Better Auth writes addresses into its own messages ("Sign-up attempt for existing email: …"). Logs carry the
 * domain only, as `EmailService` already does for recipients.
 */
export const redactEmailAddresses = (message: string): string =>
  message.replaceAll(/[\w.+-]+@([\w-]+(?:\.[\w-]+)+)/gu, 'recipient@$1');

type RateLimitStorage = NonNullable<NonNullable<BetterAuthOptions['rateLimit']>['customStorage']>;

/**
 * Better Auth's rate limits on the shared store, so both Machines count the same requests. A store error lets the
 * request through: Redis being down already takes the Machine out of rotation, and locking every user out of
 * sign-in on top of that would turn a degraded API into an outage.
 */
const sharedRateLimitStorage = (store: AuthRateLimitStore, logger: Logger): RateLimitStorage => ({
  async consume(key, rule) {
    try {
      const result = await store.consume({
        key: `auth:rl:${key}`,
        limit: rule.max,
        windowSeconds: rule.window,
      });
      return {
        allowed: result.allowed,
        retryAfter: result.allowed ? null : result.retryAfterSeconds,
      };
    } catch (error) {
      logger.warn(`Auth rate limit store unavailable; allowing the request: ${String(error)}`);
      return { allowed: true, retryAfter: null };
    }
  },
});

/**
 * Mapping between BetterAuth models and ID prefixes.
 */
const prefixFromModel: Record<Exclude<ModelNames, ''>, IdPrefix> = {
  account: idPrefix.account,
  organization: idPrefix.organization,
  user: idPrefix.user,
  session: idPrefix.session,
  verification: idPrefix.verification,
  'rate-limit': idPrefix.rateLimit,
  'two-factor': idPrefix.twoFactor,
  member: idPrefix.member,
  invitation: idPrefix.invitation,
  jwks: idPrefix.jwks,
  passkey: idPrefix.passkey,
  apikey: idPrefix.secretKey,
};

/** The `@better-auth/oauth-provider` models (desktop sign-in), which Better Auth's `ModelNames` does not list. */
const prefixFromPluginModel: Readonly<Record<string, IdPrefix>> = {
  deviceCode: idPrefix.verification,
  oauthClient: idPrefix.oauthClient,
  oauthRefreshToken: idPrefix.oauthRefreshToken,
  oauthAccessToken: idPrefix.oauthAccessToken,
  oauthConsent: idPrefix.oauthConsent,
  oauthResource: idPrefix.oauthResource,
  oauthClientResource: idPrefix.oauthClientResource,
  oauthClientAssertion: idPrefix.oauthClientAssertion,
};

/**
 * Mapping between BetterAuth log levels and NestJS log levels.
 */
/**
 * The session snapshot's shape version. Bumping it and deploying invalidates every snapshot without
 * signing anyone out; bump it when the cached shape changes.
 */
export const sessionCacheVersion = '1';

const loggerFromLogLevel = {
  error: 'error',
  warn: 'warn',
  info: 'log',
  debug: 'debug',
  success: 'log',
} as const satisfies Record<BetterAuthLogLevel, LogLevel>;

type BetterAuthConfigOptions = {
  databaseService: DatabaseService;
  configService: ConfigService<Environment, true>;
  emailService: EmailService;
  /** The financial account closure in Tau Cloud; it may refuse the deletion. */
  closure?: AccountDeletionGate | undefined;
  /**
   * The rest of an accepted deletion, in order: stopping the account's cloud
   * hosts before the cascade takes their rows (W10 a4) ahead of the tombstone,
   * erasing its agent evidence after it (T13).
   */
  deletionHooks?: readonly AccountDeletionHook[] | undefined;
  /** Shared rate-limit counter; without it Better Auth counts in this process only. */
  rateLimitStore?: AuthRateLimitStore | undefined;
  /** Sign in with ChatGPT and Claude, from `resolveOidcProviders`; none by default. */
  oidcProviders?: readonly GenericOAuthConfig[] | undefined;
};

/**
 * This config specifies the runtime configuration for BetterAuth.
 * It extends the static configuration with runtime-specific options
 * using NestJS dependency injection.
 */
export function getBetterAuthConfig(options: BetterAuthConfigOptions): BetterAuthOptions {
  const logger = new Logger('BetterAuth');
  const { databaseService, configService, emailService } = options;
  const deletionHooks = options.deletionHooks ?? [];
  const baseURL = configService.get('AUTH_URL', { infer: true });
  const secureCookies = new URL(baseURL).protocol === 'https:';
  const allowedEmailDomains = configService.get('TAU_AUTH_ALLOWED_EMAIL_DOMAINS', { infer: true });
  const frontendURL = configService.get('TAU_FRONTEND_URL', { infer: true });
  const authSecret = configService.get('AUTH_SECRET', { infer: true });
  const sessionCacheMaxAge = configService.get('AUTH_SESSION_CACHE_MAX_AGE_SECONDS', { infer: true });
  const appleSignIn = readAppleSignIn(configService);

  const sendVerification = async (user: { readonly email: string }, generatedUrl: string, token: string) =>
    emailService.sendVerification({
      email: user.email,
      url: buildFrontendVerificationUrl({ frontendURL, generatedUrl, token }),
    });

  const sendPasswordChanged = async (user: { readonly email: string }, request: Request | Headers | undefined) =>
    emailService.sendPasswordChanged({
      email: user.email,
      changedAt: formatChangedAt(new Date()),
      url: buildFrontendForgotPasswordUrl({ frontendURL }),
      device: deviceFromRequest(request),
    });

  /**
   * Runtime plugin configuration with custom options.
   * IMPORTANT: This array must have the same number of plugins as staticAuthConfig.plugins
   * in auth.ts. Add/remove plugins in both places to maintain sync.
   */
  const runtimePlugins = [
    apiKey({
      requireName: true,
      customKeyGenerator() {
        return generatePrefixedId(idPrefix.secretKey);
      },
    }),
    magicLink({
      expiresIn: tokenLifetimeSeconds.magicLink,
      // The `verification` row holds a hash, so a database read never yields a usable sign-in link.
      storeToken: 'hashed',
      // `context` is optional on this callback, so the device row is best-effort and omits itself.
      async sendMagicLink({ email, url, token }, context) {
        await emailService.sendMagicLink({
          email,
          url: buildFrontendMagicLinkVerifyUrl({
            frontendURL: configService.get('TAU_FRONTEND_URL', { infer: true }),
            generatedUrl: url,
            token,
          }),
          device: deviceFromRequest(context?.request),
        });
      },
    }),
    // Desktop sign-in handoff (ruling D7) — must mirror auth.ts at this index.
    oneTimeToken({ storeToken: 'hashed' }),
    cliDeviceAuthorization(configService.get('TAU_FRONTEND_URL', { infer: true })),
    // Tau Desktop sign-in (desktop sign-in execution plan DSI-1) — must mirror auth.ts at these indexes.
    desktopOauthProvider(frontendURL),
    desktopTokenPolicy(),
    genericOAuth({ config: [...(options.oidcProviders ?? [])] }),
    requireClaudeIssuer(buildFrontendSignInUrl({ frontendURL })),
    // `bearer()` stays LAST (see auth.ts).
    // Only signed session tokens (`token.signature`): a session row alone never authenticates.
    bearer({ requireSignature: true }),
  ];

  // Validation: Ensure plugin arrays are in sync
  if (staticAuthConfig.plugins.length !== runtimePlugins.length) {
    throw new Error(
      `Plugin configuration mismatch! ` +
        `auth.ts has ${staticAuthConfig.plugins.length} plugin(s), ` +
        `but runtime config has ${runtimePlugins.length} plugin(s). ` +
        `Please ensure both files declare the same plugins.`,
    );
  }

  return {
    // Spread static configuration
    ...staticAuthConfig,

    session: {
      ...staticAuthConfig.session, // Keeps expiresIn and updateAge
      // The cookie cache (auth session cookie blueprint D1): an encrypted snapshot answers cookie GETs for
      // maxAge seconds. The request and cookie boundary in AuthModule and the guard keeps it to those.
      cookieCache:
        sessionCacheMaxAge > 0
          ? { enabled: true, maxAge: sessionCacheMaxAge, strategy: 'jwe', version: sessionCacheVersion }
          : { enabled: false },
    },

    user: {
      deleteUser: {
        enabled: true,
        /**
         * D10: one storage lifecycle, and it starts here.
         *
         * Deleting the account cascades away every row that references it —
         * projects, `project_git`, LFS reservations — but nothing in that
         * cascade touches a byte in the object store, and afterwards nobody can
         * say which prefixes were the account's. So the tombstone is written
         * inside the same hook, and carries no foreign key, so the cascade that
         * follows cannot take it with the rows. W6's purge job is its only
         * reader, and `purge_after` is when it may act: thirty days out for an
         * ordinary deletion, and moved to now when an erasure request is
         * verified.
         *
         * **After the closure, not before it.** `prepareForAuthDeletion` can
         * refuse the deletion outright, and the tombstone is idempotent by
         * `owner_id` — so a row written before a refusal would still be there
         * when the account was really deleted weeks later, and
         * `onConflictDoNothing` would keep the abandoned attempt's `purge_after`
         * rather than starting the window again. The closure deletes no bytes
         * of its own, so writing first bought nothing to pay for that.
         */
        beforeDelete: async (user, request) => {
          // Inside the try: an id no mint made fails the deletion before anything is closed or written.
          let userId: UserId;
          try {
            userId = authUserIdOf(user.id);
            await options.closure?.prepareForAuthDeletion({ authUserId: userId, request });
          } catch (error) {
            throw deletionRefusal(error);
          }
          /* After the closure, which may still refuse: a cloud host holds a
             clone of the account's project, so it stops before the account
             goes, and never for a deletion that was refused (W10 a4). */
          for (const hook of deletionHooks.filter(({ stage }) => stage === 'before-storage-tombstone')) {
            // oxlint-disable-next-line no-await-in-loop -- the steps run in the order bound, each after the last
            await hook.run({ userId });
          }
          await databaseService.database
            .insert(storageTombstone)
            .values({ ownerId: userId, purgeAfter: new Date(Date.now() + storageTombstoneGrace) })
            .onConflictDoNothing();
          /* Last, once nothing above can refuse: an erased account admits no
             further evidence, and every trace it reported or that its projects
             hold is named for deletion before the cascade removes the receipts (T13). */
          for (const hook of deletionHooks.filter(({ stage }) => stage === 'after-storage-tombstone')) {
            // oxlint-disable-next-line no-await-in-loop -- the steps run in the order bound, each after the last
            await hook.run({ userId });
          }
          /* App Review 5.1.1(v): deleting an account that signed in with Apple also withdraws Apple's authorization. */
          if (appleSignIn !== undefined) {
            await revokeAppleAuthorization(
              { database: databaseService.database, secret: authSecret, signIn: appleSignIn, logger },
              userId,
            );
          }
        },
      },
    },

    /*
     * The email-domain allowlist (TAU_AUTH_ALLOWED_EMAIL_DOMAINS), empty in production. Staging sets it so open
     * sign-up plus Stripe test cards cannot buy credit that spends real supplier keys. Account creation covers
     * every way in (email and password, magic link, first social sign-in); session creation stops an account
     * made before the list was set, which a returning password or magic-link sign-in would not re-check.
     */
    databaseHooks: {
      user: {
        create: {
          before: async (candidate) => {
            if (!isEmailDomainAllowed(candidate.email, allowedEmailDomains)) {
              logger.warn('Refused account creation outside the email-domain allowlist');
              throw emailDomainNotAllowed();
            }
          },
        },
      },
      session: {
        create: {
          before: async (session) => {
            if (allowedEmailDomains.length === 0) {
              return;
            }
            const owner = await databaseService.database.query.user.findFirst({
              where: eq(userTable.id, session.userId),
              columns: { email: true },
            });
            if (!owner || !isEmailDomainAllowed(owner.email, allowedEmailDomains)) {
              logger.warn(`Refused session for ${session.userId} outside the email-domain allowlist`);
              throw emailDomainNotAllowed();
            }
          },
        },
      },
    },

    // Override with runtime-configured plugins
    plugins: runtimePlugins,

    rateLimit: {
      ...staticAuthConfig.rateLimit,
      ...(options.rateLimitStore
        ? {
            customStorage: sharedRateLimitStorage(options.rateLimitStore, logger),
          }
        : {}),
    },

    hooks: {
      // A password changed from Settings gets the same notice as one changed by reset, so a hijacked session
      // cannot change it silently. Only a successful change has a user in its answer.
      after: createAuthMiddleware(async (context) => {
        if (context.path !== '/change-password') {
          return;
        }
        const returned: unknown = context.context.returned;
        const user = context.context.session?.user;
        if (!user || typeof returned !== 'object' || returned === null || !('user' in returned)) {
          return;
        }
        try {
          await sendPasswordChanged(user, context.request ?? context.headers);
        } catch (error) {
          logger.error(`Password-changed notice failed for ${user.id}: ${String(error)}`);
        }
        // A new password signs every Tau Desktop out too: their sign-ins are not sessions, which the change ends.
        await revokeDesktopSignIns(databaseService.database, user);
      }),
    },

    // Runtime-specific configuration
    database: drizzleAdapter(databaseService.prepared, {
      provider: 'pg',
    }),

    logger: {
      // Configured to use NestJS logger. An error goes in as pino's `err` object, so the serializer and
      // redaction keep its code and message; after a placeholder-free message pino drops extra arguments,
      // which hid every pooler refusal behind a bare INTERNAL_SERVER_ERROR (database connection audit R1).
      log(level, message, ...args: unknown[]) {
        const error = args.find((argument): argument is Error => argument instanceof Error);
        const text = redactEmailAddresses(message);
        if (error === undefined) {
          logger[loggerFromLogLevel[level]](text);
        } else {
          logger[loggerFromLogLevel[level]]({ err: error }, text);
        }
      },
    },

    secret: authSecret,
    baseURL,
    // The same web origins CORS admits (`main.ts`), so a configured extra host such as the
    // site's netlify.app address can sign in and be named as a callback, not only TAU_FRONTEND_URL.
    // The desktop origin stays CORS-only (ruling D7).
    trustedOrigins: [
      configService.get('TAU_FRONTEND_URL', { infer: true }),
      ...configService.get('ADDITIONAL_CORS_ORIGINS', { infer: true }),
      // Apple answers with a cross-site form POST to the callback.
      ...(appleSignIn === undefined ? [] : ['https://appleid.apple.com']),
    ],

    emailAndPassword: {
      ...staticAuthConfig.emailAndPassword,
      requireEmailVerification: true,
      revokeSessionsOnPasswordReset: true,
      async sendResetPassword({ user, token }, request) {
        await emailService.sendResetPassword({
          email: user.email,
          url: buildFrontendResetPasswordUrl({ frontendURL, token }),
          device: deviceFromRequest(request),
        });
      },
      // Fires immediately before `revokeSessionsOnPasswordReset` drops the other sessions, so the
      // email and the revocation describe the same moment.
      async onPasswordReset({ user }, request) {
        logger.log(`Password reset completed for ${user.id}`);
        // The reset ends every session (`revokeSessionsOnPasswordReset`); Tau Desktop sign-ins are not sessions.
        await revokeDesktopSignIns(databaseService.database, user);
        await sendPasswordChanged(user, request);
      },
      /*
       * A sign-up for an address that already has an account answers like a new one, so it cannot reveal which
       * addresses exist; the owner hears about it by email instead of nothing arriving. Unverified: a fresh
       * verification link, the only way back in for someone whose first link was lost. Verified: a note with
       * sign-in and reset links.
       */
      async onExistingUserSignUp({ user }, request) {
        if (!user.emailVerified) {
          const token = await createEmailVerificationToken(
            authSecret,
            user.email,
            undefined,
            tokenLifetimeSeconds.verifyEmail,
          );
          const callbackURL = encodeURIComponent(await callbackFromRequest(request));
          await sendVerification(
            user,
            `${baseURL}/v1/auth/verify-email?token=${token}&callbackURL=${callbackURL}`,
            token,
          );
          return;
        }
        await emailService.sendAccountExists({
          email: user.email,
          url: buildFrontendSignInUrl({ frontendURL }),
          resetUrl: buildFrontendForgotPasswordUrl({ frontendURL }),
          device: deviceFromRequest(request),
        });
      },
    },
    emailVerification: {
      // Spread so the static `expiresIn` (shared with the email copy) is not dropped.
      ...staticAuthConfig.emailVerification,
      async sendVerificationEmail({ user, url, token }) {
        await sendVerification(user, url, token);
      },
      async afterEmailVerification(user) {
        logger.log(`User ${user.id} has been verified`);
      },
    },

    socialProviders: {
      github: {
        clientId: configService.get('GITHUB_CLIENT_ID', { infer: true }),
        clientSecret: configService.get('GITHUB_CLIENT_SECRET', {
          infer: true,
        }),
        // Identity only for initial sign-in. The provider would add these same
        // two again as its defaults, so the authorization URL asked for each twice.
        disableDefaultScope: true,
        scope: ['read:user', 'user:email'],
      },
      google: {
        clientId: configService.get('GOOGLE_CLIENT_ID', { infer: true }),
        clientSecret: configService.get('GOOGLE_CLIENT_SECRET', {
          infer: true,
        }),
      },
      ...(appleSignIn === undefined ? {} : { apple: () => appleProviderOptions(appleSignIn) }),
    },

    // Advanced configuration
    advanced: {
      ...staticAuthConfig.advanced,
      useSecureCookies: secureCookies,
      defaultCookieAttributes: {
        ...staticAuthConfig.advanced.defaultCookieAttributes,
        secure: secureCookies,
      },
      // No `crossSubDomainCookies`: the UI reaches the API cross-origin with
      // `credentials: 'include'`, so the session cookie only ever needs to reach
      // the API host. Enabling it added `Domain=<AUTH_URL host>`, which also sent
      // the cookie to every subdomain of that host. Host-only is the narrowest scope.
      database: {
        ...staticAuthConfig.advanced.database,
        generateId(options) {
          const prefix =
            prefixFromPluginModel[options.model] ?? prefixFromModel[options.model as Exclude<ModelNames, ''>];

          if (!prefix) {
            throw new Error(`Model ID not supported: ${options.model}`);
          }

          return generatePrefixedId(prefix);
        },
      },
    },

    // eslint-disable-next-line @typescript-eslint/naming-convention -- onAPIError is a valid option
    onAPIError: {
      throw: false,
      onError(error, _context) {
        logger.error(`Auth error: ${JSON.stringify(error)}.`);
      },
    },
  };
}
