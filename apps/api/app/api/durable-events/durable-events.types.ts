import type { durableStream } from '@taucad/api-database/schema';
import { z } from 'zod';
import { durableStreamIdSchema, storedDurableEventIdSchema, storedDurableStreamIdSchema } from '@taucad/jobs';
import type { DurableStreamId, StoredDurableStreamId } from '@taucad/jobs';
import type { ProjectId } from '@taucad/project-core/project-id';

export const durableStreamKindSchema = z.enum(['job', 'revision']);

export type DurableStreamKind = z.infer<typeof durableStreamKindSchema>;

/*
 * An event as a stored row carries it, so its stream and event ids are read with their legacy unions: an id an earlier
 * build stored is delivered as it was written, and a stream is never read with a gap in its sequence.
 */
export const durableStreamEventSchema = z.object({
  streamId: storedDurableStreamIdSchema,
  sequence: z.number().int().positive(),
  eventId: storedDurableEventIdSchema,
  attempt: z.number().int().positive().optional(),
  type: z.string().min(1),
  occurredAt: z.iso.datetime(),
  payload: z.record(z.string(), z.unknown()),
});

export type DurableStreamEvent = z.infer<typeof durableStreamEventSchema>;

export type DurableStreamSnapshot = {
  readonly streamId: StoredDurableStreamId;
  readonly kind: DurableStreamKind;
  readonly subjectId: (typeof durableStream.$inferSelect)['subjectId'];
  readonly sequence: number;
  readonly data: Record<string, unknown>;
};

export type DurableStreamReadOutcome =
  | {
      readonly found: true;
      readonly snapshot: DurableStreamSnapshot;
      readonly events: readonly DurableStreamEvent[];
      /** Last omitted sequence when delivery was compacted to the bounded tail. */
      readonly truncatedBeforeSequence?: number;
      readonly nextSequence: number;
    }
  | { readonly found: false };

export type DurableAppendOutcome =
  | { readonly appended: true; readonly event: DurableStreamEvent }
  | { readonly appended: false; readonly reason: 'not-found' }
  | { readonly appended: false; readonly reason: 'sequence-conflict'; readonly actualSequence: number };

/** What stream ids of a project's `revision` stream start with. */
const revisionStreamPrefix = 'revision:';

/**
 * The one `revision` stream of a project (charter D13), keyed by the project so
 * an open client subscribes without a lookup route. Job streams are `str_…`
 * ids, so the two id spaces never meet.
 *
 * @param projectId - The project whose committed manifests the stream announces.
 * @returns The stream id to long-poll at `GET /v1/streams/:streamId/events`.
 */
export const revisionStreamId = (projectId: ProjectId): DurableStreamId =>
  durableStreamIdSchema.parse(`${revisionStreamPrefix}${projectId}`);

/**
 * The project a stream id names, when it is a `revision` stream.
 *
 * @param streamId - The id a caller asked for.
 * @returns The project id, or `undefined` for every other stream.
 */
export const revisionStreamProjectId = (streamId: StoredDurableStreamId): string | undefined =>
  streamId.startsWith(revisionStreamPrefix) && streamId.length > revisionStreamPrefix.length
    ? streamId.slice(revisionStreamPrefix.length)
    : undefined;

/** The event type of one committed manifest on a `revision` stream. */
export const revisionCommittedEventType = 'revision.committed';

/**
 * One committed manifest (D13): its generation, the refs it moved and each
 * moved ref's new object id, never bytes. A client that receives it fetches
 * over git, unless it already holds every head (W13e): the echo of its own push
 * then costs no request at all.
 */
export type RevisionCommittedPayload = {
  readonly generation: number;
  readonly refs: readonly string[];
  /** The object id each moved ref now names; a ref the commit removed has none. */
  readonly heads: Readonly<Record<string, string>>;
};
