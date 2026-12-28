import { ConflictException, HttpException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import type { DatabaseService } from '@taucad/api-database';
import { billingApplePurchase, creditAccount } from '@taucad/api-database/schema';
import type { WireApplePurchase, WireAppleProducts } from '@taucad/billing';
import { appleProductIdSchema, appleTransactionIdSchema } from '@taucad/billing/apple-ids';
import type { AppleProductId } from '@taucad/billing/apple-ids';
import { billingSubjectIdSchema } from '@taucad/billing/billing-ids';
import type { BillingSubjectId } from '@taucad/billing/billing-ids';
import { recordedBillingId } from '@taucad/billing/recorded-billing-id';
import type { Recorded } from '@taucad/billing/recorded-billing-id';
import { reportServerError } from '@taucad/api-observability/sentry';
import type { UserId } from '@taucad/types/user-id';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { AppleSignatureError, readAppleSignedData } from '#apple-signed-data.js';
import type { FinancialEnvironment } from '#billing-policy.js';
import type { CreditLedgerService } from '#credit-ledger.service.js';

/** The native app whose purchases Tau credits. */
const appleBundleId = 'com.taucad.revzero';

/**
 * The credit each Apple product adds, in atoms: 10,000 atoms are one credit. Apple sets what a product costs in each
 * country; a product's credit never changes once it is on sale, because an unfinished purchase of it may still arrive.
 */
const appleProducts: ReadonlyMap<AppleProductId, bigint> = new Map([
  [appleProductIdSchema.parse('com.taucad.revzero.credits.500'), 5_000_000n],
  [appleProductIdSchema.parse('com.taucad.revzero.credits.1000'), 10_000_000n],
  [appleProductIdSchema.parse('com.taucad.revzero.credits.2500'), 25_000_000n],
]);

/** Apple's percentages are in thousandths of a percent. */
const wholeRevocation = 100_000n;

const appleEnvironmentSchema = z.enum(['Production', 'Sandbox']);
type AppleEnvironment = z.infer<typeof appleEnvironmentSchema>;

const transactionSchema = z.object({
  transactionId: appleTransactionIdSchema,
  bundleId: z.literal(appleBundleId),
  environment: appleEnvironmentSchema,
  type: z.literal('Consumable'),
  productId: appleProductIdSchema,
  quantity: z.number().int().min(1).max(10).default(1),
  purchaseDate: z.number().int().positive(),
  signedDate: z.number().int().positive(),
  appAccountToken: z.uuid().toLowerCase().optional(),
  revocationDate: z.number().int().positive().optional(),
  revocationPercentage: z.number().int().min(0).max(Number(wholeRevocation)).optional(),
  storefront: z.string().optional(),
  currency: z.string().optional(),
  /** In thousandths of the currency's unit, for one item. */
  price: z.number().int().nonnegative().optional(),
});
type AppleTransaction = z.infer<typeof transactionSchema>;

const notificationSchema = z.object({
  notificationType: z.string(),
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Apple owns this field name.
  notificationUUID: z.string(),
  data: z.object({ signedTransactionInfo: z.string().optional() }).optional(),
});

/** The notifications that say what a purchase of credit stands for. Any other is acknowledged and changes nothing. */
const purchaseNotifications = new Set(['ONE_TIME_CHARGE', 'REFUND', 'REFUND_REVERSED']);

/** How this deployment treats Apple purchases. */
export type BillingAppleConfig = {
  /** Undefined when billing has no environment: every route then answers 503. */
  readonly environment: FinancialEnvironment | undefined;
  /**
   * Accounts whose Sandbox purchases a production deployment credits. Apple reviews the released app with Sandbox
   * purchases, which take no money, so only the review account may have them.
   */
  readonly sandboxAccountIds: ReadonlyArray<Recorded<BillingSubjectId>>;
  /** The root certificate to trust instead of Apple's. Tests only. */
  readonly trustedRoot?: Uint8Array<ArrayBuffer>;
};

/**
 * Credit sold as Apple purchases. The app brings each signed transaction here and finishes it only on this service's
 * answer; Apple also reports purchases, refunds and reversed refunds. Both paths end in one ledger call that keeps the
 * newest observation of each transaction (`specs/apple-purchase/ApplePurchase.tla`).
 */
@Injectable()
export class BillingAppleService {
  private readonly logger = new Logger(BillingAppleService.name);

  public constructor(
    private readonly databaseService: Pick<DatabaseService, 'database'>,
    private readonly ledger: Pick<CreditLedgerService, 'applyApplePurchase' | 'ensureAccountBinding'>,
    private readonly config: BillingAppleConfig,
  ) {}

  /** What the app may offer, and the token that ties a purchase to the caller's credit account. */
  public async getProducts(userId: UserId): Promise<WireAppleProducts> {
    const environment = this.requireEnvironment();
    return {
      accountToken: await this.ledger.ensureAccountBinding({ environment, authUserId: userId }),
      products: [...appleProducts].map(([productId, atoms]) => ({ productId, creditAtoms: atoms.toString() })),
    };
  }

  /**
   * Credits a purchase the app holds open. Credit goes to the account the purchase names, whoever is signed in; a
   * purchase that names none, made outside the app, goes to the caller.
   */
  public async redeem(userId: UserId, signedTransaction: string): Promise<WireApplePurchase> {
    const environment = this.requireEnvironment();
    const transaction = this.readTransaction(signedTransaction);
    return this.apply(transaction, async () => this.ledger.ensureAccountBinding({ environment, authUserId: userId }));
  }

  /**
   * Takes one App Store server notification. A refusal that a repeat cannot change is logged and acknowledged; any
   * other failure is thrown, so Apple sends the notification again. That includes news of a purchase that names no
   * account until someone redeems it.
   */
  public async receiveNotification(signedPayload: string): Promise<void> {
    this.requireEnvironment();
    const parsed = notificationSchema.safeParse(this.readSigned(signedPayload));
    if (!parsed.success) {
      throw new ConflictException({ code: 'apple_notification_unreadable' });
    }
    const { notificationType, notificationUUID: notificationId, data } = parsed.data;
    if (!purchaseNotifications.has(notificationType) || data?.signedTransactionInfo === undefined) {
      return;
    }
    try {
      await this.apply(this.readTransaction(data.signedTransactionInfo));
    } catch (error) {
      if (!(error instanceof HttpException) || error.getStatus() >= 500) {
        throw error;
      }
      this.logger.error(
        { notificationType, notificationId, reason: error.getResponse() },
        'Apple notification refused for good',
      );
      // Money moved and the ledger did not, and Apple will not say it again.
      reportServerError(error);
    }
  }

  private requireEnvironment(): FinancialEnvironment {
    if (this.config.environment === undefined) {
      throw new ServiceUnavailableException({ code: 'billing_unavailable' });
    }
    return this.config.environment;
  }

  private readSigned(jws: string): unknown {
    try {
      return readAppleSignedData(jws, this.config.trustedRoot);
    } catch (error) {
      if (error instanceof AppleSignatureError) {
        this.logger.warn({ reason: error.message }, 'Apple signed data refused');
        throw new ConflictException({ code: 'apple_signature_invalid' });
      }
      throw error;
    }
  }

  private readTransaction(jws: string): AppleTransaction {
    const parsed = transactionSchema.safeParse(this.readSigned(jws));
    if (!parsed.success) {
      this.logger.warn({ issues: parsed.error.issues }, 'Apple transaction is not a purchase of credit');
      throw new ConflictException({ code: 'apple_transaction_unsupported' });
    }
    return parsed.data;
  }

  private async apply(
    transaction: AppleTransaction,
    callerAccount?: () => Promise<string>,
  ): Promise<WireApplePurchase> {
    const environment = this.requireEnvironment();
    const productAtoms = appleProducts.get(transaction.productId);
    if (productAtoms === undefined) {
      // Someone paid. A release that knows the product cures it, so the phone and Apple keep trying until then.
      this.logger.error({ productId: transaction.productId }, 'Apple sold a product Tau does not know');
      throw new ServiceUnavailableException({ code: 'apple_product_unknown' });
    }
    const { accountId, recorded } = await this.accountFor(transaction, environment, callerAccount);
    // A purchase already credited still takes its refund after its account leaves the Sandbox list.
    if (!recorded) {
      this.assertMoneyMatches(transaction.environment, environment, accountId);
    }
    const creditAtoms = productAtoms * BigInt(transaction.quantity);
    const revoked = transaction.revocationDate !== undefined;
    const revokedAtoms = revoked
      ? (creditAtoms * BigInt(transaction.revocationPercentage ?? Number(wholeRevocation))) / wholeRevocation
      : 0n;
    const { netAtoms } = await this.ledger.applyApplePurchase({
      environment,
      accountId,
      appleEnvironment: transaction.environment,
      transactionId: transaction.transactionId,
      productId: transaction.productId,
      quantity: transaction.quantity,
      creditAtoms,
      netAtoms: creditAtoms - revokedAtoms,
      purchasedAt: new Date(transaction.purchaseDate),
      signedAt: new Date(transaction.signedDate),
      revokedAt: transaction.revocationDate === undefined ? undefined : new Date(transaction.revocationDate),
      evidence: transaction,
    });
    return {
      transactionId: transaction.transactionId,
      creditAtoms: creditAtoms.toString(),
      netCreditAtoms: netAtoms.toString(),
    };
  }

  private async accountFor(
    transaction: AppleTransaction,
    environment: FinancialEnvironment,
    callerAccount: (() => Promise<string>) | undefined,
  ): Promise<{ readonly accountId: Recorded<BillingSubjectId>; readonly recorded: boolean }> {
    // A purchase Tau has already recorded keeps its account, so a purchase that names none is credited once.
    const [recorded] = await this.databaseService.database
      .select({ accountId: billingApplePurchase.accountId })
      .from(billingApplePurchase)
      .where(
        and(
          eq(billingApplePurchase.appleEnvironment, transaction.environment),
          eq(billingApplePurchase.transactionId, transaction.transactionId),
        ),
      );
    const named = recorded?.accountId ?? transaction.appAccountToken ?? (await callerAccount?.());
    if (named === undefined) {
      // Only Apple has spoken, and only the phone can say whose purchase this is. Apple repeats itself for days.
      throw new ServiceUnavailableException({ code: 'apple_purchase_unclaimed' });
    }
    const [account] = await this.databaseService.database
      .select({ id: creditAccount.id })
      .from(creditAccount)
      .where(and(eq(creditAccount.id, named), eq(creditAccount.environment, environment)));
    if (account === undefined) {
      throw new ConflictException({ code: 'apple_account_unknown' });
    }
    return { accountId: recordedBillingId(billingSubjectIdSchema, account.id), recorded: recorded !== undefined };
  }

  /** Sandbox purchases are free, so production credits them for the review account alone; elsewhere nothing is real. */
  private assertMoneyMatches(
    apple: AppleEnvironment,
    environment: FinancialEnvironment,
    accountId: Recorded<BillingSubjectId>,
  ): void {
    const production = environment.startsWith('prod-');
    const accepted =
      apple === 'Production' ? production : !production || this.config.sandboxAccountIds.includes(accountId);
    if (!accepted) {
      throw new ConflictException({ code: 'apple_environment_mismatch' });
    }
  }
}
