import type {
  BillingEnvironment,
  InputCountEvidence,
  JointInputMaximum,
  SupplierValuation,
} from '@taucad/api-database/schema/billing.types';
import type { creditOperation } from '@taucad/api-database/schema';
import type { UserId } from '@taucad/types/user-id';
import type { AppleProductId, AppleTransactionId } from '@taucad/billing/apple-ids';
import type { Recorded } from '@taucad/billing/recorded-billing-id';
import type {
  BillingBudgetId,
  BillingPeriodId,
  BillingPurchaseId,
  PromotionProgramId,
  ReversalCaseId,
  StripeSourceClaimId,
  SupplierRequestId,
} from '@taucad/billing/ledger-ids';
import type {
  BillingSubjectId,
  CreditTransactionId,
  MeterContractId,
  SupplierModelId,
} from '@taucad/billing/billing-ids';
import type { CreditOperationId } from '@taucad/project-core/credit-operation-id';

export type CreditSource = 'promo' | 'plan' | 'purchased';
export type QualifiedCategory = 'llm' | 'zoo_engine';
export type FundedLlmCapacityPool = 'primary' | 'helper';

export type SourceAmounts = {
  promoAtoms: bigint;
  planAtoms: bigint;
  purchasedAtoms: bigint;
};

export type QualifiedAdmissionInput = {
  environment: BillingEnvironment;
  authUserId: UserId;
  surface: string;
  attemptKey: string;
  requestDigest: string;
  requestKeyVersion: number;
  category: QualifiedCategory;
  modelId: Recorded<SupplierModelId>;
  modelDisplayName?: string;
  providerId?: string;
  projectHint?: string;
  chatHint?: string;
  activity: string;
  sku: string;
  maximumQuantities: readonly MeterQuantity[];
  replica: { schemaVersion: number; meterContractIds: readonly MeterContractId[] };
  executionDeadline?: Date;
  invocation?: {
    contractVersion: string;
    // oxlint-disable-next-line typescript/no-restricted-types -- null explicitly denotes an undated supplier tariff
    supplierRatesValidUntil: string | null;
    supplierRates: Array<{
      dimension: string;
      // oxlint-disable-next-line typescript/no-restricted-types -- supplier tariff pins retain explicit untiered null
      tier: string | null;
      numeratorPicoUsd: string;
      denominatorUnits: string;
    }>;
    /** Milliseconds. */
    executionTimeout: number;
    supplierValuation?: SupplierValuation;
    jointInputMaximum?: JointInputMaximum;
    inputCount?: InputCountEvidence;
  };
};

export type AdmissionDenial =
  | 'account_closed'
  | 'account_restricted'
  /** A lookup voided this attempt key before it was admitted (GI-R3); the gateway answers 409 `ATTEMPT_VOIDED`. */
  | 'attempt_voided'
  | 'debt'
  | 'insufficient_credit'
  | 'concurrency_unavailable'
  /** An operator paused this route; the gateway answers 503 `MODEL_ROUTE_PAUSED`. */
  | 'route_paused'
  /**
   * The route's supplier rates were published with an end date that has passed, so no request on it can be priced
   * until its successor is published; every other route still answers. The gateway answers 503 `MODEL_ROUTE_PAUSED`.
   */
  | 'route_rates_expired'
  | 'policy_unavailable';

export type AdmissionResult =
  | {
      status: 'admitted';
      operationId: Recorded<CreditOperationId>;
      generation: bigint;
      authorized: SourceAmounts;
      /**
       * Present when the admit also recorded dispatch intent (chat performance WP-14): the row as written, and the
       * milliseconds left before its dispatch deadline, read at commit.
       */
      dispatch?: { readonly operation: typeof creditOperation.$inferSelect };
    }
  | {
      status: 'replay';
      operationId: Recorded<CreditOperationId>;
      generation: bigint;
      customerState: CustomerState;
    }
  | { status: 'denied'; reason: AdmissionDenial };

export type CustomerState = 'pending' | 'settled' | 'released' | 'absorbed';
/** Why a terminal operation carries no supplier cost estimate. */
export type SupplierCostUnpricedReason = 'missing_rate' | 'dimension_mismatch' | 'absorbed';
export type DispatchState = 'admitted' | 'intent_recorded' | 'accepted' | 'recovery_required';

export type NormalizedMeterItem = {
  dimension: string;
  // oxlint-disable-next-line typescript/no-restricted-types -- normalized untiered meters use explicit null on the financial wire
  tier: string | null;
  quantity: bigint;
};

export type MeterQuantity = {
  dimension: string;
  // oxlint-disable-next-line typescript/no-restricted-types -- normalized untiered meters use explicit null on the financial wire
  tier: string | null;
  quantity: bigint;
};

export type TerminalHistoryEvidence = {
  executionStatus?: 'succeeded' | 'cancelled' | 'failed' | 'rejected' | 'unknown';
  reasoningTokens?: bigint;
  normalizationEvidence?: {
    version: string;
    providerRequestId?: Recorded<SupplierRequestId>;
    /**
     * Why the turn ended, retained on the operation and in its evidence.
     *
     * `executionStatus` alone cannot separate a client abort from an expired
     * deadline, so a terminal without a provider-reported reason carries its
     * own: `client_abort`, `deadline`, `malformed_response`,
     * `provider_rejected` (the supplier answered with a status and ran
     * nothing), `authorized_exhausted`, `recovery_expired`,
     * `recovery_unresolvable` or `service_restart` (the process cut the
     * stream because it was stopping).
     */
    terminalReason?: string;
    /**
     * Measured quantities as decimal strings (`input`, `output`, `responseBytes`, …). The
     * ledger's persisted-evidence schema accepts nothing else here, so a code or a name
     * belongs in `terminalReason` or in a log line, never in a field.
     */
    fields: Record<string, string>;
  };
};

export type TerminalEvidence = TerminalHistoryEvidence &
  (
    | {
        kind: 'final_usage';
        usageOccurredAt: Date;
        meterItems: readonly NormalizedMeterItem[];
      }
    | { kind: 'provider_rejected'; usageOccurredAt?: never }
    /**
     * The stream was cut at the ceiling the authorization funds (R8).
     *
     * It is the designed outcome of an in-stream control, not a fault: the
     * operation settles at the authorized amount, clipped by the provider's own
     * usage when it reported complete usage before the cut.
     */
    | { kind: 'authorized_exhausted'; usageOccurredAt?: Date; meterItems?: readonly NormalizedMeterItem[] }
    | { kind: 'absorbed_unknown'; usageOccurredAt?: Date; meterItems?: readonly NormalizedMeterItem[] }
  );

export type TerminalizeInput = {
  operationId: Recorded<CreditOperationId>;
  accountId: Recorded<BillingSubjectId>;
  requestDigest: string;
  expectedGeneration: bigint;
  evidence: TerminalEvidence;
  resolvedAt: Date;
};

export type TerminalReceipt = {
  operationId: Recorded<CreditOperationId>;
  baseTransactionId: Recorded<CreditTransactionId>;
  terminalRevision: bigint;
  customerState: Exclude<CustomerState, 'pending'>;
  authorizedAtoms: bigint;
  chargedAtoms: bigint;
  accountDeltaAtoms: bigint;
  sourceDeltas: SourceAmounts;
  resolvedAt: Date;
  /**
   * What the supplier is estimated to have cost Tau, in pico-USD: usage priced at the pinned
   * supplier rates, zero for a refusal or an undispatched call, absent when it could not be priced.
   * Internal reporting only; never shown to the customer.
   */
  // oxlint-disable-next-line typescript/no-restricted-types -- null mirrors the receipt column of an unpriced operation
  supplierCostPicoUsd: bigint | null;
};

export type AccountSnapshot = SourceAmounts & {
  accountId: Recorded<BillingSubjectId>;
  debtAtoms: bigint;
  promoHeldAtoms: bigint;
  planHeldAtoms: bigint;
  purchasedHeldAtoms: bigint;
  revision: bigint;
};

export type PaidCauseInput = {
  accountId: Recorded<BillingSubjectId>;
  causeId: Recorded<BillingPurchaseId | BillingPeriodId>;
};

export type PaidCauseReceipt = {
  receiptId: Recorded<CreditTransactionId>;
  grantedAtoms: bigint;
  revision: bigint;
};

export type CompensationInput = {
  accountId: Recorded<BillingSubjectId>;
  originalTransactionId: Recorded<CreditTransactionId>;
  compensationId: Recorded<CreditTransactionId>;
  atoms: bigint;
  occurredAt: Date;
};

export type ReversalMutationInput = {
  accountId: Recorded<BillingSubjectId>;
  caseId: Recorded<ReversalCaseId>;
  source: 'plan' | 'purchased';
  targetReversedAtoms: bigint;
  occurredAt: Date;
};

/** One observation of an Apple purchase, already verified. */
export type ApplePurchaseInput = {
  environment: BillingEnvironment;
  accountId: Recorded<BillingSubjectId>;
  appleEnvironment: 'Production' | 'Sandbox';
  transactionId: AppleTransactionId;
  productId: AppleProductId;
  quantity: number;
  /** What was paid for. */
  creditAtoms: bigint;
  /** What the observation says the purchase stands for: `creditAtoms` less any refund. */
  netAtoms: bigint;
  purchasedAt: Date;
  signedAt: Date;
  revokedAt: Date | undefined;
  evidence: Record<string, unknown>;
};

export type PromotionIssuanceInput = {
  environment: BillingEnvironment;
  accountId: Recorded<BillingSubjectId>;
  promotionProgramId: Recorded<PromotionProgramId>;
  periodStart: Date;
  periodEnd: Date;
  entitlementAtoms: bigint;
  accountCeilingAtoms: bigint;
  budgetId: Recorded<BillingBudgetId>;
  occurredAt: Date;
  enabled: boolean;
  replica: { schemaVersion: number; meterContractIds: readonly MeterContractId[] };
};

export type OperationClaim = {
  operationId: Recorded<CreditOperationId>;
  accountId: Recorded<BillingSubjectId>;
  requestDigest: string;
  generation: bigint;
};

export type LlmRecoveryResult = {
  claimed: number;
  resolved: number;
  pending: number;
  remainingDue: number;
  leasedDue: number;
  oldestDueAgeMilliseconds?: number;
  failedOperationIds: Array<Recorded<CreditOperationId>>;
};

export type OwnerLlmRecoveryResult = LlmRecoveryResult & {
  pool: FundedLlmCapacityPool;
};

/** Complete source-qualified cash loss, applied only under its canonical Charge fence. */
export type CashDispositionInput = {
  readonly accountId: Recorded<BillingSubjectId>;
  readonly causeId: Recorded<BillingPurchaseId | BillingPeriodId>;
  readonly source: 'plan' | 'purchased';
  readonly sourceClaimId: Recorded<StripeSourceClaimId>;
  readonly sourceGeneration: bigint;
  readonly projectionDigest: string;
  readonly principalLossMinor: bigint;
  readonly taxLossMinor: bigint;
  readonly grossLossMinor: bigint;
  readonly evidence: Record<string, unknown>;
  readonly occurredAt: Date;
};
