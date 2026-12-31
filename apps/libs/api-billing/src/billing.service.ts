import { Inject, Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type Stripe from 'stripe';
import { and, eq, isNull } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import type { Entitlements } from '@taucad/billing';
import { entitlementsFromTier, financialEnvironmentSchema } from '@taucad/billing';
import { DatabaseService } from '@taucad/api-database';
import type { DatabaseType } from '@taucad/api-database';
import {
  billingOwnerBinding,
  billingStripeCustomer,
  subscription,
  subscriptionExtension,
  user,
} from '@taucad/api-database/schema';
import type { Environment } from '@taucad/api-core';
import { effectiveTrainingConsent } from '@taucad/billing/training-consent';
import { Span } from '@taucad/api-observability';
import { billingClockKey, stripeReadClientKey } from '#billing.constants.js';
import { resolveDefaultCard } from '#resolve-default-card.js';
import type { Lifecycle, LifecycleResult } from '#entitlement-lifecycle.js';
import { assuranceOf, clientLifecycleOf, lifecycleOf, tierOf } from '#entitlement-lifecycle.js';
import type { TierAssurance } from '#subscription-tier.js';
import type { UserId } from '@taucad/types/user-id';
import { stripeCustomerIdSchema } from '@taucad/billing/stripe-ids';
import { recordedBillingId } from '@taucad/billing/recorded-billing-id';

type SubscriptionRow = typeof subscription.$inferSelect;

/** An account's lifecycle as read for one request, with the binding it was read through. */
type LifecycleRead = LifecycleResult<SubscriptionRow> & {
  readonly binding: typeof billingOwnerBinding.$inferSelect | undefined;
  readonly now: number;
};

/**
 * Entitlement fields Enterprise deals may override via `subscription_extension`
 * (Q28). Anything outside this list in the JSONB is ignored — the column is ops
 * input, not trusted config.
 */
const overridableEntitlementKeys = [
  'canUseProKernels',
  'canCreatePrivateShares',
  'canSyncFiles',
  'canConnectEnterpriseGit',
  'apiCadGatewayMonthlyLimit',
  'conversionApiMonthlyLimit',
  'canUseHostedGeoSpecValidation',
  'geospecValidationMonthlyLimit',
  'geospecConcurrentRuns',
  'canUseGeoSpecCiApi',
  'canCreateGeoSpecEvidenceReports',
  'geospecEvidenceRetentionDays',
] as const;

/** The Enterprise overrides a deal's row holds, reduced to the keys and types Tau honours. */
const sanitizeOverrides = (
  raw: (typeof subscriptionExtension.$inferSelect)['overrides'] | undefined,
): Partial<Entitlements> => {
  const sanitized: Record<string, number | boolean> = {};
  for (const key of raw ? overridableEntitlementKeys : []) {
    const value = raw?.[key];
    if (typeof value === 'number' || typeof value === 'boolean') {
      sanitized[key] = value;
    }
  }
  return sanitized as Partial<Entitlements>;
};

/** What a plan allows. The account's own facts are left out: only {@link BillingService.getEntitlements} reads them. */
export type Plan = Omit<
  Entitlements,
  | 'asOf'
  | 'hasPaymentMethod'
  | 'lifecycle'
  | 'nextTransitionAt'
  | 'paymentCollectionAvailable'
  | 'paymentMethod'
  | 'trainingConsent'
>;

/** Projects paid access from the owned financial deadlines, independent of caches. */
@Injectable()
export class BillingService {
  public constructor(
    private readonly databaseService: DatabaseService,
    private readonly configService: ConfigService<Environment, true>,
    @Inject(stripeReadClientKey) private readonly stripe: Stripe,
    /** The clock entitlements are computed at. Tests inject one; deployed builds always use the real clock. */
    // oxlint-disable-next-line eslint/new-cap -- Nest's Optional decorator is a function by contract.
    @Optional()
    @Inject(billingClockKey)
    private readonly clock: () => number = Date.now,
  ) {}

  /** Reads PostgreSQL; a stale cached active label cannot extend paid access. */
  @Span()
  public async getEntitlements(userId: UserId): Promise<Entitlements> {
    return this.projectEntitlements(userId);
  }

  /**
   * The tier, and whether the plan name behind it was recognised (blueprint T04).
   *
   * Access semantics are unchanged: an unrecognised plan still projects the
   * free tier everywhere else. Only callers that must establish the
   * entitlement affirmatively read `assured`.
   *
   * @param userId - The account to project.
   * @returns The tier and its assurance.
   */
  @Span()
  public async getTierAssurance(userId: UserId): Promise<TierAssurance> {
    const read = await this.readLifecycle(userId);
    if (read === undefined) {
      /* A build with no financial environment establishes nothing. */
      return { tier: 'free', assured: false };
    }
    return {
      tier: tierOf(read.lifecycle),
      assured: assuranceOf(read.lifecycle),
    };
  }

  /**
   * The plan's own facts, without the card, consent and dates {@link getEntitlements} adds: one statement and no call
   * to Stripe, for a caller that only asks what the plan allows.
   *
   * @param database - The handle to read on, which may be one `DatabaseService.together` gave.
   * @param owner - The account, or an expression that names it.
   * @returns The tier and everything it, or an Enterprise deal, allows.
   */
  public async getPlan(database: DatabaseType, owner: UserId | SQL<string>): Promise<Plan> {
    const environment = financialEnvironmentSchema.safeParse(
      this.configService.get('BILLING_ENVIRONMENT', { infer: true }),
    );
    if (!environment.success) {
      return { ...entitlementsFromTier('free'), tier: 'free' };
    }
    const rows = await database
      .select({ subscription, overrides: subscriptionExtension.overrides })
      .from(billingOwnerBinding)
      .innerJoin(
        subscription,
        and(
          eq(subscription.accountId, billingOwnerBinding.accountId),
          eq(subscription.environment, billingOwnerBinding.environment),
        ),
      )
      .leftJoin(subscriptionExtension, eq(subscriptionExtension.subscriptionId, subscription.id))
      .where(
        and(
          eq(billingOwnerBinding.authUserId, owner),
          eq(billingOwnerBinding.environment, environment.data),
          isNull(billingOwnerBinding.revokedAt),
        ),
      );
    const read = lifecycleOf(
      rows.map((row) => row.subscription),
      this.clock(),
    );
    const tier = tierOf(read.lifecycle);
    const overrides =
      tier === 'enterprise'
        ? sanitizeOverrides(rows.find((row) => row.subscription.id === read.row?.id)?.overrides)
        : {};
    return { ...entitlementsFromTier(tier), ...overrides, tier };
  }

  /**
   * Whether real Stripe credentials are configured. When false (local dev), the
   * projection still works — payment-method lookups short-circuit to false and
   * billing endpoints that need Stripe fail closed.
   */
  public isStripeConfigured(): boolean {
    const secretKey = this.configService.get<string>('STRIPE_READ_SECRET_KEY');
    return typeof secretKey === 'string' && secretKey.length > 0;
  }

  private async projectEntitlements(userId: UserId): Promise<Entitlements> {
    const userRow = await this.databaseService.database.query.user.findFirst({
      where: eq(user.id, userId),
      columns: { allowsAiTraining: true, aiTrainingDecidedAt: true },
    });
    const read = await this.readLifecycle(userId);
    const now = read?.now ?? this.clock();
    /* No financial environment: nothing is established, which is `unsettled` and unverified (assurance false). */
    const lifecycle: Lifecycle = read?.lifecycle ?? {
      kind: 'unsettled',
      plan: undefined,
      since: new Date(now),
      cause: 'unverified',
    };
    const binding = read?.binding;
    const tier = tierOf(lifecycle);
    const assured = assuranceOf(lifecycle);
    const base = entitlementsFromTier(tier);
    const overrides = tier === 'enterprise' && read?.row ? await this.loadOverrides(read.row.id) : {};
    const stripeAccountId = this.configService.get('STRIPE_ACCOUNT_ID', {
      infer: true,
    });
    const livemode = this.configService.get('STRIPE_LIVEMODE', { infer: true });
    const customer =
      binding === undefined || !stripeAccountId || livemode === undefined
        ? undefined
        : await this.databaseService.database.query.billingStripeCustomer.findFirst({
            where: and(
              eq(billingStripeCustomer.accountId, binding.accountId),
              eq(billingStripeCustomer.environment, binding.environment),
              eq(billingStripeCustomer.stripeAccountId, stripeAccountId),
              eq(billingStripeCustomer.livemode, livemode),
            ),
          });
    const defaultCard =
      customer?.stripeCustomerId && this.isStripeConfigured()
        ? await resolveDefaultCard(this.stripe, recordedBillingId(stripeCustomerIdSchema, customer.stripeCustomerId))
        : undefined;

    return {
      ...base,
      ...overrides,
      tier,
      // Free follows the user's preference; a paid plan is off until the user opts in themselves.
      trainingConsent: effectiveTrainingConsent({
        tier,
        assured,
        allowsAiTraining: userRow?.allowsAiTraining ?? false,
        decidedAt: userRow?.aiTrainingDecidedAt ?? undefined,
      }),
      hasPaymentMethod: defaultCard !== undefined,
      paymentMethod: defaultCard ? { brand: defaultCard.brand, last4: defaultCard.last4 } : undefined,
      lifecycle: clientLifecycleOf(lifecycle),
      asOf: new Date(now),
      nextTransitionAt: read?.nextTransitionAt,
    };
  }

  private async loadOverrides(subscriptionId: string): Promise<Partial<Entitlements>> {
    const extension = await this.databaseService.database.query.subscriptionExtension.findFirst({
      where: eq(subscriptionExtension.subscriptionId, subscriptionId),
    });
    return sanitizeOverrides(extension?.overrides);
  }

  /**
   * The one read every entitlement answer derives from: the account's subscriptions in this environment, folded
   * into its lifecycle at one instant. `undefined` when the build has no financial environment.
   *
   * @param userId - The account to read.
   * @returns The lifecycle read, or `undefined`.
   */
  private async readLifecycle(userId: UserId): Promise<LifecycleRead | undefined> {
    const environment = financialEnvironmentSchema.safeParse(
      this.configService.get('BILLING_ENVIRONMENT', { infer: true }),
    );
    if (!environment.success) {
      return undefined;
    }
    const binding = await this.databaseService.database.query.billingOwnerBinding.findFirst({
      where: and(
        eq(billingOwnerBinding.authUserId, userId),
        eq(billingOwnerBinding.environment, environment.data),
        isNull(billingOwnerBinding.revokedAt),
      ),
    });
    /* No binding at all is an account that has never subscribed. */
    const rows =
      binding === undefined
        ? []
        : await this.databaseService.database.query.subscription.findMany({
            where: and(
              eq(subscription.accountId, binding.accountId),
              eq(subscription.environment, binding.environment),
            ),
          });
    const now = this.clock();
    return { ...lifecycleOf(rows, now), binding, now };
  }
}
