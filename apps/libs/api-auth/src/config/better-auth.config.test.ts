import { describe, expect, it, vi } from 'vitest';
import { ConflictException, Logger } from '@nestjs/common';
import { betterAuth } from 'better-auth';
import { APIError } from 'better-auth/api';
import { getCookies } from 'better-auth/cookies';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { github as githubProvider } from 'better-auth/social-providers';
import { getBetterAuthConfig, redactEmailAddresses, sessionCacheVersion } from '#config/better-auth.config.js';
import { environmentSchemaBase } from '@taucad/api-core';
import type { Environment } from '@taucad/api-core';
import type { ConfigService } from '@nestjs/config';
import type { DatabaseService } from '@taucad/api-database';
import type { EmailService } from '@taucad/api-email';
import type { AccountDeletionHook, AuthRateLimitStore } from '#auth-extensions.js';
import { tokenLifetimeSeconds } from '@taucad/api-email';
import { ZodError } from 'zod';

/** Every row `beforeDelete` wrote, and when, so ordering against the closure is observable. */
type RecordedWrite = {
  readonly table: unknown;
  readonly values: Record<string, unknown>;
};

const createConfig = (
  authUrl = 'http://localhost:4000',
  allowlist: {
    readonly domains?: readonly string[];
    readonly users?: Record<string, string>;
  } = {},
  {
    rateLimitStore,
    sessionCacheMaxAge = 0,
    apple = {},
  }: {
    rateLimitStore?: AuthRateLimitStore;
    sessionCacheMaxAge?: number;
    apple?: Readonly<Record<string, string>>;
  } = {},
) => {
  const writes: RecordedWrite[] = [];
  const order: string[] = [];
  /** Tau Desktop sign-ins ended by a password change: the tables written, in order. */
  const desktopRevocations: Array<{ readonly table: unknown; readonly kind: 'update' | 'delete' }> = [];
  const emailService = {
    sendMagicLink: vi.fn<EmailService['sendMagicLink']>().mockResolvedValue(undefined),
    sendResetPassword: vi.fn<EmailService['sendResetPassword']>().mockResolvedValue(undefined),
    sendVerification: vi.fn<EmailService['sendVerification']>().mockResolvedValue(undefined),
    sendAccountExists: vi.fn<EmailService['sendAccountExists']>().mockResolvedValue(undefined),
    sendPasswordChanged: vi.fn<EmailService['sendPasswordChanged']>().mockResolvedValue(undefined),
  } satisfies Pick<
    EmailService,
    'sendMagicLink' | 'sendResetPassword' | 'sendVerification' | 'sendAccountExists' | 'sendPasswordChanged'
  >;
  const databaseService = {
    database: {
      query: {
        user: {
          // The session gate's lookup; the drizzle `where` is opaque here, so the stub answers the one user it names.
          findFirst: vi.fn(async () => {
            const [email] = Object.values(allowlist.users ?? {});
            return email === undefined ? undefined : { email };
          }),
        },
      },
      insert: (table: unknown) => ({
        values: (values: Record<string, unknown>) => ({
          onConflictDoNothing: async (): Promise<void> => {
            writes.push({ table, values });
            order.push('tombstone');
          },
        }),
      }),
      update: (table: unknown) => ({
        set: () => ({
          where: async (): Promise<void> => {
            desktopRevocations.push({ table, kind: 'update' });
          },
        }),
      }),
      delete: (table: unknown) => ({
        where: async (): Promise<void> => {
          desktopRevocations.push({ table, kind: 'delete' });
        },
      }),
    },
  } as unknown as DatabaseService;
  const configService = {
    get: vi.fn((key: string) => {
      const values = new Map<string, unknown>([
        ['TAU_AUTH_ALLOWED_EMAIL_DOMAINS', allowlist.domains ?? []],
        ['AUTH_SECRET', 'test-secret'],
        ['AUTH_SESSION_CACHE_MAX_AGE_SECONDS', sessionCacheMaxAge],
        ['AUTH_URL', authUrl],
        ['TAU_FRONTEND_URL', 'http://localhost:3000'],
        [
          'ADDITIONAL_CORS_ORIGINS',
          ['https://taucad-prod-us.netlify.app', 'https://deploy-preview-*--taucad.netlify.app'],
        ],
        ['GITHUB_CLIENT_ID', 'github-id'],
        ['GITHUB_CLIENT_SECRET', 'github-secret'],
        ['GOOGLE_CLIENT_ID', 'google-id'],
        ['GOOGLE_CLIENT_SECRET', 'google-secret'],
        ...Object.entries(apple),
      ]);
      return values.get(key) ?? '';
    }),
  } satisfies Pick<ConfigService<Environment, true>, 'get'>;

  const closure = {
    prepareForAuthDeletion: vi.fn().mockImplementation(async () => {
      order.push('closure');
    }),
  };
  const cloudHosts = {
    retireCloudHosts: vi.fn().mockImplementation(async () => {
      order.push('cloudHosts');
    }),
  };
  // The deletion hooks the app binds (`composition/auth-extensions.module.ts`): cloud hosts before the tombstone, agent evidence after it.
  const deletionHooks: AccountDeletionHook[] = [
    {
      stage: 'before-storage-tombstone',
      run: async ({ userId }) => {
        await cloudHosts.retireCloudHosts(userId);
      },
    },
    {
      stage: 'after-storage-tombstone',
      run: async () => {
        order.push('evidence');
      },
    },
  ];
  const config = getBetterAuthConfig({
    closure,
    deletionHooks,
    databaseService,
    configService: configService as unknown as ConfigService<Environment, true>,
    emailService: emailService as unknown as EmailService,
    rateLimitStore,
  });

  return { config, emailService, closure, cloudHosts, writes, order, desktopRevocations };
};

type TestEmailCallbackArgs = {
  readonly user: { readonly email: string };
  readonly url: string;
  readonly token: string;
};

const sendResetPassword = async (
  config: ReturnType<typeof createConfig>['config'],
  args: TestEmailCallbackArgs,
): Promise<void> => {
  const callback = config.emailAndPassword?.sendResetPassword;

  if (!callback) {
    throw new Error('sendResetPassword callback is not configured');
  }

  await callback(args as Parameters<typeof callback>[0]);
};

const sendVerificationEmail = async (
  config: ReturnType<typeof createConfig>['config'],
  args: TestEmailCallbackArgs,
): Promise<void> => {
  const callback = config.emailVerification?.sendVerificationEmail;

  if (!callback) {
    throw new Error('sendVerificationEmail callback is not configured');
  }

  await callback(args as Parameters<typeof callback>[0]);
};

describe('getBetterAuthConfig abuse gates', () => {
  it('awaits financial closure and propagates its denial before auth deletion', async () => {
    const { config, closure } = createConfig();
    const beforeDelete = config.user?.deleteUser?.beforeDelete;
    if (!beforeDelete) {
      throw new Error('Financial deletion hook is missing');
    }
    const user = {
      id: 'user_close',
      email: 'close@example.test',
      name: 'Closure',
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const request = new Request('http://localhost:4000/v1/auth/delete-user');
    await beforeDelete(user, request);
    expect(closure.prepareForAuthDeletion).toHaveBeenCalledWith({ authUserId: user.id, request });
    closure.prepareForAuthDeletion.mockRejectedValueOnce(new Error('closure not durable'));
    await expect(beforeDelete(user, request)).rejects.toThrow('closure not durable');
  });

  it('should refuse the deletion of an account id no mint made before closing or writing anything', async () => {
    const { config, closure, cloudHosts, writes } = createConfig();
    const beforeDelete = config.user?.deleteUser?.beforeDelete;
    if (!beforeDelete) {
      throw new Error('Deletion hook is missing');
    }

    await expect(
      beforeDelete(
        {
          id: 'not a user id',
          email: 'unparsed@example.test',
          name: 'Unparsed',
          emailVerified: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        new Request('http://localhost:4000/v1/auth/delete-user'),
      ),
    ).rejects.toThrow(ZodError);
    expect(closure.prepareForAuthDeletion).not.toHaveBeenCalled();
    expect(cloudHosts.retireCloudHosts).not.toHaveBeenCalled();
    expect(writes).toStrictEqual([]);
  });

  it('should write no tombstone when the financial closure refuses the deletion', async () => {
    const { config, closure, cloudHosts, writes } = createConfig();
    const beforeDelete = config.user?.deleteUser?.beforeDelete;
    if (!beforeDelete) {
      throw new Error('Deletion hook is missing');
    }
    closure.prepareForAuthDeletion.mockRejectedValueOnce(new Error('account still owes'));

    await expect(
      beforeDelete(
        {
          id: 'user_refused',
          email: 'refused@example.test',
          name: 'Refused',
          emailVerified: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        new Request('http://localhost:4000/v1/auth/delete-user'),
      ),
    ).rejects.toThrow('account still owes');
    expect(writes).toStrictEqual([]);
    /* A refused deletion keeps its cloud hosts (W10 a4). */
    expect(cloudHosts.retireCloudHosts).not.toHaveBeenCalled();
  });

  /** The pending top-up the billing closure names when it refuses (`BillingAccountClosureService.prepare`). */
  const pendingAction = {
    version: 'payment-action-v1',
    actionId: 'action-pending',
    environment: 'development',
    ownerId: 'user_pending',
    subjectId: 'account-pending',
    purpose: 'manual_topup',
    state: 'redirect_required',
    frozen: {
      offerId: 'top-up',
      currency: 'usd',
      principalMinor: '500',
      taxMinor: null,
      grossMinor: null,
      maximumGrossMinor: null,
      creditAtoms: '5000000',
      paymentMethod: null,
    },
    redirectUrl: 'https://checkout.stripe.com/pending',
    attention: null,
    receipt: null,
    updatedAt: '2026-10-09T00:00:00.000Z',
  };

  /*
   * Staging, 2026-10-09: Better Auth answers any other error a hook throws with an empty 500, so a
   * deletion refused while a payment was pending reached the customer as an internal error.
   */
  it.each([
    [
      'a pending payment',
      new ConflictException({ code: 'payment_action_pending', action: pendingAction }),
      { code: 'payment_action_pending', message: 'Conflict Exception', action: pendingAction },
    ],
    [
      'an unfinished closure',
      new ConflictException('account_closure_not_ready_for_auth_deletion'),
      { code: 'CONFLICT', message: 'account_closure_not_ready_for_auth_deletion' },
    ],
  ])('should refuse a deletion blocked by %s as a Better Auth conflict', async (_blocker, refusal, body) => {
    const { config, closure, cloudHosts, writes } = createConfig();
    const beforeDelete = config.user?.deleteUser?.beforeDelete;
    if (!beforeDelete) {
      throw new Error('Deletion hook is missing');
    }
    closure.prepareForAuthDeletion.mockRejectedValueOnce(refusal);

    const refused = beforeDelete(
      {
        id: 'user_pending',
        email: 'pending@example.test',
        name: 'Pending',
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      new Request('http://localhost:4000/v1/auth/delete-user'),
    );

    await expect(refused).rejects.toBeInstanceOf(APIError);
    await expect(refused).rejects.toMatchObject({ status: 'CONFLICT', statusCode: 409 });
    await expect(
      refused.catch((error: unknown) => (error instanceof APIError ? error.body : error)),
    ).resolves.toStrictEqual(body);
    expect(writes).toStrictEqual([]);
    expect(cloudHosts.retireCloudHosts).not.toHaveBeenCalled();
  });

  /**
   * D10: the storage tombstone is what the purge job later finds, and it has to
   * be written while the account still exists — Better Auth cascades every row
   * that references the user away, so a tombstone written afterwards would name
   * bytes nobody could still attribute.
   */
  it('should record a storage tombstone with a thirty-day purge date before the financial closure runs', async () => {
    const { config, cloudHosts, writes, order } = createConfig();
    const beforeDelete = config.user?.deleteUser?.beforeDelete;
    if (!beforeDelete) {
      throw new Error('Deletion hook is missing');
    }
    const user = {
      id: 'user_tombstone',
      email: 'tombstone@example.test',
      name: 'Tombstone',
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    await beforeDelete(user, new Request('http://localhost:4000/v1/auth/delete-user'));

    /* After the closure, not before it (F4). `prepareForAuthDeletion` can
       refuse the deletion outright, and a tombstone written first would survive
       that refusal: `onConflictDoNothing` then keeps the abandoned attempt's
       `purge_after`, so the real deletion weeks later inherits a window that has
       already run down. The closure deletes no bytes, so writing first bought
       nothing. */
    expect(order).toStrictEqual(['closure', 'cloudHosts', 'tombstone', 'evidence']);
    /* W10 a4: the account's cloud hosts stop before the cascade takes their rows. */
    expect(cloudHosts.retireCloudHosts).toHaveBeenCalledWith(user.id);
    expect(writes).toHaveLength(1);
    const values = writes[0]?.values;
    expect(values).toMatchObject({ ownerId: user.id });
    const purgeAfter = values?.['purgeAfter'];
    if (!(purgeAfter instanceof Date)) {
      throw new TypeError('purgeAfter is not a date');
    }
    const days = (purgeAfter.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThan(30.1);
    /* Erasure is the operator's later, verified act; an ordinary deletion is
       not one, so the row starts without it. */
    expect(values?.['erasure']).not.toBe(true);
  });

  it.each([
    ['http://localhost:4000', false],
    ['https://api.tau.new', true],
  ] as const)('derives secure cookie transport from the runtime auth URL %s', (authUrl, secure) => {
    const { config } = createConfig(authUrl);

    expect(config.advanced?.useSecureCookies).toBe(secure);
    expect(config.advanced?.defaultCookieAttributes?.secure).toBe(secure);
  });

  it('requires a verified email before sign-in — unverified users never reach AI surfaces (Q38/S-abuse)', async () => {
    const { config } = createConfig();

    expect(config.emailAndPassword?.requireEmailVerification).toBe(true);
    // The static CLI config must stay in lockstep (dual-config count guard).
    const { auth } = await import('#config/auth.js');
    expect(auth.options.emailAndPassword.requireEmailVerification).toBe(true);
  });

  it('encrypts OAuth tokens before storing write-scoped provider credentials', async () => {
    const { config } = createConfig();
    const { auth } = await import('#config/auth.js');

    expect(config.account?.encryptOAuthTokens).toBe(true);
    expect(auth.options.account.encryptOAuthTokens).toBe(true);
  });

  it('should refuse browser OAuth token getters in the runtime auth router', async () => {
    const { config } = createConfig();
    const auth = betterAuth({
      ...config,
      database: memoryAdapter({ user: [], session: [], account: [], verification: [], apikey: [] }),
    });
    for (const path of ['get-access-token', 'refresh-token']) {
      // oxlint-disable-next-line no-await-in-loop -- assert each disabled route's actual HTTP response.
      const response = await auth.handler(
        new Request(`http://localhost:4000/v1/auth/${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: 'http://localhost:3000' },
          body: JSON.stringify({ accountId: 'linked' }),
        }),
      );
      expect(response.status).toBe(404);
      // oxlint-disable-next-line no-await-in-loop -- inspect each route's bounded response.
      expect(await response.text()).not.toContain('accessToken');
    }
    expect(typeof auth.api.getAccessToken).toBe('function');
  });

  it('caps session reads without reducing the global auth limit', async () => {
    const { staticAuthConfig } = await import('#config/auth-static.config.js');
    const counts = new Map<string, number>();
    const appliedLimits: number[] = [];
    const auth = betterAuth({
      ...staticAuthConfig,
      database: memoryAdapter({ user: [], session: [], account: [], verification: [], apikey: [] }),
      rateLimit: {
        ...staticAuthConfig.rateLimit,
        customStorage: {
          get: async () => null,
          set: async () => undefined,
          consume: async (key, rule) => {
            appliedLimits.push(rule.max);
            const count = (counts.get(key) ?? 0) + 1;
            counts.set(key, count);
            return { allowed: count <= rule.max, retryAfter: count <= rule.max ? null : rule.window };
          },
        },
      },
    });

    const sessionResponses = await Promise.all(
      Array.from({ length: 21 }, async () => auth.handler(new Request('http://localhost:4000/v1/auth/get-session'))),
    );
    expect(sessionResponses.slice(0, 20).every(({ status }) => status !== 429)).toBe(true);
    expect(sessionResponses.at(-1)?.status).toBe(429);

    await auth.handler(new Request('http://localhost:4000/v1/auth/sign-out', { method: 'POST' }));
    expect(appliedLimits.at(-1)).toBe(100);
  });

  it('keeps initial GitHub sign-in limited to identity scopes', () => {
    const { config } = createConfig();
    const github = config.socialProviders?.['github'];

    expect(typeof github).not.toBe('function');
    expect(typeof github === 'function' ? undefined : github?.scope).toEqual(['read:user', 'user:email']);
  });

  /* D62: the provider's own defaults were added to the configured list. */
  it('asks GitHub for each identity scope once', async () => {
    const { config } = createConfig();
    const options = config.socialProviders?.['github'];
    if (options === undefined || typeof options === 'function') {
      throw new TypeError('GitHub sign-in is configured statically.');
    }

    const url = await githubProvider(options).createAuthorizationURL({
      state: 'state',
      codeVerifier: 'v'.repeat(43),
      // eslint-disable-next-line @typescript-eslint/naming-convention -- better-auth's parameter name.
      redirectURI: 'http://localhost:4000/v1/auth/callback/github',
    });

    expect(url.searchParams.get('scope')).toBe('read:user user:email');
  });

  it('offers Sign in with Apple, and trusts its form POST, only where it is configured', () => {
    const { config: without } = createConfig();
    const { config: configured } = createConfig(
      'https://api.tau.new',
      {},
      {
        /* eslint-disable @typescript-eslint/naming-convention -- environment variable names */
        apple: {
          APPLE_CLIENT_ID: 'new.tau.signin',
          APPLE_TEAM_ID: 'TEAM123456',
          APPLE_KEY_ID: 'KEY1234567',
          APPLE_PRIVATE_KEY: 'pem',
        },
        /* eslint-enable @typescript-eslint/naming-convention -- environment variable names */
      },
    );

    expect(without.socialProviders).not.toHaveProperty('apple');
    expect(without.trustedOrigins).not.toContain('https://appleid.apple.com');
    expect(configured.socialProviders).toHaveProperty('apple');
    expect(configured.trustedOrigins).toContain('https://appleid.apple.com');
  });

  it('keeps bearer last in both lockstep plugin lists', async () => {
    const { config } = createConfig();
    const { staticAuthConfig } = await import('#config/auth-static.config.js');

    expect(config.plugins?.at(-1)?.id).toBe('bearer');
    expect(staticAuthConfig.plugins.at(-1)?.id).toBe('bearer');
  });

  // The two arrays are only guarded on length at runtime; pinning the order here
  // is what catches a plugin inserted into one file and not the other. Position 1
  // is load-bearing for the magic-link callback test below.
  it('pins the same plugin order in both lockstep plugin lists', async () => {
    const { config } = createConfig();
    const { staticAuthConfig } = await import('#config/auth-static.config.js');
    const expected = [
      'api-key',
      'magic-link',
      'one-time-token',
      'device-authorization',
      'oauth-provider',
      'tau-desktop-token-policy',
      'generic-oauth',
      'tau-claude-issuer',
      'bearer',
    ];

    expect(config.plugins?.map((plugin) => plugin.id)).toEqual(expected);
    expect(staticAuthConfig.plugins.map((plugin) => plugin.id)).toEqual(expected);
  });

  it('stores desktop one-time tokens hashed so a leaked verification row cannot be replayed', async () => {
    const { config } = createConfig();
    const { staticAuthConfig } = await import('#config/auth-static.config.js');
    const runtimeOtt = config.plugins?.find((plugin) => plugin.id === 'one-time-token') as unknown as {
      options?: { storeToken?: string };
    };
    const staticOtt = staticAuthConfig.plugins.find((plugin) => plugin.id === 'one-time-token') as unknown as {
      options?: { storeToken?: string };
    };

    expect(runtimeOtt.options?.storeToken).toBe('hashed');
    expect(staticOtt.options?.storeToken).toBe('hashed');
  });
});

describe('getBetterAuthConfig email callbacks', () => {
  it('routes magic-link emails through the frontend verifier without exposing backend auth URLs', async () => {
    const { config, emailService } = createConfig();
    const magicPlugin = config.plugins?.[1] as unknown as {
      options: { sendMagicLink: (args: unknown) => Promise<void> };
    };

    await magicPlugin.options.sendMagicLink({
      email: 'user@example.com',
      url: 'http://localhost:4000/v1/auth/magic-link/verify?token=secret&callbackURL=%2Fs%2Ftau%7Epub_123',
      token: 'secret',
    });

    expect(emailService.sendMagicLink).toHaveBeenCalledWith({
      email: 'user@example.com',
      url: 'http://localhost:3000/auth/magic-link/verify?token=secret&redirectTo=%2Fs%2Ftau%7Epub_123',
    });
    const sentUrl = vi.mocked(emailService.sendMagicLink).mock.calls[0]?.[0].url;
    expect(sentUrl).not.toContain('localhost:4000');
    expect(sentUrl).not.toContain('/v1/auth');
  });

  it('routes reset-password emails through the frontend reset page without exposing backend auth URLs', async () => {
    const { config, emailService } = createConfig();

    await sendResetPassword(config, {
      user: { email: 'user@example.com' },
      url: 'http://localhost:4000/v1/auth/reset-password/secret',
      token: 'secret',
    });

    expect(emailService.sendResetPassword).toHaveBeenCalledWith({
      email: 'user@example.com',
      url: 'http://localhost:3000/auth/reset-password?token=secret',
    });
    const sentUrl = vi.mocked(emailService.sendResetPassword).mock.calls[0]?.[0].url;
    expect(sentUrl).not.toContain('localhost:4000');
    expect(sentUrl).not.toContain('/v1/auth');
  });

  it('routes verification emails through the frontend verify page without exposing backend auth URLs', async () => {
    const { config, emailService } = createConfig();

    await sendVerificationEmail(config, {
      user: { email: 'user@example.com' },
      url: 'http://localhost:4000/v1/auth/verify-email?token=secret&callbackURL=%2Fs%2Ftau%7Epub_123',
      token: 'secret',
    });

    expect(emailService.sendVerification).toHaveBeenCalledWith({
      email: 'user@example.com',
      url: 'http://localhost:3000/auth/verify-email?token=secret&redirectTo=%2Fs%2Ftau%7Epub_123',
    });
    const sentUrl = vi.mocked(emailService.sendVerification).mock.calls[0]?.[0].url;
    expect(sentUrl).not.toContain('localhost:4000');
    expect(sentUrl).not.toContain('/v1/auth');
  });

  it('normalizes frontend callback URLs and rejects external verification redirects', async () => {
    const { config, emailService } = createConfig();

    await sendVerificationEmail(config, {
      user: { email: 'user@example.com' },
      url: 'http://localhost:4000/v1/auth/verify-email?token=secret&callbackURL=http%3A%2F%2Flocalhost%3A3000%2Fprojects%2Fabc%3Ftab%3Dshare',
      token: 'secret',
    });
    await sendVerificationEmail(config, {
      user: { email: 'user@example.com' },
      url: 'http://localhost:4000/v1/auth/verify-email?token=secret&callbackURL=https%3A%2F%2Fevil.example%2Fsteal',
      token: 'secret',
    });

    expect(emailService.sendVerification).toHaveBeenCalledWith({
      email: 'user@example.com',
      url: 'http://localhost:3000/auth/verify-email?token=secret&redirectTo=%2Fprojects%2Fabc%3Ftab%3Dshare',
    });
    expect(emailService.sendVerification).toHaveBeenCalledWith({
      email: 'user@example.com',
      url: 'http://localhost:3000/auth/verify-email?token=secret&redirectTo=%2F',
    });
  });
});

/**
 * Regression cover for defect B6 (desktop smoke lane, 2026-09-02): against a
 * running API, sign-in emitted no `set-auth-token` and a bearer token was
 * refused where the same session's cookie was accepted.
 *
 * The pre-existing bearer suite builds its instance from `staticAuthConfig`, so
 * it could not speak to the served composition. These cases run the **runtime**
 * config — `getBetterAuthConfig` with its runtime plugin options, `baseURL`,
 * `trustedOrigins`, cookie attributes and prefixed `generateId` — and swap
 * only the drizzle adapter for an in-memory one.
 *
 * B6's actual cause was a stale `apps/api/dist/main.js` predating the bearer
 * plugin, which no unit test can see; these cases pin the composition so a real
 * divergence between the two arrays cannot hide behind a build artefact again.
 */
describe('getBetterAuthConfig trusted origins', () => {
  it('trusts the frontend URL and every additional CORS origin, and never the desktop origin', () => {
    const { config } = createConfig();

    expect(config.trustedOrigins).toEqual([
      'http://localhost:3000',
      'https://taucad-prod-us.netlify.app',
      'https://deploy-preview-*--taucad.netlify.app',
    ]);
    expect(config.trustedOrigins).not.toContain('app://tau');
  });
});

describe('getBetterAuthConfig runtime bearer composition', () => {
  const email = 'runtime-bearer@example.test';
  const password = 'correct horse battery staple';

  const createRuntimeAuth = () => {
    const store: Record<string, Array<Record<string, unknown>>> = {
      user: [],
      session: [],
      account: [],
      verification: [],
      apikey: [],
      subscription: [],
    };
    const { config, closure } = createConfig();
    return { store, closure, auth: betterAuth({ ...config, database: memoryAdapter(store) }) };
  };

  // Structural, not `ReturnType<typeof betterAuth>`: Better Auth's concrete
  // plugin tuple narrows `Auth` invariantly, and `handler` is all we call.
  const request = async (
    auth: { handler: (input: Request) => Promise<Response> },
    path: string,
    init?: { body?: Record<string, string>; headers?: Record<string, string> },
  ) =>
    auth.handler(
      new Request(`http://localhost:4000/v1/auth/${path}`, {
        method: init?.body ? 'POST' : 'GET',
        headers: { 'content-type': 'application/json', ...init?.headers },
        body: init?.body === undefined ? undefined : JSON.stringify(init.body),
      }),
    );

  /*
   * Better Auth's in-memory limiter is shared by every instance in the process and allows a client three
   * sign-ups in ten seconds, so each sign-in below comes from its own documentation address.
   */
  let clients = 0;

  /** Signs up, marks the address verified in place, and signs in. */
  const signIn = async () => {
    const { auth, store, closure } = createRuntimeAuth();
    clients += 1;
    const client = { 'x-forwarded-for': `203.0.113.${clients}` };
    const signUp = await request(auth, 'sign-up/email', {
      body: { email, name: 'Runtime Bearer', password },
      headers: client,
    });
    if (!signUp.ok) {
      throw new Error(`Runtime sign-up failed with ${signUp.status}: ${await signUp.text()}`);
    }
    // The runtime config hard-codes requireEmailVerification; verify in place
    // rather than weakening the composition under test.
    for (const user of store['user'] ?? []) {
      user['emailVerified'] = true;
    }
    const response = await request(auth, 'sign-in/email', { body: { email, password }, headers: client });
    return { auth, response, store, closure };
  };

  it('emits set-auth-token on sign-in through the runtime composition (B6)', async () => {
    const { response } = await signIn();

    expect(response.status).toBe(200);
    expect(response.headers.get('set-auth-token')).toEqual(expect.any(String));
    expect(response.headers.get('set-auth-token')).not.toBe('');
  });

  it('resolves a session from a bearer header alone, with no cookie (B6)', async () => {
    const { auth, response } = await signIn();
    const token = response.headers.get('set-auth-token') ?? '';
    const session = await request(auth, 'get-session', { headers: { authorization: `Bearer ${token}` } });

    expect(session.status).toBe(200);
    expect(await session.json()).toMatchObject({ user: { email } });
  });

  it('sets a host-only session cookie with no Domain attribute', () => {
    const { config } = createConfig('https://api.tau.new');
    const cookies = getCookies(config);

    expect(config.advanced?.crossSubDomainCookies?.enabled).not.toBe(true);
    expect(cookies.sessionToken.attributes.domain).toBeUndefined();
    expect(cookies.sessionData.attributes.domain).toBeUndefined();
  });

  it('should answer a delete-user the financial closure refuses with its 409 and code', async () => {
    const { auth, response, store, closure } = await signIn();
    const token = response.headers.get('set-auth-token') ?? '';
    closure.prepareForAuthDeletion.mockRejectedValueOnce(new ConflictException({ code: 'payment_action_pending' }));

    const refused = await request(auth, 'delete-user', { body: {}, headers: { authorization: `Bearer ${token}` } });

    expect(refused.status).toBe(409);
    expect(refused.headers.get('content-type')).toContain('application/json');
    expect(await refused.json()).toStrictEqual({ code: 'payment_action_pending', message: 'Conflict Exception' });
    expect(store['user']).toHaveLength(1);
  });

  it('completes the desktop one-time-token handoff through the runtime composition', async () => {
    const { auth, response } = await signIn();
    const token = response.headers.get('set-auth-token') ?? '';

    const generated = await request(auth, 'one-time-token/generate', {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(generated.status).toBe(200);
    const generatedBody: unknown = await generated.json();
    // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- endpoint contract asserted one line above.
    const { token: oneTimeToken } = generatedBody as { token: string };

    // Cookie-less and origin-less, exactly as Electron main's loopback handler calls it.
    const verified = await request(auth, 'one-time-token/verify', { body: { token: oneTimeToken } });

    expect(verified.status).toBe(200);
    expect(verified.headers.get('set-auth-token')).toEqual(expect.any(String));
  });
});

describe('getBetterAuthConfig email-domain allowlist', () => {
  const password = 'correct horse battery staple';
  let clients = 0;

  const createAllowlistedAuth = (users: Record<string, string> = {}) => {
    const store: Record<string, Array<Record<string, unknown>>> = {
      user: [],
      session: [],
      account: [],
      verification: [],
      apikey: [],
      subscription: [],
    };
    const { config, emailService } = createConfig('http://localhost:4000', {
      domains: ['tau.new', 'fontein.co'],
      users,
    });
    return { config, store, emailService, auth: betterAuth({ ...config, database: memoryAdapter(store) }) };
  };

  const post = async (
    auth: { handler: (input: Request) => Promise<Response> },
    path: string,
    body: Record<string, unknown>,
  ) => {
    // Better Auth's limiter is process-wide; each call gets its own documentation address.
    clients += 1;
    return auth.handler(
      new Request(`http://localhost:4000/v1/auth/${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': `198.51.100.${clients}` },
        body: JSON.stringify(body),
      }),
    );
  };

  /*
   * Email sign-up answers a hook's 403 with the same generic "check your email" body as a duplicate address
   * (requireEmailVerification's enumeration guard), so the refusal shows as no user, no session and no email.
   */
  it('creates no user, session or verification email for an address outside the allowed domains', async () => {
    const { auth, store, emailService } = createAllowlistedAuth();

    const response = await post(auth, 'sign-up/email', { email: 'someone@example.test', name: 'Outsider', password });

    expect(await response.json()).toMatchObject({ token: null });
    expect(emailService.sendVerification).not.toHaveBeenCalled();
    expect(store['user']).toHaveLength(0);
    expect(store['session']).toHaveLength(0);
  });

  it('creates no user for a subdomain of an allowed domain', async () => {
    const { auth, store } = createAllowlistedAuth();

    await post(auth, 'sign-up/email', { email: 'someone@x.tau.new', name: 'Sub', password });

    expect(store['user']).toHaveLength(0);
  });

  it('answers the refusal as a 403 with its code from the account-creation hook itself', async () => {
    const { config } = createAllowlistedAuth();

    await expect(
      config.databaseHooks?.user?.create?.before?.(
        {
          id: 'u',
          email: 'someone@example.test',
          emailVerified: false,
          name: 'A',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        null,
      ),
    ).rejects.toMatchObject({ statusCode: 403, body: { code: 'EMAIL_DOMAIN_NOT_ALLOWED' } });
  });

  it('admits an allowed domain regardless of case, through sign-up and a verified sign-in', async () => {
    const { auth, store } = createAllowlistedAuth({ member: 'member@tau.new' });

    const signUp = await post(auth, 'sign-up/email', { email: 'Member@TAU.new', name: 'Member', password });
    expect(signUp.status).toBe(200);
    for (const user of store['user'] ?? []) {
      user['emailVerified'] = true;
    }
    const signIn = await post(auth, 'sign-in/email', { email: 'member@tau.new', password });

    expect(signIn.status).toBe(200);
    expect(store['session']).toHaveLength(1);
  });

  it('refuses a new session for an account created before the allowlist', async () => {
    const { config } = createAllowlistedAuth({ legacy: 'legacy@example.test' });
    const before = config.databaseHooks?.session?.create?.before;

    await expect(
      before?.(
        {
          id: 'session_1',
          userId: 'user_legacy',
          token: 't',
          expiresAt: new Date(),
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        null,
      ),
    ).rejects.toMatchObject({ body: { code: 'EMAIL_DOMAIN_NOT_ALLOWED' } });
  });

  it('allows every domain when the list is empty', async () => {
    const { config } = createConfig();

    await expect(
      config.databaseHooks?.user?.create?.before?.(
        {
          id: 'u',
          email: 'anyone@example.test',
          emailVerified: false,
          name: 'A',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        null,
      ),
    ).resolves.toBeUndefined();
  });
});

describe('getBetterAuthConfig sign-up readiness', () => {
  const password = 'correct horse battery staple';
  let clients = 0;

  const createAuth = (rateLimitStore?: AuthRateLimitStore) => {
    const store: Record<string, Array<Record<string, unknown>>> = {
      user: [],
      session: [],
      account: [],
      verification: [],
      apikey: [],
      subscription: [],
    };
    const { config, emailService, desktopRevocations } = createConfig('http://localhost:4000', {}, { rateLimitStore });
    return {
      config,
      store,
      emailService,
      desktopRevocations,
      auth: betterAuth({ ...config, database: memoryAdapter(store) }),
    };
  };

  type Handler = { handler: (input: Request) => Promise<Response> };

  const send = async (
    auth: Handler,
    { path, body, headers = {} }: { path: string; body: Record<string, unknown>; headers?: Record<string, string> },
  ) => {
    // Better Auth's in-memory limiter is process-wide; each call gets its own documentation address.
    clients += 1;
    return auth.handler(
      new Request(`http://localhost:4000/v1/auth/${path}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'fly-client-ip': `192.0.2.${clients}`,
          ...headers,
        },
        body: JSON.stringify(body),
      }),
    );
  };

  const post = async (auth: Handler, path: string, body: Record<string, unknown>) => send(auth, { path, body });

  it('keeps the verification lifetime the email copy states', () => {
    const { config } = createConfig();

    expect(config.emailVerification?.expiresIn).toBe(tokenLifetimeSeconds.verifyEmail);
  });

  it("reads the client address from Fly's own header before X-Forwarded-For", () => {
    const { config } = createConfig();

    expect(config.advanced?.ipAddress?.ipAddressHeaders).toEqual(['fly-client-ip', 'x-forwarded-for']);
  });

  it('sends a fresh verification link when an unverified address signs up again', async () => {
    const { auth, emailService } = createAuth();
    const email = 'again@example.test';

    await post(auth, 'sign-up/email', {
      email,
      name: 'Again',
      password,
      callbackURL: '/s/tau~pub_1',
    });
    const second = await post(auth, 'sign-up/email', {
      email,
      name: 'Again',
      password: `${password}!`,
    });

    // The answer is the same generic one either way, so the address's existence is not revealed.
    expect(await second.json()).toMatchObject({ token: null });
    expect(emailService.sendVerification).toHaveBeenCalledTimes(2);
    const url = new URL(emailService.sendVerification.mock.calls[1]?.[0].url ?? '');
    expect(url.origin + url.pathname).toBe('http://localhost:3000/auth/verify-email');
    expect(url.searchParams.get('token')).toEqual(expect.any(String));
    expect(url.searchParams.get('redirectTo')).toBe('/');

    // A repeat sign-up that names where to go keeps it in the new link.
    await post(auth, 'sign-up/email', {
      email,
      name: 'Again',
      password: `${password}!`,
      callbackURL: '/s/tau~pub_2',
    });
    expect(emailService.sendVerification).toHaveBeenCalledTimes(3);
    const withCallback = new URL(emailService.sendVerification.mock.calls[2]?.[0].url ?? '');
    expect(withCallback.searchParams.get('redirectTo')).toBe('/s/tau~pub_2');
    expect(emailService.sendAccountExists).not.toHaveBeenCalled();
  });

  it('tells a verified owner that someone tried to sign up with their address', async () => {
    const { auth, store, emailService } = createAuth();
    const email = 'owner@example.test';

    await post(auth, 'sign-up/email', { email, name: 'Owner', password });
    for (const user of store['user'] ?? []) {
      user['emailVerified'] = true;
    }
    await post(auth, 'sign-up/email', { email, name: 'Owner', password });

    expect(emailService.sendVerification).toHaveBeenCalledTimes(1);
    expect(emailService.sendAccountExists).toHaveBeenCalledWith(
      expect.objectContaining({
        email,
        url: 'http://localhost:3000/auth/sign-in',
        resetUrl: 'http://localhost:3000/auth/forgot-password',
      }),
    );
  });

  it('sends the password-changed notice for a change made from settings', async () => {
    const { auth, store, emailService, desktopRevocations } = createAuth();
    const email = 'settings@example.test';

    await post(auth, 'sign-up/email', { email, name: 'Settings', password });
    for (const user of store['user'] ?? []) {
      user['emailVerified'] = true;
    }
    const signIn = await post(auth, 'sign-in/email', { email, password });
    const bearer = {
      authorization: `Bearer ${signIn.headers.get('set-auth-token') ?? ''}`,
    };

    const wrong = await send(auth, {
      path: 'change-password',
      body: { currentPassword: 'nope-nope-nope', newPassword: 'n' },
      headers: bearer,
    });
    expect(wrong.ok).toBe(false);
    expect(emailService.sendPasswordChanged).not.toHaveBeenCalled();

    const changed = await send(auth, {
      path: 'change-password',
      body: { currentPassword: password, newPassword: `${password} again` },
      headers: bearer,
    });
    expect(changed.status).toBe(200);
    expect(emailService.sendPasswordChanged).toHaveBeenCalledWith(
      expect.objectContaining({
        email,
        url: 'http://localhost:3000/auth/forgot-password',
      }),
    );
    // A new password signs Tau Desktop out as well: its sign-ins are not sessions (DSI-2).
    expect(desktopRevocations.map(({ kind }) => kind)).toEqual(['update', 'delete']);
  });

  it('signs every Tau Desktop out when a password is reset', async () => {
    const { config, desktopRevocations } = createConfig();
    const onPasswordReset = config.emailAndPassword?.onPasswordReset;
    if (!onPasswordReset) {
      throw new Error('onPasswordReset is not configured');
    }

    await onPasswordReset(
      { user: { id: 'user_1', email: 'reset@example.test' } } as unknown as Parameters<typeof onPasswordReset>[0],
      undefined,
    );

    expect(desktopRevocations.map(({ kind }) => kind)).toEqual(['update', 'delete']);
  });

  it('signs every Tau Desktop out on a reset even for an account id no mint made', async () => {
    const { config, desktopRevocations } = createConfig();
    const onPasswordReset = config.emailAndPassword?.onPasswordReset;
    if (!onPasswordReset) {
      throw new Error('onPasswordReset is not configured');
    }

    // The password has already changed: no parse may stand between it and the revocation.
    await onPasswordReset(
      { user: { id: 'not a user id', email: 'reset@example.test' } } as unknown as Parameters<
        typeof onPasswordReset
      >[0],
      undefined,
    );

    expect(desktopRevocations.map(({ kind }) => kind)).toEqual(['update', 'delete']);
  });

  it('counts rate limits in the shared store and lets requests through when it fails', async () => {
    const consume = vi
      .fn<AuthRateLimitStore['consume']>()
      .mockResolvedValueOnce({ allowed: false, retryAfterSeconds: 7 })
      .mockRejectedValueOnce(new Error('redis down'));
    const { auth } = createAuth({ consume });

    const limited = await post(auth, 'sign-in/email', {
      email: 'nobody@example.test',
      password,
    });
    const failedOpen = await post(auth, 'sign-in/email', {
      email: 'nobody@example.test',
      password,
    });

    expect(limited.status).toBe(429);
    expect(failedOpen.status).not.toBe(429);
    expect(consume.mock.calls[0]?.[0].key).toMatch(/^auth:rl:/u);
  });

  /* Database connection audit R1: a pooler refusal reached Loki as a bare INTERNAL_SERVER_ERROR. */
  it('passes an error Better Auth logs to pino as its err object', () => {
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      const { config } = createConfig();
      const refusal = Object.assign(new Error('(EMAXCONNSESSION) max clients reached in session mode'), {
        code: 'XX000',
      });
      config.logger?.log?.('error', 'INTERNAL_SERVER_ERROR', refusal);
      config.logger?.log?.('warn', 'Sign-up attempt for existing email: someone@tau.new', { detail: 'dropped' });

      expect(error).toHaveBeenCalledWith({ err: refusal }, 'INTERNAL_SERVER_ERROR');
      expect(warn).toHaveBeenCalledWith('Sign-up attempt for existing email: recipient@tau.new');
    } finally {
      error.mockRestore();
      warn.mockRestore();
    }
  });

  it('keeps only the domain of an address Better Auth writes into a log message', () => {
    expect(redactEmailAddresses('Sign-up attempt for existing email: someone+x@tau.new')).toBe(
      'Sign-up attempt for existing email: recipient@tau.new',
    );
  });
});

describe('getBetterAuthConfig session cookie cache', () => {
  it('should disable the cookie cache at 0', () => {
    const { config } = createConfig();

    expect(config.session?.cookieCache).toEqual({ enabled: false });
  });

  it('should enable an encrypted 60 s cookie cache at 60 and keep the session lifetimes', () => {
    const { config } = createConfig(undefined, {}, { sessionCacheMaxAge: 60 });

    expect(config.session).toEqual({
      expiresIn: 60 * 60 * 24 * 7,
      updateAge: 60 * 60 * 24,
      cookieCache: { enabled: true, maxAge: 60, strategy: 'jwe', version: sessionCacheVersion },
    });
  });

  it.each([
    ['301', false],
    ['-1', false],
    ['1.5', false],
    ['300', true],
    ['0', true],
  ])('should answer AUTH_SESSION_CACHE_MAX_AGE_SECONDS=%s with accepted=%s at startup', (value, accepted) => {
    const field = environmentSchemaBase.shape.AUTH_SESSION_CACHE_MAX_AGE_SECONDS;

    expect(field.safeParse(value).success).toBe(accepted);
  });

  it('should default AUTH_SESSION_CACHE_MAX_AGE_SECONDS to 0', () => {
    expect(environmentSchemaBase.shape.AUTH_SESSION_CACHE_MAX_AGE_SECONDS.parse(undefined)).toBe(0);
  });
});

describe('getBetterAuthConfig prefixed ids for the OAuth provider models', () => {
  it.each([
    ['oauthClient', 'oac_'],
    ['oauthRefreshToken', 'ort_'],
    ['oauthAccessToken', 'oat_'],
    ['oauthConsent', 'ocs_'],
    ['oauthResource', 'ores_'],
    ['oauthClientResource', 'ocr_'],
    ['oauthClientAssertion', 'oca_'],
    ['deviceCode', 'ver_'],
    ['session', 'sess_'],
  ])('should give a %s row an id starting %s', (model, prefix) => {
    const { config } = createConfig();
    const generateId = config.advanced?.database?.generateId;
    if (typeof generateId !== 'function') {
      throw new TypeError('generateId is not configured');
    }

    expect(generateId({ model } as unknown as Parameters<typeof generateId>[0])).toMatch(new RegExp(`^${prefix}`, 'u'));
  });
});
