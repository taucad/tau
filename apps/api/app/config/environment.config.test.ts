import { readFileSync } from 'node:fs';
import { parse } from 'dotenv';
import { describe, it, expect } from 'vitest';
import { fileLinkVectors } from '@taucad/file-links/vectors';
import { environmentSchema } from '@taucad/api-core';

/* eslint-disable @typescript-eslint/naming-convention -- fixtures mirror process.env UPPER_SNAKE keys */

const validViewCookieSecret = 'test-view-cookie-secret-min-32-chars';

/**
 * Fresh copy of the committed `.env.test` plus the required cookie secret. Rows start
 * here rather than `process.env`, which `vitest.config.ts` fills from a developer's
 * `.env` (live-mode rules then reject its test-mode Stripe keys, for example).
 */
const baseEnvironment = (): Record<string, unknown> => ({
  ...parse(readFileSync(new URL('../../.env.test', import.meta.url))),
  TAU_VIEW_COOKIE_SECRET: validViewCookieSecret,
});

describe('environmentSchema', () => {
  it.each([
    [undefined, false],
    ['false', false],
    ['true', true],
  ])('should parse cloud deletion admission %s strictly', (value, expected) => {
    const result = environmentSchema.safeParse({ ...baseEnvironment(), TAU_PROJECT_DELETION_ENABLED: value });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.TAU_PROJECT_DELETION_ENABLED).toBe(expected);
    }
  });

  it('should reject ambiguous cloud deletion admission flags', () => {
    const result = environmentSchema.safeParse({ ...baseEnvironment(), TAU_PROJECT_DELETION_ENABLED: '1' });
    expect(result.success).toBe(false);
  });

  it.each([
    [undefined, false],
    ['false', false],
    ['true', true],
  ])('parses TAU_CLOUD_ENABLED=%s strictly', (value, expected) => {
    const environment = Object.fromEntries(
      Object.entries(baseEnvironment()).filter(([key]) => key !== 'TAU_CLOUD_ENABLED'),
    );
    const result = environmentSchema.safeParse({
      ...environment,
      TAU_CLOUD_ENABLED: value,
      BILLING_ENVIRONMENT: 'development',
      BILLING_USAGE_CURSOR_SECRET: 'test-usage-cursor-secret-min-32-chars',
      BILLING_REQUEST_DIGEST_SECRET: 'test-request-digest-secret-min-32-chars',
      STRIPE_SECRET_KEY: 'rk_test_cloud_flag_create',
      STRIPE_READ_SECRET_KEY: 'rk_test_cloud_flag',
      STRIPE_ACCOUNT_ID: 'acct_cloud_flag',
      STRIPE_LIVEMODE: 'false',
      STRIPE_WEBHOOK_SECRET: 'whsec_cloud_flag',
      STRIPE_PRICE_ID_PRO_MONTHLY: 'price_cloud_flag',
      STRIPE_PRODUCT_ID_CREDIT_PACK: 'prod_cloud_flag',
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.TAU_CLOUD_ENABLED).toBe(expected);
    }
  });

  /**
   * Charter D1: the volume is retired as durable state. A machine still
   * carrying `TAU_GIT_ROOT` is a machine whose operator believes a directory
   * holds the repositories, so boot refuses it rather than ignoring it — W8
   * removes the mount, the `fly.*.toml` value and the `.env.example` line in
   * the same change.
   */
  it('refuses to boot with a retired TAU_GIT_ROOT', () => {
    const result = environmentSchema.safeParse({
      ...baseEnvironment(),
      TAU_GIT_ROOT: '/data/git',
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      const issue = result.error.issues.find((candidate) => candidate.path.join('.') === 'TAU_GIT_ROOT');
      expect(issue?.message).toContain('retired');
    }
  });

  it('boots without TAU_GIT_ROOT, which is now the only accepted state', () => {
    const environment = Object.fromEntries(Object.entries(baseEnvironment()).filter(([key]) => key !== 'TAU_GIT_ROOT'));
    const result = environmentSchema.safeParse(environment);

    expect(result.success, JSON.stringify(result.success ? {} : result.error.issues)).toBe(true);
  });

  it('rejects non-canonical TAU_CLOUD_ENABLED values', () => {
    const result = environmentSchema.safeParse({
      ...baseEnvironment(),
      TAU_CLOUD_ENABLED: '1',
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some((issue) => issue.path.join('.') === 'TAU_CLOUD_ENABLED')).toBe(true);
    }
  });

  it('requires the complete financial configuration whenever Tau Cloud is enabled', () => {
    const result = environmentSchema.safeParse({
      ...baseEnvironment(),
      NODE_ENV: 'development',
      TAU_CLOUD_ENABLED: 'true',
      BILLING_ENVIRONMENT: undefined,
      STRIPE_SECRET_KEY: '',
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.map((issue) => issue.path.join('.'))).toEqual(
        expect.arrayContaining(['BILLING_ENVIRONMENT', 'STRIPE_SECRET_KEY']),
      );
    }
  });

  it('rejects Stripe credentials whose prefixes contradict the declared mode', () => {
    const result = environmentSchema.safeParse({
      ...baseEnvironment(),
      TAU_CLOUD_ENABLED: 'true',
      BILLING_ENVIRONMENT: 'staging',
      BILLING_USAGE_CURSOR_SECRET: 'test-usage-cursor-secret-min-32-chars',
      BILLING_REQUEST_DIGEST_SECRET: 'test-request-digest-secret-min-32-chars',
      STRIPE_SECRET_KEY: 'sk_live_wrong_mode',
      STRIPE_READ_SECRET_KEY: 'rk_test_read',
      STRIPE_ACCOUNT_ID: 'acct_test',
      STRIPE_LIVEMODE: 'false',
      STRIPE_WEBHOOK_SECRET: 'whsec_test',
      STRIPE_PRICE_ID_PRO_MONTHLY: 'price_test',
      STRIPE_PRODUCT_ID_CREDIT_PACK: 'prod_test',
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some((issue) => issue.path[0] === 'STRIPE_SECRET_KEY')).toBe(true);
    }
  });

  it('accepts a test-mode restricted create key while retaining a separate restricted read key', () => {
    const result = environmentSchema.safeParse({
      ...baseEnvironment(),
      TAU_CLOUD_ENABLED: 'true',
      BILLING_ENVIRONMENT: 'staging',
      BILLING_USAGE_CURSOR_SECRET: 'test-usage-cursor-secret-min-32-chars',
      BILLING_REQUEST_DIGEST_SECRET: 'test-request-digest-secret-min-32-chars',
      STRIPE_SECRET_KEY: 'rk_test_create_scope',
      STRIPE_READ_SECRET_KEY: 'rk_test_read_scope',
      STRIPE_ACCOUNT_ID: 'acct_test',
      STRIPE_LIVEMODE: 'false',
      STRIPE_WEBHOOK_SECRET: 'whsec_test',
      STRIPE_PRICE_ID_PRO_MONTHLY: 'price_test',
      STRIPE_PRODUCT_ID_CREDIT_PACK: 'prod_test',
    });

    expect(result.success).toBe(true);
  });

  it.each([
    ['accepts', 'bpc_staging', true],
    ['rejects', 'pc_wrong', false],
  ])('%s a portal configuration id by its prefix', (_verb, id, accepted) => {
    const result = environmentSchema.safeParse({
      ...baseEnvironment(),
      TAU_CLOUD_ENABLED: 'true',
      BILLING_ENVIRONMENT: 'staging',
      BILLING_USAGE_CURSOR_SECRET: 'test-usage-cursor-secret-min-32-chars',
      BILLING_REQUEST_DIGEST_SECRET: 'test-request-digest-secret-min-32-chars',
      STRIPE_SECRET_KEY: 'rk_test_create_scope',
      STRIPE_READ_SECRET_KEY: 'rk_test_read_scope',
      STRIPE_ACCOUNT_ID: 'acct_test',
      STRIPE_LIVEMODE: 'false',
      STRIPE_WEBHOOK_SECRET: 'whsec_test',
      STRIPE_PRICE_ID_PRO_MONTHLY: 'price_test',
      STRIPE_PRODUCT_ID_CREDIT_PACK: 'prod_test',
      STRIPE_PORTAL_CONFIGURATION_ID: id,
    });

    expect(result.success).toBe(accepted);
  });

  describe('files service', () => {
    const [key] = fileLinkVectors.keys;
    const signingKey = JSON.stringify({ kid: key?.kid, alg: 'HS256', keyBase64: key?.keyBase64 });
    const issues = (values: Record<string, unknown>): string[] => {
      const result = environmentSchema.safeParse({ ...baseEnvironment(), ...values });
      return result.success ? [] : result.error.issues.map((issue) => issue.message);
    };

    it('should accept neither setting, so downloads stay presigned', () => {
      expect(issues({})).toEqual([]);
    });

    it('should accept a bare origin with a valid signing key', () => {
      expect(
        issues({ TAU_FILES_BASE_URL: 'https://files.taucad.dev', TAU_FILES_LINK_SIGNING_KEY: signingKey }),
      ).toEqual([]);
    });

    it('should require the signing key when the base URL is set', () => {
      expect(issues({ TAU_FILES_BASE_URL: 'https://files.taucad.dev' })).toEqual([
        'TAU_FILES_LINK_SIGNING_KEY is required when TAU_FILES_BASE_URL is set',
      ]);
    });

    it.each(['https://files.taucad.dev/v1', 'not a url', 'https://user:pass@files.taucad.dev'])(
      'should refuse the base URL %s',
      (url) => {
        expect(issues({ TAU_FILES_BASE_URL: url, TAU_FILES_LINK_SIGNING_KEY: signingKey })).toEqual([
          'TAU_FILES_BASE_URL must be a bare https origin, such as https://files.taucad.dev',
        ]);
      },
    );

    it('should refuse a malformed signing key without repeating it', () => {
      const leaked = JSON.stringify({ kid: key?.kid, alg: 'HS256', keyBase64: 'c2hvcnQ=' });
      const messages = issues({ TAU_FILES_LINK_SIGNING_KEY: leaked });
      expect(messages).toHaveLength(1);
      expect(messages[0]).toContain('TAU_FILES_LINK_SIGNING_KEY is invalid');
      expect(messages[0]).not.toContain('c2hvcnQ=');
    });
  });

  describe('Stripe mode and environment', () => {
    const cloud = (overrides: Record<string, string | undefined>) =>
      environmentSchema.safeParse({
        ...baseEnvironment(),
        TAU_CLOUD_ENABLED: 'true',
        BILLING_USAGE_CURSOR_SECRET: 'test-usage-cursor-secret-min-32-chars',
        BILLING_REQUEST_DIGEST_SECRET: 'test-request-digest-secret-min-32-chars',
        STRIPE_ACCOUNT_ID: 'acct_test',
        STRIPE_WEBHOOK_SECRET: 'whsec_test',
        STRIPE_PRICE_ID_PRO_MONTHLY: 'price_test',
        STRIPE_PRODUCT_ID_CREDIT_PACK: 'prod_test',
        ...overrides,
      });
    const live = {
      STRIPE_SECRET_KEY: 'rk_live_create',
      STRIPE_READ_SECRET_KEY: 'rk_live_read',
      STRIPE_LIVEMODE: 'true',
    };
    const test = {
      STRIPE_SECRET_KEY: 'rk_test_create',
      STRIPE_READ_SECRET_KEY: 'rk_test_read',
      STRIPE_LIVEMODE: 'false',
    };
    const failedPaths = (result: ReturnType<typeof cloud>): string[] =>
      result.success ? [] : result.error.issues.map((issue) => String(issue.path[0]));

    it('accepts activated live collection in production', () => {
      expect(cloud({ ...live, BILLING_ENVIRONMENT: 'prod-us', BILLING_LIVE_COLLECTION_ENABLED: 'true' }).success).toBe(
        true,
      );
    });

    it('accepts live keys in production before activation', () => {
      const result = cloud({ ...live, BILLING_ENVIRONMENT: 'prod-us' });
      expect(result.success).toBe(true);
      expect(result.success && result.data.BILLING_LIVE_COLLECTION_ENABLED).toBe(false);
    });

    it('rejects live keys outside production', () => {
      expect(failedPaths(cloud({ ...live, BILLING_ENVIRONMENT: 'staging' }))).toContain('STRIPE_LIVEMODE');
    });

    it('rejects sandbox keys in production', () => {
      expect(failedPaths(cloud({ ...test, BILLING_ENVIRONMENT: 'prod-us' }))).toContain('STRIPE_LIVEMODE');
    });

    it('rejects live activation without live keys', () => {
      expect(
        failedPaths(cloud({ ...test, BILLING_ENVIRONMENT: 'staging', BILLING_LIVE_COLLECTION_ENABLED: 'true' })),
      ).toContain('BILLING_LIVE_COLLECTION_ENABLED');
    });
  });

  it('rejects a full test-mode key when Tau Cloud is enabled', () => {
    const result = environmentSchema.safeParse({
      ...baseEnvironment(),
      TAU_CLOUD_ENABLED: 'true',
      BILLING_ENVIRONMENT: 'staging',
      BILLING_USAGE_CURSOR_SECRET: 'test-usage-cursor-secret-min-32-chars',
      BILLING_REQUEST_DIGEST_SECRET: 'test-request-digest-secret-min-32-chars',
      STRIPE_SECRET_KEY: 'sk_test_full_account_scope',
      STRIPE_READ_SECRET_KEY: 'rk_test_read_scope',
      STRIPE_ACCOUNT_ID: 'acct_test',
      STRIPE_LIVEMODE: 'false',
      STRIPE_WEBHOOK_SECRET: 'whsec_test',
      STRIPE_PRICE_ID_PRO_MONTHLY: 'price_test',
      STRIPE_PRODUCT_ID_CREDIT_PACK: 'prod_test',
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some((issue) => issue.path[0] === 'STRIPE_SECRET_KEY')).toBe(true);
    }
  });

  it('should parse merged process env including TAU_S3_* defaults in development', () => {
    const merged = environmentSchema.safeParse(baseEnvironment());
    expect(merged.success).toBe(true);
  });

  it('should accept Moonshot credentials while keeping them optional', () => {
    const withoutMoonshot = Object.fromEntries(
      Object.entries(baseEnvironment()).filter(([key]) => key !== 'MOONSHOT_API_KEY'),
    );
    const optionalResult = environmentSchema.safeParse(withoutMoonshot);
    const configuredResult = environmentSchema.safeParse({
      ...withoutMoonshot,
      MOONSHOT_API_KEY: 'sk-test-moonshot',
    });

    expect(optionalResult.success).toBe(true);
    expect(configuredResult.success).toBe(true);
    if (configuredResult.success) {
      expect(configuredResult.data.MOONSHOT_API_KEY).toBe('sk-test-moonshot');
    }
  });

  it('should accept an optional GitHub API token', () => {
    const environment = baseEnvironment();
    const absent = environmentSchema.safeParse(
      Object.fromEntries(Object.entries(environment).filter(([key]) => key !== 'GITHUB_API_TOKEN')),
    );
    const configured = environmentSchema.safeParse({
      ...environment,
      GITHUB_API_TOKEN: 'github-token',
    });

    expect(absent.success).toBe(true);
    expect(configured.success).toBe(true);
    if (configured.success) {
      expect(configured.data.GITHUB_API_TOKEN).toBe('github-token');
    }
  });

  it('should default the database pool budget and per-connection deadlines', () => {
    const result = environmentSchema.safeParse(
      Object.fromEntries(
        Object.entries(baseEnvironment()).filter(([key]) => key === 'DATABASE_URL' || !key.startsWith('DATABASE_')),
      ),
    );

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.DATABASE_POOL_MAX).toBe(10);
      expect(result.data.DATABASE_BACKGROUND_POOL_MAX).toBe(1);
      expect(result.data.DATABASE_POOLER_POOL_SIZE).toBeUndefined();
      expect(result.data.DATABASE_CONNECT_TIMEOUT_SECONDS).toBe(10);
      expect(result.data.DATABASE_IDLE_TIMEOUT_SECONDS).toBe(60);
      expect(result.data.DATABASE_STATEMENT_TIMEOUT_MS).toBe(15_000);
      expect(result.data.DATABASE_LOCK_TIMEOUT_MS).toBe(5000);
      expect(result.data.DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS).toBe(15_000);
      expect(result.data.DATABASE_RUNTIME_ROLE).toBe('');
    }
  });

  it.each([
    ['DATABASE_POOL_MAX', '0'],
    ['DATABASE_POOL_MAX', 'unbounded'],
    ['DATABASE_POOL_MAX', '101'],
    ['DATABASE_BACKGROUND_POOL_MAX', '0'],
    ['DATABASE_BACKGROUND_POOL_MAX', '11'],
    ['DATABASE_POOLER_POOL_SIZE', '0'],
    ['DATABASE_POOLER_POOL_SIZE', 'fifteen'],
    ['DATABASE_CONNECT_TIMEOUT_SECONDS', '0'],
    ['DATABASE_IDLE_TIMEOUT_SECONDS', '0'],
    ['DATABASE_STATEMENT_TIMEOUT_MS', '99'],
    ['DATABASE_STATEMENT_TIMEOUT_MS', '300001'],
    ['DATABASE_LOCK_TIMEOUT_MS', '0'],
    ['DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS', '-1'],
    ['DATABASE_RUNTIME_ROLE', 'tau api runtime'],
  ])('should fail closed on an invalid %s value of %s', (key, value) => {
    const result = environmentSchema.safeParse({ ...baseEnvironment(), [key]: value });

    expect(result.success).toBe(false);
  });

  describe('BILLING_INVOCATION_DEADLINE', () => {
    const parseDeadline = (value: string | undefined) =>
      environmentSchema.safeParse({ ...baseEnvironment(), BILLING_INVOCATION_DEADLINE: value });

    it('should default to 300 000 ms', () => {
      const result = parseDeadline(undefined);

      expect(result.success && result.data.BILLING_INVOCATION_DEADLINE).toBe(300_000);
    });

    it('should accept the 600 000 ms schema maximum', () => {
      const result = parseDeadline('600000');

      expect(result.success && result.data.BILLING_INVOCATION_DEADLINE).toBe(600_000);
    });

    it.each(['600001', '0'])('should refuse %s', (value) => {
      expect(parseDeadline(value).success).toBe(false);
    });

    it.each(['fly.prod.toml', 'fly.staging.toml'])('should set the maximum in %s', (file) => {
      const apiRoot = new URL('../../', import.meta.url);

      expect(readFileSync(new URL(file, apiRoot), 'utf8')).toMatch(/^BILLING_INVOCATION_DEADLINE = '600000'$/mu);
    });
  });

  it('should require a de-privileged runtime role in production', () => {
    const base = {
      ...baseEnvironment(),
      NODE_ENV: 'production',
      DATABASE_RUNTIME_ROLE: '',
    };

    const absent = environmentSchema.safeParse(base);
    const configured = environmentSchema.safeParse({ ...base, DATABASE_RUNTIME_ROLE: 'tau_api_runtime' });

    expect(absent.success).toBe(false);
    if (!absent.success) {
      expect(absent.error.issues.some((issue) => issue.path[0] === 'DATABASE_RUNTIME_ROLE')).toBe(true);
    }
    expect(
      configured.success || !configured.error.issues.some((issue) => issue.path[0] === 'DATABASE_RUNTIME_ROLE'),
    ).toBe(true);
  });

  it('should reject localhost TAU_S3_ENDPOINT while in production mode', () => {
    const result = environmentSchema.safeParse({
      ...baseEnvironment(),
      NODE_ENV: 'production',
      TAU_S3_ENDPOINT: 'http://localhost:9000',
      TAU_S3_PUBLIC_BASE_URL: 'https://cdn.example.com',
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some((issue) => issue.path.join('.') === 'TAU_S3_ENDPOINT')).toBe(true);
    }
  });

  it('should reject development default TAU_S3_ENDPOINT when NODE_ENV is production and endpoint is unset', () => {
    const base: Record<string, unknown> = {
      ...baseEnvironment(),
      NODE_ENV: 'production',
    };
    const envWithoutEndpoint = Object.fromEntries(Object.entries(base).filter(([key]) => key !== 'TAU_S3_ENDPOINT'));
    const result = environmentSchema.safeParse(envWithoutEndpoint);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some((issue) => issue.path.join('.') === 'TAU_S3_ENDPOINT')).toBe(true);
    }
  });

  it('should default TAU_S3_FORCE_PATH_STYLE=true when omitted', () => {
    const { TAU_S3_FORCE_PATH_STYLE: _omitForcePathStyle, ...envWithoutForcePathStyle } = {
      ...baseEnvironment(),
    };
    void _omitForcePathStyle;
    const result = environmentSchema.safeParse(envWithoutForcePathStyle);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.TAU_S3_FORCE_PATH_STYLE).toBe(true);
    }
  });

  it('should default local email sender identity to taucad.dev', () => {
    const envWithoutEmailSender = Object.fromEntries(
      Object.entries(baseEnvironment()).filter(([key]) => key !== 'TAU_EMAIL_FROM' && key !== 'TAU_EMAIL_REPLY_TO'),
    );
    const result = environmentSchema.safeParse(envWithoutEmailSender);

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.TAU_EMAIL_FROM).toBe('Tau <identity@taucad.dev>');
      // Replies go to the staffed help mailbox (OQ8); fly.prod.toml overrides it with the tau.new address.
      expect(result.data.TAU_EMAIL_REPLY_TO).toBe('help@taucad.dev');
    }
  });

  it('should leave the purpose-specific senders unset when omitted or empty', () => {
    const omitted = Object.fromEntries(
      Object.entries(baseEnvironment()).filter(
        ([key]) => key !== 'TAU_EMAIL_FROM_NOTIFICATIONS' && key !== 'TAU_EMAIL_FROM_BILLING',
      ),
    );
    const empty = { ...baseEnvironment(), TAU_EMAIL_FROM_NOTIFICATIONS: '', TAU_EMAIL_FROM_BILLING: '' };

    for (const environment of [omitted, empty]) {
      const result = environmentSchema.safeParse(environment);
      expect(result.success).toBe(true);
      if (result.success) {
        // No default address in code: EmailService falls back to TAU_EMAIL_FROM.
        expect(result.data.TAU_EMAIL_FROM_NOTIFICATIONS).toBeUndefined();
        expect(result.data.TAU_EMAIL_FROM_BILLING).toBeUndefined();
      }
    }
  });

  it('should accept the purpose-specific senders when set', () => {
    const result = environmentSchema.safeParse({
      ...baseEnvironment(),
      TAU_EMAIL_FROM_NOTIFICATIONS: 'Tau <notifications@taucad.dev>',
      TAU_EMAIL_FROM_BILLING: 'Tau Billing <billing@taucad.dev>',
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.TAU_EMAIL_FROM_NOTIFICATIONS).toBe('Tau <notifications@taucad.dev>');
      expect(result.data.TAU_EMAIL_FROM_BILLING).toBe('Tau Billing <billing@taucad.dev>');
    }
  });

  it('should reject TAU_VIEW_COOKIE_SECRET shorter than 32 characters', () => {
    const result = environmentSchema.safeParse({
      ...baseEnvironment(),
      TAU_VIEW_COOKIE_SECRET: 'short',
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some((issue) => issue.path.join('.') === 'TAU_VIEW_COOKIE_SECRET')).toBe(true);
    }
  });

  it('should reject checked-in dev S3 credentials in production mode', () => {
    const result = environmentSchema.safeParse({
      ...baseEnvironment(),
      NODE_ENV: 'production',
      TAU_S3_ENDPOINT: 'https://000000000000000000000000.r2.cloudflarestorage.com',
      TAU_S3_PUBLIC_BASE_URL: 'https://cdn.tau.new',
      TAU_S3_ACCESS_KEY_ID: 'tau-api',
      TAU_S3_SECRET_ACCESS_KEY: 'tau-api-dev-secret',
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some((issue) => issue.path.join('.') === 'TAU_S3_ACCESS_KEY_ID')).toBe(true);
      expect(result.error.issues.some((issue) => issue.path.join('.') === 'TAU_S3_SECRET_ACCESS_KEY')).toBe(true);
    }
  });

  it('should parse TAU_S3_* with non-local URLs in production mode', () => {
    const { TAU_S3_FORCE_PATH_STYLE: _omitForcePathStyle, ...envBase } = baseEnvironment();
    void _omitForcePathStyle;
    const result = environmentSchema.safeParse({
      ...envBase,
      NODE_ENV: 'production',
      TAU_S3_ENDPOINT: 'https://000000000000000000000000.r2.cloudflarestorage.com',
      TAU_S3_PUBLIC_BASE_URL: 'https://cdn.tau.new',
      TAU_S3_REGION: 'auto',
      TAU_S3_ACCESS_KEY_ID: 'key',
      TAU_S3_SECRET_ACCESS_KEY: 'secret',
      TAU_S3_FORCE_PATH_STYLE: false,
      TAU_API_URL: 'https://api.tau.new',
      DATABASE_RUNTIME_ROLE: 'tau_api_runtime',
      BILLING_ENVIRONMENT: 'prod-us',
      STRIPE_SECRET_KEY: 'rk_live_create_test',
      STRIPE_READ_SECRET_KEY: 'rk_live_read_test',
      STRIPE_ACCOUNT_ID: 'acct_test',
      STRIPE_LIVEMODE: 'true',
      STRIPE_WEBHOOK_SECRET: 'whsec_test',
      STRIPE_PRICE_ID_PRO_MONTHLY: 'price_test',
      STRIPE_PRODUCT_ID_CREDIT_PACK: 'prod_test',
      GITHUB_REPOSITORY_APP_CLIENT_ID: 'Iv1.production',
      GITHUB_REPOSITORY_APP_CLIENT_SECRET: 'github-app-secret',
      GITHUB_REPOSITORY_APP_SLUG: 'tau-production',
      GITHUB_REPOSITORY_APP_CALLBACK_URL: 'https://api.tau.new/v1/github/callback',
      GITHUB_REPOSITORY_CONNECTION_KEY: Buffer.alloc(32, 7).toString('base64url'),
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.TAU_S3_PUBLIC_BASE_URL).toBe('https://cdn.tau.new');
      expect(result.data.TAU_S3_FORCE_PATH_STYLE).toBe(false);
    }
  });

  it('should default TAU_S3_PRIVATE_BUCKET to tau-content-private when omitted', () => {
    const envWithoutPrivateBucket = Object.fromEntries(
      Object.entries(baseEnvironment()).filter(([key]) => key !== 'TAU_S3_PRIVATE_BUCKET'),
    );
    const result = environmentSchema.safeParse(envWithoutPrivateBucket);

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.TAU_S3_PRIVATE_BUCKET).toBe('tau-content-private');
    }
  });

  it('should reject a partially configured GitHub repository App in development', () => {
    const result = environmentSchema.safeParse({
      ...baseEnvironment(),
      NODE_ENV: 'development',
      GITHUB_REPOSITORY_APP_CLIENT_ID: 'Iv1.partial',
      /* A developer's .env may configure the App; this row is about the partial one. */
      GITHUB_REPOSITORY_APP_CLIENT_SECRET: undefined,
      GITHUB_REPOSITORY_APP_SLUG: undefined,
      GITHUB_REPOSITORY_APP_CALLBACK_URL: undefined,
      GITHUB_REPOSITORY_CONNECTION_KEY: undefined,
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some((issue) => issue.path.join('.') === 'GITHUB_REPOSITORY_APP_CLIENT_SECRET')).toBe(
        true,
      );
    }
  });

  it('should refuse a partial Sign in with Apple configuration', () => {
    const result = environmentSchema.safeParse({
      ...baseEnvironment(),
      NODE_ENV: 'development',
      APPLE_CLIENT_ID: 'new.tau.signin',
      APPLE_TEAM_ID: '',
      APPLE_KEY_ID: 'KEY1234567',
      APPLE_PRIVATE_KEY: String.raw`-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----`,
    });

    expect(result.error?.issues.map((issue) => issue.path.join('.'))).toEqual(['APPLE_TEAM_ID']);
  });

  it.each([
    [{ CLAUDE_CLIENT_ID: 'id', CLAUDE_CLIENT_SECRET: '' }, ['CLAUDE_CLIENT_SECRET']],
    [{ CLAUDE_CLIENT_SECRET: 'secret' }, ['CLAUDE_CLIENT_ID']],
    [{ CHATGPT_CLIENT_ID: '', CHATGPT_CLIENT_SECRET: 'secret' }, ['CHATGPT_CLIENT_ID']],
    [{ CHATGPT_CLIENT_ID: 'id', CHATGPT_CLIENT_SECRET: '' }, undefined],
  ])('should check the ChatGPT and Claude sign-in clients %j', (values, refused) => {
    const result = environmentSchema.safeParse({ ...baseEnvironment(), NODE_ENV: 'development', ...values });

    expect(result.error?.issues.map((issue) => issue.path.join('.'))).toEqual(refused);
  });

  it('should refuse evidence delivery without every Langfuse credential and the payload key', () => {
    const result = environmentSchema.safeParse({
      ...baseEnvironment(),
      NODE_ENV: 'development',
      TAU_OBSERVABILITY_DELIVERY_ENABLED: 'true',
      LANGFUSE_BASE_URL: 'https://us.cloud.langfuse.com',
      LANGFUSE_PUBLIC_KEY: '',
      LANGFUSE_SECRET_KEY: undefined,
      TAU_OBSERVABILITY_PAYLOAD_KEY: undefined,
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.map((issue) => issue.path.join('.')).toSorted()).toEqual([
        'LANGFUSE_PUBLIC_KEY',
        'LANGFUSE_SECRET_KEY',
        'TAU_OBSERVABILITY_PAYLOAD_KEY',
      ]);
    }
  });

  it('should leave evidence delivery off by default', () => {
    const result = environmentSchema.safeParse({ ...baseEnvironment(), NODE_ENV: 'development' });

    expect(result.success && result.data.TAU_OBSERVABILITY_DELIVERY_ENABLED).toBe(false);
  });

  it('should leave content capture off, with no account listed, by default', () => {
    const result = environmentSchema.safeParse({ ...baseEnvironment(), NODE_ENV: 'development' });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.TAU_OBSERVABILITY_CONTENT_CAPTURE).toBe('off');
      expect(result.data.TAU_OBSERVABILITY_CONTENT_ACCOUNTS).toEqual([]);
    }
  });

  it.each([
    ['off', '', []],
    ['allowlist', 'staff-a, staff-b', ['staff-a', 'staff-b']],
    ['on', undefined, []],
  ])('should parse content capture mode %s with accounts %j', (mode, accounts, expected) => {
    const result = environmentSchema.safeParse({
      ...baseEnvironment(),
      NODE_ENV: 'development',
      TAU_OBSERVABILITY_CONTENT_CAPTURE: mode,
      TAU_OBSERVABILITY_CONTENT_ACCOUNTS: accounts,
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.TAU_OBSERVABILITY_CONTENT_CAPTURE).toBe(mode);
      expect(result.data.TAU_OBSERVABILITY_CONTENT_ACCOUNTS).toEqual(expected);
    }
  });

  it.each([
    [{ TAU_OBSERVABILITY_CONTENT_CAPTURE: 'everyone' }, 'TAU_OBSERVABILITY_CONTENT_CAPTURE'],
    [{ TAU_OBSERVABILITY_CONTENT_CAPTURE: 'allowlist' }, 'TAU_OBSERVABILITY_CONTENT_ACCOUNTS'],
    [{ TAU_OBSERVABILITY_CONTENT_ACCOUNTS: 'staff-a,not an id' }, 'TAU_OBSERVABILITY_CONTENT_ACCOUNTS'],
  ])('should refuse the content capture setting %j', (values, path) => {
    const result = environmentSchema.safeParse({ ...baseEnvironment(), NODE_ENV: 'development', ...values });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.map((issue) => issue.path[0])).toContain(path);
    }
  });

  it.each([
    [undefined, {}],
    ['', {}],
    [
      'user-rating=cfg-rating, run-termination=cfg_termination,task-success=cfg3',
      { 'user-rating': 'cfg-rating', 'run-termination': 'cfg_termination', 'task-success': 'cfg3' },
    ],
    ['task-success=cfg3', { 'task-success': 'cfg3' }],
  ])('should parse the Langfuse score config ids %j', (value, expected) => {
    const result = environmentSchema.safeParse({
      ...baseEnvironment(),
      NODE_ENV: 'development',
      TAU_OBSERVABILITY_SCORE_CONFIG_IDS: value,
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.TAU_OBSERVABILITY_SCORE_CONFIG_IDS).toEqual(expected);
    }
  });

  it.each(['reply-quality=cfg1', 'user-rating', 'user-rating=not an id', 'user-rating=a,user-rating=b'])(
    'should refuse the Langfuse score config ids %j',
    (value) => {
      const result = environmentSchema.safeParse({
        ...baseEnvironment(),
        NODE_ENV: 'development',
        TAU_OBSERVABILITY_SCORE_CONFIG_IDS: value,
      });

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues.map((issue) => issue.path[0])).toContain('TAU_OBSERVABILITY_SCORE_CONFIG_IDS');
      }
    },
  );

  it('should treat the empty GitHub repository App values of a copied .env.example as unconfigured', () => {
    const result = environmentSchema.safeParse({
      ...baseEnvironment(),
      NODE_ENV: 'development',
      GITHUB_REPOSITORY_APP_CLIENT_ID: '',
      GITHUB_REPOSITORY_APP_CLIENT_SECRET: '',
      GITHUB_REPOSITORY_APP_SLUG: '',
      GITHUB_REPOSITORY_APP_CALLBACK_URL: '',
      GITHUB_REPOSITORY_CONNECTION_KEY: '',
    });

    expect(result.error?.issues).toBeUndefined();
    expect(result.data).toMatchObject({
      GITHUB_REPOSITORY_APP_CLIENT_ID: undefined,
      GITHUB_REPOSITORY_APP_CLIENT_SECRET: undefined,
      GITHUB_REPOSITORY_APP_SLUG: undefined,
      GITHUB_REPOSITORY_APP_CALLBACK_URL: undefined,
      GITHUB_REPOSITORY_CONNECTION_KEY: undefined,
    });
  });

  it('should treat the empty Vertex AI credentials of a copied .env.example as unset', () => {
    const result = environmentSchema.safeParse({
      ...baseEnvironment(),
      NODE_ENV: 'development',
      GOOGLE_VERTEX_AI_CREDENTIALS: '',
    });

    expect(result.error?.issues).toBeUndefined();
    expect(result.data?.GOOGLE_VERTEX_AI_CREDENTIALS).toBeUndefined();
  });

  it('should leave the App unconfigured when only the callback URL and connection key are set', () => {
    const result = environmentSchema.safeParse({
      ...baseEnvironment(),
      NODE_ENV: 'development',
      GITHUB_REPOSITORY_APP_CLIENT_ID: '',
      GITHUB_REPOSITORY_APP_CLIENT_SECRET: '',
      GITHUB_REPOSITORY_APP_SLUG: '',
      GITHUB_REPOSITORY_APP_CALLBACK_URL: 'http://localhost:4000/v1/github/callback',
      GITHUB_REPOSITORY_CONNECTION_KEY: Buffer.alloc(32, 7).toString('base64url'),
    });

    expect(result.error?.issues).toBeUndefined();
    expect(result.data).toMatchObject({
      GITHUB_REPOSITORY_APP_CLIENT_ID: undefined,
      GITHUB_REPOSITORY_APP_CLIENT_SECRET: undefined,
      GITHUB_REPOSITORY_APP_SLUG: undefined,
    });
  });

  it('should require the callback URL and connection key once the App credentials are set', () => {
    const result = environmentSchema.safeParse({
      ...baseEnvironment(),
      NODE_ENV: 'development',
      GITHUB_REPOSITORY_APP_CLIENT_ID: 'Iv1.local',
      GITHUB_REPOSITORY_APP_CLIENT_SECRET: 'github-app-secret',
      GITHUB_REPOSITORY_APP_SLUG: 'tau-local',
      GITHUB_REPOSITORY_APP_CALLBACK_URL: '',
      GITHUB_REPOSITORY_CONNECTION_KEY: '',
    });

    expect(result.error?.issues.map((issue) => issue.path.join('.'))).toStrictEqual([
      'GITHUB_REPOSITORY_APP_CALLBACK_URL',
      'GITHUB_REPOSITORY_CONNECTION_KEY',
    ]);
  });

  it('should reject an empty GitHub repository App value beside configured ones', () => {
    const result = environmentSchema.safeParse({
      ...baseEnvironment(),
      NODE_ENV: 'development',
      GITHUB_REPOSITORY_APP_CLIENT_ID: 'Iv1.local',
      GITHUB_REPOSITORY_APP_CLIENT_SECRET: '',
      GITHUB_REPOSITORY_APP_SLUG: 'tau-local',
      GITHUB_REPOSITORY_APP_CALLBACK_URL: 'http://localhost:4000/v1/github/callback',
      GITHUB_REPOSITORY_CONNECTION_KEY: Buffer.alloc(32, 7).toString('base64url'),
    });

    expect(result.error?.issues.map((issue) => issue.path.join('.'))).toStrictEqual([
      'GITHUB_REPOSITORY_APP_CLIENT_SECRET',
    ]);
  });

  it('should accept a connection key made by the documented openssl recipe and reject padded base64', () => {
    // `openssl rand -base64 32 | tr '+/' '-_' | tr -d '='` yields the unpadded base64url form of 32 bytes.
    const bytes = Buffer.alloc(32, 251);
    const recipe = bytes.toString('base64').replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
    const parse = (key: string) =>
      environmentSchema.safeParse({
        ...baseEnvironment(),
        NODE_ENV: 'development',
        GITHUB_REPOSITORY_APP_CLIENT_ID: 'Iv1.local',
        GITHUB_REPOSITORY_APP_CLIENT_SECRET: 'github-app-secret',
        GITHUB_REPOSITORY_APP_SLUG: 'tau-local',
        GITHUB_REPOSITORY_APP_CALLBACK_URL: 'http://localhost:4000/v1/github/callback',
        GITHUB_REPOSITORY_CONNECTION_KEY: key,
      });

    const accepted = parse(recipe);
    const padded = parse(bytes.toString('base64'));

    expect(recipe).toBe(bytes.toString('base64url'));
    expect(accepted.success ? [] : accepted.error.issues).toStrictEqual([]);
    expect(padded.success ? [] : padded.error.issues.map((issue) => issue.path.join('.'))).toStrictEqual([
      'GITHUB_REPOSITORY_CONNECTION_KEY',
    ]);
  });

  it('should allow production without the optional GitHub repository App', () => {
    const result = environmentSchema.safeParse({
      ...baseEnvironment(),
      NODE_ENV: 'production',
      TAU_S3_ENDPOINT: 'https://000000000000000000000000.r2.cloudflarestorage.com',
      TAU_S3_PUBLIC_BASE_URL: 'https://cdn.tau.new',
      TAU_S3_ACCESS_KEY_ID: 'key',
      TAU_S3_SECRET_ACCESS_KEY: 'secret',
      TAU_API_URL: 'https://api.tau.new',
      DATABASE_RUNTIME_ROLE: 'tau_api_runtime',
      GITHUB_REPOSITORY_APP_CLIENT_ID: undefined,
      GITHUB_REPOSITORY_APP_CLIENT_SECRET: undefined,
      GITHUB_REPOSITORY_APP_SLUG: undefined,
      GITHUB_REPOSITORY_APP_CALLBACK_URL: undefined,
      GITHUB_REPOSITORY_CONNECTION_KEY: undefined,
    });

    expect(result.success).toBe(true);
  });

  it('should reject TAU_S3_PRIVATE_BUCKET equal to TAU_S3_BUCKET in production mode', () => {
    const result = environmentSchema.safeParse({
      ...baseEnvironment(),
      NODE_ENV: 'production',
      TAU_S3_ENDPOINT: 'https://000000000000000000000000.r2.cloudflarestorage.com',
      TAU_S3_PUBLIC_BASE_URL: 'https://cdn.tau.new',
      TAU_S3_ACCESS_KEY_ID: 'key',
      TAU_S3_SECRET_ACCESS_KEY: 'secret',
      TAU_API_URL: 'https://api.tau.new',
      TAU_S3_BUCKET: 'tau-prod-content',
      TAU_S3_PRIVATE_BUCKET: 'tau-prod-content',
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some((issue) => issue.path.join('.') === 'TAU_S3_PRIVATE_BUCKET')).toBe(true);
    }
  });

  it.each(['BILLING_ENVIRONMENT', 'STRIPE_READ_SECRET_KEY', 'STRIPE_ACCOUNT_ID', 'STRIPE_LIVEMODE'])(
    'requires explicit %s in production',
    (key) => {
      const result = environmentSchema.safeParse({
        ...baseEnvironment(),
        NODE_ENV: 'production',
        TAU_CLOUD_ENABLED: 'true',
        STRIPE_READ_SECRET_KEY: 'rk_test_read',
        STRIPE_ACCOUNT_ID: 'acct_test',
        STRIPE_LIVEMODE: 'false',
        [key]: undefined,
      });
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues.some((issue) => issue.path[0] === key)).toBe(true);
      }
    },
  );

  /* Ruling P50: the local-address relaxation is a development posture only. */
  it('should reject TAU_GIT_REMOTE_ALLOW_PRIVATE in production mode', () => {
    const result = environmentSchema.safeParse({
      ...baseEnvironment(),
      NODE_ENV: 'production',
      TAU_S3_ENDPOINT: 'https://000000000000000000000000.r2.cloudflarestorage.com',
      TAU_S3_PUBLIC_BASE_URL: 'https://cdn.tau.new',
      TAU_S3_ACCESS_KEY_ID: 'key',
      TAU_S3_SECRET_ACCESS_KEY: 'secret',
      TAU_API_URL: 'https://api.tau.new',
      TAU_GIT_REMOTE_ALLOW_PRIVATE: '1',
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some((issue) => issue.path.join('.') === 'TAU_GIT_REMOTE_ALLOW_PRIVATE')).toBe(true);
    }
  });

  it('should default TAU_GIT_REMOTE_ALLOW_PRIVATE to refusing private addresses', () => {
    const result = environmentSchema.safeParse(baseEnvironment());
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.TAU_GIT_REMOTE_ALLOW_PRIVATE).toBe('0');
    }
  });

  it('should reject localhost TAU_API_URL in production mode', () => {
    const result = environmentSchema.safeParse({
      ...baseEnvironment(),
      NODE_ENV: 'production',
      TAU_S3_ENDPOINT: 'https://000000000000000000000000.r2.cloudflarestorage.com',
      TAU_S3_PUBLIC_BASE_URL: 'https://cdn.tau.new',
      TAU_S3_ACCESS_KEY_ID: 'key',
      TAU_S3_SECRET_ACCESS_KEY: 'secret',
      TAU_API_URL: 'http://localhost:3000',
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some((issue) => issue.path.join('.') === 'TAU_API_URL')).toBe(true);
    }
  });

  it('should reject a missing TAU_API_URL because it has no default', () => {
    const envWithoutApiUrl = Object.fromEntries(
      Object.entries(baseEnvironment()).filter(([key]) => key !== 'TAU_API_URL'),
    );
    const result = environmentSchema.safeParse(envWithoutApiUrl);

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some((issue) => issue.path.join('.') === 'TAU_API_URL')).toBe(true);
    }
  });

  it('should accept TAU_LLM_PROVIDER_UPSTREAM_URL only in the development billing environment', () => {
    const environment = {
      ...baseEnvironment(),
      TAU_LLM_PROVIDER_UPSTREAM_URL: 'http://127.0.0.1:4015',
    };
    const development = environmentSchema.safeParse({ ...environment, BILLING_ENVIRONMENT: 'development' });
    const production = environmentSchema.safeParse({ ...environment, BILLING_ENVIRONMENT: 'prod-us' });

    expect(development.success).toBe(true);
    expect(production.success).toBe(false);
    if (!production.success) {
      expect(production.error.issues.some((issue) => issue.path.join('.') === 'TAU_LLM_PROVIDER_UPSTREAM_URL')).toBe(
        true,
      );
    }
  });
});
/* eslint-enable @typescript-eslint/naming-convention -- end process.env fixture scope */
