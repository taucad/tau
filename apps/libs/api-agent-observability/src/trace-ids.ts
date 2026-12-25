/*
 * The ids of what Tau writes to Langfuse (TypeScript policy § 14). Tau derives both by digest, as lowercase hex in
 * OpenTelemetry's sizes, so one fact always names the same trace and the same span. An id read back from the delivery
 * outbox or the erasure journal stays the column's text: it is only sent on, so no stored row is set aside for it.
 */
import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/** One Langfuse trace: a run, or one helper or direct call. */
export type TraceId = Id<'TraceId'>;

/** A trace id: 32 lowercase hex digits. */
export const traceIdSchema: IdSchema<TraceId> = idSchema(
  opaqueIdFormat({ noun: 'trace id', maxLength: 32 }).regex(
    /^[0-9a-f]{32}$/u,
    'Expected a trace id: 32 lowercase hex digits.',
  ),
);

/** One Langfuse observation: an OTLP span. */
export type SpanId = Id<'SpanId'>;

/** A span id: 16 lowercase hex digits. */
export const spanIdSchema: IdSchema<SpanId> = idSchema(
  opaqueIdFormat({ noun: 'span id', maxLength: 16 }).regex(
    /^[0-9a-f]{16}$/u,
    'Expected a span id: 16 lowercase hex digits.',
  ),
);
