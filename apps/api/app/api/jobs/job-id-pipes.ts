/*
 * Route params that hold a job or stream id are parsed where they enter (TypeScript policy § 14): a handler receives
 * the kind. An id no job, artifact or stream could have is answered exactly as an unknown one is, `404`.
 */
import { NotFoundException } from '@nestjs/common';
import type { PipeTransform } from '@nestjs/common';
import type { z } from 'zod';
import { jobArtifactIdSchema, jobIdSchema, storedDurableStreamIdSchema } from '@taucad/jobs';
import type { JobArtifactId, JobId, StoredDurableStreamId } from '@taucad/jobs';

/** A pipe that parses a route param into its kind; a test calls `transform` with the value alone. */
type IdPipe<Kind> = PipeTransform<string, Kind> & { readonly transform: (value: string) => Kind };

const idPipe = <Kind extends string>(schema: z.ZodType<Kind, string>, message: string): IdPipe<Kind> => ({
  transform: (value: string): Kind => {
    const parsed = schema.safeParse(value);
    if (!parsed.success) {
      throw new NotFoundException(message);
    }
    return parsed.data;
  },
});

/** A route's job id (`/v1/jobs/:jobId/…`); anything else is the unknown job's `404`. */
export const jobIdPipe: IdPipe<JobId> = idPipe(jobIdSchema, 'Job not found.');

/** A route's artifact id (`/v1/jobs/:jobId/artifacts/:artifactId`); anything else is the unknown artifact's `404`. */
export const jobArtifactIdPipe: IdPipe<JobArtifactId> = idPipe(jobArtifactIdSchema, 'Job artifact not found.');

/**
 * A route's stream id (`/v1/streams/:streamId/events`), read as a stored one (OQ-B6): a stream an earlier build wrote
 * under an id that is no `DurableStreamId` still replays. An empty or oversized id is the unknown stream's `404`.
 */
export const storedDurableStreamIdPipe: IdPipe<StoredDurableStreamId> = idPipe(
  storedDurableStreamIdSchema,
  'Durable stream not found.',
);
