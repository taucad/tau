import { countBillableModelInput } from '#billable-model-input-count.js';
import {
  billingAccountClosedError,
  billingAccountRestrictedError,
  classifyUpstreamRefusal,
  cloudProviderAccountMessage,
  cloudUpstreamRefusalMessage,
  createProviderAccountFrameFilter,
  errorDiagnostic,
  invocationEvidenceRecorderToken,
  isBillingAccountClosed,
  isBillingAccountRestricted,
  isContextWindowRefusal,
  isGatewayProviderId,
  LlmGatewayError,
  maximumModelRequestBytes,
  modelRoutePausedError,
  modelRouteRatesExpiredError,
  readUpstreamRefusal,
  recognizeProviderAccountRefusal,
  textMarker,
  upstreamRetryAfterSeconds,
} from '@taucad/api-llm-gateway';
import { createHmac } from 'node:crypto';
import { HttpStatus, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  assertMatchingRequestDigest,
  classifyFundedLlmCapacity,
  CreditLedgerService,
  isBillingAdmissionInvalid,
  recordSettledGenAiUsage,
  StaleCreditOperationGenerationError,
} from '#credit-ledger.service.js';
import type {
  GatewayProviderId,
  InvocationEvidenceRecorder,
  ProviderAccountRefusal,
  ProviderTerminalFailure,
  TurnTelemetry,
} from '@taucad/api-llm-gateway';
import { billableModelQualificationResolverKey } from '#billable-model-invocation.types.js';
import type {
  BillableInvocationEvidenceCollector,
  BillableInvocationIntent,
  BillableInvocationResult,
  BillableModelQualificationResolver,
  PreviousSettledInput,
  QualifiedBillableInvocation,
} from '#billable-model-invocation.types.js';
import type { AdmissionDenied } from '#credit-ledger.service.js';
import type { QualifiedAdmissionInput, TerminalEvidence } from '#credit-ledger.types.js';
import { MetricsService } from '@taucad/api-observability/metrics';
import type { llmAdmissionOutcomes } from '@taucad/telemetry';
import { gatewayProviderLabel, inlineImageBytesOf, recordTurnStepCache } from '#turn-step-telemetry.js';
import { billableModelRouteIds, supplierIdentityForRoute } from '#billable-model-qualification.js';
import { ShutdownService } from '@taucad/api-lifecycle/shutdown';
import { modelRouteIdSchema } from '@taucad/project-core/model-route-id';
import { recordedBillingId } from '@taucad/billing/recorded-billing-id';
import { billingSubjectIdSchema } from '@taucad/billing/billing-ids';
import type { ModelRouteId } from '@taucad/project-core/model-route-id';
import { creditOperationIdSchema } from '@taucad/project-core/credit-operation-id';
import type { ObservedSettlement } from '#observed-settlement.js';

type InvocationRow = NonNullable<Awaited<ReturnType<CreditLedgerService['getOperationForAttempt']>>>;
const requestKeyVersion = 1;
const requestTooLarge = (): LlmGatewayError =>
  new LlmGatewayError(HttpStatus.PAYLOAD_TOO_LARGE, 'REQUEST_TOO_LARGE', 'Model request is larger than Tau accepts.', {
    maximumBytes: maximumModelRequestBytes,
  });
/**
 * Refuse a body the request digest will not walk: deeper than 64, more than
 * 100,000 objects, cyclic, or over the funded request contract's UTF-8 bytes.
 * The byte bound is the contract's own, so no body the contract admits is
 * refused here first. The same walk counts the base64 image bytes the body
 * carries inline, for `tau.llm.gateway.request_body.inline_image_bytes`.
 *
 * @returns The inline base64 image characters in the body.
 */
const assertRequestBound = (value: unknown): number => {
  let inlineImageBytes = 0;
  const pending: Array<{ value: unknown; depth: number }> = [{ value, depth: 0 }];
  // oxlint-disable-next-line typescript/no-restricted-types -- WeakSet accepts arrays and records
  const seen = new WeakSet<object>();
  let nodes = 0;
  while (pending.length > 0) {
    const current = pending.pop();
    if (!current || current.value === null || typeof current.value !== 'object') {
      continue;
    }
    if (current.depth > 64 || ++nodes > 100_000 || seen.has(current.value)) {
      throw requestTooLarge();
    }
    seen.add(current.value);
    inlineImageBytes += inlineImageBytesOf(current.value as Record<string, unknown>);
    for (const child of Object.values(current.value)) {
      pending.push({ value: child, depth: current.depth + 1 });
    }
  }
  if (Buffer.byteLength(JSON.stringify(value), 'utf8') > maximumModelRequestBytes) {
    throw requestTooLarge();
  }
  return inlineImageBytes;
};

type AdmissionOutcome = (typeof llmAdmissionOutcomes)[number];

/** The turn labels and supplier first-token time one dispatched operation settles with. */
type TurnStepObservation = {
  readonly turn: TurnTelemetry | undefined;
  timeToFirstTokenSeconds?: number;
};
/** A provider-account refusal in the body, with its provider narrowed to the gateway's own set. */
const providerAccountRefusal = (
  providerId: string,
  body: unknown,
): { readonly providerId: GatewayProviderId; readonly refusal: ProviderAccountRefusal } | undefined => {
  if (!isGatewayProviderId(providerId)) {
    return undefined;
  }
  const refusal = recognizeProviderAccountRefusal({ providerId, body });
  return refusal === undefined ? undefined : { providerId, refusal };
};

const canonicalize = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map((item) => canonicalize(item))
    : value !== null && typeof value === 'object'
      ? Object.fromEntries(
          Object.entries(value)
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(([key, child]) => [key, canonicalize(child)]),
        )
      : typeof value === 'bigint'
        ? value.toString()
        : value;

/* Ponytail: the bounded `error.type` a refusal site attached to the error it throws, so the
 * one catch around admission and dispatch records each failed call exactly once. */
// oxlint-disable-next-line typescript/no-restricted-types -- WeakMap keys are thrown objects
const failureTypes = new WeakMap<object, string>();
const classified = <E extends Error>(error: E, errorType: string): E => {
  failureTypes.set(error, errorType);
  return error;
};
/** Bounded `error.type` of a supplier refusal; `upstream_4xx` stays caller-side, a key refusal is `upstream_auth`. */
const upstreamErrorType = (status: number): string =>
  status === 401 || status === 403
    ? 'upstream_auth'
    : status === 429
      ? 'upstream_429'
      : status >= 500
        ? 'upstream_5xx'
        : 'upstream_4xx';
/** Bounded `error.type` of a stream that ended without final usage. */
const streamErrorType = (reason: string | undefined): string =>
  reason === 'client_abort'
    ? 'aborted'
    : reason === 'deadline'
      ? 'timeout'
      : reason === 'authorized_exhausted' || reason === 'malformed_response' || reason === 'service_restart'
        ? reason
        : 'incomplete';
const fundedRouteIds = new Set<string>(billableModelRouteIds);

const genAiAttributes = (
  qualification: QualifiedBillableInvocation,
): Record<'gen_ai.request.model' | 'gen_ai.provider.name' | 'tau.surface', string> => ({
  'gen_ai.request.model': qualification.modelId,
  'gen_ai.provider.name': qualification.providerId,
  'tau.surface': qualification.surface,
});

/** Owns one funded model invocation from qualified admission through one terminal mutation. */
@Injectable()
export class BillableModelInvocationService {
  private readonly logger = new Logger(BillableModelInvocationService.name);
  /** Invocations whose admission duration is already recorded, so each records exactly one exit. */
  // oxlint-disable-next-line typescript/no-restricted-types -- WeakSet keys are per-invocation intents
  private readonly admissionRecorded = new WeakSet<object>();
  /** Turn labels and first-token time per dispatched operation, read once at settlement. */
  // oxlint-disable-next-line typescript/no-restricted-types -- WeakMap keys are operation rows
  private readonly turnSteps = new WeakMap<object, TurnStepObservation>();

  public constructor(
    @Inject(CreditLedgerService) private readonly ledger: CreditLedgerService,
    @Inject(billableModelQualificationResolverKey)
    private readonly resolver: BillableModelQualificationResolver,
    private readonly config: ConfigService,
    // oxlint-disable-next-line new-cap -- NestJS parameter decorators are invoked without new
    @Optional() private readonly metrics?: MetricsService,
    // oxlint-disable-next-line new-cap -- NestJS parameter decorators are invoked without new
    @Optional() private readonly shutdown?: ShutdownService,
    // oxlint-disable-next-line new-cap -- NestJS parameter decorators are invoked without new
    @Optional()
    @Inject(invocationEvidenceRecorderToken)
    private readonly evidenceRecorder?: InvocationEvidenceRecorder<ObservedSettlement>,
  ) {}

  public async invoke(suppliedIntent: BillableInvocationIntent): Promise<BillableInvocationResult> {
    try {
      return await this.invokeBound(suppliedIntent);
    } catch (error) {
      if (isBillingAccountClosed(error)) {
        throw isBillingAccountRestricted(error) ? billingAccountRestrictedError() : billingAccountClosedError();
      }
      if (isBillingAdmissionInvalid(error)) {
        // A request field billing cannot record is the request's fault, answered before any dispatch.
        throw new LlmGatewayError(
          HttpStatus.BAD_REQUEST,
          'INVALID_REQUEST',
          'The request carries a field Tau billing cannot record.',
        );
      }
      throw error;
    }
  }

  private async invokeBound(suppliedIntent: BillableInvocationIntent): Promise<BillableInvocationResult> {
    const startedAt = performance.now();
    const inlineImageBytes = assertRequestBound(suppliedIntent.body);
    /* Chat performance WP-14 step 6: the body is the caller's freshly parsed request (the gateway's Fastify body,
     * the chat helper's `JSON.parse`), handed over and never read again by it, so it is used in place. The deep
     * copy it used to get was a second graph of a body that can reach 32 MB. */
    const intent = {
      ...suppliedIntent,
      priceHeaders: { ...suppliedIntent.priceHeaders },
    };
    /* WP-15 step 6 (O-6): the chat's previous settled step is read beside the attempt lookup, not after it. A failed
     * read only loses the tighter hold: the byte bound is still a proved bound. */
    const [existing, previous] = await Promise.all([this.operation(intent), this.previousSettledInput(intent)]);
    if (existing) {
      const requestDigest = this.requestDigest(intent, existing);
      assertMatchingRequestDigest(existing.requestDigest, requestDigest);
      intent.onAdmitted?.(recordedBillingId(creditOperationIdSchema, existing.id));
      return {
        state: existing.customerState === 'pending' ? 'pending' : 'terminal',
        operationId: recordedBillingId(creditOperationIdSchema, existing.id),
      };
    }
    let resolved: QualifiedBillableInvocation;
    try {
      resolved = this.resolver.resolve(
        {
          environment: intent.environment,
          surface: intent.surface,
          attempt: intent.attempt,
          providerWire: intent.providerWire,
          body: intent.body,
          priceHeaders: intent.priceHeaders,
          activity: intent.activity,
          ...(intent.projectHint === undefined ? {} : { projectHint: intent.projectHint }),
          ...(intent.chatHint === undefined ? {} : { chatHint: intent.chatHint }),
        },
        previous,
      );
    } catch (error) {
      this.recordUnqualified(intent, startedAt, error);
      throw error;
    }
    this.metrics?.llmGatewayInlineImageBytes.record(inlineImageBytes, {
      'gen_ai.provider.name': gatewayProviderLabel(resolved.providerId),
    });
    try {
      return await this.admitAndDispatch(intent, resolved, startedAt);
    } catch (error) {
      this.recordAdmission(
        intent,
        resolved,
        startedAt,
        intent.signal.aborted ? 'cancelled' : error instanceof LlmGatewayError ? 'refused' : 'error',
      );
      this.recordOperationDuration(
        resolved,
        startedAt,
        (typeof error === 'object' && error !== null ? failureTypes.get(error) : undefined) ??
          (intent.signal.aborted ? 'aborted' : error instanceof LlmGatewayError ? 'refused' : 'internal'),
      );
      throw error;
    }
  }

  private async admitAndDispatch(
    intent: BillableInvocationIntent,
    resolved: QualifiedBillableInvocation,
    startedAt: number,
  ): Promise<BillableInvocationResult> {
    let qualification = resolved;
    const selectedCount = qualification.inputCount;
    let countSignal: AbortSignal | undefined;
    if (selectedCount !== undefined && !selectedCount.capability) {
      throw new LlmGatewayError(
        HttpStatus.SERVICE_UNAVAILABLE,
        'PROVIDER_UNAVAILABLE',
        'Exact input count is not qualified.',
      );
    }
    await this.ledger.issueCurrentPromotion({
      environment: intent.environment,
      authUserId: intent.authUserId,
      replica: qualification.replica,
    });
    let recoveryAttempted = false;
    let executionDeadline: Date | undefined;
    if (selectedCount !== undefined) {
      try {
        intent.signal.throwIfAborted();
        const eligibilityInput = {
          environment: intent.environment,
          authUserId: intent.authUserId,
          activity: intent.activity,
          sku: qualification.sku,
          replica: qualification.replica,
          executionTimeout: qualification.invocation.executionTimeout,
          minimumOutput: qualification.maximumQuantities.find((meter) => meter.dimension === 'output')!.quantity,
        };
        let eligible = await this.ledger.inputCountEligibility(eligibilityInput);
        if (eligible.status === 'denied' && eligible.reason === 'concurrency_unavailable') {
          recoveryAttempted = true;
          await this.recoverCapacity(intent);
          eligible = await this.ledger.inputCountEligibility(eligibilityInput);
        }
        if (eligible.status === 'denied') {
          if (eligible.reason === 'insufficient_credit') {
            await this.ledger.recordFundedWorkDenial({
              environment: intent.environment,
              authUserId: intent.authUserId,
              attemptKey: intent.attempt.key,
              requestDigest: this.requestDigest(intent, qualification),
            });
          }
          throw classified(this.denial(eligible, intent, qualification.routeId), eligible.reason);
        }
        executionDeadline = eligible.executionDeadline;
        countSignal = AbortSignal.any([intent.signal, AbortSignal.timeout(eligible.remaining)]);
        const maximumInput = qualification.invocation.jointInputMaximum;
        if (!maximumInput || !selectedCount.capability) {
          throw new Error('Counted input partition is unqualified');
        }
        const inputCount = await countBillableModelInput({
          body: qualification.normalizedRequest.body,
          maximumInput: BigInt(maximumInput.quantity),
          capability: selectedCount.capability,
          environment: intent.environment,
          signal: countSignal,
        });
        countSignal.throwIfAborted();
        // The tariff is pinned again from the count, so a long-context sibling the byte bound reached is dropped.
        const counted = qualification.withInputMaximum(BigInt(inputCount.inputTokens));
        qualification = {
          ...counted,
          invocation: {
            ...counted.invocation,
            inputCount,
            holdBasis: 'count',
          },
        };
      } catch (error) {
        if (error instanceof LlmGatewayError) {
          throw error;
        }
        /* The count is a refinement, not a precondition: the byte bound is already a proved finite
         * bound, so a counter timeout, rate limit or schema drift proceeds on the un-counted
         * qualification rather than taking every route that selected counting off the air. The
         * ruling it must not break is the other direction — never a larger bound after a count
         * succeeded — and `qualification` is still the byte-bound one here. */
        this.logger.warn(
          `Exact input count unavailable for ${qualification.routeId}; admitting at the byte bound: ${errorDiagnostic(error)}`,
        );
        countSignal = undefined;
        executionDeadline = undefined;
      }
    }
    const requestDigest = this.requestDigest(intent, qualification);
    const admissionInput: QualifiedAdmissionInput = {
      environment: intent.environment,
      authUserId: intent.authUserId,
      surface: intent.surface,
      attemptKey: intent.attempt.key,
      requestDigest,
      requestKeyVersion,
      category: 'llm',
      ...(executionDeadline === undefined ? {} : { executionDeadline }),
      modelId: qualification.modelId,
      modelDisplayName: qualification.modelDisplayName,
      providerId: qualification.providerId,
      ...(intent.projectHint === undefined ? {} : { projectHint: intent.projectHint }),
      ...(intent.chatHint === undefined ? {} : { chatHint: intent.chatHint }),
      activity: intent.activity,
      sku: qualification.sku,
      maximumQuantities: qualification.maximumQuantities,
      replica: qualification.replica,
      invocation: {
        ...qualification.invocation,
        supplierRates: qualification.invocation.supplierRates.map((rate) => ({
          ...rate,
        })),
      },
    };
    // A caller that already left must not place a hold that only the recovery sweep releases.
    intent.signal.throwIfAborted();
    // WP-14 (`AtomicAdmit`): the hold, the row and the dispatch intent commit together.
    let admission = await this.ledger.admitOperation(admissionInput, { recordIntent: true });
    if (admission.status === 'denied' && admission.reason === 'concurrency_unavailable' && !recoveryAttempted) {
      await this.recoverCapacity(intent);
      intent.signal.throwIfAborted();
      admission = await this.ledger.admitOperation(admissionInput, { recordIntent: true });
    }
    if (admission.status === 'denied') {
      throw classified(this.denial(admission, intent, qualification.routeId), admission.reason);
    }
    if (admission.status === 'replay') {
      this.recordAdmission(intent, qualification, startedAt, 'replayed');
      intent.onAdmitted?.(admission.operationId);
      return {
        state: admission.customerState === 'pending' ? 'pending' : 'terminal',
        operationId: admission.operationId,
      };
    }
    const { dispatch: recorded } = admission;
    const row = recorded?.operation ?? (await this.operation(intent));
    if (!row || row.id !== admission.operationId || row.requestDigest !== requestDigest) {
      throw new Error('Admitted model invocation identity is unavailable');
    }
    intent.onAdmitted?.(recordedBillingId(creditOperationIdSchema, row.id));
    if (intent.signal.aborted || countSignal?.aborted) {
      if (intent.signal.aborted) {
        await this.ledger.recordCancellation({
          operationId: recordedBillingId(creditOperationIdSchema, row.id),
          accountId: recordedBillingId(billingSubjectIdSchema, row.accountId),
          requestDigest,
        });
      }
      if (recorded !== undefined) {
        /* `ApiAbortCheck`: the intent is already recorded, so the step ends here at zero instead of waiting for the
           sweep's grace. Nothing was sent to the supplier. */
        await this.finishUnanswered(
          qualification,
          row,
          admission.generation,
          qualification.adapter
            .createEvidenceCollector(qualification)
            .failed(intent.signal.aborted ? 'client_abort' : 'deadline'),
        );
      }
      this.recordAdmission(intent, qualification, startedAt, 'cancelled');
      return {
        state: recorded === undefined ? 'pending' : 'terminal',
        operationId: recordedBillingId(creditOperationIdSchema, row.id),
      };
    }
    if (
      recorded === undefined &&
      !(await this.ledger.markDispatchIntent(recordedBillingId(creditOperationIdSchema, row.id), admission.generation))
    ) {
      this.recordAdmission(intent, qualification, startedAt, 'held');
      return { state: 'pending', operationId: recordedBillingId(creditOperationIdSchema, row.id) };
    }
    return this.dispatch(intent, qualification, row, admission.generation, startedAt, countSignal);
  }

  // eslint-disable-next-line max-params-no-constructor/max-params-no-constructor -- one immutable invocation checkpoint
  private async dispatch(
    intent: BillableInvocationIntent,
    qualification: QualifiedBillableInvocation,
    row: InvocationRow,
    generation: bigint,
    startedAt: number,
    countSignal?: AbortSignal,
  ): Promise<BillableInvocationResult> {
    /* `ApiDispatch` fences on the row as the database sees it at send time, not as the admission saw it: a process
       paused between the commit and this line may find the operation recovered, cancelled or past due. */
    const remaining = await this.ledger.getDispatchTimeRemaining(
      recordedBillingId(creditOperationIdSchema, row.id),
      generation,
    );
    if (remaining <= 0) {
      this.recordAdmission(intent, qualification, startedAt, 'held');
      return { state: 'pending', operationId: recordedBillingId(creditOperationIdSchema, row.id) };
    }
    const deadline = AbortSignal.timeout(
      Math.max(1, Math.min(2_147_483_647, qualification.invocation.executionTimeout, remaining)),
    );
    const signal = AbortSignal.any([intent.signal, deadline, ...(countSignal === undefined ? [] : [countSignal])]);
    const collector = qualification.adapter.createEvidenceCollector(qualification);
    const recordCancellation = async (): Promise<void> => {
      try {
        await this.ledger.recordCancellation({
          operationId: recordedBillingId(creditOperationIdSchema, row.id),
          accountId: recordedBillingId(billingSubjectIdSchema, row.accountId),
          requestDigest: row.requestDigest,
        });
      } catch (error) {
        this.logger.error('Failed to retain invocation cancellation', error);
      }
    };
    intent.signal.addEventListener('abort', recordCancellation, { once: true });
    let response: Response;
    const dispatchedAt = performance.now();
    this.recordAdmission(intent, qualification, startedAt, 'dispatched');
    this.turnSteps.set(row, { turn: intent.turn });
    try {
      response = await qualification.adapter.executeOnce({
        qualification,
        signal,
      });
    } catch (error) {
      this.logger.warn({ err: error, operationId: row.id }, 'The model provider request failed before any response');
      intent.signal.removeEventListener('abort', recordCancellation);
      await this.finishUnanswered(
        qualification,
        row,
        generation,
        collector.failed(signal.aborted ? (intent.signal.aborted ? 'client_abort' : 'deadline') : 'malformed_response'),
      );
      throw classified(
        new LlmGatewayError(
          HttpStatus.SERVICE_UNAVAILABLE,
          'PROVIDER_UNAVAILABLE',
          'The model provider is unavailable.',
        ),
        signal.aborted ? (intent.signal.aborted ? 'aborted' : 'timeout') : 'upstream_unreachable',
      );
    }
    if (!response.ok || !response.body) {
      intent.signal.removeEventListener('abort', recordCancellation);
      const evidence = collector.failed(response.ok ? 'malformed_response' : 'provider_rejected');
      // One bounded read of the refused body: enough to classify it and to log it, never forwarded.
      const { body, loggedBody } = response.ok
        ? { body: undefined, loggedBody: undefined }
        : await readUpstreamRefusal(response);
      this.logger.warn(
        {
          providerId: qualification.providerId,
          routeId: qualification.routeId,
          modelId: qualification.modelId,
          upstreamStatus: response.status,
          upstreamBody: loggedBody,
          operationId: row.id,
        },
        'Upstream model provider refused the request',
      );
      if (response.ok && response.body) {
        await response.body.cancel();
      }
      await this.finish(qualification, row, generation, evidence);
      // Settled as provider_rejected above, released at zero: the customer is charged nothing for it.
      const recognized = providerAccountRefusal(qualification.providerId, body);
      if (recognized) {
        throw classified(
          this.providerAccountExhausted(intent, recognized.providerId, recognized.refusal),
          'provider_account_exhausted',
        );
      }
      /* F-11: the upstream key is always Tau's here, so a 401/403 is Tau's supplier account
         failing, never the caller's request. The supplier's sentence stays in the log above. The
         customer gets the same answer as an exhausted supplier account: this supplier's models are
         unavailable and resuming cannot change that, so the code is the one the host never retries. */
      if (response.status === 401 || response.status === 403) {
        this.metrics?.billingProviderAccountRefusals.add(1, {
          'deployment.environment': intent.environment,
          providerId: qualification.providerId,
          reason: 'credential_rejected',
        });
        if (isGatewayProviderId(qualification.providerId)) {
          throw classified(
            this.providerAccountRefused(qualification.providerId, 'credential_rejected'),
            upstreamErrorType(response.status),
          );
        }
      }
      const retryAfterSeconds = upstreamRetryAfterSeconds(response.headers, body);
      const classification = classifyUpstreamRefusal({
        status: response.status,
        accountOwner: 'tau',
        body,
        ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
      });
      // Tau owns the key here, so the supplier's own sentence never leaves the API.
      const message = cloudUpstreamRefusalMessage({
        type: classification.type,
        status: response.status,
        contextWindowExceeded: isContextWindowRefusal(body),
      });
      throw classified(
        new LlmGatewayError(classification.status, classification.type, message, classification.details),
        response.ok ? 'malformed_response' : upstreamErrorType(response.status),
      );
    }
    // The supplier answered: the operation is in flight, not abandoned. Losing this
    // transition to recovery never abandons a response that is already being charged.
    // WP-14 (`LateAccept`): the first bytes are relayed without waiting for it, and a finish that commits first
    // leaves it a no-op (its update requires a pending, intent-recorded row).
    this.markAccepted(row.id, generation);
    const observed = this.observedBody(
      response.body,
      collector,
      qualification,
      row,
      generation,
      intent,
      recordCancellation,
      signal,
      { startedAt, dispatchedAt },
    );
    const relayed = isGatewayProviderId(qualification.providerId)
      ? observed.body.pipeThrough(
          createProviderAccountFrameFilter({
            providerId: qualification.providerId,
            accountOwner: 'tau',
            onRefusal: (refusal) => {
              this.recordProviderAccountExhausted(intent, qualification.providerId, refusal);
            },
            onTerminalFailure: (failure) => {
              this.recordProviderStreamFailure(intent, qualification, failure);
            },
          }),
        )
      : observed.body;
    return {
      state: 'streaming',
      operationId: recordedBillingId(creditOperationIdSchema, row.id),
      response: new Response(relayed, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      }),
      completion: observed.completion,
    };
  }

  // eslint-disable-next-line max-params-no-constructor/max-params-no-constructor -- one immutable invocation checkpoint
  private observedBody(
    upstream: ReadableStream<Uint8Array<ArrayBuffer>>,
    collector: BillableInvocationEvidenceCollector,
    qualification: QualifiedBillableInvocation,
    row: InvocationRow,
    generation: bigint,
    intent: BillableInvocationIntent,
    recordCancellation: () => void,
    signal: AbortSignal,
    { startedAt, dispatchedAt }: { readonly startedAt: number; readonly dispatchedAt: number },
  ): {
    body: ReadableStream<Uint8Array<ArrayBuffer>>;
    completion: Promise<void>;
  } {
    const reader = upstream.getReader();
    const projection = qualification.adapter.createClientProjection?.(qualification);
    const requestBody = qualification.normalizedRequest.body;
    const streaming =
      typeof requestBody === 'object' && requestBody !== null && 'stream' in requestBody && requestBody.stream === true;
    let bytes = 0;
    let projectedBytes = 0;
    let done = false;
    let resolveCompletion!: () => void;
    let rejectCompletion!: (reason: unknown) => void;
    const completion = new Promise<void>((resolve, reject) => {
      resolveCompletion = resolve;
      rejectCompletion = reject;
    });
    const finish = async (evidence: TerminalEvidence): Promise<void> => {
      if (done) {
        return;
      }
      done = true;
      intent.signal.removeEventListener('abort', recordCancellation);
      this.recordOperationDuration(
        qualification,
        startedAt,
        evidence.kind === 'final_usage' ? '' : streamErrorType(evidence.normalizationEvidence?.terminalReason),
      );
      try {
        await this.finish(qualification, row, generation, evidence);
        resolveCompletion();
      } catch (error) {
        rejectCompletion(error);
      }
    };
    let cancelled = false;
    type Controller = ReadableStreamDefaultController<Uint8Array<ArrayBuffer>>;
    const relay = (controller: Controller, parts: Iterable<Uint8Array<ArrayBuffer>>): void => {
      for (const projected of parts) {
        projectedBytes += projected.byteLength;
        if (projectedBytes > qualification.maximumResponseBytes) {
          throw new Error('Projected response exceeded its qualified byte limit');
        }
        controller.enqueue(projected);
      }
    };
    /** Observes one supplier read; resolves false once the stream has nothing more to observe. */
    const observeNext = async (controller: Controller): Promise<boolean> => {
      const part = await reader.read();
      if (cancelled) {
        // The client's cancel owns this stream's settlement now.
        return false;
      }
      if (part.done) {
        relay(controller, projection?.complete() ?? []);
        controller.close();
        await finish(collector.complete());
        return false;
      }
      if (bytes === 0 && part.value.byteLength > 0 && streaming) {
        // From the supplier request, not invocation entry: admission is not model responsiveness.
        const timeToFirstToken = (performance.now() - dispatchedAt) / 1000;
        this.metrics?.genAiTimeToFirstToken.record(timeToFirstToken, genAiAttributes(qualification));
        const observation = this.turnSteps.get(row);
        if (observation) {
          observation.timeToFirstTokenSeconds = timeToFirstToken;
        }
      }
      bytes += part.value.byteLength;
      if (bytes > qualification.maximumResponseBytes) {
        /* The authorized ceiling, measured in response bytes (R8). An output token can never
         * be carried in fewer bytes than it costs, and the qualification sizes this limit from
         * the same authorized output maximum the supplier tariff is priced over, so a stream
         * past it can no longer be priced inside its authorization: cut it upstream and settle
         * at the authorization rather than absorbing a real supplier spend at zero charge.
         * Ponytail: one integer compare per chunk. A per-chunk cost projection over the pinned
         * rates is the same test — the input term is identical on both sides and cancels — and
         * no byte-derived token bound is tighter without decoding every chunk. */
        await reader.cancel('authorized_exhausted');
        controller.error(new Error('Provider response reached its authorized ceiling'));
        // The bytes the cut observed are the only measurement of the ceiling's own
        // bytes-per-output-token constant; the ledger reads them onto the operator's case.
        const exhausted = collector.failed('authorized_exhausted');
        await finish(
          exhausted.normalizationEvidence === undefined
            ? exhausted
            : {
                ...exhausted,
                normalizationEvidence: {
                  ...exhausted.normalizationEvidence,
                  fields: { ...exhausted.normalizationEvidence.fields, responseBytes: bytes.toString() },
                },
              },
        );
        return false;
      }
      collector.accept(part.value);
      relay(controller, projection?.accept(part.value) ?? [part.value]);
      return true;
    };
    /* Observation follows the supplier's stream, not the client's demand. A pull-driven relay
     * only sees what the client reads, so a client that took every answer frame and left before
     * the usage frame was pulled settled as a cancelled turn at zero charge while the supplier
     * had already been paid for the whole generation. Reading ahead of the client is bounded by
     * the same maximumResponseBytes the ceiling above enforces, and the client's own cancel still
     * cuts the supplier connection; the relay's queue merely holds what the client has not yet
     * read. Settlement therefore trails supplier completion, never client consumption. */
    const observe = async (controller: Controller): Promise<void> => {
      try {
        // oxlint-disable-next-line no-await-in-loop -- one supplier chunk at a time, in arrival order
        while (await observeNext(controller)) {
          // Each step either relays one chunk or ends the observation.
        }
      } catch (error) {
        if (cancelled) {
          return;
        }
        controller.error(error);
        await finish(
          collector.failed(intent.signal.aborted ? 'client_abort' : signal.aborted ? 'deadline' : 'malformed_response'),
        );
      }
    };
    const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
      start: (controller) => {
        // Detached on purpose: awaiting it here would hold every read until the supplier finished.
        void observe(controller);
      },
      cancel: async () => {
        cancelled = true;
        await reader.cancel('client_abort');
        if (!done) {
          // A turn the supplier already finished has settled; a late cancel is not a cancellation.
          await this.ledger.recordCancellation({
            operationId: recordedBillingId(creditOperationIdSchema, row.id),
            accountId: recordedBillingId(billingSubjectIdSchema, row.accountId),
            requestDigest: row.requestDigest,
          });
        }
        await finish(collector.failed('client_abort'));
      },
    });
    return { body, completion };
  }

  /**
   * Settles a step whose supplier request got no response. The caller answers its refusal either way: a step that
   * cannot be settled here (the sweep claimed it at its deadline, so this generation is stale, or the ledger did
   * not answer) stays pending and is recovery's, as it was before this path settled anything.
   */
  /**
   * Records the supplier's acceptance off the response path, held open against a stop.
   *
   * @param operationId - The operation.
   * @param generation - The generation that dispatched it.
   */
  private markAccepted(operationId: string, generation: bigint): void {
    const work = (async (): Promise<void> => {
      try {
        await this.ledger.markDispatchAccepted(recordedBillingId(creditOperationIdSchema, operationId), generation);
      } catch (error) {
        this.logger.warn({ err: error, operationId }, 'Failed to record the supplier acceptance; recovery reads it');
      }
    })();
    this.shutdown?.track(work);
  }

  // eslint-disable-next-line max-params-no-constructor/max-params-no-constructor -- one immutable invocation checkpoint
  private async finishUnanswered(
    qualification: QualifiedBillableInvocation,
    row: InvocationRow,
    generation: bigint,
    observed: TerminalEvidence,
  ): Promise<void> {
    try {
      await this.finish(qualification, row, generation, observed);
    } catch (error) {
      this.logger.error(
        { err: error, operationId: row.id },
        'Failed to settle a step whose provider request failed; recovery resolves it',
      );
    }
  }

  // eslint-disable-next-line max-params-no-constructor/max-params-no-constructor -- one immutable invocation checkpoint
  private async finish(
    qualification: QualifiedBillableInvocation,
    row: InvocationRow,
    generation: bigint,
    observed: TerminalEvidence,
  ): Promise<void> {
    /* Every end this method is handed is final for the supplier stream: it completed, it failed, it
     * was cut (by the client, a stop, the deadline or the authorized ceiling), or the request never
     * got a response. Nothing can observe that stream again, so nothing further can ever price the
     * step, and it is terminalized here whatever its kind. An end with no complete usage was once
     * left pending "so late evidence can arrive": none can, recovery only re-reads the evidence
     * stored below and reaches the same absorbed receipt, but not before `due_at` plus its grace,
     * and the host's retry of a lost reply, a Resume and the chat's next message all ask about
     * this attempt before they start. A supplier that dropped a reply 30 s into a request left the
     * run drawn as working for the rest of ten minutes (launch audit D-2; `SupplierCutSettled` in
     * GatewayInvocation.tla). Only a process that dies before reaching here leaves a row to recovery.
     *
     * A stream the process cut because it is stopping (a deploy) keeps its own label, and a person
     * who leaves during the stop is counted the same way. */
    const cutByStop = observed.kind === 'absorbed_unknown' && this.shutdown?.signal.aborted === true;
    const evidence: TerminalEvidence = cutByStop
      ? {
          ...observed,
          executionStatus: 'cancelled',
          normalizationEvidence: {
            ...(observed.normalizationEvidence ?? { version: 'service-restart-v1', fields: {} }),
            terminalReason: 'service_restart',
          },
        }
      : observed;
    await this.ledger.recordInvocationEvidence({
      operationId: recordedBillingId(creditOperationIdSchema, row.id),
      accountId: recordedBillingId(billingSubjectIdSchema, row.accountId),
      requestDigest: row.requestDigest,
      evidence,
    });
    const terminalReason = evidence.normalizationEvidence?.terminalReason;
    this.metrics?.billingFundedOperationTerminals.add(1, {
      'deployment.environment': row.environment,
      'tau.billing.capacity_pool': classifyFundedLlmCapacity(row.activity).pool,
      'tau.billing.terminal.kind': evidence.kind,
      'tau.billing.terminal.incomplete_reason':
        terminalReason === 'max_output_tokens' ||
        terminalReason === 'content_filter' ||
        terminalReason === 'service_restart'
          ? terminalReason
          : terminalReason === undefined
            ? 'none'
            : 'other',
    });
    let receipt: Awaited<ReturnType<CreditLedgerService['terminalizeOperation']>>;
    try {
      receipt = await this.ledger.terminalizeOperation({
        operationId: recordedBillingId(creditOperationIdSchema, row.id),
        accountId: recordedBillingId(billingSubjectIdSchema, row.accountId),
        requestDigest: row.requestDigest,
        expectedGeneration: generation,
        evidence,
        resolvedAt: new Date(),
      });
    } catch (error) {
      /* A step cut at its deadline races the recovery sweep, which claims the row at the same due time. A sweep that
       * won settles it from the evidence recorded above, to the receipt this call would have written: an expected
       * outcome, not a failed settlement. */
      if (!(error instanceof StaleCreditOperationGenerationError)) {
        throw error;
      }
      this.turnSteps.delete(row);
      this.logger.log({ operationId: row.id }, 'Recovery settled the step before its live finish');
      return;
    }
    recordSettledGenAiUsage(
      this.metrics,
      { ...genAiAttributes(qualification), 'tau.activity': row.activity },
      evidence,
      receipt,
      row.environment,
    );
    const observation = this.turnSteps.get(row);
    this.turnSteps.delete(row);
    recordTurnStepCache(this.metrics, {
      providerId: qualification.providerId,
      turn: observation?.turn,
      evidence,
      timeToFirstTokenSeconds: observation?.timeToFirstTokenSeconds,
    });
    this.evidenceRecorder?.recordSettlement({
      operation: row,
      receipt,
      normalization: evidence.normalizationEvidence?.version,
    });
  }

  /**
   * Records a call the resolver refused before admission, which has no qualification to label it.
   * Only a funded route's own provider and model become labels; any other requested id is `other`,
   * so a caller cannot widen the series. A funded route refused here is logged, because the host
   * builds that request and a refusal of it is usually a Tau contract fault.
   */
  private recordUnqualified(intent: BillableInvocationIntent, startedAt: number, error: unknown): void {
    const requested: unknown =
      typeof intent.body === 'object' && intent.body !== null ? Reflect.get(intent.body, 'model') : undefined;
    const routeId =
      typeof requested === 'string' && fundedRouteIds.has(requested) ? modelRouteIdSchema.parse(requested) : undefined;
    const identity = routeId === undefined ? undefined : supplierIdentityForRoute(routeId);
    const providerId = gatewayProviderLabel(identity?.providerId ?? 'other');
    const refused = error instanceof LlmGatewayError;
    this.recordAdmission(intent, { providerId, surface: intent.surface }, startedAt, refused ? 'refused' : 'error');
    this.metrics?.genAiOperationDuration.record((performance.now() - startedAt) / 1000, {
      ...(identity === undefined ? {} : { 'gen_ai.request.model': identity.modelId }),
      'gen_ai.provider.name': providerId,
      'tau.surface': intent.surface,
      'error.type': refused ? 'refused' : 'internal',
    });
    if (routeId !== undefined) {
      this.logger.warn(
        `Funded route ${routeId} refused before admission: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /**
   * Records how long one funded call spent in admission, once, on whichever exit it took: the
   * supplier request (`dispatched`) or the answer given instead. An idempotent repeat of an attempt
   * the ledger already holds returns before qualification and is not admission work, so it is not
   * recorded.
   */
  // eslint-disable-next-line max-params-no-constructor/max-params-no-constructor -- one admission exit
  private recordAdmission(
    intent: BillableInvocationIntent,
    qualification: Pick<QualifiedBillableInvocation, 'providerId' | 'surface'>,
    startedAt: number,
    outcome: AdmissionOutcome,
  ): void {
    if (this.admissionRecorded.has(intent)) {
      return;
    }
    this.admissionRecorded.add(intent);
    this.metrics?.llmGatewayAdmissionDuration.record((performance.now() - startedAt) / 1000, {
      'gen_ai.provider.name': gatewayProviderLabel(qualification.providerId),
      'tau.surface': qualification.surface,
      outcome,
    });
  }

  /**
   * Records one funded call's end-to-end latency from invocation entry, so it includes billing
   * admission (unlike time to first token, which starts at the supplier request). `errorType` is
   * empty on success, which the `llm-error-rate` alert excludes with `error_type!=""`.
   */
  private recordOperationDuration(
    qualification: QualifiedBillableInvocation,
    startedAt: number,
    errorType: string,
  ): void {
    this.metrics?.genAiOperationDuration.record((performance.now() - startedAt) / 1000, {
      ...genAiAttributes(qualification),
      'error.type': errorType,
    });
  }

  private async previousSettledInput(intent: BillableInvocationIntent): Promise<PreviousSettledInput | undefined> {
    if (intent.chatHint === undefined) {
      return undefined;
    }
    try {
      return await this.ledger.previousSettledInput({
        environment: intent.environment,
        authUserId: intent.authUserId,
        chatHint: intent.chatHint,
      });
    } catch (error) {
      this.logger.warn({ err: error }, 'Previous settled step unavailable; holding at the byte bound');
      return undefined;
    }
  }

  private async operation(intent: BillableInvocationIntent): ReturnType<CreditLedgerService['getOperationForAttempt']> {
    return this.ledger.getOperationForAttempt({
      environment: intent.environment,
      authUserId: intent.authUserId,
      surface: intent.surface,
      attemptKey: intent.attempt.key,
    });
  }

  private requestDigest(intent: BillableInvocationIntent, pins: QualifiedBillableInvocation | InvocationRow): string {
    const secret = this.config.get<string>('BILLING_REQUEST_DIGEST_SECRET');
    if (!secret || secret.length < 32) {
      throw new Error('BILLING_REQUEST_DIGEST_SECRET is required');
    }
    const canonical = canonicalize({
      owner: intent.authUserId,
      surface: intent.surface,
      attempt: intent.attempt,
      providerWire: intent.providerWire,
      body: intent.body,
      priceHeaders: intent.priceHeaders,
      activity: intent.activity,
      projectHint: intent.projectHint,
      chatHint: intent.chatHint,
      modelId: pins.modelId,
      sku: pins.sku,
      meterContractId: pins.meterContractId,
      maximumQuantities: pins.maximumQuantities,
      invocation: pins.invocation,
    });
    return `hmac-sha256:${createHmac('sha256', secret).update(JSON.stringify(canonical)).digest('hex')}`;
  }

  private async recoverCapacity(intent: BillableInvocationIntent): Promise<void> {
    const capacity = classifyFundedLlmCapacity(intent.activity);
    const attributes = {
      'deployment.environment': intent.environment,
      'tau.billing.capacity_pool': capacity.pool,
    } as const;
    this.metrics?.billingFundedOperationRecoveries.add(1, {
      ...attributes,
      'tau.billing.recovery.outcome': 'attempted',
    });
    let result;
    try {
      result = await this.ledger.recoverDueLlmOperationsForOwner({
        environment: intent.environment,
        authUserId: intent.authUserId,
        activity: intent.activity,
      });
    } catch {
      this.metrics?.billingFundedOperationRecoveries.add(1, {
        ...attributes,
        'tau.billing.recovery.outcome': 'failed',
      });
      this.metrics?.billingFundedOperationDenials.add(1, {
        ...attributes,
        'tau.billing.denial.reason': 'recovery_failed',
      });
      throw this.recoveryUnavailable();
    }
    if (result.claimed > 0) {
      this.metrics?.billingFundedOperationRecoveries.add(result.claimed, {
        ...attributes,
        'tau.billing.recovery.outcome': 'claimed',
      });
    }
    if (result.resolved > 0) {
      this.metrics?.billingFundedOperationRecoveries.add(result.resolved, {
        ...attributes,
        'tau.billing.recovery.outcome': 'resolved',
      });
    }
    if (result.failedOperationIds.length > 0) {
      this.metrics?.billingFundedOperationRecoveries.add(result.failedOperationIds.length, {
        ...attributes,
        'tau.billing.recovery.outcome': 'failed',
      });
      this.metrics?.billingFundedOperationDenials.add(1, {
        ...attributes,
        'tau.billing.denial.reason': 'recovery_failed',
      });
      throw this.recoveryUnavailable();
    }
    if (result.remainingDue > 0) {
      this.metrics?.billingFundedOperationDenials.add(1, {
        ...attributes,
        'tau.billing.denial.reason': 'recovery_in_progress',
      });
      throw this.recoveryUnavailable();
    }
  }

  /**
   * Records a recognised supplier-account refusal for Tau's operators. The
   * supplier's own sentence stays in the log, where only Tau reads it; the
   * customer only ever gets the opaque message.
   *
   * @param intent - The invocation whose supplier account refused.
   * @param providerId - The refusing supplier.
   * @param refusal - The provider's own code and sentence.
   */
  private recordProviderAccountExhausted(
    intent: BillableInvocationIntent,
    providerId: string,
    refusal: ProviderAccountRefusal,
  ): void {
    this.metrics?.billingProviderAccountRefusals.add(1, {
      'deployment.environment': intent.environment,
      providerId,
      reason: 'credit_exhausted',
    });
    this.logger.warn(
      `Supplier account exhausted on ${providerId} (${refusal.providerCode ?? 'no code'}) in ${intent.environment}: ${refusal.message}`,
    );
  }

  /**
   * Records a classified mid-stream provider failure — a quota cut, a rate limit,
   * any status-coded in-band error. The frame filter replaces those bytes with a
   * Tau frame, so without this line the funded path, the one where Tau pays for
   * the tokens, keeps no trace at all of why the turn ended (R6). The supplier's
   * sentence can quote the request it rejected, so only its length and digest
   * are logged, beside the code that classifies it.
   *
   * @param intent - The invocation whose stream failed.
   * @param qualification - The route the request took.
   * @param failure - What the terminal frame said about itself.
   */
  private recordProviderStreamFailure(
    intent: BillableInvocationIntent,
    qualification: QualifiedBillableInvocation,
    failure: ProviderTerminalFailure,
  ): void {
    this.logger.warn(
      `Provider stream failed on ${qualification.providerId} ${qualification.modelId} ` +
        `(${failure.code ?? failure.type ?? 'no code'}) in ${intent.environment}: ` +
        `${failure.message === undefined ? 'no message' : textMarker(failure.message)}`,
    );
  }

  private providerAccountExhausted(
    intent: BillableInvocationIntent,
    providerId: GatewayProviderId,
    refusal: ProviderAccountRefusal,
  ): LlmGatewayError {
    this.recordProviderAccountExhausted(intent, providerId, refusal);
    return this.providerAccountRefused(providerId, refusal.providerCode);
  }

  /** The one Cloud answer for a supplier account Tau cannot spend against, whatever the supplier's reason. */
  private providerAccountRefused(providerId: GatewayProviderId, providerCode: string | undefined): LlmGatewayError {
    return new LlmGatewayError(
      HttpStatus.SERVICE_UNAVAILABLE,
      'PROVIDER_ACCOUNT_EXHAUSTED',
      cloudProviderAccountMessage,
      {
        providerId,
        ...(providerCode === undefined ? {} : { providerCode }),
        accountOwner: 'tau',
      },
    );
  }

  private recoveryUnavailable(): LlmGatewayError {
    return new LlmGatewayError(
      HttpStatus.SERVICE_UNAVAILABLE,
      'BILLING_RECOVERY_UNAVAILABLE',
      'Tau is finalizing earlier funded work. Try again shortly.',
    );
  }

  /**
   * Turns a ledger refusal into the gateway error its clients parse.
   *
   * A credit refusal carries the shortfall the ledger measured so the client can
   * say how much is missing on which route, rather than a bare 402.
   *
   * @param denied - The ledger's refusal, with its shortfall when it has one.
   * @param intent - The refused invocation intent.
   * @param routeId - Catalog route the refusal applies to.
   * @returns The typed gateway error to throw.
   */
  private denial(denied: AdmissionDenied, intent: BillableInvocationIntent, routeId: ModelRouteId): LlmGatewayError {
    const { reason } = denied;
    if (reason === 'insufficient_credit' || reason === 'debt') {
      return new LlmGatewayError(
        HttpStatus.PAYMENT_REQUIRED,
        'INSUFFICIENT_CREDIT',
        'Insufficient Tau credit for this model request.',
        {
          requiredCreditAtoms: (denied.requiredCreditAtoms ?? 0n).toString(),
          availableCreditAtoms: (denied.availableCreditAtoms ?? 0n).toString(),
          routeId,
        },
      );
    }
    if (reason === 'attempt_voided') {
      this.metrics?.billingVoidedAdmissions.add(1, { 'deployment.environment': intent.environment });
      return new LlmGatewayError(
        HttpStatus.CONFLICT,
        'ATTEMPT_VOIDED',
        'This model request was abandoned by its client and will not run.',
      );
    }
    if (reason === 'route_paused') {
      const { pool } = classifyFundedLlmCapacity(intent.activity);
      this.metrics?.billingFundedOperationDenials.add(1, {
        'deployment.environment': intent.environment,
        'tau.billing.capacity_pool': pool,
        'tau.billing.denial.reason': 'operator_route_paused',
      });
      return modelRoutePausedError(routeId);
    }
    if (reason === 'route_rates_expired') {
      const { pool } = classifyFundedLlmCapacity(intent.activity);
      this.metrics?.billingFundedOperationDenials.add(1, {
        'deployment.environment': intent.environment,
        'tau.billing.capacity_pool': pool,
        'tau.billing.denial.reason': 'route_rates_expired',
      });
      return modelRouteRatesExpiredError(routeId);
    }
    if (reason === 'account_restricted') {
      return billingAccountRestrictedError();
    }
    if (reason === 'concurrency_unavailable') {
      const { pool } = classifyFundedLlmCapacity(intent.activity);
      this.metrics?.billingFundedOperationDenials.add(1, {
        'deployment.environment': intent.environment,
        'tau.billing.capacity_pool': pool,
        'tau.billing.denial.reason': 'genuine_saturation',
      });
      const helper = pool === 'helper';
      return new LlmGatewayError(
        HttpStatus.TOO_MANY_REQUESTS,
        helper ? 'FUNDED_HELPER_LIMIT' : 'FUNDED_OPERATION_LIMIT',
        helper ? 'Too many funded helper operations are active.' : 'Too many funded model operations are active.',
      );
    }
    /* A person reads this sentence on the card, so it says what they can do. The reason is the ledger's word for
     * operators: it travels in the details, which the client keeps for its debug view, and as the request's
     * `error.type`. */
    return new LlmGatewayError(
      HttpStatus.SERVICE_UNAVAILABLE,
      'PROVIDER_UNAVAILABLE',
      'Tau cannot start requests to this model right now. Try again shortly, or switch to another model.',
      { admissionDenial: reason },
    );
  }
}
