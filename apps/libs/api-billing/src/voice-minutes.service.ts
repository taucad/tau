import { createHmac } from 'node:crypto';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Environment } from '@taucad/api-core';
import { MetricsService } from '@taucad/api-observability/metrics';
import { billingSubjectIdSchema } from '@taucad/billing/billing-ids';
import type { BillingSubjectId } from '@taucad/billing/billing-ids';
import { recordedBillingId } from '@taucad/billing/recorded-billing-id';
import type { Recorded } from '@taucad/billing/recorded-billing-id';
import type { CreditOperationId } from '@taucad/project-core/credit-operation-id';
import type { UserId } from '@taucad/types/user-id';
import { qualifiedVoiceBlock } from '#billable-model-qualification.js';
import {
  CreditLedgerService,
  recordSettledGenAiUsage,
  StaleCreditOperationGenerationError,
} from '#credit-ledger.service.js';
import type { TerminalEvidence } from '#credit-ledger.types.js';
import { voiceSecondTier } from '#voice-meter.js';

const surface = 'voice';

/** Credit held for one block of a spoken conversation. */
export type VoiceHold = {
  readonly operationId: Recorded<CreditOperationId>;
  readonly accountId: Recorded<BillingSubjectId>;
  readonly requestDigest: string;
  readonly generation: bigint;
};

/** Holds and charges Tau credit for spoken conversations, a block at a time (`specs/voice-minutes`). */
@Injectable()
export class VoiceMinutesService {
  private readonly logger = new Logger(VoiceMinutesService.name);

  public constructor(
    @Inject(CreditLedgerService) private readonly ledger: CreditLedgerService,
    @Inject(ConfigService) private readonly config: ConfigService<Environment, true>,
    // oxlint-disable-next-line new-cap -- NestJS parameter decorators are invoked without new
    @Optional() private readonly metrics?: MetricsService,
  ) {}

  /**
   * Holds the credit of one block before it is talked.
   *
   * @param input - Who talks, the conversation, the block's number in it and its length.
   * @returns The hold, `credit` when the account cannot pay for the block, or `unavailable` for any other refusal.
   */
  public async hold(input: {
    readonly authUserId: UserId;
    readonly conversationKey: string;
    readonly block: number;
    readonly seconds: number;
  }): Promise<VoiceHold | 'credit' | 'unavailable'> {
    const environment = this.config.get('BILLING_ENVIRONMENT', { infer: true });
    const secret = this.config.get('BILLING_REQUEST_DIGEST_SECRET', { infer: true });
    if (environment === undefined || secret === undefined) {
      throw new Error('Voice minutes need BILLING_ENVIRONMENT and BILLING_REQUEST_DIGEST_SECRET');
    }
    const attemptKey = `${input.conversationKey}:${input.block}`;
    const qualified = qualifiedVoiceBlock(input.seconds);
    const digest = createHmac('sha256', secret)
      .update(JSON.stringify([surface, input.authUserId, attemptKey, qualified.sku, input.seconds]))
      .digest('hex');
    const admission = await this.ledger.admitOperation(
      {
        ...qualified,
        environment,
        authUserId: input.authUserId,
        surface,
        attemptKey,
        requestDigest: `hmac-sha256:${digest}`,
        requestKeyVersion: 1,
        category: 'llm',
        activity: 'other',
      },
      { recordIntent: true },
    );
    if (admission.status === 'denied') {
      if (admission.reason === 'insufficient_credit' || admission.reason === 'debt') {
        return 'credit';
      }
      this.logger.warn(`Voice block refused: ${admission.reason}`);
      return 'unavailable';
    }
    if (admission.status === 'replay' || admission.dispatch === undefined) {
      throw new Error('A voice block is held once');
    }
    const { operation } = admission.dispatch;
    return {
      operationId: admission.operationId,
      accountId: recordedBillingId(billingSubjectIdSchema, operation.accountId),
      requestDigest: operation.requestDigest,
      generation: admission.generation,
    };
  }

  /**
   * Charges a block for the seconds it was talked and gives the rest of its hold back.
   *
   * The evidence is stored first, so the recovery sweep charges the same when this process stops in between.
   *
   * @param hold - The block's hold.
   * @param seconds - Whole seconds talked, or `undefined` when the block never began, which costs nothing.
   */
  public async settle(hold: VoiceHold, seconds: number | undefined): Promise<void> {
    const { operationId, accountId, requestDigest, generation } = hold;
    const resolvedAt = new Date();
    const evidence: TerminalEvidence =
      seconds === undefined
        ? { kind: 'provider_rejected', executionStatus: 'rejected' }
        : {
            kind: 'final_usage',
            executionStatus: 'succeeded',
            usageOccurredAt: resolvedAt,
            meterItems: [{ dimension: 'output', tier: voiceSecondTier, quantity: BigInt(seconds) }],
          };
    await this.ledger.recordInvocationEvidence({ operationId, accountId, requestDigest, evidence });
    try {
      const receipt = await this.ledger.terminalizeOperation({
        operationId,
        accountId,
        requestDigest,
        expectedGeneration: generation,
        evidence,
        resolvedAt,
      });
      const { modelId, providerId } = qualifiedVoiceBlock(0);
      recordSettledGenAiUsage(
        this.metrics,
        {
          'gen_ai.request.model': modelId,
          'gen_ai.provider.name': providerId,
          'tau.surface': surface,
          'tau.activity': 'other',
        },
        evidence,
        receipt,
        this.config.get('BILLING_ENVIRONMENT', { infer: true }),
      );
    } catch (error) {
      // The sweep claimed the block at its deadline. It settles from the evidence stored above.
      if (!(error instanceof StaleCreditOperationGenerationError)) {
        throw error;
      }
    }
  }
}
