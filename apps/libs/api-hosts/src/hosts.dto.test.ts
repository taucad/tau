import { describe, expect, it } from 'vitest';
import { generateProjectId } from '@taucad/project-core/project-id';
import { createCloudHostSchema, hostControlMessageSchema } from '#hosts.dto.js';

describe('cloud host DTOs', () => {
  it('admits a cloud host for a project id', () => {
    const projectId = generateProjectId();

    expect(createCloudHostSchema.parse({ projectId })).toEqual({ projectId });
  });

  it.each(['project-1', 'proj_abc', 'wc_0123456789abcdefghijk'])(
    'refuses %j as the project a cloud host serves',
    (projectId) => {
      expect(createCloudHostSchema.safeParse({ projectId })).toMatchObject({
        success: false,
        error: { issues: [expect.objectContaining({ code: 'invalid_format', path: ['projectId'] })] },
      });
    },
  );

  /* The old `z.string().trim()` was the label fields' pattern, not a contract: no client pads the id it minted, and
     every other id entry is strict, so a padded id is refused like any other non-canonical spelling (ID1). */
  it('refuses a project id with surrounding whitespace rather than trimming it', () => {
    const projectId = generateProjectId();

    expect(createCloudHostSchema.safeParse({ projectId: ` ${projectId} ` }).success).toBe(false);
  });

  it.each(['run/1', 'a run', '..', 'x'.repeat(128)])(
    'files the name an older host gives a run or a chat as it was sent: %j',
    (name) => {
      const frame = {
        v: 1,
        type: 'run',
        runId: name,
        chatId: name,
        state: 'running',
        updatedAt: '2026-01-01T00:00:00.000Z',
      };

      const parsed = hostControlMessageSchema.parse(frame);
      expect(parsed).toStrictEqual(frame);
      expect(hostControlMessageSchema.parse(structuredClone(parsed))).toStrictEqual(frame);
    },
  );

  it.each(['', 'x'.repeat(129)])('refuses a run frame with a run name outside 1 to 128 characters', (runId) => {
    const frame = {
      v: 1,
      type: 'run',
      runId,
      chatId: 'chat-1',
      state: 'running',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    expect(hostControlMessageSchema.safeParse(frame).success).toBe(false);
  });

  it('refuses a run frame that names something other than a project id', () => {
    const frame = {
      v: 1,
      type: 'run',
      runId: 'run-1',
      chatId: 'chat-1',
      projectId: 'project-1',
      state: 'running',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    expect(hostControlMessageSchema.safeParse(frame).success).toBe(false);
    expect(hostControlMessageSchema.safeParse({ ...frame, projectId: generateProjectId() }).success).toBe(true);
  });
});
