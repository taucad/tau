import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { asc, eq } from 'drizzle-orm';
import type { PinoLogger } from 'nestjs-pino';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mockDeep } from 'vitest-mock-extended';
import type { JobArtifactManifest, JobDefinition } from '@taucad/jobs';
import {
  digestJobDefinition,
  jobArtifactIdSchema,
  jobAttemptIdSchema,
  jobIdSchema,
  jobRunnerIdSchema,
  jobOrchestratorRunIdSchema,
  jobProviderIdSchema,
} from '@taucad/jobs';
import { generateProjectId } from '@taucad/project-core/project-id';
import type { Environment } from '@taucad/api-core';
import {
  durableStream,
  durableStreamEvent,
  jobArtifact,
  jobDispatchOutbox,
  jobRun,
  user,
} from '@taucad/api-database/schema';
import { DatabaseService } from '@taucad/api-database';
import type { ObjectStorageService } from '@taucad/api-object-storage';
import { userIdSchema } from '@taucad/types/user-id';
import { testUserId } from '@taucad/types/testing/user-id.fixture';
import { exampleId } from '@taucad/ids/testing';
import type { DurableEventsService } from '#api/durable-events/durable-events.service.js';
import { jobArtifactStorageKey } from '#api/jobs/job-artifacts.js';
import { JobsService } from '#api/jobs/jobs.service.js';

const runIntegration = process.env['TAU_JOBS_INTEGRATION'] === '1';
const ownerId = testUserId(`jobs-integration-${randomUUID()}`);

const createDefinition = (storageKey = 'inputs/fixture.json'): JobDefinition => ({
  type: 'conformance.echo',
  version: '1',
  input: {
    digest: `sha256:${'1'.repeat(64)}`,
    size: 2,
    mediaType: 'application/json',
    storageKey,
  },
  requirements: [{ key: 'os', condition: 'equals', value: 'linux' }],
  slotCost: 1,
  maxAttempts: 2,
  options: { value: 'ok' },
  outputs: [{ role: 'result', logicalPath: 'result.json', mediaType: 'application/json' }],
});

describe.skipIf(!runIntegration)('JobsService PostgreSQL integration', () => {
  let databaseService: DatabaseService;
  let initialized = false;
  let jobs: JobsService;
  const objectStorage = mockDeep<ObjectStorageService>();

  beforeAll(async () => {
    if (!runIntegration) {
      return;
    }
    const databaseUrl = process.env.DATABASE_URL;
    if (!databaseUrl) {
      throw new Error('TAU_JOBS_INTEGRATION requires DATABASE_URL.');
    }
    const configValues: Record<string, unknown> = {};
    Reflect.set(configValues, 'DATABASE_URL', databaseUrl);
    const config = new ConfigService<Environment>(configValues) as unknown as ConfigService<Environment, true>;
    databaseService = new DatabaseService(config, mockDeep<PinoLogger>());
    await databaseService.onModuleInit();
    await databaseService.database.insert(user).values({
      id: ownerId,
      name: 'Jobs integration',
      email: `${ownerId}@example.invalid`,
    });
    initialized = true;
    objectStorage.headBlob.mockResolvedValue({
      contentType: 'application/json',
      size: 2,
      etag: 'etag',
      cacheControl: '',
    });
    objectStorage.getBlob.mockImplementation(async () => ({
      body: Readable.from([Buffer.from('{}')]),
      contentType: 'application/json',
      etag: 'etag',
      contentLength: 2,
    }));
    jobs = new JobsService(databaseService, mockDeep<DurableEventsService>(), objectStorage);
  });

  afterAll(async () => {
    if (!initialized) {
      return;
    }
    await databaseService.database.delete(user).where(eq(user.id, ownerId));
    await databaseService.onModuleDestroy();
  });

  it('atomically deduplicates admission, fences attempts, and publishes one ordered result', async () => {
    const projectId = generateProjectId();
    const idempotencyKey = randomUUID();
    const definition = createDefinition();
    const definitionDigest = await digestJobDefinition(definition);
    const input = { ownerId, projectId, idempotencyKey, definition, definitionDigest };

    const submissions = await Promise.all(Array.from({ length: 20 }, async () => jobs.submit(input)));
    const jobIds = new Set(submissions.map(({ job }) => job['jobId']));
    expect(jobIds).toHaveLength(1);
    expect(submissions.filter(({ deduplicated }) => !deduplicated)).toHaveLength(1);

    const conflictingDefinition = createDefinition('inputs/conflict.json');
    await expect(
      jobs.submit({
        ...input,
        definition: conflictingDefinition,
        definitionDigest: await digestJobDefinition(conflictingDefinition),
      }),
    ).rejects.toMatchObject({ response: { code: 'JOB_IDEMPOTENCY_CONFLICT' } });

    const jobId = jobIdSchema.parse([...jobIds][0]);

    const claims = await Promise.all(Array.from({ length: 8 }, async () => jobs.claimDispatch()));
    const claim = claims.find((candidate) => candidate !== undefined);
    expect(claims.filter((candidate) => candidate !== undefined)).toHaveLength(1);
    if (!claim) {
      throw new Error('Dispatch claim was not created.');
    }
    const workflowRunId = `workflow-${randomUUID()}`;
    await jobs.reportDispatch({
      claim,
      outcome: {
        dispatched: true,
        orchestratorRunId: exampleId(jobOrchestratorRunIdSchema, workflowRunId),
        deduplicated: false,
      },
    });

    const identity = {
      ownerId,
      jobId,
      attemptId: jobAttemptIdSchema.parse(`attempt-${randomUUID()}`),
      attempt: 1,
      runnerId: jobRunnerIdSchema.parse(`runner-${randomUUID()}`),
    };
    await expect(
      jobs.registerRunner({
        ownerId: exampleId(userIdSchema, ownerId),
        runnerId: identity.runnerId,
        capabilities: { os: 'linux' },
        slots: 1,
      }),
    ).resolves.toEqual({ accepted: true });
    await expect(
      jobs.startAttempt({
        ...identity,
        workflowRunId: exampleId(jobOrchestratorRunIdSchema, workflowRunId),
        definitionDigest,
      }),
    ).resolves.toEqual({
      accepted: true,
    });
    await expect(
      jobs.startAttempt({
        ...identity,
        workflowRunId: exampleId(jobOrchestratorRunIdSchema, workflowRunId),
        definitionDigest,
      }),
    ).resolves.toEqual({
      accepted: true,
    });
    await expect(
      jobs.startAttempt({
        ...identity,
        runnerId: jobRunnerIdSchema.parse('runner-conflict'),
        workflowRunId: exampleId(jobOrchestratorRunIdSchema, workflowRunId),
        definitionDigest,
      }),
    ).resolves.toEqual({ accepted: false, reason: 'attempt-conflict' });
    await expect(
      jobs.reportProgress({
        ...identity,
        progress: { phase: 'execute', completed: 1, total: 2, message: 'halfway' },
      }),
    ).resolves.toEqual({ accepted: true });

    const artifactDigest = `sha256:${createHash('sha256').update('{}').digest('hex')}` as const;
    const artifact: JobArtifactManifest = {
      artifactId: jobArtifactIdSchema.parse(`artifact-${randomUUID()}`),
      digest: artifactDigest,
      size: 2,
      mediaType: 'application/json',
      role: 'result',
      logicalPath: 'result.json',
      storageKey: jobArtifactStorageKey(exampleId(userIdSchema, ownerId), artifactDigest),
      provenance: {
        jobId,
        attemptId: identity.attemptId,
        attempt: identity.attempt,
        runnerId: identity.runnerId,
        providerId: jobProviderIdSchema.parse(definition.type),
        providerVersion: definition.version,
        inputDigest: definition.input.digest,
      },
    };
    await expect(
      jobs.finishAttempt({
        ...identity,
        outcome: { status: 'completed', artifacts: [artifact], result: { ok: true } },
      }),
    ).resolves.toEqual({ accepted: true });
    await expect(
      jobs.reportProgress({
        ...identity,
        progress: { phase: 'late', completed: 2, total: 2, message: 'stale' },
      }),
    ).resolves.toEqual({ accepted: false, reason: 'attempt-not-active' });

    const snapshot = await jobs.get({ ownerId: exampleId(userIdSchema, ownerId), jobId });
    expect(snapshot).toMatchObject({ state: 'completed', currentAttempt: 1, artifacts: [artifact] });
    const events = await databaseService.database
      .select({ sequence: durableStreamEvent.sequence, type: durableStreamEvent.type })
      .from(durableStreamEvent)
      .where(eq(durableStreamEvent.streamId, snapshot!['streamId'] as string))
      .orderBy(asc(durableStreamEvent.sequence));
    expect(events).toEqual([
      { sequence: 1, type: 'job.submitted' },
      { sequence: 2, type: 'job.dispatched' },
      { sequence: 3, type: 'job.attempt-started' },
      { sequence: 4, type: 'job.progress' },
      { sequence: 5, type: 'job.completed' },
    ]);
    await expect(
      databaseService.database.select().from(jobArtifact).where(eq(jobArtifact.id, artifact.artifactId)),
    ).resolves.toHaveLength(1);
  });

  it('cancels a queued job without dispatching it', async () => {
    const definition = createDefinition();
    const submission = await jobs.submit({
      ownerId: exampleId(userIdSchema, ownerId),
      projectId: generateProjectId(),
      idempotencyKey: randomUUID(),
      definition,
      definitionDigest: await digestJobDefinition(definition),
    });
    const jobId = jobIdSchema.parse(submission.job['jobId']);

    await expect(
      jobs.requestCancellation({ ownerId: exampleId(userIdSchema, ownerId), jobId, reason: 'integration-test' }),
    ).resolves.toBe('accepted');
    await expect(jobs.get({ ownerId: exampleId(userIdSchema, ownerId), jobId })).resolves.toMatchObject({
      state: 'cancelled',
    });
    await expect(jobs.claimDispatch()).resolves.toBeUndefined();
  });

  /** Stores a job as an earlier build might have, under an id that is no job id, `minutesAgo` before now. */
  const insertLegacyJob = async (input: {
    readonly state: 'queued' | 'cancel_requested';
    readonly minutesAgo: number;
  }): Promise<string> => {
    const legacyJobId = `job legacy/${randomUUID()}`;
    const legacyStreamId = `str-legacy-${randomUUID()}`;
    const at = new Date(Date.now() - input.minutesAgo * 60_000);
    const definition = createDefinition();
    await databaseService.database
      .insert(durableStream)
      .values({ id: legacyStreamId, ownerId, kind: 'job', subjectId: legacyJobId, snapshot: {} });
    await databaseService.database.insert(jobRun).values({
      id: legacyJobId,
      ownerId,
      projectId: 'project-legacy',
      streamId: legacyStreamId,
      idempotencyKey: randomUUID(),
      definitionHash: await digestJobDefinition(definition),
      definition,
      state: input.state,
      createdAt: at,
      updatedAt: at,
      ...(input.state === 'cancel_requested'
        ? { orchestratorRunId: `workflow-${randomUUID()}`, cancelRequestedAt: at }
        : {}),
    });
    if (input.state === 'queued') {
      await databaseService.database
        .insert(jobDispatchOutbox)
        .values({ jobId: legacyJobId, availableAt: at, createdAt: at });
    }
    return legacyJobId;
  };

  it('sets aside, for an hour, a queued job whose stored id does not parse and claims the next one', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      const legacyJobId = await insertLegacyJob({ state: 'queued', minutesAgo: 1 });
      const definition = createDefinition();
      const submission = await jobs.submit({
        ownerId: exampleId(userIdSchema, ownerId),
        projectId: generateProjectId(),
        idempotencyKey: randomUUID(),
        definition,
        definitionDigest: await digestJobDefinition(definition),
      });

      const claimedAt = Date.now();
      await expect(jobs.claimDispatch()).resolves.toMatchObject({ jobId: submission.job['jobId'] });
      await expect(jobs.claimDispatch()).resolves.toBeUndefined();

      const [outbox] = await databaseService.database
        .select()
        .from(jobDispatchOutbox)
        .where(eq(jobDispatchOutbox.jobId, legacyJobId));
      expect(outbox).toMatchObject({ attempts: 0, claimedUntil: null });
      expect(outbox?.lastError).toContain('does not parse');
      // Out of reach for an hour, then claimable again, so an earlier build or a repaired row still dispatches it.
      expect(outbox?.availableAt.getTime()).toBeGreaterThanOrEqual(claimedAt + 60 * 60_000 - 1000);
      expect(outbox?.availableAt.getTime()).toBeLessThanOrEqual(Date.now() + 60 * 60_000 + 1000);
      expect(warn.mock.calls.filter(([, message]) => String(message).includes('queued job'))).toHaveLength(1);
    } finally {
      warn.mockRestore();
    }
  });

  it('sets aside, for an hour, a cancellation whose stored job id does not parse and claims the next one', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      const legacyJobId = await insertLegacyJob({ state: 'cancel_requested', minutesAgo: 2 });
      const definition = createDefinition();
      const submission = await jobs.submit({
        ownerId: exampleId(userIdSchema, ownerId),
        projectId: generateProjectId(),
        idempotencyKey: randomUUID(),
        definition,
        definitionDigest: await digestJobDefinition(definition),
      });
      const jobId = jobIdSchema.parse(submission.job['jobId']);
      const orchestratorRunId = `workflow-${randomUUID()}`;
      await databaseService.database
        .update(jobRun)
        .set({ state: 'cancel_requested', orchestratorRunId, cancelRequestedAt: new Date(Date.now() - 60_000) })
        .where(eq(jobRun.id, jobId));

      const claimedAt = Date.now();
      await expect(jobs.claimCancellation()).resolves.toEqual({ jobId, orchestratorRunId });
      await expect(jobs.claimCancellation()).resolves.toBeUndefined();

      const [legacy] = await databaseService.database
        .select({ cancellationDispatchedAt: jobRun.cancellationDispatchedAt })
        .from(jobRun)
        .where(eq(jobRun.id, legacyJobId));
      expect(legacy?.cancellationDispatchedAt?.getTime()).toBeGreaterThanOrEqual(claimedAt + 60 * 60_000 - 1000);
      expect(legacy?.cancellationDispatchedAt?.getTime()).toBeLessThanOrEqual(Date.now() + 60 * 60_000 + 1000);
      expect(warn.mock.calls.filter(([, message]) => String(message).includes('cancellation'))).toHaveLength(1);
    } finally {
      warn.mockRestore();
    }
  });
});
