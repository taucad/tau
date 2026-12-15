import { generatePrefixedId, idPrefix, idSchema, opaqueIdFormat, prefixedIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/**
 * A durable job's id. Tau's API mints `job_…` ({@link generateJobId}); another coordinator (the in-memory reference,
 * a production adapter) may choose its own, so the format is opaque: 1 to 256 letters, digits and `. _ : -`.
 *
 * @public
 */
export type JobId = Id<'JobId'>;

/**
 * Parses a {@link JobId}.
 *
 * @public
 */
export const jobIdSchema: IdSchema<JobId> = idSchema(opaqueIdFormat({ noun: 'job id', maxLength: 256 }));

/**
 * Mints a fresh `job_…` id.
 *
 * @returns A new {@link JobId}.
 *
 * @public
 */
export const generateJobId = (): JobId => jobIdSchema.parse(generatePrefixedId(idPrefix.job));

/**
 * One execution attempt of a job. The orchestrator that leases the attempt chooses it, in whatever shape it mints,
 * so only its length is bounded: 1 to 256 characters.
 *
 * @public
 */
export type JobAttemptId = Id<'JobAttemptId'>;

/**
 * Parses a {@link JobAttemptId}.
 *
 * @public
 */
export const jobAttemptIdSchema: IdSchema<JobAttemptId> = idSchema(
  opaqueIdFormat({ noun: 'job attempt id', maxLength: 256, alphabet: 'any' }),
);

/**
 * One artifact an attempt published. A provider host names it `<attempt id>:artifact:<n>`; any other host may choose
 * its own, so only its length is bounded: 1 to 256 characters.
 *
 * @public
 */
export type JobArtifactId = Id<'JobArtifactId'>;

/**
 * Parses a {@link JobArtifactId}.
 *
 * @public
 */
export const jobArtifactIdSchema: IdSchema<JobArtifactId> = idSchema(
  opaqueIdFormat({ noun: 'job artifact id', maxLength: 256, alphabet: 'any' }),
);

/**
 * A runner that leases attempts: a host advertises it (Tau's API uses the host device's id), so only its length is
 * bounded: 1 to 256 characters.
 *
 * @public
 */
export type JobRunnerId = Id<'JobRunnerId'>;

/**
 * Parses a {@link JobRunnerId}.
 *
 * @public
 */
export const jobRunnerIdSchema: IdSchema<JobRunnerId> = idSchema(
  opaqueIdFormat({ noun: 'job runner id', maxLength: 256, alphabet: 'any' }),
);

/**
 * A durable ordered event stream. A job's stream is minted `str_…` ({@link generateDurableStreamId}); a project's
 * revision stream is named `revision:<project id>`, so the format is opaque: 1 to 256 letters, digits and `. _ : -`.
 *
 * @public
 */
export type DurableStreamId = Id<'DurableStreamId'>;

/**
 * Parses a {@link DurableStreamId}.
 *
 * @public
 */
export const durableStreamIdSchema: IdSchema<DurableStreamId> = idSchema(
  opaqueIdFormat({ noun: 'durable stream id', maxLength: 256 }),
);

/**
 * Mints a fresh `str_…` stream id.
 *
 * @returns A new {@link DurableStreamId}.
 *
 * @public
 */
export const generateDurableStreamId = (): DurableStreamId =>
  durableStreamIdSchema.parse(generatePrefixedId(idPrefix.stream));

/**
 * One event of a durable stream. Only Tau mints it, always `evt_` and 21 letters or digits.
 *
 * @public
 */
export type DurableEventId = Id<'DurableEventId'>;

/**
 * Parses a {@link DurableEventId}.
 *
 * @public
 */
export const durableEventIdSchema: IdSchema<DurableEventId> = idSchema(
  prefixedIdFormat({ prefix: idPrefix.event, noun: 'durable event id' }),
);

/**
 * Mints a fresh `evt_…` event id.
 *
 * @returns A new {@link DurableEventId}.
 *
 * @public
 */
export const generateDurableEventId = (): DurableEventId =>
  durableEventIdSchema.parse(generatePrefixedId(idPrefix.event));
