import { z } from 'zod';
import { generatePrefixedId, idSchema, opaqueIdFormat, prefixedIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/*
 * The mints name their prefixes as the literals of `idPrefix` (`job`, `str`, `evt`), so this package does not ship Tau's
 * whole prefix table; `generatePrefixedId` and `prefixedIdFormat` check each is one of the table's prefixes.
 */

/**
 * The most characters a stored id an earlier build wrote may have. Event and stream ids are unique-indexed, and a
 * Postgres btree entry holds about 2.7 kB, so a stored id is far shorter in practice; the cap only keeps a corrupt value
 * from being carried around whole.
 */
const storedIdMaxLength = 8192;

/**
 * A durable job's id. Tau's API mints `job_…` ({@link generateJobId}); another coordinator (the in-memory reference,
 * a production adapter) may choose its own, so the format is opaque: 1 to 256 letters, digits and `. _ : -`.
 *
 * A departure from the program's rule that a Tau-minted id is strict `job_` and 21 letters or digits: the coordinator
 * contract takes a replaceable `createId`, so an id another coordinator mints must still be a job id.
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
export const generateJobId = (): JobId => jobIdSchema.parse(generatePrefixedId('job'));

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
 * One artifact an attempt published. A provider host names it `<attempt id>:artifact:<n>`, or
 * `attempt-sha256-<64 hex>:artifact:<n>` when the attempt id is too long for that; any other host may choose its own,
 * so only its length is bounded: 1 to 256 characters.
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
 * A departure from the program's rule that a Tau-minted id is strict `str_` and 21 letters or digits: a revision
 * stream is keyed by its project so a client subscribes without a lookup, and that key is no `str_` id.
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
export const generateDurableStreamId = (): DurableStreamId => durableStreamIdSchema.parse(generatePrefixedId('str'));

/**
 * A stream id a stored row carries that is not a {@link DurableStreamId}: 1 to 8192 characters of any kind. No build
 * has minted one; a row is read as it was written, so a stream an earlier build stored is still appended to and never
 * refused.
 *
 * @public
 */
export type LegacyDurableStreamId = Id<'LegacyDurableStreamId'>;

/**
 * The stream id a stored row carries: a {@link DurableStreamId}, or a {@link LegacyDurableStreamId}.
 *
 * @public
 */
export type StoredDurableStreamId = DurableStreamId | LegacyDurableStreamId;

/**
 * Parses a {@link LegacyDurableStreamId}.
 *
 * @public
 */
export const legacyDurableStreamIdSchema: IdSchema<LegacyDurableStreamId> = idSchema(
  opaqueIdFormat({ noun: 'stored durable stream id', maxLength: storedIdMaxLength, alphabet: 'any' }),
);

/**
 * Parses a {@link StoredDurableStreamId}: a stream id when it is one, otherwise a legacy one.
 *
 * @public
 */
export const storedDurableStreamIdSchema = z.union([durableStreamIdSchema, legacyDurableStreamIdSchema]);

/**
 * One event of a durable stream. Only Tau mints it, always `evt_` and 21 letters or digits. A stored event is read as a
 * {@link StoredDurableEventId}.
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
  prefixedIdFormat({ prefix: 'evt', noun: 'durable event id' }),
);

/**
 * Mints a fresh `evt_…` event id.
 *
 * @returns A new {@link DurableEventId}.
 *
 * @public
 */
export const generateDurableEventId = (): DurableEventId => durableEventIdSchema.parse(generatePrefixedId('evt'));

/**
 * An event id a stored row carries that is not a {@link DurableEventId}: 1 to 8192 characters of any kind, what the
 * wire accepted before event ids had a kind. No build has minted one; a stored event is read as it was written, so a
 * stream is never read with a gap in its sequence.
 *
 * @public
 */
export type LegacyDurableEventId = Id<'LegacyDurableEventId'>;

/**
 * The event id a stored event carries: a {@link DurableEventId}, or a {@link LegacyDurableEventId}.
 *
 * @public
 */
export type StoredDurableEventId = DurableEventId | LegacyDurableEventId;

/**
 * Parses a {@link LegacyDurableEventId}.
 *
 * @public
 */
export const legacyDurableEventIdSchema: IdSchema<LegacyDurableEventId> = idSchema(
  opaqueIdFormat({ noun: 'stored durable event id', maxLength: storedIdMaxLength, alphabet: 'any' }),
);

/**
 * Parses a {@link StoredDurableEventId}: an event id when it is one, otherwise a legacy one.
 *
 * @public
 */
export const storedDurableEventIdSchema = z.union([durableEventIdSchema, legacyDurableEventIdSchema]);

/**
 * A project id a stored job carries that is not a project's `proj_…` id: 1 to 8192 characters of any kind. Before
 * project ids had a kind, Tau's API stored any project id of 1 to 256 characters; a job is read as it was written, so
 * a job an earlier build stored is still listed and never refused for its project id.
 *
 * A stored job's project id is read as a project id when it parses as one, otherwise as this kind.
 *
 * @public
 */
export type LegacyJobProjectId = Id<'LegacyJobProjectId'>;

/**
 * Parses a {@link LegacyJobProjectId}.
 *
 * @public
 */
export const legacyJobProjectIdSchema: IdSchema<LegacyJobProjectId> = idSchema(
  opaqueIdFormat({ noun: 'stored job project id', maxLength: storedIdMaxLength, alphabet: 'any' }),
);

/**
 * The most characters a provider id may have: as many as one request body Tau's API takes (50 MiB) can carry, so every
 * provider id the API has stored is read.
 */
const providerIdMaxLength = 50 * 1024 * 1024;

/**
 * The job provider that produced an artifact, as the artifact's provenance names it. A provider's author names it, so
 * only its length is bounded: 1 character up to what one request body of Tau's API can carry.
 *
 * @public
 */
export type JobProviderId = Id<'JobProviderId'>;

/**
 * Parses a {@link JobProviderId}.
 *
 * @public
 */
export const jobProviderIdSchema: IdSchema<JobProviderId> = idSchema(
  opaqueIdFormat({ noun: 'job provider id', maxLength: providerIdMaxLength, alphabet: 'any' }),
);

/**
 * The run of an external orchestrator (a workflow engine) that a dispatched job became. The orchestrator mints it in
 * whatever shape it chooses, so only its length is bounded: 1 to 8192 characters.
 *
 * @public
 */
export type JobOrchestratorRunId = Id<'JobOrchestratorRunId'>;

/**
 * Parses a {@link JobOrchestratorRunId}.
 *
 * @public
 */
export const jobOrchestratorRunIdSchema: IdSchema<JobOrchestratorRunId> = idSchema(
  opaqueIdFormat({ noun: 'job orchestrator run id', maxLength: storedIdMaxLength, alphabet: 'any' }),
);
