import { context, SpanStatusCode, trace } from '@opentelemetry/api';
import type { Span } from '@opentelemetry/api';
import type { GitOperation, GitRequestStage, MetricsService } from '@taucad/api-observability/metrics';

const tracer = trace.getTracer('tau-api');

/**
 * Where one git request's time goes: a clock that is in exactly one stage at a time, from the moment the request
 * reached this process until its answer is ready. Each finished stage is one `tau.git.request.stage.duration`
 * sample and one `git <stage>` span under the request's own.
 *
 * - `sign_in`: everything before the route handler, which is the session or token lookup.
 * - `admission`: the budgets, who may do this, the plan, the route and the in-flight cap.
 * - `storage`: tau-storage until it answers, or the manifest read an advertisement is made from.
 * - `record`: applying the receipt before the client is answered.
 *
 * A request that fails ends its last span as an error and records no sample for the stage it failed in, so a fast
 * refusal never reads as a fast stage.
 */
export class GitRequestStages {
  readonly #metrics: MetricsService;
  readonly #operation: GitOperation;
  #stage: GitRequestStage = 'admission';
  #startedAt = performance.now();
  #span: Span | undefined;

  /**
   * @param args - The instruments, what the request does and how long ago it arrived, in milliseconds
   *   (`reply.elapsedTime`).
   */
  public constructor(args: { metrics: MetricsService; operation: GitOperation; elapsedMilliseconds: number }) {
    this.#metrics = args.metrics;
    this.#operation = args.operation;
    const now = Date.now();
    tracer.startSpan('git sign_in', { startTime: now - args.elapsedMilliseconds }).end(now);
    this.#record('sign_in', args.elapsedMilliseconds);
    this.#span = this.#open('admission');
  }

  /**
   * Ends the stage the request is in and begins `stage`.
   *
   * @param stage - What the request does next.
   */
  public enter(stage: Exclude<GitRequestStage, 'sign_in'>): void {
    this.#close();
    this.#stage = stage;
    this.#startedAt = performance.now();
    this.#span = this.#open(stage);
  }

  /** Ends the last stage: the answer is ready. A second call does nothing. */
  public finish(): void {
    this.#close();
  }

  /** Ends the last stage as failed, without a sample. */
  public fail(): void {
    this.#span?.setStatus({ code: SpanStatusCode.ERROR });
    this.#span?.end();
    this.#span = undefined;
  }

  #open(stage: GitRequestStage): Span {
    return tracer.startSpan(`git ${stage}`, { attributes: this.#attributes(stage) }, context.active());
  }

  #close(): void {
    if (this.#span === undefined) {
      return;
    }
    this.#span.end();
    this.#span = undefined;
    this.#record(this.#stage, performance.now() - this.#startedAt);
  }

  #record(stage: GitRequestStage, milliseconds: number): void {
    this.#metrics.gitRequestStageDuration.record(milliseconds / 1000, this.#attributes(stage));
  }

  #attributes(stage: GitRequestStage): { 'tau.git.operation': GitOperation; 'tau.git.request.stage': GitRequestStage } {
    return { 'tau.git.operation': this.#operation, 'tau.git.request.stage': stage };
  }
}
