import { describe, expect, it, vi } from 'vitest';
import { mock, mockDeep } from 'vitest-mock-extended';
import type { Redis } from 'ioredis';
import { DurableEventsService } from '#api/durable-events/durable-events.service.js';
import type { DurableStreamReadOutcome } from '#api/durable-events/durable-events.types.js';
import type { DatabaseService, DatabaseType } from '@taucad/api-database';
import type { RedisService } from '@taucad/api-redis';
import type { ProjectAccessService } from '@taucad/api-projects/collaboration/project-access.service';
import { ShutdownService } from '@taucad/api-lifecycle/shutdown';
import { idPrefix } from '@taucad/ids';
import { examplePrefixedId, exampleId } from '@taucad/ids/testing';
import { durableEventIdSchema, durableStreamIdSchema, storedDurableStreamIdSchema } from '@taucad/jobs';
import { userIdSchema } from '@taucad/types/user-id';

const testEventId = (seed: string) => durableEventIdSchema.parse(examplePrefixedId(idPrefix.event, seed));

type DatabaseTransaction = Parameters<Parameters<DatabaseType['transaction']>[0]>[0];

const emptyRead: DurableStreamReadOutcome = {
  found: true,
  snapshot: {
    streamId: durableStreamIdSchema.parse('stream-1'),
    kind: 'job',
    subjectId: 'job-1',
    sequence: 0,
    data: { state: 'queued' },
  },
  events: [],
  nextSequence: 0,
};

const eventRead: DurableStreamReadOutcome = {
  found: true,
  snapshot: {
    streamId: durableStreamIdSchema.parse('stream-1'),
    kind: 'job',
    subjectId: 'job-1',
    sequence: 1,
    data: { state: 'running' },
  },
  events: [
    {
      streamId: durableStreamIdSchema.parse('stream-1'),
      sequence: 1,
      eventId: testEventId('1'),
      type: 'job-started',
      occurredAt: '2026-08-28T00:00:00.000Z',
      payload: {},
    },
  ],
  nextSequence: 1,
};

const createService = () => {
  const databaseService = mockDeep<DatabaseService>();
  const redisClient = mock<Redis>();
  const redisService = mock<RedisService>({ client: redisClient });
  const shutdown = new ShutdownService();
  const projectAccess = mock<ProjectAccessService>();
  return {
    databaseService,
    redisClient,
    shutdown,
    projectAccess,
    service: new DurableEventsService(databaseService, redisService, projectAccess, shutdown),
  };
};

describe('DurableEventsService', () => {
  it.each(['proj-w5-legacy', 'proj_abc', 'wc_0123456789abcdefghijk'])(
    'answers a revision stream of %j, which names no project id, as a project not found, before any access check',
    async (named) => {
      const { projectAccess, service } = createService();

      await expect(
        service.waitForCallerEvents({
          streamId: durableStreamIdSchema.parse(`revision:${named}`),
          userId: exampleId(userIdSchema, 'user-1'),
          afterSequence: 0,
          limit: 10,
          longPollDuration: 0,
        }),
      ).rejects.toMatchObject({ status: 404, response: { code: 'PROJECT_NOT_FOUND' } });
      expect(projectAccess.authorize).not.toHaveBeenCalled();
    },
  );

  it('reads a jobs snapshot and its events from one repeatable database snapshot during a concurrent append', async () => {
    const { databaseService, service } = createService();
    let committedNextSequence = 1;
    let transactionConfig: unknown;
    const streamFor = vi.fn(() => ({
      limit: vi.fn(async () => [
        {
          id: 'stream-1',
          ownerId: 'owner-1',
          kind: 'job',
          subjectId: 'job-1',
          nextSequence: 1,
          snapshotSequence: 1,
          snapshot: { state: 'running' },
          createdAt: new Date('2026-08-28T00:00:00.000Z'),
          updatedAt: new Date('2026-08-28T00:00:00.000Z'),
        },
      ]),
    }));
    const eventLimit = vi.fn(async () => {
      // Model an append committing after the stream row was read. A query on
      // the ambient connection would now see sequence 2; this transaction's
      // repeatable snapshot must still return the matching sequence-1 event.
      committedNextSequence = 2;
      return [
        {
          streamId: durableStreamIdSchema.parse('stream-1'),
          sequence: 1,
          eventId: testEventId('1'),
          attempt: 1,
          type: 'job.started',
          occurredAt: new Date('2026-08-28T00:00:00.000Z'),
          payload: {},
        },
      ];
    });
    const transaction = {
      select: vi
        .fn()
        .mockReturnValueOnce({ from: () => ({ where: () => ({ for: streamFor }) }) })
        .mockReturnValueOnce({
          from: () => ({ where: () => ({ orderBy: () => ({ limit: eventLimit }) }) }),
        }),
      delete: vi.fn(() => ({ where: vi.fn(async () => undefined) })),
    };
    databaseService.database.transaction.mockImplementation(async (operation, config) => {
      transactionConfig = config;
      return operation(transaction as unknown as DatabaseTransaction);
    });

    const outcome = await service.read({
      streamId: durableStreamIdSchema.parse('stream-1'),
      ownerId: exampleId(userIdSchema, 'owner-1'),
      afterSequence: 0,
    });

    expect(committedNextSequence).toBe(2);
    expect(transactionConfig).toEqual({ isolationLevel: 'repeatable read', accessMode: 'read write' });
    expect(streamFor).toHaveBeenCalledWith('update');
    expect(outcome).toMatchObject({
      found: true,
      snapshot: { sequence: 1, data: { state: 'running' } },
      events: [{ sequence: 1, type: 'job.started' }],
      nextSequence: 1,
    });
  });

  it('reads a stored event whose id is no minted event id as it was written, with no sequence gap', async () => {
    const { databaseService, service } = createService();
    const streamRow = {
      id: 'stream-1',
      ownerId: 'owner-1',
      kind: 'job',
      subjectId: 'job-1',
      nextSequence: 3,
      snapshotSequence: 3,
      snapshot: { state: 'running' },
      createdAt: new Date('2026-08-28T00:00:00.000Z'),
      updatedAt: new Date('2026-08-28T00:00:00.000Z'),
    };
    const eventRow = (sequence: number, eventId: string) => ({
      streamId: 'stream-1',
      sequence,
      eventId,
      attempt: null,
      type: 'job.progress',
      occurredAt: new Date('2026-08-28T00:00:00.000Z'),
      payload: {},
    });
    const transaction = {
      select: vi
        .fn()
        .mockReturnValueOnce({ from: () => ({ where: () => ({ limit: async () => [streamRow] }) }) })
        .mockReturnValueOnce({
          from: () => ({
            where: () => ({
              orderBy: () => ({
                limit: async () => [
                  eventRow(1, testEventId('1')),
                  eventRow(2, 'event legacy/2'),
                  eventRow(3, testEventId('3')),
                ],
              }),
            }),
          }),
        }),
    };
    databaseService.database.transaction.mockImplementation(async (operation) =>
      operation(transaction as unknown as DatabaseTransaction),
    );

    const outcome = await service.read({
      streamId: durableStreamIdSchema.parse('stream-1'),
      ownerId: exampleId(userIdSchema, 'owner-1'),
      afterSequence: 0,
      delivery: 'forward',
    });

    expect(outcome).toEqual({
      found: true,
      snapshot: { streamId: 'stream-1', kind: 'job', subjectId: 'job-1', sequence: 3, data: { state: 'running' } },
      events: [
        expect.objectContaining({ sequence: 1, eventId: testEventId('1') }),
        expect.objectContaining({ sequence: 2, eventId: 'event legacy/2' }),
        expect.objectContaining({ sequence: 3, eventId: testEventId('3') }),
      ],
      nextSequence: 3,
    });
    expect(outcome.found && 'truncatedBeforeSequence' in outcome).toBe(false);
  });

  it('replays a job stream an earlier build stored under an id that is no durable stream id', async () => {
    const { databaseService, service } = createService();
    const legacyStreamId = storedDurableStreamIdSchema.parse('stream/legacy 1');
    const streamRow = {
      id: legacyStreamId,
      ownerId: 'owner-1',
      kind: 'job',
      subjectId: 'job-1',
      nextSequence: 1,
      snapshotSequence: 1,
      snapshot: { state: 'running' },
      createdAt: new Date('2026-08-28T00:00:00.000Z'),
      updatedAt: new Date('2026-08-28T00:00:00.000Z'),
    };
    const transaction = {
      select: vi
        .fn()
        .mockReturnValueOnce({
          from: () => ({ where: () => ({ for: () => ({ limit: async () => [streamRow] }) }) }),
        })
        .mockReturnValueOnce({
          from: () => ({
            where: () => ({
              orderBy: () => ({
                limit: async () => [
                  {
                    streamId: legacyStreamId,
                    sequence: 1,
                    eventId: testEventId('1'),
                    attempt: null,
                    type: 'job.progress',
                    occurredAt: new Date('2026-08-28T00:00:00.000Z'),
                    payload: {},
                  },
                ],
              }),
            }),
          }),
        }),
      delete: vi.fn(() => ({ where: vi.fn(async () => undefined) })),
    };
    databaseService.database.transaction.mockImplementation(async (operation) =>
      operation(transaction as unknown as DatabaseTransaction),
    );

    await expect(
      service.waitForCallerEvents({
        streamId: legacyStreamId,
        userId: exampleId(userIdSchema, 'owner-1'),
        afterSequence: 0,
        longPollDuration: 0,
      }),
    ).resolves.toEqual({
      found: true,
      snapshot: { streamId: legacyStreamId, kind: 'job', subjectId: 'job-1', sequence: 1, data: { state: 'running' } },
      events: [expect.objectContaining({ streamId: legacyStreamId, sequence: 1, eventId: testEventId('1') })],
      nextSequence: 1,
    });
  });

  it('does not request a PostgreSQL row lock from a forward read-only transaction', async () => {
    const { databaseService, service } = createService();
    let transactionConfig: unknown;
    const streamFor = vi.fn();
    const streamLimit = vi.fn(async () => [
      {
        id: 'stream-1',
        ownerId: 'owner-1',
        kind: 'job',
        subjectId: 'run-1',
        nextSequence: 0,
        snapshotSequence: 0,
        snapshot: { state: 'running' },
        createdAt: new Date('2026-08-28T00:00:00.000Z'),
        updatedAt: new Date('2026-08-28T00:00:00.000Z'),
      },
    ]);
    const transaction = {
      select: vi
        .fn()
        .mockReturnValueOnce({
          from: () => ({ where: () => ({ for: streamFor, limit: streamLimit }) }),
        })
        .mockReturnValueOnce({
          from: () => ({ where: () => ({ orderBy: () => ({ limit: async () => [] }) }) }),
        }),
    };
    databaseService.database.transaction.mockImplementation(async (operation, config) => {
      transactionConfig = config;
      return operation(transaction as unknown as DatabaseTransaction);
    });

    await expect(
      service.read({
        streamId: durableStreamIdSchema.parse('stream-1'),
        ownerId: exampleId(userIdSchema, 'owner-1'),
        afterSequence: 0,
        delivery: 'forward',
      }),
    ).resolves.toMatchObject({ found: true, events: [] });
    expect(transactionConfig).toEqual({ isolationLevel: 'repeatable read', accessMode: 'read only' });
    expect(streamFor).not.toHaveBeenCalled();
  });

  it('compacts snapshot-complete history to a bounded tail with an exact replay floor', async () => {
    const { databaseService, service } = createService();
    const deleteWhere = vi.fn(async () => undefined);
    const transaction = {
      select: vi
        .fn()
        .mockReturnValueOnce({
          from: () => ({
            where: () => ({
              for: () => ({
                limit: async () => [
                  {
                    id: 'stream-1',
                    ownerId: 'owner-1',
                    kind: 'job',
                    subjectId: 'job-1',
                    nextSequence: 1205,
                    snapshotSequence: 1205,
                    snapshot: { state: 'running' },
                    createdAt: new Date('2026-08-28T00:00:00.000Z'),
                    updatedAt: new Date('2026-08-28T00:00:00.000Z'),
                  },
                ],
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          from: () => ({
            where: () => ({
              orderBy: () => ({
                limit: async () => [
                  {
                    streamId: durableStreamIdSchema.parse('stream-1'),
                    sequence: 1205,
                    eventId: testEventId('1205'),
                    attempt: 1,
                    type: 'job.progress',
                    occurredAt: new Date('2026-08-28T00:00:00.000Z'),
                    payload: {},
                  },
                ],
              }),
            }),
          }),
        }),
      delete: vi.fn(() => ({ where: deleteWhere })),
    };
    databaseService.database.transaction.mockImplementation(async (operation) =>
      operation(transaction as unknown as DatabaseTransaction),
    );

    const outcome = await service.read({
      streamId: durableStreamIdSchema.parse('stream-1'),
      ownerId: exampleId(userIdSchema, 'owner-1'),
      afterSequence: 0,
      limit: 1,
    });

    expect(deleteWhere).toHaveBeenCalledOnce();
    expect(outcome).toMatchObject({
      found: true,
      snapshot: { sequence: 1205 },
      events: [{ sequence: 1205 }],
      truncatedBeforeSequence: 1204,
      nextSequence: 1205,
    });
  });

  it('closes the subscribe race with a second durable read', async () => {
    const { service } = createService();
    const read = vi.spyOn(service, 'read').mockResolvedValueOnce(emptyRead).mockResolvedValueOnce(eventRead);

    await expect(
      service.waitForEvents({
        streamId: durableStreamIdSchema.parse('stream-1'),
        ownerId: exampleId(userIdSchema, 'owner-1'),
        afterSequence: 0,
        longPollDuration: 25_000,
      }),
    ).resolves.toEqual(eventRead);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('returns a fresh durable snapshot after a quiet long poll', async () => {
    vi.useFakeTimers();
    try {
      const { service } = createService();
      const read = vi
        .spyOn(service, 'read')
        .mockResolvedValueOnce(emptyRead)
        .mockResolvedValueOnce(emptyRead)
        .mockResolvedValueOnce(eventRead);

      const outcome = service.waitForEvents({
        streamId: durableStreamIdSchema.parse('stream-1'),
        ownerId: exampleId(userIdSchema, 'owner-1'),
        afterSequence: 0,
        longPollDuration: 25,
      });
      await vi.advanceTimersByTimeAsync(25);

      await expect(outcome).resolves.toEqual(eventRead);
      expect(read).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('answers a parked long poll with its final read as soon as the process begins to stop', async () => {
    const { service, shutdown } = createService();
    const read = vi
      .spyOn(service, 'read')
      .mockResolvedValueOnce(emptyRead)
      .mockResolvedValueOnce(emptyRead)
      .mockResolvedValueOnce(emptyRead);
    const outcome = service.waitForEvents({
      streamId: durableStreamIdSchema.parse('stream-1'),
      ownerId: exampleId(userIdSchema, 'owner-1'),
      afterSequence: 0,
      longPollDuration: 25_000,
    });
    await vi.waitFor(() => {
      expect(read).toHaveBeenCalledTimes(2);
    });

    shutdown.stop();

    await expect(outcome).resolves.toEqual(emptyRead);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('does not park a long poll that arrives once the process is stopping', async () => {
    const { service, shutdown } = createService();
    shutdown.stop();
    vi.spyOn(service, 'read').mockResolvedValue(emptyRead);

    await expect(
      service.waitForEvents({
        streamId: durableStreamIdSchema.parse('stream-1'),
        ownerId: exampleId(userIdSchema, 'owner-1'),
        afterSequence: 0,
        longPollDuration: 25_000,
      }),
    ).resolves.toEqual(emptyRead);
  });

  it('bounds 100 simultaneous reconnect watchers independently', async () => {
    vi.useFakeTimers();
    try {
      const { service } = createService();
      const reads = new Map<string, number>();
      vi.spyOn(service, 'read').mockImplementation(async (input) => {
        const count = (reads.get(input.streamId) ?? 0) + 1;
        reads.set(input.streamId, count);
        if (count < 3) {
          return {
            ...emptyRead,
            snapshot: { ...emptyRead.snapshot, streamId: input.streamId, subjectId: input.streamId },
          };
        }
        return {
          ...eventRead,
          snapshot: { ...eventRead.snapshot, streamId: input.streamId, subjectId: input.streamId },
          events: eventRead.events.map((event) => ({ ...event, streamId: input.streamId })),
        };
      });

      const watchers = Promise.all(
        Array.from({ length: 100 }, async (_, index) =>
          service.waitForEvents({
            streamId: durableStreamIdSchema.parse(`stream-${String(index)}`),
            ownerId: exampleId(userIdSchema, 'owner-1'),
            afterSequence: 0,
            longPollDuration: 25,
          }),
        ),
      );
      await vi.advanceTimersByTimeAsync(25);

      const outcomes = await watchers;
      expect(outcomes).toHaveLength(100);
      expect(outcomes.every((outcome) => outcome.found && outcome.events.length === 1)).toBe(true);
      expect([...reads.values()].every((count) => count === 3)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
