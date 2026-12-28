import type { InputCountCapability } from '#billable-model-input-count.js';
import type { MeterQuantity, TerminalEvidence } from '#credit-ledger.types.js';
import type {
  BillingEnvironment,
  SupplierValuation,
  JointInputMaximum,
  InputCountEvidence,
  InputPrefix,
} from '@taucad/api-database/schema/billing.types';
import type {
  ModelInvocationIntent,
  ModelInvocationResult,
  ModelInvocationSurface,
  ModelProviderWire,
} from '@taucad/api-llm-gateway';
import type { ModelRouteId } from '@taucad/project-core/model-route-id';
import type { Recorded } from '@taucad/billing/recorded-billing-id';
import type { SupplierRequestId } from '@taucad/billing/ledger-ids';
import type { MeterContractId, SupplierModelId } from '@taucad/billing/billing-ids';
import type { CreditOperationId } from '@taucad/project-core/credit-operation-id';

export const billableModelQualificationResolverKey = Symbol('billableModelQualificationResolver');

export type BillableInvocationSurface = ModelInvocationSurface;
export type BillableProviderWire = ModelProviderWire;

export type BillableInvocationIntent = ModelInvocationIntent & {
  environment: BillingEnvironment;
};

export type InvocationMetadata = {
  contractVersion: string;
  supplierRates: ReadonlyArray<{
    dimension: string;
    // oxlint-disable-next-line typescript/no-restricted-types -- financial meter tiers use explicit null
    tier: string | null;
    numeratorPicoUsd: string;
    denominatorUnits: string;
  }>;
  // oxlint-disable-next-line typescript/no-restricted-types -- null explicitly means no supplier-rate expiry
  supplierRatesValidUntil: string | null;
  /** Milliseconds. */
  executionTimeout: number;
  supplierValuation?: SupplierValuation;
  jointInputMaximum?: JointInputMaximum;
  inputCount?: InputCountEvidence;
  /** This request's conversation prefix, offered to the conversation's next step. */
  inputPrefix?: InputPrefix;
  /** What the input maximum was taken from (`tau.billing.hold_basis`). */
  holdBasis?: InputHoldBasis;
};

/** The conversation's previous settled step on the same model, read before qualification (WP-15 step 6). */
export type PreviousSettledInput = {
  readonly modelId: Recorded<SupplierModelId>;
  readonly providerId: string;
  readonly prefix: InputPrefix;
  /** Every input token the supplier reported for it: uncached, cache reads and cache writes. */
  readonly inputTokens: bigint;
};

/** What the hold's input maximum was taken from. */
export type InputHoldBasis = 'prefix' | 'bytes' | 'context' | 'count';

export type QualifiedBillableInvocation = {
  surface: BillableInvocationSurface;
  routeId: ModelRouteId;
  providerWire: BillableProviderWire;
  modelId: Recorded<SupplierModelId>;
  modelDisplayName: string;
  providerId: string;
  sku: string;
  meterContractId: MeterContractId;
  maximumQuantities: readonly MeterQuantity[];
  replica: { schemaVersion: number; meterContractIds: readonly MeterContractId[] };
  invocation: InvocationMetadata;
  normalizedRequest: {
    body: unknown;
    headers: Readonly<Record<string, string>>;
  };
  maximumResponseBytes: number;
  adapter: BillableModelProviderAdapter;
  /** Presence selects exact counting; an absent capability refuses rather than falling back. */
  inputCount?: { capability: InputCountCapability | undefined };
  /**
   * The same qualification held at a smaller input maximum, with the tariff pinned again from it: the long-context
   * sibling is pinned only when the smaller maximum still reaches the threshold.
   */
  withInputMaximum(maximumInput: bigint): QualifiedBillableInvocation;
};

export type BillableModelQualificationResolver = {
  resolve(
    intent: Omit<BillableInvocationIntent, 'authUserId' | 'signal'>,
    previous?: PreviousSettledInput,
  ): QualifiedBillableInvocation;
};

export type BillableInvocationEvidenceCollector = {
  accept(chunk: Uint8Array<ArrayBuffer>): void;
  complete(): TerminalEvidence;
  failed(
    reason: 'client_abort' | 'deadline' | 'malformed_response' | 'provider_rejected' | 'authorized_exhausted',
  ): TerminalEvidence;
};

export type BillableModelProviderAdapter = {
  createEvidenceCollector(qualification: QualifiedBillableInvocation): BillableInvocationEvidenceCollector;
  executeOnce(input: { qualification: QualifiedBillableInvocation; signal: AbortSignal }): Promise<Response>;
  createClientProjection?(qualification: QualifiedBillableInvocation): {
    accept(chunk: Uint8Array<ArrayBuffer>): ReadonlyArray<Uint8Array<ArrayBuffer>>;
    complete(): ReadonlyArray<Uint8Array<ArrayBuffer>>;
  };
  lookup?(input: {
    qualification: QualifiedBillableInvocation;
    providerRequestId: Recorded<SupplierRequestId>;
    signal: AbortSignal;
  }): Promise<TerminalEvidence | undefined>;
};

export type BillableInvocationResult =
  | {
      state: 'streaming';
      operationId: Recorded<CreditOperationId>;
      response: Response;
      completion: Promise<void>;
    }
  | Extract<ModelInvocationResult, { state: 'pending' | 'terminal' }>;
