import process from 'node:process';
import { ensureWorktreeDatabase } from '@taucad/utils/worktree-database';
import { parseRuntimeTelemetryMode, policyMaxAgeBounds, releasePattern } from '@taucad/telemetry';
import { fileLinkOrigin, parseFileLinkSigningSecret } from '@taucad/file-links';
import { z } from 'zod';
import { jsonCodec } from '#zod.lib.js';

const strictEnvironmentBoolean = (defaultValue: boolean) =>
  z.union([z.boolean(), z.enum(['true', 'false']).transform((value) => value === 'true')]).default(defaultValue);

const unsetWhenEmpty = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema);

/** The Langfuse scores agent evidence writes (Langfuse remediation LW7), each with its own score config. */
export const langfuseScoreNames = ['user-rating', 'run-termination', 'task-success'] as const;
/** One Langfuse score's name. */
export type LangfuseScoreName = (typeof langfuseScoreNames)[number];

export const environmentSchemaBase = z.object({
  /* eslint-disable @typescript-eslint/naming-convention -- environment variables are UPPER_CASED */
  NODE_ENV: z.enum(['development', 'production', 'test']),
  TAU_PROJECT_DELETION_ENABLED: strictEnvironmentBoolean(false).describe(
    'Enable owner-initiated cloud project deletion',
  ),
  TAU_CLOUD_ENABLED: strictEnvironmentBoolean(false).describe(
    'Start Tau Cloud billing and funded-admission services. Defaults false for self-hosted deployments.',
  ),
  /*
   * Runtime Observability (AR-W4-01): the deployment's OWN runtime-telemetry switch, never derived from
   * TAU_CLOUD_ENABLED. Unset is off, so a self-hosted API records nothing; Tau Cloud sets it per Fly config.
   */
  TAU_RUNTIME_TELEMETRY: unsetWhenEmpty(
    z
      .string()
      .optional()
      .refine(
        (value) => {
          try {
            parseRuntimeTelemetryMode(value);
            return true;
          } catch {
            return false;
          }
        },
        { message: 'TAU_RUNTIME_TELEMETRY must be "on", "off" or "paused-until:<ISO 8601>"' },
      ),
  ).describe('Record runtime telemetry entries: on, off or paused-until:<ISO 8601>. Unset is off.'),
  TAU_RUNTIME_TELEMETRY_MAX_AGE: unsetWhenEmpty(
    z.coerce.number().int().min(policyMaxAgeBounds.minimum).max(policyMaxAgeBounds.maximum).optional(),
  ).describe('Seconds clients may cache the telemetry policy answer; defaults to 900 when on and 86400 when off.'),
  TAU_RUNTIME_RELEASES: unsetWhenEmpty(
    z
      .string()
      .optional()
      .refine(
        (value) => value === undefined || value.split(',').every((release) => releasePattern.test(release.trim())),
        {
          message: 'TAU_RUNTIME_RELEASES must be a comma-separated list of semver or short-SHA releases, newest first',
        },
      ),
  ).describe('Desktop, CLI and daemon releases admitted as runtime telemetry labels, newest first.'),
  /*
   * Blueprint T01/T04: the agent-observability purpose notice the account is
   * shown and decides against. Unset — the default everywhere until the
   * production notice is approved — keeps every new purpose unavailable, so no
   * account can grant one and no capture can be authorised by one.
   */
  TAU_OBSERVABILITY_NOTICE_VERSION: unsetWhenEmpty(z.string().min(1).optional()).describe(
    'The approved agent-observability purpose notice in force. Unset keeps every new purpose unavailable.',
  ),
  /*
   * Langfuse remediation LD15: whether model input and output may be recorded at all. `off`, the default, records
   * content for no account, whatever its purposes say; `allowlist` records it only for the staff accounts in
   * TAU_OBSERVABILITY_CONTENT_ACCOUNTS; `on` defers to each account's own `content` purpose. Not a secret.
   */
  TAU_OBSERVABILITY_CONTENT_CAPTURE: unsetWhenEmpty(z.enum(['off', 'allowlist', 'on']).default('off')).describe(
    'Agent content capture for Langfuse: off (default), allowlist or on.',
  ),
  TAU_OBSERVABILITY_CONTENT_ACCOUNTS: unsetWhenEmpty(
    z
      .string()
      .optional()
      .transform((value) =>
        (value ?? '')
          .split(',')
          .map((account) => account.trim())
          .filter((account) => account.length > 0),
      )
      .pipe(z.array(z.string().regex(/^[\w-]{1,128}$/u, 'must be comma-separated account ids'))),
  ).describe('Comma-separated staff account ids whose content is captured when the capture mode is allowlist.'),
  /*
   * Langfuse remediation LW7: the score config each Langfuse score names, per project, as `name=id` pairs. The
   * operator creates the configs and enters their ids (LW9); a score whose id is not set is written without one,
   * so roots and scores never wait for the configs. Tau never reads score configs from Langfuse (charter D6, ruling 9). Not a secret.
   */
  TAU_OBSERVABILITY_SCORE_CONFIG_IDS: unsetWhenEmpty(
    z
      .string()
      .optional()
      .transform((value) =>
        (value ?? '')
          .split(',')
          .map((pair) => pair.trim())
          .filter((pair) => pair.length > 0)
          .map((pair) => {
            const separator = pair.indexOf('=');
            return separator === -1 ? [pair, ''] : [pair.slice(0, separator), pair.slice(separator + 1)];
          }),
      )
      .pipe(
        z
          .array(z.tuple([z.enum(langfuseScoreNames), z.string().regex(/^[\w-]{1,128}$/u)]))
          .refine((pairs) => new Set(pairs.map(([name]) => name)).size === pairs.length, 'names a score twice')
          .transform(
            (pairs): Partial<Record<LangfuseScoreName, string>> =>
              Object.fromEntries(pairs) as Partial<Record<LangfuseScoreName, string>>,
          ),
      ),
  ).describe(
    'Comma-separated name=id pairs naming the Langfuse score config of user-rating, run-termination and task-success.',
  ),
  /*
   * Blueprint T06: the key sealing accepted evidence in the delivery backlog.
   * Unset refuses new evidence admission; it never affects inference.
   */
  TAU_OBSERVABILITY_PAYLOAD_KEY: unsetWhenEmpty(
    z
      .string()
      .regex(/^[A-Za-z0-9_-]{43}$/u, 'must be an unpadded base64url-encoded 32-byte key')
      .optional(),
  ),
  TAU_OBSERVABILITY_PAYLOAD_KEY_VERSION: z.coerce.number().int().positive().default(1),
  TAU_OBSERVABILITY_BACKLOG_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .default(1024 * 1024 * 1024)
    .describe('Sealed evidence the delivery backlog may hold before new admission is refused.'),
  TAU_OBSERVABILITY_PRINCIPAL_BACKLOG_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .default(64 * 1024 * 1024)
    .describe('Sealed evidence one principal may hold in the backlog before their admission is refused.'),
  /*
   * Blueprint T08: deliver the admitted backlog to Langfuse. Off by default;
   * on, it requires the payload key and one Langfuse project's credentials,
   * which stay server-side and never reach a client, log or span.
   */
  TAU_OBSERVABILITY_DELIVERY_ENABLED: strictEnvironmentBoolean(false).describe(
    'Deliver admitted agent evidence to Langfuse. Requires TAU_OBSERVABILITY_PAYLOAD_KEY and the LANGFUSE_* credentials.',
  ),
  LANGFUSE_BASE_URL: unsetWhenEmpty(z.url().optional()).describe(
    'Origin of the Langfuse region evidence is delivered to.',
  ),
  LANGFUSE_PUBLIC_KEY: unsetWhenEmpty(z.string().min(1).optional()),
  LANGFUSE_SECRET_KEY: unsetWhenEmpty(z.string().min(1).optional()),
  PORT: z.string().default('3000'),
  DATABASE_URL: z.string(),
  // Bounded runtime pool (B8 R3). Every value fails closed: a non-numeric or out-of-range
  // setting refuses startup rather than silently restoring an unbounded default.
  DATABASE_POOL_MAX: z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
    .default(10)
    .describe(
      'Maximum PostgreSQL connections the request pool of this API process may open; replicas multiply it against the session pool',
    ),
  // Database connection audit R3: the pollers and gauges get their own pool, so they can
  // never take more than this many connections from a Machine's share of the pooler.
  DATABASE_BACKGROUND_POOL_MAX: z.coerce
    .number()
    .int()
    .min(1)
    .max(10)
    .default(1)
    .describe('Maximum PostgreSQL connections the background pool (pollers and gauges) of this API process may open'),
  DATABASE_POOLER_POOL_SIZE: unsetWhenEmpty(z.coerce.number().int().min(1).max(1000).optional()).describe(
    'The session pool size the database pooler admits for the API login, reported as tau.db.pooler.capacity. Mirrors the Supabase setting; the fly.*.toml budget test checks the pools fit it',
  ),
  DATABASE_CONNECT_TIMEOUT_SECONDS: z.coerce.number().int().min(1).max(60).default(10),
  DATABASE_IDLE_TIMEOUT_SECONDS: z.coerce
    .number()
    .int()
    .min(1)
    .max(3600)
    .default(60)
    .describe('Seconds an unused pooled connection is kept before it is returned to the database'),
  // Chat performance WP-05 (server audit S-04): connections the request pool keeps open between turns, so the
  // first model step after think time does not reconnect. They are inside DATABASE_POOL_MAX, so the pooler
  // budget is unchanged.
  DATABASE_POOL_WARM_CONNECTIONS: z.coerce
    .number()
    .int()
    .min(0)
    .max(10)
    .default(0)
    .describe(
      'Request-pool connections kept open with a cheap statement every half idle timeout; 0 lets every idle connection close',
    ),
  DATABASE_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(100).max(300_000).default(15_000),
  DATABASE_LOCK_TIMEOUT_MS: z.coerce.number().int().min(100).max(60_000).default(5000),
  DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS: z.coerce.number().int().min(100).max(300_000).default(15_000),
  DATABASE_RUNTIME_ROLE: z
    .string()
    .regex(/^[a-z_][a-z0-9_]*$|^$/u)
    .default('')
    .describe(
      'De-privileged role every request connection assumes at connect (B7 R8). Empty = no SET ROLE, for a local database that has not run the migration job; production requires it.',
    ),
  TAU_FRONTEND_URL: z.string(),
  TAU_API_URL: z
    .string()
    .describe(
      'Browser-facing origin of this API (e.g. https://api.tau.new); used to build authenticated publication file proxy URLs. No default — startup validation must fail when it is unset.',
    ),
  ADDITIONAL_CORS_ORIGINS: jsonCodec(z.array(z.string()).describe('Additional CORS origin glob patterns to allow.'))
    .optional()
    .default([]),
  TAU_AUTH_ALLOWED_EMAIL_DOMAINS: jsonCodec(
    z
      .array(z.string().trim().toLowerCase().min(1))
      .describe('Email domains allowed to create an account or sign in, matched exactly. Empty = every domain.'),
  )
    .optional()
    .default([]),
  LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']),
  LOG_SERVICE: z.enum(['console', 'fly', 'google-logging', 'aws-cloudwatch']).default('console'),

  // Chat & LLMs
  OPENAI_API_KEY: z.string().optional(),
  // Serves the morph inference-provider catalog rows and the gateway's morph wire only.
  // Optional by design: fast-apply and /v1/compact are deleted (PH17/PH18), so booting
  // and editing never require it (V6).
  MORPH_API_KEY: z.string().optional(),
  ANTHROPIC_API_KEY: z.string().optional(),
  // A copied `.env.example` leaves this empty; empty means unset, not malformed JSON.
  GOOGLE_VERTEX_AI_CREDENTIALS: unsetWhenEmpty(
    jsonCodec(
      z.object({
        type: z.string(),
        project_id: z.string(),
        private_key_id: z.string(),
        private_key: z.string(),
        client_email: z.string(),
        client_id: z.string(),
        auth_uri: z.string(),
        token_uri: z.string(),
        auth_provider_x509_cert_url: z.string(),
        client_x509_cert_url: z.string(),
        universe_domain: z.string(),
      }),
    ).optional(),
  ),
  TAVILY_API_KEY: z.string().optional(),
  CEREBRAS_API_KEY: z.string().optional(),
  TOGETHER_API_KEY: z.string().optional(),
  XAI_API_KEY: z.string().optional(),
  MOONSHOT_API_KEY: z.string().optional(),
  ZOO_API_KEY: z.string().optional(),
  ZOO_WEBSOCKET_URL: z.url().default('wss://api.zoo.dev'),

  // Authentication
  AUTH_SECRET: z.string(),
  // Auth session cookie cache: seconds a session snapshot (session_data) may answer cookie GETs without a store read.
  AUTH_SESSION_CACHE_MAX_AGE_SECONDS: z.coerce
    .number()
    .int()
    .min(0)
    .max(300)
    .default(0)
    .describe(
      'Seconds a Better Auth session snapshot may authenticate cookie GET/HEAD requests without a PostgreSQL read; 0 disables the cookie cache',
    ),
  /**
   * HMAC secret for short-lived anonymous publication view dedup. Must be at least 32 characters.
   */
  TAU_VIEW_COOKIE_SECRET: z.string().min(32),
  AUTH_URL: z.string(),
  GITHUB_CLIENT_ID: z.string(),
  GITHUB_CLIENT_SECRET: z.string(),
  GITHUB_API_TOKEN: z.string().optional(),
  // An empty value (the copied `.env.example`) means unset, so the App stays wholly unconfigured.
  GITHUB_REPOSITORY_APP_CLIENT_ID: unsetWhenEmpty(z.string().optional()),
  GITHUB_REPOSITORY_APP_CLIENT_SECRET: unsetWhenEmpty(z.string().optional()),
  GITHUB_REPOSITORY_APP_SLUG: unsetWhenEmpty(z.string().optional()),
  GITHUB_REPOSITORY_APP_CALLBACK_URL: unsetWhenEmpty(z.url().optional()),
  GITHUB_REPOSITORY_CONNECTION_KEY: unsetWhenEmpty(
    z
      .string()
      .regex(/^[A-Za-z0-9_-]{43}$/u, 'must be an unpadded base64url-encoded 32-byte key')
      .optional(),
  ),
  GITHUB_REPOSITORY_CONNECTION_KEY_VERSION: z.coerce.number().int().positive().default(1),
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  // Sign in with Apple (all or none; an empty value counts as unset): the Services ID, the team and key ids, and the
  // key's `.p8` PEM text. A one-line value may spell its line breaks `\n`.
  APPLE_CLIENT_ID: unsetWhenEmpty(z.string().optional()),
  APPLE_TEAM_ID: unsetWhenEmpty(z.string().optional()),
  APPLE_KEY_ID: unsetWhenEmpty(z.string().optional()),
  APPLE_PRIVATE_KEY: unsetWhenEmpty(
    z
      .string()
      .transform((value) => value.replaceAll(String.raw`\n`, '\n'))
      .refine((value) => value.includes('-----BEGIN PRIVATE KEY-----'), 'must be the PEM text of an Apple .p8 key')
      .optional(),
  ),
  // Sign in with ChatGPT and Sign in with Claude: the client each vendor issues for this environment. Unset or empty
  // leaves the provider off. An OpenAI public client has no secret; Claude's client always has one.
  CHATGPT_CLIENT_ID: unsetWhenEmpty(z.string().optional()),
  CHATGPT_CLIENT_SECRET: unsetWhenEmpty(z.string().optional()),
  CLAUDE_CLIENT_ID: unsetWhenEmpty(z.string().optional()),
  CLAUDE_CLIENT_SECRET: unsetWhenEmpty(z.string().optional()),

  // Email delivery
  RESEND_API_KEY: z.string().default(''),
  // Signing secret of the Resend webhook endpoint (email bounce blueprint R7, R15). Empty answers the
  // webhook with 503, never "accept unsigned"; Terraform writes it per environment from the resend_webhook resource.
  RESEND_WEBHOOK_SECRET: z
    .string()
    .default('')
    .describe('Signing secret (whsec_...) for the /v1/auth/resend/webhook endpoint; empty answers 503'),
  // Account and security sender, and the fallback for the purpose-specific senders below.
  TAU_EMAIL_FROM: z.string().default('Tau <identity@taucad.dev>'),
  // Purpose-specific senders (email readiness, Part C). Unset or empty sends from TAU_EMAIL_FROM, so a
  // deploy without them sends exactly as before. EmailService applies the same fallback for callers that
  // read raw process.env, such as the billing worker.
  TAU_EMAIL_FROM_NOTIFICATIONS: unsetWhenEmpty(z.string().optional()).describe(
    'Sender for sharing notifications such as publication invites; falls back to TAU_EMAIL_FROM',
  ),
  TAU_EMAIL_FROM_BILLING: unsetWhenEmpty(z.string().optional()).describe(
    'Sender for billing notices; falls back to TAU_EMAIL_FROM',
  ),
  // Operator ruling 2026-09-16 (OQ8): replies go to a staffed help mailbox, because the
  // payment-failed email invites one. fly.prod.toml overrides this with the tau.new address.
  TAU_EMAIL_REPLY_TO: z.email().default('help@taucad.dev'),

  // Local Model Providers
  OLLAMA_ENABLED: strictEnvironmentBoolean(false).describe('Enable Ollama local model provider'),

  // Redis Configuration
  // Billing (Stripe + credit ledger). STRIPE_* default to '' (the RESEND_API_KEY pattern) so local
  // dev works without keys; billing endpoints fail closed on the empty value, and production
  // requires explicit financial scope and all configured credentials (see superRefine below).
  BILLING_ENVIRONMENT: z.enum(['development', 'staging', 'prod-us', 'prod-eu']).optional(),
  BILLING_LIVE_COLLECTION_ENABLED: strictEnvironmentBoolean(false).describe(
    'Take real payments with live Stripe keys in a prod-* environment. Off by default: live keys alone never collect.',
  ),
  BILLING_USAGE_CURSOR_SECRET: z.string().min(32).optional(),
  BILLING_REQUEST_DIGEST_SECRET: z.string().min(32).optional(),
  TAU_LLM_PROVIDER_UPSTREAM_URL: z
    .url()
    .optional()
    .describe(
      'Development-only provider upstream origin. Every funded provider call keeps its path and is sent to this origin instead, so an e2e run can drive the real gateway against a local stub. Refused outside BILLING_ENVIRONMENT=development.',
    ),
  TAU_TRANSCRIPTION_UPSTREAM_URL: z
    .url()
    .optional()
    .describe(
      'Development-only dictation upstream origin. OpenAI transcription keeps its path and is sent to this origin, and dictation is offered without OPENAI_API_KEY, so an e2e run can drive the real voice route against a local stub. Refused under NODE_ENV=production.',
    ),
  TAU_VOICE_CONVERSATION_MINUTES_PER_DAY: z.coerce
    .number()
    .int()
    .min(0)
    .max(240)
    .default(0)
    .describe(
      "Minutes each person may hold a spoken conversation in a UTC day; 0 turns the feature off. Each minute costs Tau $0.05 at OpenAI, charged to the person's Tau credits where Tau Cloud is on.",
    ),
  BILLING_INVOCATION_DEADLINE: z.coerce
    .number()
    .int()
    .min(1)
    .max(600_000)
    .default(300_000)
    .describe(
      'Maximum funded provider execution time in milliseconds, including admission. Staging and production set 600000 (deploy-cut charter D15, operator ruling 2026-11-10); self-hosted deployments keep the default.',
    ),
  BILLING_RECOVERY_INTERVAL_MS: z.coerce
    .number()
    .int()
    .min(1000)
    .max(300_000)
    // 5 s, the poll of the retired `billing-recovery` worker: this is now the only deployed clock, and the
    // recovery SLO (oldest due operation under 30 s) cannot hold if a pass can be 30 s away.
    .default(5000)
    .describe('Milliseconds between in-process funded-operation recovery passes; every API replica polls'),
  BILLING_EXACT_INPUT_COUNT: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .default(false)
    .describe(
      "Counts OpenAI input tokens through the supplier's own /v1/responses/input_tokens endpoint before admission, shrinking the hold from the proved byte bound to the exact count. Off by default: enabling it spends a supplier request and up to 5s of admission latency per funded OpenAI call.",
    ),
  STRIPE_SECRET_KEY: z
    .string()
    .default('')
    .describe('Restricted Stripe create key (rk_test_... in staging, rk_live_... in prod); empty = billing disabled'),
  STRIPE_READ_SECRET_KEY: z.string().default(''),
  STRIPE_ACCOUNT_ID: z.string().default(''),
  STRIPE_LIVEMODE: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
  STRIPE_WEBHOOK_SECRET: z.string().default('').describe('Signing secret for the /v1/auth/stripe/webhook endpoint'),
  STRIPE_PRICE_ID_PRO_MONTHLY: z
    .string()
    .default('')
    .describe('Terraform-provisioned Stripe price id for the Pro monthly plan'),
  STRIPE_PRODUCT_ID_CREDIT_PACK: z
    .string()
    .default('')
    .describe('Terraform-provisioned Stripe product id for one-time credit packs'),
  STRIPE_PORTAL_CONFIGURATION_ID: z
    .string()
    .default('')
    .describe(
      'Terraform-provisioned Customer Portal configuration (bpc_...) every portal session uses, so cancellation ends at the period end; unset uses the account default',
    ),
  BILLING_APPLE_SANDBOX_ACCOUNT_IDS: z
    .string()
    .default('')
    .transform((value) =>
      value
        .split(',')
        .map((id) => id.trim())
        .filter((id) => id !== ''),
    )
    .describe(
      'Comma-separated credit account ids whose free Sandbox purchases a prod-* environment credits: the account Apple reviews the app with. Every other Sandbox purchase is refused there.',
    ),

  REDIS_URL: z.string().describe('Redis connection URL (e.g., redis://localhost:6379 or rediss://... for TLS)'),

  // Object storage (MinIO via infra/docker-compose in dev; Cloudflare R2 in staging/production — overrides defaults via Fly secrets + env)
  TAU_S3_ENDPOINT: z
    .string()
    .default('http://localhost:9000')
    .describe('S3-compatible API endpoint (MinIO or *.r2.cloudflarestorage.com)'),
  TAU_S3_REGION: z.string().default('us-east-1').describe('AWS SigV4 region (MinIO: arbitrary; R2/Tigris: auto)'),
  TAU_S3_ACCESS_KEY_ID: z.string().default('tau-api'),
  TAU_S3_SECRET_ACCESS_KEY: z.string().default('tau-api-dev-secret'),
  TAU_S3_FORCE_PATH_STYLE: strictEnvironmentBoolean(true).describe('Required true for MinIO + R2 S3 API'),
  TAU_S3_BUCKET: z
    .string()
    .default('tau-content')
    .describe(
      'Single R2 bucket per environment; namespace prefixes (blobs/, derivatives/, etc.) are compile-time constants in storage.constants.ts',
    ),
  TAU_S3_PUBLIC_BASE_URL: z
    .string()
    .default('http://localhost:9000/tau-content')
    .describe('Canonical CDN/host prefix for browser GETs (never *.r2.cloudflarestorage.com in prod UI)'),
  TAU_S3_PRIVATE_BUCKET: z
    .string()
    .default('tau-content-private')
    .describe(
      'Fail-closed bucket for private publications (blobs) and all publication manifests; no custom domain, no anonymous read — served only via the authenticated file proxy',
    ),

  /*
   * W14 OB3: R2 usage from Cloudflare's GraphQL Analytics API. Both optional: with either unset the
   * storage accounting scheduler's `r2_analytics` task counts a skipped pass and exports no `tau_r2_*`
   * series, and every other accounting task runs as usual.
   */
  TAU_CLOUDFLARE_ACCOUNT_ID: unsetWhenEmpty(z.string().optional()).describe(
    'Cloudflare account id whose R2 analytics the storage accounting scheduler reads (W14 OB3)',
  ),
  TAU_CLOUDFLARE_ANALYTICS_TOKEN: unsetWhenEmpty(z.string().optional()).describe(
    'Cloudflare API token with Account Analytics read, for R2 usage in Grafana (W14 OB3); unset leaves the R2 task off',
  ),
  /*
   * Analytics only: the API holds no credential to either bucket. They name the `downloads` and
   * `dependencies` roles of `tau.r2.bucket` (R2 storage blast-radius blueprint, phase 8); unset, that
   * bucket counts as `other`.
   */
  TAU_CLOUDFLARE_DOWNLOADS_BUCKET: unsetWhenEmpty(z.string().optional()).describe(
    "The environment's desktop downloads bucket, reported as the `downloads` role in R2 usage (analytics only)",
  ),
  TAU_CLOUDFLARE_DEPENDENCIES_BUCKET: unsetWhenEmpty(z.string().optional()).describe(
    "The environment's locked dependency bucket, reported as the `dependencies` role in R2 usage (analytics only)",
  ),

  /*
   * Files service (docs/research/files-service-blueprint.md §3, §6.2). With both set, LFS batch downloads
   * are `files.<zone>` links signed for the Worker instead of presigned R2 GETs; uploads stay presigned.
   * Unset the base URL and redeploy to roll back to presigned downloads.
   */
  TAU_FILES_BASE_URL: unsetWhenEmpty(z.string().optional()).describe(
    "Files service origin, e.g. https://files.taucad.dev; its host is the links' audience. Unset keeps presigned LFS downloads",
  ),
  TAU_FILES_LINK_SIGNING_KEY: unsetWhenEmpty(z.string().optional()).describe(
    'JSON {kid: "files-<generation>-<16 hex>", alg: "HS256", keyBase64}: the files link signing key (tau-cloud modules/files-link-keys)',
  ),

  /*
   * Tau Hosted Remote (charter D1). Retired: a repository's durable state is
   * its manifest and packs in object storage, and every request builds a
   * disposable lease on the worker's own ephemeral disk. There is no root
   * directory and no volume to point one at.
   *
   * Boot *refuses* a value rather than ignoring one. A machine still carrying
   * `TAU_GIT_ROOT` is a machine whose operator still believes a volume holds
   * the repositories, and the honest failure is a deployment that will not
   * start (W8 retires the mount and the secret).
   */
  TAU_GIT_ROOT: z
    .never({
      error:
        'TAU_GIT_ROOT is retired: repositories live in object storage and leases are ephemeral. Remove it, and remove the volume mount with it.',
    })
    .optional(),
  /*
   * Ruling P50 (W18 DEF-3). Charter AC18 drives *Connect Git remote* at a local
   * `git http-backend`, which every SSRF guard on both legs refuses by design.
   * This relaxes the refusal for a developer or an end-to-end run and is
   * refused outright in production below; the default keeps refusing.
   */
  TAU_GIT_REMOTE_ALLOW_PRIVATE: z
    .enum(['0', '1'])
    .default('0')
    .describe('Dev/e2e only: let the git proxy reach private, loopback and http:// remotes'),

  /*
   * The tau-storage hop (north star DC1). With a URL, every git RPC executes in
   * the private tau-storage app behind a grant this API signs, and comes back
   * with a receipt tau-storage signs; an unreachable tau-storage answers 503 and
   * never falls back. Unset URL: the same worker runs inside this API under
   * process-only keys (`forwarding/git-execution.ts`, `git_execution=in_process`),
   * which is production until a production tau-storage exists. Outside production the fixed development
   * keys stand in for unset keys (`forwarding/contract/development-keys.ts`).
   */
  TAU_STORAGE_URL: unsetWhenEmpty(z.string().optional()).describe(
    'tau-storage base URL (Flycast); a local stack may list several, comma-separated',
  ),
  TAU_STORAGE_GRANT_SIGNING_KEY: unsetWhenEmpty(z.string().optional()).describe(
    'JSON {kid, alg: "Ed25519", privateKeyPem}: the grant signing key (tau-cloud modules/storage-signing-keys)',
  ),
  TAU_STORAGE_RECEIPT_PUBLIC_KEYS: unsetWhenEmpty(z.string().optional()).describe(
    'JSON array of one or two {kid, alg: "Ed25519", publicKeyPem}: tau-storage receipt verification keys',
  ),
  TAU_STORAGE_AFFINITY: z
    .enum(['off', 'rendezvous'])
    .default('off')
    .describe(
      'DC2: rendezvous-rank each project over the tau-storage members (Flycast: the list tau-storage answers on /v1/members) and spill once',
    ),

  // OpenTelemetry
  OTEL_EXPORTER_OTLP_ENDPOINT: z.string().optional().describe('OTLP endpoint for traces and logs'),
  OTEL_EXPORTER_OTLP_HEADERS: z.string().optional().describe('OTLP auth headers (e.g., Grafana Cloud Basic auth)'),
  OTEL_METRICS_PORT: z.string().optional().default('9464').describe('Port for Prometheus metrics exporter'),
  /* eslint-enable @typescript-eslint/naming-convention -- renabling */
});

/**
 * The files service settings: a base URL needs its key, and both must parse. No message repeats a value.
 *
 * @param data - The parsed environment.
 * @param context - Where issues go.
 */
const refineFilesService = (data: z.infer<typeof environmentSchemaBase>, context: z.RefinementCtx): void => {
  /* The files service: a base URL needs its key, and both must parse. Neither message repeats a value. */
  if (data.TAU_FILES_BASE_URL !== undefined) {
    try {
      fileLinkOrigin(data.TAU_FILES_BASE_URL);
      if (data.NODE_ENV === 'production' && !data.TAU_FILES_BASE_URL.startsWith('https://')) {
        throw new TypeError('https');
      }
    } catch {
      context.addIssue({
        code: 'custom',
        message: 'TAU_FILES_BASE_URL must be a bare https origin, such as https://files.taucad.dev',
        path: ['TAU_FILES_BASE_URL'],
      });
    }
    if (data.TAU_FILES_LINK_SIGNING_KEY === undefined) {
      context.addIssue({
        code: 'custom',
        message: 'TAU_FILES_LINK_SIGNING_KEY is required when TAU_FILES_BASE_URL is set',
        path: ['TAU_FILES_LINK_SIGNING_KEY'],
      });
    }
  }
  if (data.TAU_FILES_LINK_SIGNING_KEY !== undefined) {
    try {
      parseFileLinkSigningSecret(data.TAU_FILES_LINK_SIGNING_KEY);
    } catch (error) {
      context.addIssue({
        code: 'custom',
        message: `TAU_FILES_LINK_SIGNING_KEY is invalid: ${error instanceof Error ? error.message : 'unreadable'}`,
        path: ['TAU_FILES_LINK_SIGNING_KEY'],
      });
    }
  }
};

export const environmentSchema = environmentSchemaBase.superRefine((data, context) => {
  refineFilesService(data, context);

  // Checked before the production gate below: redirecting funded provider traffic must be
  // refused in staging and production too, not only when NODE_ENV happens to be production.
  if (data.TAU_LLM_PROVIDER_UPSTREAM_URL !== undefined && data.BILLING_ENVIRONMENT !== 'development') {
    context.addIssue({
      code: 'custom',
      message: 'TAU_LLM_PROVIDER_UPSTREAM_URL requires BILLING_ENVIRONMENT=development',
      path: ['TAU_LLM_PROVIDER_UPSTREAM_URL'],
    });
  }

  /* DC1: a production API forwarding git to tau-storage holds both real keys; never the development pair. */
  if (data.NODE_ENV === 'production' && data.TAU_STORAGE_URL !== undefined) {
    for (const name of ['TAU_STORAGE_GRANT_SIGNING_KEY', 'TAU_STORAGE_RECEIPT_PUBLIC_KEYS'] as const) {
      if (data[name] === undefined) {
        context.addIssue({
          code: 'custom',
          message: `${name} is required when TAU_STORAGE_URL is set in production`,
          path: [name],
        });
      }
    }
  }

  if (data.TAU_TRANSCRIPTION_UPSTREAM_URL !== undefined && data.NODE_ENV === 'production') {
    context.addIssue({
      code: 'custom',
      message: 'TAU_TRANSCRIPTION_UPSTREAM_URL is refused under NODE_ENV=production',
      path: ['TAU_TRANSCRIPTION_UPSTREAM_URL'],
    });
  }

  // Langfuse credentials are all or none; delivery needs them and the payload key, and a production
  // deployment sends evidence only over TLS.
  const langfuseKeys = ['LANGFUSE_BASE_URL', 'LANGFUSE_PUBLIC_KEY', 'LANGFUSE_SECRET_KEY'] as const;
  if (data.TAU_OBSERVABILITY_DELIVERY_ENABLED || langfuseKeys.some((key) => data[key] !== undefined)) {
    for (const key of langfuseKeys) {
      if (data[key] === undefined) {
        context.addIssue({ code: 'custom', message: `${key} is required when Langfuse is configured`, path: [key] });
      }
    }
  }
  if (data.TAU_OBSERVABILITY_DELIVERY_ENABLED && data.TAU_OBSERVABILITY_PAYLOAD_KEY === undefined) {
    context.addIssue({
      code: 'custom',
      message: 'TAU_OBSERVABILITY_PAYLOAD_KEY is required when evidence delivery is enabled',
      path: ['TAU_OBSERVABILITY_PAYLOAD_KEY'],
    });
  }
  if (data.TAU_OBSERVABILITY_CONTENT_CAPTURE === 'allowlist' && data.TAU_OBSERVABILITY_CONTENT_ACCOUNTS.length === 0) {
    context.addIssue({
      code: 'custom',
      message: 'TAU_OBSERVABILITY_CONTENT_ACCOUNTS must name at least one account when content capture is allowlist',
      path: ['TAU_OBSERVABILITY_CONTENT_ACCOUNTS'],
    });
  }
  if (
    data.NODE_ENV === 'production' &&
    data.LANGFUSE_BASE_URL !== undefined &&
    new URL(data.LANGFUSE_BASE_URL).protocol !== 'https:'
  ) {
    context.addIssue({
      code: 'custom',
      message: 'LANGFUSE_BASE_URL must be https under NODE_ENV=production',
      path: ['LANGFUSE_BASE_URL'],
    });
  }

  // The App's client id, secret and slug decide whether it is configured, all or none. A callback URL or
  // connection key on its own leaves it unconfigured; with the App configured they are required too.
  const githubRepositoryAppKeys = [
    'GITHUB_REPOSITORY_APP_CLIENT_ID',
    'GITHUB_REPOSITORY_APP_CLIENT_SECRET',
    'GITHUB_REPOSITORY_APP_SLUG',
  ] as const;
  if (githubRepositoryAppKeys.some((key) => data[key] !== undefined)) {
    for (const key of [
      ...githubRepositoryAppKeys,
      'GITHUB_REPOSITORY_APP_CALLBACK_URL',
      'GITHUB_REPOSITORY_CONNECTION_KEY',
    ] as const) {
      if (data[key] === undefined) {
        context.addIssue({
          code: 'custom',
          message: `${key} is required when GitHub repository access is configured`,
          path: [key],
        });
      }
    }
  }

  const appleKeys = ['APPLE_CLIENT_ID', 'APPLE_TEAM_ID', 'APPLE_KEY_ID', 'APPLE_PRIVATE_KEY'] as const;
  if (appleKeys.some((key) => data[key] !== undefined)) {
    for (const key of appleKeys.filter((name) => data[name] === undefined)) {
      context.addIssue({
        code: 'custom',
        message: `${key} is required when Sign in with Apple is configured`,
        path: [key],
      });
    }
  }

  if (data.CHATGPT_CLIENT_SECRET !== undefined && data.CHATGPT_CLIENT_ID === undefined) {
    context.addIssue({
      code: 'custom',
      message: 'CHATGPT_CLIENT_ID is required when CHATGPT_CLIENT_SECRET is set',
      path: ['CHATGPT_CLIENT_ID'],
    });
  }

  if ((data.CLAUDE_CLIENT_ID === undefined) !== (data.CLAUDE_CLIENT_SECRET === undefined)) {
    context.addIssue({
      code: 'custom',
      message: 'CLAUDE_CLIENT_ID and CLAUDE_CLIENT_SECRET must be set together',
      path: [data.CLAUDE_CLIENT_ID === undefined ? 'CLAUDE_CLIENT_ID' : 'CLAUDE_CLIENT_SECRET'],
    });
  }

  if (data.TAU_CLOUD_ENABLED) {
    const requiredCloudKeys = [
      'BILLING_ENVIRONMENT',
      'BILLING_USAGE_CURSOR_SECRET',
      'BILLING_REQUEST_DIGEST_SECRET',
      'STRIPE_SECRET_KEY',
      'STRIPE_READ_SECRET_KEY',
      'STRIPE_ACCOUNT_ID',
      'STRIPE_LIVEMODE',
      'STRIPE_WEBHOOK_SECRET',
      'STRIPE_PRICE_ID_PRO_MONTHLY',
      'STRIPE_PRODUCT_ID_CREDIT_PACK',
    ] as const;
    for (const key of requiredCloudKeys) {
      if (data[key] === undefined || data[key] === '') {
        context.addIssue({
          code: 'custom',
          message: `${key} is required when TAU_CLOUD_ENABLED=true`,
          path: [key],
        });
      }
    }
    const stripeMode = data.STRIPE_LIVEMODE ? 'live' : 'test';
    const stripeIdentifiers = [
      ['STRIPE_SECRET_KEY', data.STRIPE_SECRET_KEY, [`rk_${stripeMode}_`]],
      ['STRIPE_READ_SECRET_KEY', data.STRIPE_READ_SECRET_KEY, [`rk_${stripeMode}_`]],
      ['STRIPE_ACCOUNT_ID', data.STRIPE_ACCOUNT_ID, 'acct_'],
      ['STRIPE_WEBHOOK_SECRET', data.STRIPE_WEBHOOK_SECRET, 'whsec_'],
      ['STRIPE_PRICE_ID_PRO_MONTHLY', data.STRIPE_PRICE_ID_PRO_MONTHLY, 'price_'],
      ['STRIPE_PRODUCT_ID_CREDIT_PACK', data.STRIPE_PRODUCT_ID_CREDIT_PACK, 'prod_'],
      ['STRIPE_PORTAL_CONFIGURATION_ID', data.STRIPE_PORTAL_CONFIGURATION_ID, 'bpc_'],
    ] as const;
    for (const [key, value, accepted] of stripeIdentifiers) {
      const prefixes = typeof accepted === 'string' ? [accepted] : accepted;
      if (value && !prefixes.some((prefix) => value.startsWith(prefix))) {
        context.addIssue({ code: 'custom', message: `${key} does not match Stripe ${stripeMode} mode`, path: [key] });
      }
    }
    // Live keys belong only to production and test keys never to production, so a deployment can
    // neither charge real cards from staging nor silently run production on the sandbox.
    const production = data.BILLING_ENVIRONMENT?.startsWith('prod-') ?? false;
    if (data.STRIPE_LIVEMODE !== undefined && data.STRIPE_LIVEMODE !== production) {
      context.addIssue({
        code: 'custom',
        message: `STRIPE_LIVEMODE=${String(data.STRIPE_LIVEMODE)} does not match BILLING_ENVIRONMENT=${data.BILLING_ENVIRONMENT ?? ''}`,
        path: ['STRIPE_LIVEMODE'],
      });
    }
    if (data.BILLING_LIVE_COLLECTION_ENABLED && data.STRIPE_LIVEMODE !== true) {
      context.addIssue({
        code: 'custom',
        message: 'BILLING_LIVE_COLLECTION_ENABLED requires STRIPE_LIVEMODE=true',
        path: ['BILLING_LIVE_COLLECTION_ENABLED'],
      });
    }
    if (data.STRIPE_SECRET_KEY && data.STRIPE_SECRET_KEY === data.STRIPE_READ_SECRET_KEY) {
      context.addIssue({
        code: 'custom',
        message: 'Stripe create and read keys must be separate restricted credentials',
        path: ['STRIPE_READ_SECRET_KEY'],
      });
    }
  }

  if (data.NODE_ENV !== 'production') {
    return;
  }

  // P50 is a development posture, never a deployment one: a production API that
  // could be asked to reach a private address is an SSRF hole into the network
  // it runs in.
  if (data.TAU_GIT_REMOTE_ALLOW_PRIVATE === '1') {
    context.addIssue({
      code: 'custom',
      message: 'TAU_GIT_REMOTE_ALLOW_PRIVATE must not be set in production',
      path: ['TAU_GIT_REMOTE_ALLOW_PRIVATE'],
    });
  }

  try {
    const endpointHost = new URL(data.TAU_S3_ENDPOINT).hostname;
    if (endpointHost === 'localhost' || endpointHost === '127.0.0.1') {
      context.addIssue({
        code: 'custom',
        message: 'TAU_S3_ENDPOINT must not target localhost in production',
        path: ['TAU_S3_ENDPOINT'],
      });
    }
  } catch {
    context.addIssue({
      code: 'custom',
      message: 'TAU_S3_ENDPOINT must be a valid URL',
      path: ['TAU_S3_ENDPOINT'],
    });
  }

  try {
    const publicHost = new URL(data.TAU_S3_PUBLIC_BASE_URL).hostname;
    if (publicHost === 'localhost' || publicHost === '127.0.0.1') {
      context.addIssue({
        code: 'custom',
        message: 'TAU_S3_PUBLIC_BASE_URL must not target localhost in production',
        path: ['TAU_S3_PUBLIC_BASE_URL'],
      });
    }
  } catch {
    context.addIssue({
      code: 'custom',
      message: 'TAU_S3_PUBLIC_BASE_URL must be a valid URL',
      path: ['TAU_S3_PUBLIC_BASE_URL'],
    });
  }

  // A shared bucket would put private publication bytes on the anonymous CDN origin.
  if (data.TAU_S3_PRIVATE_BUCKET === data.TAU_S3_BUCKET) {
    context.addIssue({
      code: 'custom',
      message: 'TAU_S3_PRIVATE_BUCKET must differ from TAU_S3_BUCKET in production',
      path: ['TAU_S3_PRIVATE_BUCKET'],
    });
  }

  try {
    const apiHost = new URL(data.TAU_API_URL).hostname;
    if (apiHost === 'localhost' || apiHost === '127.0.0.1') {
      context.addIssue({
        code: 'custom',
        message: 'TAU_API_URL must not target localhost in production',
        path: ['TAU_API_URL'],
      });
    }
  } catch {
    context.addIssue({
      code: 'custom',
      message: 'TAU_API_URL must be a valid URL',
      path: ['TAU_API_URL'],
    });
  }

  // Never boot production on the checked-in dev S3 credentials (MinIO defaults).
  if (data.TAU_S3_ACCESS_KEY_ID === 'tau-api') {
    context.addIssue({
      code: 'custom',
      message: 'TAU_S3_ACCESS_KEY_ID must not use the default dev credential in production',
      path: ['TAU_S3_ACCESS_KEY_ID'],
    });
  }
  if (data.TAU_S3_SECRET_ACCESS_KEY === 'tau-api-dev-secret') {
    context.addIssue({
      code: 'custom',
      message: 'TAU_S3_SECRET_ACCESS_KEY must not use the default dev credential in production',
      path: ['TAU_S3_SECRET_ACCESS_KEY'],
    });
  }

  // A production API replica that keeps its login role can run DDL and edit
  // immutable evidence. This protection applies to cloud and self-host alike.
  if (!data.DATABASE_RUNTIME_ROLE) {
    context.addIssue({
      code: 'custom',
      message: 'DATABASE_RUNTIME_ROLE is required in production',
      path: ['DATABASE_RUNTIME_ROLE'],
    });
  }
});

/**
 * Point a linked git worktree's API at its own local database fork.
 *
 * Development only: production has no repository and tests keep their `.env.test` database.
 * The fork is created from the base database on first use, so a worktree never shares
 * (or migrates from under) another checkout's schema.
 */
export const withWorktreeDatabases = (environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv => {
  // oxlint-disable-next-line @typescript-eslint/dot-notation -- ProcessEnv is index-signature-only with noPropertyAccessFromIndexSignature.
  if (environment['NODE_ENV'] !== 'development') {
    return environment;
  }
  const forked = { ...environment };
  for (const key of ['DATABASE_URL', 'BILLING_DATABASE_URL'] as const) {
    const url = environment[key];
    if (url) {
      forked[key] = ensureWorktreeDatabase(url);
    }
  }
  return forked;
};

export const getEnvironment = (): Environment => {
  const result = environmentSchema.safeParse(withWorktreeDatabases(process.env));

  if (!result.success) {
    const formattedError = z.treeifyError(result.error).properties;
    const errorMessage = `Invalid environment configuration: ${JSON.stringify(formattedError)}`;
    throw new Error(errorMessage);
  }

  return result.data;
};

export type Environment = z.infer<typeof environmentSchema>;

/**
 * The settings `ObjectStorageService` reads. It takes only these, so a process
 * that is not the API (`tau-maintenance`, DC4) can construct the driver from a
 * narrower configuration without holding the API's secrets.
 */
export type ObjectStorageEnvironment = Pick<
  Environment,
  | 'TAU_S3_ENDPOINT'
  | 'TAU_S3_REGION'
  | 'TAU_S3_ACCESS_KEY_ID'
  | 'TAU_S3_SECRET_ACCESS_KEY'
  | 'TAU_S3_FORCE_PATH_STYLE'
  | 'TAU_S3_BUCKET'
  | 'TAU_S3_PUBLIC_BASE_URL'
  | 'TAU_S3_PRIVATE_BUCKET'
>;
