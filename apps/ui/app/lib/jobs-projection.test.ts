import { describe, expect, it, vi } from 'vitest';
import { idPrefix } from '@taucad/ids';
import { examplePrefixedId } from '@taucad/ids/testing';
import {
  durableEventIdSchema,
  durableStreamIdSchema,
  jobIdSchema,
  jobOrchestratorRunIdSchema,
  jobRunnerIdSchema,
  legacyJobProjectIdSchema,
  storedDurableStreamIdSchema,
} from '@taucad/jobs';
import {
  JobProjectionProtocolError,
  applyDurableJobRead,
  createJobProjection,
  parseDurableJobRead,
  parseJobList,
} from '#lib/jobs-projection.js';
import type { DurableJobRead, JobSnapshot } from '#lib/jobs-projection.js';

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

const event = (sequence: number) => ({
  streamId: durableStreamIdSchema.parse('stream-1'),
  sequence,
  eventId: durableEventIdSchema.parse(examplePrefixedId(idPrefix.event, String(sequence))),
  type: 'job.progress',
  occurredAt: timestamp,
  payload: {
    progress: { phase: 'solve', completed: sequence, total: 4, message: `Step ${sequence}` },
  },
});

const page = ({
  sequence,
  events,
  data = snapshot(),
  truncatedBeforeSequence,
}: {
  readonly sequence: number;
  readonly events: Array<ReturnType<typeof event>>;
  readonly data?: JobSnapshot;
  readonly truncatedBeforeSequence?: number;
}): DurableJobRead => ({
  found: true,
  snapshot: {
    streamId: durableStreamIdSchema.parse('stream-1'),
    kind: 'job',
    subjectId: jobIdSchema.parse('job-1'),
    sequence,
    data,
  },
  events,
  ...(truncatedBeforeSequence === undefined ? {} : { truncatedBeforeSequence }),
  nextSequence: sequence,
});

describe('durable job projection', () => {
  it('replays from the exact cursor and bounds retained progress activity', () => {
    let projection = createJobProjection(snapshot());
    projection = applyDurableJobRead({ current: projection, raw: page({ sequence: 2, events: [event(1), event(2)] }) });
    projection = applyDurableJobRead({
      current: projection,
      raw: page({ sequence: 3, events: [event(3)] }),
      retainedActivity: 2,
    });

    expect(projection.cursor).toBe(3);
    expect(projection.activity.map(({ sequence }) => sequence)).toEqual([2, 3]);
    expect(projection.activity.at(-1)?.progress?.message).toBe('Step 3');
  });

  it('fails closed on sequence gaps without changing the current cursor', () => {
    const current = createJobProjection(snapshot());
    expect(() => applyDurableJobRead({ current, raw: page({ sequence: 2, events: [event(2)] }) })).toThrow(
      'expected 1, received 2',
    );
    expect(current.cursor).toBe(0);
  });

  it('accepts an explicit bounded-tail truncation while preserving exact event order', () => {
    const projection = applyDurableJobRead({
      current: createJobProjection(snapshot()),
      raw: page({ sequence: 4, events: [event(3), event(4)], truncatedBeforeSequence: 2 }),
    });

    expect(projection.cursor).toBe(4);
    expect(projection.activity.map(({ sequence }) => sequence)).toEqual([3, 4]);
  });

  it('applies a page whose stored event carries a legacy event id, with no sequence gap', () => {
    const served = page({ sequence: 3, events: [event(1), event(2), event(3)] });
    const raw = {
      ...served,
      events: served.events.map((entry) => (entry.sequence === 2 ? { ...entry, eventId: 'event legacy/2' } : entry)),
    };

    const projection = applyDurableJobRead({ current: createJobProjection(snapshot()), raw });

    expect(projection.cursor).toBe(3);
    expect(projection.activity.map(({ sequence, eventId }) => [sequence, eventId])).toEqual([
      [1, event(1).eventId],
      [2, 'event legacy/2'],
      [3, event(3).eventId],
    ]);
  });

  it('applies and lists a job whose stream an earlier build stored under an id that is no durable stream id', () => {
    const legacyStreamId = storedDurableStreamIdSchema.parse('stream/legacy 1');
    const data = snapshot({ streamId: legacyStreamId });
    const served = page({ sequence: 1, events: [event(1)], data });
    const raw = {
      ...served,
      snapshot: { ...served.snapshot, streamId: legacyStreamId },
      events: served.events.map((entry) => ({ ...entry, streamId: legacyStreamId })),
    };

    const projection = applyDurableJobRead({ current: createJobProjection(data), raw });

    expect(projection.snapshot.streamId).toBe(legacyStreamId);
    expect(projection.cursor).toBe(1);
    expect(parseJobList([data])).toEqual([data]);
  });

  it('rejects malformed stream envelopes and unknown snapshot fields', () => {
    expect(() => parseDurableJobRead({ found: true })).toThrow(JobProjectionProtocolError);
    expect(() =>
      parseDurableJobRead({
        ...page({ sequence: 1, events: [event(1)] }),
        snapshot: {
          ...page({ sequence: 1, events: [event(1)] }).snapshot,
          data: { ...snapshot(), unexpected: true },
        },
      }),
    ).toThrow(JobProjectionProtocolError);
  });

  it('sets aside, alone, a listed job that does not parse', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const kept = snapshot({ jobId: jobIdSchema.parse('job-2') });

      expect(parseJobList([{ ...snapshot(), jobId: 'job/1' }, kept])).toEqual([kept]);
      expect(warn).toHaveBeenCalledOnce();
      expect(() => parseJobList({ jobs: [] })).toThrow(JobProjectionProtocolError);
    } finally {
      warn.mockRestore();
    }
  });
});
