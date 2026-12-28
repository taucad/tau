import { Readable } from 'node:stream';

import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import type { HostsService } from '@taucad/api-hosts';
import { jobAttemptIdSchema, jobIdSchema } from '@taucad/jobs';
import { jobArtifactIdPipe, jobIdPipe, storedDurableStreamIdPipe } from '#api/jobs/job-id-pipes.js';
import { JobsController } from '#api/jobs/jobs.controller.js';
import type { JobsService } from '#api/jobs/jobs.service.js';
import type { WorkerActionPublishDto } from '#api/jobs/jobs.dto.js';
import type { ObjectStorageService } from '@taucad/api-object-storage';
import { userIdSchema } from '@taucad/types/user-id';
import { exampleId } from '@taucad/ids/testing';

const device = { id: 'device-authenticated', ownerId: 'owner-1' };

const harness = () => {
  const jobs = {
    isRunnerAuthorized: vi.fn(async () => true),
    isArtifactAttemptAuthorized: vi.fn(async () => true),
    reportProgress: vi.fn(async () => ({ accepted: true })),
    registerRunner: vi.fn(async () => ({ accepted: true })),
    submit: vi.fn(async () => ({ deduplicated: false, job: {} })),
  };
  const hosts = { authenticateDevice: vi.fn(async (): Promise<typeof device | undefined> => device) };
  const storage = {};
  const controller = new JobsController(
    jobs as unknown as JobsService,
    hosts as unknown as HostsService,
    storage as ObjectStorageService,
  );
  return { controller, hosts, jobs };
};

const submission = {
  projectId: 'project-1',
  idempotencyKey: 'request-1',
  definitionDigest: `sha256:${'0'.repeat(64)}`,
  definition: {},
} as unknown as Parameters<JobsController['submit']>[0];

describe('JobsController paired-runner authorization', () => {
  it('overwrites a spoofed runner identity with the authenticated paired device', async () => {
    const { controller, jobs } = harness();
    const body = {
      attemptId: jobAttemptIdSchema.parse('attempt-1'),
      attempt: 1,
      runnerId: 'attacker-controlled',
      progress: { phase: 'solve', completed: 1, total: 2, message: 'running' },
    };

    await expect(controller.reportProgress('job-1', body, 'Bearer credential')).resolves.toEqual({
      accepted: true,
    });
    expect(jobs.reportProgress).toHaveBeenCalledWith({
      ownerId: 'owner-1',
      runnerId: 'device-authenticated',
      jobId: jobIdSchema.parse('job-1'),
      attemptId: jobAttemptIdSchema.parse('attempt-1'),
      attempt: 1,
      progress: body.progress,
    });
  });

  it('derives runner registration identity and rejects artifacts outside its active attempt', async () => {
    const { controller, jobs } = harness();
    await controller.registerRunner({ capabilities: { os: 'linux' }, slots: 2 }, 'Bearer credential');
    expect(jobs.registerRunner).toHaveBeenCalledWith({
      ownerId: 'owner-1',
      runnerId: 'device-authenticated',
      capabilities: { os: 'linux' },
      slots: 2,
    });

    jobs.isArtifactAttemptAuthorized.mockResolvedValueOnce(false);
    await expect(
      controller.createWorkerArtifactUpload(
        {
          jobId: jobIdSchema.parse('job-1'),
          attemptId: jobAttemptIdSchema.parse('attempt-other'),
          attempt: 1,
          digest: `sha256:${'0'.repeat(64)}`,
          size: 1,
          mediaType: 'text/plain',
        },
        'Bearer credential',
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('publishes an action only after its exact output content exists under owner authority', async () => {
    const actionDigest = `sha256:${'a'.repeat(64)}` as const;
    const outputDigest = `sha256:${'b'.repeat(64)}` as const;
    const record: WorkerActionPublishDto['record'] = {
      schemaVersion: 1,
      actionDigest,
      codec: { id: 'openfoam-stage', version: '1' },
      output: { digest: outputDigest, size: 42, mediaType: 'application/octet-stream' },
      dependencies: [],
    };
    const jobs = {
      isRunnerAuthorized: vi.fn(async () => true),
      isArtifactAttemptAuthorized: vi.fn(async () => true),
    };
    const hosts = { authenticateDevice: vi.fn(async (): Promise<typeof device | undefined> => device) };
    const storage = {
      headBlob: vi.fn(async () => ({ contentType: 'application/octet-stream', size: 42, etag: 'content' })),
      putBlob: vi.fn(async () => ({ etag: 'action', alreadyExisted: false })),
    };
    const controller = new JobsController(
      jobs as unknown as JobsService,
      hosts as unknown as HostsService,
      storage as unknown as ObjectStorageService,
    );

    await expect(
      controller.publishWorkerAction(
        { jobId: jobIdSchema.parse('job-1'), attemptId: jobAttemptIdSchema.parse('attempt-1'), attempt: 1, record },
        'Bearer credential',
      ),
    ).resolves.toEqual({ status: 'published' });
    expect(storage.headBlob).toHaveBeenCalledWith({
      namespace: 'blobs',
      key: `jobs/owner-1/sha256/${'b'.repeat(64)}`,
      tier: 'private',
    });
    expect(storage.putBlob).toHaveBeenCalledWith(
      expect.objectContaining({
        namespace: 'blobs',
        key: `jobs/owner-1/actions/job-1/sha256/${'a'.repeat(64)}.json`,
        contentType: 'application/vnd.tau.compute-action+json',
        ifNoneMatch: '*',
        tier: 'private',
      }),
    );
    expect(jobs.isArtifactAttemptAuthorized).toHaveBeenCalledWith({
      ownerId: 'owner-1',
      runnerId: 'device-authenticated',
      jobId: jobIdSchema.parse('job-1'),
      attemptId: jobAttemptIdSchema.parse('attempt-1'),
      attempt: 1,
    });
  });

  it('does not publish an action when its output content is absent', async () => {
    const jobs = {
      isRunnerAuthorized: vi.fn(async () => true),
      isArtifactAttemptAuthorized: vi.fn(async () => true),
    };
    const hosts = { authenticateDevice: vi.fn(async (): Promise<typeof device | undefined> => device) };
    const storage = {
      headBlob: vi.fn(async () => undefined),
      putBlob: vi.fn(),
    };
    const controller = new JobsController(
      jobs as unknown as JobsService,
      hosts as unknown as HostsService,
      storage as unknown as ObjectStorageService,
    );

    await expect(
      controller.publishWorkerAction(
        {
          jobId: jobIdSchema.parse('job-1'),
          attemptId: jobAttemptIdSchema.parse('attempt-1'),
          attempt: 1,
          record: {
            schemaVersion: 1,
            actionDigest: `sha256:${'a'.repeat(64)}`,
            codec: { id: 'openfoam-stage', version: '1' },
            output: {
              digest: `sha256:${'b'.repeat(64)}`,
              size: 42,
              mediaType: 'application/octet-stream',
            },
            dependencies: [],
          },
        },
        'Bearer credential',
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(storage.putBlob).not.toHaveBeenCalled();
  });

  it('reads only the exact job and owner scoped action after validating its references', async () => {
    const actionDigest = `sha256:${'c'.repeat(64)}` as const;
    const outputDigest = `sha256:${'d'.repeat(64)}` as const;
    const record = {
      schemaVersion: 1,
      actionDigest,
      codec: { id: 'openfoam-stage', version: '1' },
      output: { digest: outputDigest, size: 12, mediaType: 'application/octet-stream' },
      dependencies: [],
    } as const;
    const bytes = new TextEncoder().encode(JSON.stringify(record));
    const jobs = {
      isRunnerAuthorized: vi.fn(async () => true),
      isArtifactAttemptAuthorized: vi.fn(async () => true),
    };
    const hosts = { authenticateDevice: vi.fn(async (): Promise<typeof device | undefined> => device) };
    const storage = {
      headBlob: vi
        .fn()
        .mockResolvedValueOnce({
          contentType: 'application/vnd.tau.compute-action+json',
          size: bytes.byteLength,
          etag: 'action',
        })
        .mockResolvedValueOnce({ contentType: 'application/octet-stream', size: 12, etag: 'content' }),
      getBlob: vi.fn(async () => ({
        body: Readable.from([bytes]),
        contentType: 'application/vnd.tau.compute-action+json',
        etag: 'action',
      })),
    };
    const controller = new JobsController(
      jobs as unknown as JobsService,
      hosts as unknown as HostsService,
      storage as unknown as ObjectStorageService,
    );

    await expect(
      controller.readWorkerAction(
        {
          jobId: jobIdSchema.parse('job-1'),
          attemptId: jobAttemptIdSchema.parse('attempt-2'),
          attempt: 2,
          actionDigest,
        },
        'Bearer credential',
      ),
    ).resolves.toEqual({ status: 'hit', record });
    expect(storage.headBlob).toHaveBeenNthCalledWith(1, {
      namespace: 'blobs',
      key: `jobs/owner-1/actions/job-1/sha256/${'c'.repeat(64)}.json`,
      tier: 'private',
    });
  });

  it('decodes a string-chunked action record body byte-exactly', async () => {
    // Q16 (2026-09-09): `readBoundedBytes` admits string chunks; `Uint8Array.from(string)`
    // produced one zero byte per character, so this record could never be parsed.
    const actionDigest = `sha256:${'e'.repeat(64)}` as const;
    const outputDigest = `sha256:${'f'.repeat(64)}` as const;
    const record = {
      schemaVersion: 1,
      actionDigest,
      codec: { id: 'openfoam-stage', version: '1' },
      output: { digest: outputDigest, size: 12, mediaType: 'application/octet-stream' },
      dependencies: [],
    } as const;
    const text = JSON.stringify(record);
    const jobs = {
      isRunnerAuthorized: vi.fn(async () => true),
      isArtifactAttemptAuthorized: vi.fn(async () => true),
    };
    const hosts = { authenticateDevice: vi.fn(async (): Promise<typeof device | undefined> => device) };
    const storage = {
      headBlob: vi
        .fn()
        .mockResolvedValueOnce({
          contentType: 'application/vnd.tau.compute-action+json',
          size: text.length,
          etag: 'action',
        })
        .mockResolvedValueOnce({ contentType: 'application/octet-stream', size: 12, etag: 'content' }),
      getBlob: vi.fn(async () => ({
        body: Readable.from([text]),
        contentType: 'application/vnd.tau.compute-action+json',
        etag: 'action',
      })),
    };
    const controller = new JobsController(
      jobs as unknown as JobsService,
      hosts as unknown as HostsService,
      storage as unknown as ObjectStorageService,
    );

    await expect(
      controller.readWorkerAction(
        {
          jobId: jobIdSchema.parse('job-1'),
          attemptId: jobAttemptIdSchema.parse('attempt-2'),
          attempt: 2,
          actionDigest,
        },
        'Bearer credential',
      ),
    ).resolves.toEqual({ status: 'hit', record });
  });

  it('rejects action records outside the authenticated active attempt before storage access', async () => {
    const { controller, jobs } = harness();
    jobs.isArtifactAttemptAuthorized.mockResolvedValueOnce(false);

    await expect(
      controller.readWorkerAction(
        {
          jobId: jobIdSchema.parse('job-other'),
          attemptId: jobAttemptIdSchema.parse('attempt-other'),
          attempt: 1,
          actionDigest: `sha256:${'e'.repeat(64)}`,
        },
        'Bearer credential',
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('JobsController retired dispatch', () => {
  it('returns a stable unavailable result before creating a job', async () => {
    const { controller, jobs } = harness();

    try {
      await controller.submit(submission, exampleId(userIdSchema, 'owner-1'));
      expect.fail('Job dispatch should be unavailable.');
    } catch (error) {
      expect(error).toBeInstanceOf(ServiceUnavailableException);
      if (!(error instanceof ServiceUnavailableException)) {
        throw error;
      }
      expect(error.getResponse()).toMatchObject({ code: 'JOB_DISPATCH_UNAVAILABLE' });
    }
    expect(jobs.submit).not.toHaveBeenCalled();
  });
});

describe('JobsController path ids', () => {
  it('answers an id no job, artifact or stream could have as an unknown one', () => {
    for (const pipe of [jobIdPipe, jobArtifactIdPipe, storedDurableStreamIdPipe]) {
      expect(() => pipe.transform('')).toThrow(NotFoundException);
    }
    expect(() => jobIdPipe.transform('job/../other')).toThrow(NotFoundException);
    expect(() => storedDurableStreamIdPipe.transform('s'.repeat(8193))).toThrow(NotFoundException);
    expect(jobIdPipe.transform('job-1')).toBe('job-1');
  });

  it('passes a stream id an earlier build may have stored to the replay read', () => {
    // No `DurableStreamId` (it holds a `/` and a space), but a stored stream may carry it and must still replay.
    expect(storedDurableStreamIdPipe.transform('stream/legacy 1')).toBe('stream/legacy 1');
  });

  it('authenticates a runner before it reads an attempt route job id', async () => {
    const { controller, hosts, jobs } = harness();
    const body = {
      attemptId: jobAttemptIdSchema.parse('attempt-1'),
      attempt: 1,
      progress: { phase: 'solve', completed: 1, total: 2, message: 'running' },
    };
    hosts.authenticateDevice.mockResolvedValueOnce(undefined);

    await expect(controller.reportProgress('job/../other', body, undefined)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    await expect(controller.reportProgress('job/../other', body, 'Bearer credential')).resolves.toEqual({
      accepted: false,
      reason: 'attempt-not-active',
    });
    expect(jobs.reportProgress).not.toHaveBeenCalled();
  });

  it('refuses a paired device whose stored id is no runner id', async () => {
    const { controller, hosts, jobs } = harness();
    hosts.authenticateDevice.mockResolvedValueOnce({ id: '', ownerId: 'owner-1' });

    await expect(controller.registerRunner({ capabilities: {}, slots: 1 }, 'Bearer credential')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(jobs.registerRunner).not.toHaveBeenCalled();
  });
});
