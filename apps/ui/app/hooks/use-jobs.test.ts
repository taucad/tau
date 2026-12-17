import { renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { idPrefix } from '@taucad/ids';
import { examplePrefixedId } from '@taucad/ids/testing';
import {
  durableEventIdSchema,
  durableStreamIdSchema,
  jobArtifactIdSchema,
  jobAttemptIdSchema,
  jobIdSchema,
  jobOrchestratorRunIdSchema,
  jobProviderIdSchema,
  jobRunnerIdSchema,
  legacyJobProjectIdSchema,
} from '@taucad/jobs';
import { projectIdSchema } from '@taucad/project-core/project-id';
import type { ProjectId } from '@taucad/project-core/project-id';
import { mintWorkingCopyFixture } from '@taucad/files-ui/testing/working-copy.fixture';
import {
  fetchDurableJobPage,
  fetchJobArtifact,
  pollJobStream,
  requestJobCancellation,
  useJobs,
} from '#hooks/use-jobs.js';
import { createJobProjection } from '#lib/jobs-projection.js';
import type { DurableJobRead, JobArtifact, JobProjection, JobSnapshot } from '#lib/jobs-projection.js';

const project1 = projectIdSchema.parse('proj_JobsOneJobsOneJobsOn0');
const project2 = projectIdSchema.parse('proj_JobsTwoJobsTwoJobsTw0');
/* The open copy's route key and the cloud project it holds. */
const mocks = vi.hoisted((): { routeKey: string; cloudProjectId: ProjectId | undefined } => ({
  routeKey: 'route-key',
  cloudProjectId: undefined,
}));

// eslint-disable-next-line @typescript-eslint/naming-convention -- ENV/TAU_API_URL mirror environment.config's exported contract.
vi.mock('#environment.config.js', () => ({ ENV: { TAU_API_URL: 'https://api.example' } }));
vi.mock('#hooks/use-project.js', () => ({
  useProject: () => ({ routeKey: mocks.routeKey, cloudProjectId: mocks.cloudProjectId }),
}));

const digest = `sha256:${'a'.repeat(64)}`;
const timestamp = '2026-08-28T00:00:00.000Z';
const snapshot = (overrides: Partial<JobSnapshot> = {}): JobSnapshot => ({
  jobId: jobIdSchema.parse('job-1'),
  projectId: legacyJobProjectIdSchema.parse('project-1'),
  streamId: durableStreamIdSchema.parse('stream-1'),
  idempotencyKey: 'job-key-1',
  definitionDigest: digest,
  definition: {
    type: 'openfoam',
    version: '1',
    input: { digest, size: 42, mediaType: 'application/json', storageKey: 'inputs/job-1.json' },
    requirements: [],
    slotCost: 1,
    maxAttempts: 3,
    options: {},
    outputs: [],
  },
  state: 'running',
  currentAttempt: 1,
  orchestratorRunId: jobOrchestratorRunIdSchema.parse('run-1'),
  runnerId: jobRunnerIdSchema.parse('runner-1'),
  leaseUntil: timestamp,
  createdAt: timestamp,
  updatedAt: timestamp,
  cancelRequestedAt: null,
  finishedAt: null,
  artifacts: [],
  ...overrides,
});

const terminalPage = (): DurableJobRead => ({
  found: true,
  snapshot: {
    streamId: durableStreamIdSchema.parse('stream-1'),
    kind: 'job',
    subjectId: jobIdSchema.parse('job-1'),
    sequence: 1,
    data: snapshot({ state: 'completed', finishedAt: timestamp }),
  },
  events: [
    {
      streamId: durableStreamIdSchema.parse('stream-1'),
      sequence: 1,
      eventId: durableEventIdSchema.parse(examplePrefixedId(idPrefix.event, '1')),
      type: 'job.completed',
      occurredAt: timestamp,
      payload: {},
    },
  ],
  nextSequence: 1,
});

describe('jobs HTTP transport', () => {
  it('should restart project polling when the project changes', async () => {
    mocks.cloudProjectId = project1;
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json([]));
    const mounted = renderHook(() => useJobs());
    try {
      await waitFor(() => {
        expect(fetcher).toHaveBeenCalledTimes(1);
      });

      mocks.cloudProjectId = project2;
      mounted.rerender();

      await waitFor(() => {
        expect(fetcher).toHaveBeenCalledTimes(2);
      });
      expect(
        fetcher.mock.calls.map(([request]) =>
          new URL(typeof request === 'string' || request instanceof URL ? request : request.url).searchParams.get(
            'projectId',
          ),
        ),
      ).toEqual([project1, project2]);
    } finally {
      mounted.unmount();
      fetcher.mockRestore();
      mocks.cloudProjectId = undefined;
    }
  });

  /* Route-key cloud identity: the open copy's route key named the jobs listing, which no cloud project matches. */
  it("should poll a working copy's jobs by its cloud project, and nothing before that is known", async () => {
    const copy = mintWorkingCopyFixture();
    mocks.routeKey = copy.routeKey;
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json([]));
    const mounted = renderHook(() => useJobs());
    try {
      await waitFor(() => {
        expect(mounted.result.current.isLoading).toBe(false);
      });
      expect(fetcher).not.toHaveBeenCalled();

      mocks.cloudProjectId = copy.projectId;
      mounted.rerender();
      await waitFor(() => {
        expect(fetcher).toHaveBeenCalledOnce();
      });
      const [request] = fetcher.mock.calls[0] ?? [];
      const url = typeof request === 'string' || request instanceof URL ? request.toString() : request?.url;
      expect(url).toContain(`projectId=${copy.projectId}`);
      expect(url).not.toContain(copy.routeKey);
    } finally {
      mounted.unmount();
      fetcher.mockRestore();
      mocks.routeKey = 'route-key';
      mocks.cloudProjectId = undefined;
      copy.forget();
    }
  });

  it('requests cursor replay with authenticated long polling', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          found: true,
          snapshot: {
            streamId: durableStreamIdSchema.parse('stream-1'),
            kind: 'job',
            subjectId: jobIdSchema.parse('job-1'),
            sequence: 4,
            data: {},
          },
          events: [],
          nextSequence: 4,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    const { signal } = new AbortController();
    await fetchDurableJobPage({
      apiBaseUrl: 'https://api.example/',
      streamId: durableStreamIdSchema.parse('revision:stream-1'),
      afterSequence: 4,
      longPollDuration: 25_000,
      signal,
      fetcher,
    });

    const [request, options] = fetcher.mock.calls[0]!;
    expect(request).toBeInstanceOf(URL);
    const url = request as URL;
    expect(url.pathname).toBe('/v1/streams/revision%3Astream-1/events');
    expect(url.searchParams.get('afterSequence')).toBe('4');
    expect(url.searchParams.get('longPollDuration')).toBe('25000');
    expect(options).toMatchObject({ method: 'GET', credentials: 'include', signal });
  });

  it('posts cancellation intent without synthesising a job state', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ accepted: true }), {
        status: 202,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    await requestJobCancellation({
      apiBaseUrl: 'https://api.example',
      jobId: jobIdSchema.parse('job-1'),
      reason: 'Stop the solve.',
      signal: new AbortController().signal,
      fetcher,
    });

    const [request, options] = fetcher.mock.calls[0]!;
    expect(request).toBe('https://api.example/v1/jobs/job-1/cancel');
    expect(options).toMatchObject({
      method: 'POST',
      credentials: 'include',
      body: JSON.stringify({ reason: 'Stop the solve.' }),
    });
  });

  it('downloads an authorized artifact and verifies its immutable manifest before import', async () => {
    const bytes = new TextEncoder().encode('result');
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    const artifactDigest: `sha256:${string}` = `sha256:${[...hash].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`;
    const artifact: JobArtifact = {
      artifactId: jobArtifactIdSchema.parse('artifact-1'),
      digest: artifactDigest,
      size: bytes.byteLength,
      mediaType: 'text/plain',
      role: 'report',
      logicalPath: 'reports/result.txt',
      storageKey: 'jobs/owner/sha256/result',
      provenance: {
        jobId: jobIdSchema.parse('job-1'),
        attemptId: jobAttemptIdSchema.parse('attempt-1'),
        attempt: 1,
        runnerId: jobRunnerIdSchema.parse('runner-1'),
        providerId: jobProviderIdSchema.parse('provider-1'),
        providerVersion: '1',
        inputDigest: digest,
      },
    };
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          digest: artifact.digest,
          mediaType: artifact.mediaType,
          size: artifact.size,
          storageKey: artifact.storageKey,
          downloadUrl: 'https://objects.example/result',
        }),
      )
      .mockResolvedValueOnce(new Response(bytes));

    await expect(
      fetchJobArtifact({
        apiBaseUrl: 'https://api.example',
        jobId: jobIdSchema.parse('job-1'),
        artifact,
        signal: new AbortController().signal,
        fetcher,
      }),
    ).resolves.toEqual(bytes);
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({ credentials: 'include' });
    expect(fetcher.mock.calls[1]).toEqual([
      'https://objects.example/result',
      expect.objectContaining({ credentials: 'omit' }),
    ]);
  });

  it('reconnects after transport failure and resumes with the unchanged cursor', async () => {
    const read = vi
      .fn<(cursor: number) => Promise<unknown>>()
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce(terminalPage());
    const published: JobProjection[] = [];
    const waitForReconnect = vi.fn(async () => undefined);

    const outcome = await pollJobStream({
      initial: createJobProjection(snapshot()),
      read,
      publish: (projection) => {
        published.push(projection);
      },
      signal: new AbortController().signal,
      waitForReconnect,
    });

    expect(outcome).toBe('terminal');
    expect(read.mock.calls.map(([cursor]) => cursor)).toEqual([0, 0]);
    expect(published.map(({ syncState }) => syncState)).toContain('reconnecting');
    expect(published.at(-1)?.syncState).toBe('complete');
    expect(waitForReconnect).toHaveBeenCalledWith(500, expect.any(AbortSignal));
  });

  it('stops an in-flight long poll when its owner aborts', async () => {
    const controller = new AbortController();
    const read = vi.fn(
      async (_cursor: number, signal: AbortSignal) =>
        new Promise<unknown>((_resolve, reject) => {
          signal.addEventListener(
            'abort',
            () => {
              reject(new DOMException('Aborted', 'AbortError'));
            },
            { once: true },
          );
        }),
    );
    const running = pollJobStream({
      initial: createJobProjection(snapshot()),
      read,
      publish: vi.fn(),
      signal: controller.signal,
    });
    controller.abort();
    await expect(running).resolves.toBe('aborted');
  });
});
