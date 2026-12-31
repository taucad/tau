import { BillingAccountClosureService } from '#billing-account-closure.service.js';
import { createStripeClosureAdapter } from '#billing-account-closure-stripe.js';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Stripe } from 'stripe';
import { financialEnvironmentSchema } from '@taucad/billing';
import { DatabaseModule, DatabaseService } from '@taucad/api-database';
import { BillingCashService } from '#billing-cash.service.js';
import { BillingSupplierReconciliationService } from '#billing-supplier-reconciliation.service.js';
import { BillingRecoveryScheduler, recoveryPassLimit } from '#billing-recovery.scheduler.js';
import { BillingJournalReconciliationService } from '#billing-journal-reconciliation.service.js';
import { MetricsService } from '@taucad/api-observability/metrics';
import { BillingPaymentsService } from '#billing-payments.service.js';
import { BillingRecoveryNoticeEmailTransport } from '#billing-recovery-notice.transport.js';
import { createBillingStripeClient } from '#billing-stripe.js';
import { resolveBillingCollection } from '#billing-collection.js';
import { EmailDeliverabilityService, EmailModule, EmailService } from '@taucad/api-email';
import { invocationEvidenceRecorderToken, LlmGatewayAuthGuard, ModelModule } from '@taucad/api-llm-gateway';
import type { InvocationEvidenceRecorder } from '@taucad/api-llm-gateway';
import type { ObservedSettlement } from '#observed-settlement.js';
import { BillingController } from '#billing.controller.js';
import { BillingService } from '#billing.service.js';
import { BillingPolicyService } from '#billing-policy.service.js';
import { BillingPolicyReadiness } from '#billing-policy.readiness.js';
import { CreditLedgerService } from '#credit-ledger.service.js';
import { BillingUsageService } from '#billing-usage.service.js';
import { BillingAppleController, BillingAppleNotificationController } from '#billing-apple.controller.js';
import { BillingAppleService } from '#billing-apple.service.js';
import { BillingAttemptController } from '#billing-attempt.controller.js';
import { HostsModule } from '@taucad/api-hosts';
import { BillingEstimatesService } from '#billing-estimates.service.js';
import { BillableModelInvocationService } from '#billable-model-invocation.service.js';
import { VoiceMinutesService } from '#voice-minutes.service.js';
import { billableModelQualificationResolverKey } from '#billable-model-invocation.types.js';
import {
  CodeOwnedBillableModelQualificationResolver,
  registerBillableModelMeterContracts,
} from '#billable-model-qualification.js';
import { createBillableModelInputCounters, createBillableModelProviderAdapters } from '#billable-model-provider.js';
import { stripeClientKey, stripeReadClientKey } from '#billing.constants.js';
import type { Environment } from '@taucad/api-core';
import {
  stripeAccountIdSchema,
  stripePortalConfigurationIdSchema,
  stripePriceIdSchema,
  stripeProductIdSchema,
} from '@taucad/billing/stripe-ids';
import { billingSubjectIdSchema } from '@taucad/billing/billing-ids';
import { optionalRecordedBillingId, recordedBillingId } from '@taucad/billing/recorded-billing-id';

/**
 * Send every funded provider call to a local upstream instead, path preserved.
 *
 * The development-only seam behind `TAU_LLM_PROVIDER_UPSTREAM_URL` (refused by
 * `environmentSchema` outside `BILLING_ENVIRONMENT=development`): the desktop e2e
 * suite drives the *real* gateway — admission, qualification, normalization,
 * metering — and only the last hop lands on its own stub, which is what makes
 * D16 assertable end to end without a provider key.
 *
 * ponytail: only the Anthropic host is rewritten, because that is the wire the
 * desktop turn drives; the API's own OpenAI-wire callers (chat naming) keep
 * their real upstream, or no adapter at all without a key. Widen the host set
 * if another development stub is ever needed.
 */
const providerUpstreamFetch =
  (upstream: string): typeof fetch =>
  async (input, init) => {
    const target = input instanceof Request ? new URL(input.url) : new URL(input);
    if (target.host !== 'api.anthropic.com') {
      return fetch(input, init);
    }
    return fetch(new URL(`${target.pathname}${target.search}`, upstream), init);
  };

/** PostgreSQL financial authority; unqualified legacy collection and hosted callers remain closed. */
@Module({
  imports: [DatabaseModule, EmailModule, HostsModule, ModelModule],
  controllers: [
    BillingController,
    BillingAttemptController,
    BillingAppleController,
    BillingAppleNotificationController,
  ],
  providers: [
    LlmGatewayAuthGuard,
    {
      provide: stripeClientKey,
      useFactory(configService: ConfigService<Environment, true>): Stripe {
        const secretKey = configService.get('STRIPE_SECRET_KEY', { infer: true });
        return createBillingStripeClient({ secretKey: secretKey || 'sk_test_dummy_dev_only' });
      },
      inject: [ConfigService],
    },
    {
      provide: stripeReadClientKey,
      inject: [ConfigService],
      useFactory(config: ConfigService<Environment, true>): Stripe {
        return createBillingStripeClient({
          secretKey: config.get('STRIPE_READ_SECRET_KEY', { infer: true }) || 'rk_test_unconfigured',
        });
      },
    },
    {
      provide: BillingAccountClosureService,
      inject: [DatabaseService, stripeReadClientKey, stripeClientKey, ConfigService, BillingPaymentsService],
      // eslint-disable-next-line max-params-no-constructor/max-params-no-constructor -- Nest resolves five distinct provider tokens.
      useFactory(
        database: DatabaseService,
        sourceStripe: Stripe,
        protectedStripe: Stripe,
        config: ConfigService<Environment, true>,
        payments: BillingPaymentsService,
      ): BillingAccountClosureService {
        const parsed = financialEnvironmentSchema.safeParse(config.get('BILLING_ENVIRONMENT', { infer: true }));
        const environment = parsed.success ? parsed.data : 'development';
        return new BillingAccountClosureService(
          database,
          // Carries `describeAction`, which the closure card's copy depends on; the PostgreSQL closure case builds its
          // service through this same factory.
          createStripeClosureAdapter(
            {
              database: database.database,
              sourceStripe,
              protectedStripe,
              environment,
              stripeAccountId: recordedBillingId(
                stripeAccountIdSchema,
                config.get('STRIPE_ACCOUNT_ID', { infer: true }),
              ),
              livemode: config.get('STRIPE_LIVEMODE', { infer: true }),
            },
            payments,
          ),
          environment,
        );
      },
    },
    {
      provide: BillingCashService,
      inject: [DatabaseService, stripeReadClientKey, CreditLedgerService, ConfigService],
      // eslint-disable-next-line max-params-no-constructor/max-params-no-constructor -- Nest resolves four distinct provider tokens.
      useFactory(
        database: DatabaseService,
        sourceStripe: Stripe,
        ledger: CreditLedgerService,
        config: ConfigService<Environment, true>,
      ): BillingCashService {
        const environment = financialEnvironmentSchema.safeParse(config.get('BILLING_ENVIRONMENT', { infer: true }));
        // Ordinary app composition has no protected refund credential.
        return new BillingCashService(database, sourceStripe, ledger, {
          environment: environment.success ? environment.data : 'development',
          stripeAccountId: recordedBillingId(stripeAccountIdSchema, config.get('STRIPE_ACCOUNT_ID', { infer: true })),
          livemode: config.get('STRIPE_LIVEMODE', { infer: true }),
        });
      },
    },
    {
      provide: BillingSupplierReconciliationService,
      inject: [DatabaseService, ConfigService],
      useFactory(
        database: DatabaseService,
        config: ConfigService<Environment, true>,
      ): BillingSupplierReconciliationService {
        const environment = financialEnvironmentSchema.safeParse(config.get('BILLING_ENVIRONMENT', { infer: true }));
        return new BillingSupplierReconciliationService(database, {
          environment: environment.success ? environment.data : 'development',
          stripeAccountId: recordedBillingId(stripeAccountIdSchema, config.get('STRIPE_ACCOUNT_ID', { infer: true })),
          livemode: config.get('STRIPE_LIVEMODE', { infer: true }),
        });
      },
    },
    {
      provide: BillingRecoveryScheduler,
      inject: [
        DatabaseService,
        BillingPolicyService,
        MetricsService,
        ConfigService,
        { token: invocationEvidenceRecorderToken, optional: true },
      ],
      // eslint-disable-next-line max-params-no-constructor/max-params-no-constructor -- Nest resolves five distinct provider tokens.
      useFactory(
        database: DatabaseService,
        policy: BillingPolicyService,
        metrics: MetricsService,
        config: ConfigService<Environment, true>,
        evidenceRecorder: InvocationEvidenceRecorder<ObservedSettlement> | undefined,
      ): BillingRecoveryScheduler {
        const environment = financialEnvironmentSchema.safeParse(config.get('BILLING_ENVIRONMENT', { infer: true }));
        /* The in-process clock polls every few seconds on every Machine, so it runs its ledger on the
           background pool (database connection audit R3); request-path settlements keep the request pool.
           Its recovery transactions take only their own connection, which one background connection serves. */
        const ledger = new CreditLedgerService({ database: database.background }, policy, metrics, evidenceRecorder);
        return new BillingRecoveryScheduler(ledger, metrics, {
          environment: environment.success ? environment.data : 'development',
          intervalMilliseconds: config.get('BILLING_RECOVERY_INTERVAL_MS', { infer: true }),
          limit: recoveryPassLimit,
        });
      },
    },
    {
      provide: BillingJournalReconciliationService,
      inject: [DatabaseService, MetricsService, ConfigService],
      useFactory(
        database: DatabaseService,
        metrics: MetricsService,
        config: ConfigService<Environment, true>,
      ): BillingJournalReconciliationService {
        const environment = financialEnvironmentSchema.safeParse(config.get('BILLING_ENVIRONMENT', { infer: true }));
        return new BillingJournalReconciliationService(database, metrics, {
          environment: environment.success ? environment.data : 'development',
          stripeAccountId: recordedBillingId(stripeAccountIdSchema, config.get('STRIPE_ACCOUNT_ID', { infer: true })),
          livemode: config.get('STRIPE_LIVEMODE', { infer: true }),
        });
      },
    },
    {
      provide: BillingPaymentsService,
      inject: [
        DatabaseService,
        stripeClientKey,
        stripeReadClientKey,
        ConfigService,
        BillingPolicyService,
        CreditLedgerService,
        BillingCashService,
        EmailService,
      ],
      // eslint-disable-next-line max-params-no-constructor/max-params-no-constructor -- Nest resolves the eight explicitly declared provider tokens.
      useFactory(
        database: DatabaseService,
        stripe: Stripe,
        sourceStripe: Stripe,
        config: ConfigService<Environment, true>,
        policy: BillingPolicyService,
        ledger: CreditLedgerService,
        cash: BillingCashService,
        email: EmailService,
      ): BillingPaymentsService {
        const environment = financialEnvironmentSchema.safeParse(config.get('BILLING_ENVIRONMENT', { infer: true }));
        const accountId = config.get('STRIPE_ACCOUNT_ID', { infer: true });
        const livemode = config.get('STRIPE_LIVEMODE', { infer: true });
        return new BillingPaymentsService(
          database,
          stripe,
          sourceStripe,
          {
            environment: environment.success ? environment.data : 'development',
            stripeAccountId: recordedBillingId(stripeAccountIdSchema, accountId),
            livemode: livemode ?? false,
            uiOrigin: config.get('TAU_FRONTEND_URL', { infer: true }),
            portalConfigurationId: optionalRecordedBillingId(
              stripePortalConfigurationIdSchema,
              config.get('STRIPE_PORTAL_CONFIGURATION_ID', { infer: true }),
            ),
            webhookSecret:
              environment.success && accountId && livemode !== undefined
                ? config.get('STRIPE_WEBHOOK_SECRET', { infer: true })
                : '',
            collection: resolveBillingCollection({
              environment: environment.success ? environment.data : undefined,
              stripeAccountId: recordedBillingId(stripeAccountIdSchema, accountId),
              livemode,
              liveCollectionEnabled: config.get('BILLING_LIVE_COLLECTION_ENABLED', { infer: true }),
              monthlyPriceId: optionalRecordedBillingId(
                stripePriceIdSchema,
                config.get('STRIPE_PRICE_ID_PRO_MONTHLY', { infer: true }),
              ),
              topupProductId: optionalRecordedBillingId(
                stripeProductIdSchema,
                config.get('STRIPE_PRODUCT_ID_CREDIT_PACK', { infer: true }),
              ),
            }),
          },
          policy,
          ledger,
          cash,
          new BillingRecoveryNoticeEmailTransport(database, email, {
            frontendURL: config.get('TAU_FRONTEND_URL', { infer: true }),
            deliverability: new EmailDeliverabilityService(database),
          }),
        );
      },
    },
    {
      provide: BillingAppleService,
      inject: [DatabaseService, CreditLedgerService, ConfigService],
      useFactory(
        database: DatabaseService,
        ledger: CreditLedgerService,
        config: ConfigService<Environment, true>,
      ): BillingAppleService {
        const environment = financialEnvironmentSchema.safeParse(config.get('BILLING_ENVIRONMENT', { infer: true }));
        return new BillingAppleService(database, ledger, {
          environment: environment.success ? environment.data : undefined,
          sandboxAccountIds: config
            .get('BILLING_APPLE_SANDBOX_ACCOUNT_IDS', { infer: true })
            .map((id) => recordedBillingId(billingSubjectIdSchema, id)),
        });
      },
    },
    BillingService,
    CreditLedgerService,
    BillingPolicyService,
    {
      provide: BillingPolicyReadiness,
      inject: [BillingPolicyService, ConfigService],
      useFactory(policy: BillingPolicyService, config: ConfigService<Environment, true>): BillingPolicyReadiness {
        const environment = financialEnvironmentSchema.safeParse(config.get('BILLING_ENVIRONMENT', { infer: true }));
        return new BillingPolicyReadiness(policy, {
          environment: environment.success ? environment.data : 'development',
          cloudEnabled: config.get('TAU_CLOUD_ENABLED', { infer: true }),
        });
      },
    },
    BillingUsageService,
    BillingEstimatesService,
    BillableModelInvocationService,
    VoiceMinutesService,
    {
      provide: billableModelQualificationResolverKey,
      inject: [ConfigService],
      useFactory(config: ConfigService<Environment, true>): CodeOwnedBillableModelQualificationResolver {
        registerBillableModelMeterContracts();
        const upstream = config.get('TAU_LLM_PROVIDER_UPSTREAM_URL', { infer: true });
        const environment = financialEnvironmentSchema.safeParse(config.get('BILLING_ENVIRONMENT', { infer: true }));
        return new CodeOwnedBillableModelQualificationResolver({
          adapters: createBillableModelProviderAdapters(
            config,
            upstream === undefined ? undefined : providerUpstreamFetch(upstream),
          ),
          // Configuration alone selects exact counting; an unresolved environment supplies none.
          inputCounters: createBillableModelInputCounters({
            enabled: environment.success && config.get('BILLING_EXACT_INPUT_COUNT', { infer: true }),
            environment: environment.success ? environment.data : 'development',
            apiKey: config.get('OPENAI_API_KEY', { infer: true }),
          }),
          executionTimeout: config.get('BILLING_INVOCATION_DEADLINE', { infer: true }),
        });
      },
    },
  ],
  exports: [
    BillingAccountClosureService,
    stripeClientKey,
    stripeReadClientKey,
    BillingPaymentsService,
    BillingService,
    CreditLedgerService,
    BillingPolicyService,
    BillableModelInvocationService,
    BillingSupplierReconciliationService,
    VoiceMinutesService,
  ],
})
export class BillingModule {}
