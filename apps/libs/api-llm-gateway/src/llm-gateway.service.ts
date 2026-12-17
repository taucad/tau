import { Readable } from 'node:stream';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import { HttpStatus, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import type { FinancialActivityKind } from '@taucad/billing';
import type { HostLabels, ModelInvocationService, ModelProviderWire, TurnTelemetry } from '#model-invocation.types.js';
import { modelInvocationServiceKey } from '#model-invocation.types.js';
import { ShutdownService } from '@taucad/api-lifecycle/shutdown';
import type { ModelAttemptId } from '@taucad/agent-host/wire';
import type { UserId } from '@taucad/types/user-id';

export type LlmGatewayRelayInput = {
  readonly provider: ModelProviderWire;
  readonly body: unknown;
  readonly principalId: UserId;
  readonly attemptId: ModelAttemptId;
  readonly reply: FastifyReply;
  readonly signal: AbortSignal;
  readonly anthropicVersion?: string;
  readonly anthropicBeta?: string;
  /** Best-effort attribution for the receipt; absent when the caller sent none. */
  readonly projectHint?: string;
  readonly chatHint?: string;
  /** What the caller asserted this turn is, validated at the header boundary. */
  readonly activity?: FinancialActivityKind;
  /** Turn-step telemetry labels, validated at the header boundary. */
  readonly turn?: TurnTelemetry;
  /** Host labels for the provider fact, validated at the header boundary. */
  readonly hostLabels?: HostLabels;
};

/** Relays one authenticated request through the shared funded invocation owner. */
@Injectable()
export class LlmGatewayService {
  private readonly logger = new Logger(LlmGatewayService.name);

  public constructor(
    @Inject(modelInvocationServiceKey) private readonly invocations: ModelInvocationService,
    // oxlint-disable-next-line new-cap -- NestJS decorator
    @Optional() private readonly shutdown: ShutdownService = new ShutdownService(),
  ) {}

  public async relay(input: LlmGatewayRelayInput): Promise<void> {
    const result = await this.invocations.invoke({
      authUserId: input.principalId,
      surface: 'gateway',
      attempt: { version: 1, key: input.attemptId },
      providerWire: input.provider,
      body: input.body,
      priceHeaders: {
        ...(input.anthropicVersion === undefined ? {} : { 'anthropic-version': input.anthropicVersion }),
        ...(input.anthropicBeta === undefined ? {} : { 'anthropic-beta': input.anthropicBeta }),
      },
      // A relayed turn is agent spend unless the caller named a kind the header
      // boundary is willing to take its word for.
      activity: input.activity ?? 'agent',
      ...(input.projectHint === undefined ? {} : { projectHint: input.projectHint }),
      ...(input.chatHint === undefined ? {} : { chatHint: input.chatHint }),
      ...(input.turn === undefined ? {} : { turn: input.turn }),
      ...(input.hostLabels === undefined ? {} : { hostLabels: input.hostLabels }),
      signal: input.signal,
      onAdmitted: (operationId) => {
        void input.reply.header('x-tau-operation-id', operationId);
      },
    });
    if (result.state !== 'streaming') {
      void input.reply.status(HttpStatus.ACCEPTED).send({ state: result.state, operationId: result.operationId });
      return;
    }
    void input.reply.status(result.response.status);
    const contentType = result.response.headers.get('content-type');
    if (contentType) {
      void input.reply.header('content-type', contentType);
    }
    /* Settlement trails the stream: once the last byte is sent the connection
       is idle and a stopping server closes it, so the drain alone would not
       wait for these ledger writes. */
    this.shutdown.track(result.completion);
    try {
      // Both the stream itself and its settlement can fail after the headers are
      // sent; neither may reach an exception filter that would reply a second time.
      await input.reply.send(Readable.fromWeb(result.response.body! as NodeReadableStream<Uint8Array<ArrayBuffer>>));
      await result.completion;
    } catch (error) {
      this.logger.error(
        { err: error, operationId: result.operationId },
        'Model invocation settlement failed after the response stream was sent',
      );
    }
  }
}
