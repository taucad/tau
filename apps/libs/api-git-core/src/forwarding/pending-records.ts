import { randomUUID } from 'node:crypto';
import type { ProjectId } from '@taucad/project-core/project-id';
import { projectIdSchema } from '@taucad/project-core/project-id';
import type { Redis } from 'ioredis';

/**
 * Pushes whose commit may not be recorded yet, so a push can be answered
 * before its receipt is checked and recorded.
 *
 * A push writes its mark beside the forward to tau-storage and clears it once
 * the record is written. A Machine that dies in between leaves the mark, and
 * the derive scheduler repairs the repository it names. Without it, a commit
 * nobody recorded would wait for the next request to that project: the
 * scheduler's own query reads only generations Postgres already holds.
 */

/**
 * How old a mark is before a scan repairs its repository, in milliseconds:
 * past the ten minutes a push may run, so a live push is never repaired.
 */
export const pendingRecordGraceMilliseconds = 11 * 60 * 1000;

/** How long a mark whose repair keeps failing is kept, in milliseconds. */
export const pendingRecordExpiryMilliseconds = 24 * 60 * 60 * 1000;

/** One push's mark. */
export type PendingRecord = {
  /** The project that was pushed to. */
  readonly projectId: ProjectId;
  /** What {@link PendingRecords.clear} takes. */
  readonly member: string;
};

export type PendingRecords = {
  /** Marks one push; `undefined` when the mark is not durable, and the push then waits for its record. */
  mark(projectId: ProjectId): Promise<PendingRecord | undefined>;
  clear(record: PendingRecord): Promise<void>;
  /** The oldest marks past the grace, at most `limit`; expired ones are dropped. */
  overdue(limit: number, graceMilliseconds?: number): Promise<readonly PendingRecord[]>;
};

/** Injection token for {@link PendingRecords}. */
export const pendingRecordsKey = Symbol('PendingRecords');

const key = 'git:pending-records';

/**
 * The marks in the API's Redis: one sorted set, scored by when each push was forwarded.
 *
 * @param client - The API's Redis client.
 * @returns The marks.
 */
export const redisPendingRecords = (
  client: Pick<Redis, 'zadd' | 'zrem' | 'zremrangebyscore' | 'zrangebyscore'>,
): PendingRecords => ({
  async mark(projectId) {
    const member = `${projectId}:${randomUUID()}`;
    try {
      await client.zadd(key, Date.now(), member);
      return { projectId, member };
    } catch {
      return undefined;
    }
  },
  async clear(record) {
    await client.zrem(key, record.member);
  },
  async overdue(limit, graceMilliseconds = pendingRecordGraceMilliseconds) {
    const now = Date.now();
    await client.zremrangebyscore(key, '-inf', now - pendingRecordExpiryMilliseconds);
    const members = await client.zrangebyscore(key, '-inf', now - graceMilliseconds, 'LIMIT', 0, limit);
    return members.flatMap((member) => {
      const projectId = projectIdSchema.safeParse(member.slice(0, member.lastIndexOf(':')));
      return projectId.success ? [{ projectId: projectId.data, member }] : [];
    });
  },
});

/**
 * No marks: every push waits for its record. What a service built outside the Nest module gets.
 *
 * @returns Marks that are never durable.
 */
export const noPendingRecords = (): PendingRecords => ({
  mark: async () => undefined,
  clear: async () => undefined,
  overdue: async () => [],
});
