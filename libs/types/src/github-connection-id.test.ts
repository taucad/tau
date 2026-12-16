import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { generateGithubConnectionId, githubConnectionIdSchema, readGithubConnectionId } from '#github-connection-id.js';

describe('githubConnectionIdSchema', () => {
  it.each([
    randomUUID(),
    randomUUID().toUpperCase(),
    '00000000-0000-0000-0000-000000000000',
    'ffffffff-ffff-ffff-ffff-ffffffffffff',
  ])('admits %s', (value) => {
    expect(githubConnectionIdSchema.safeParse(value).success).toBe(true);
  });

  it.each(['', 'connection-1', `${randomUUID()}x`, '0b9c6f1e-2a4d-0f7b-9e8a-3c5d7e9f1a2b', 'proj_abc'])(
    'refuses %j',
    (value) => {
      expect(githubConnectionIdSchema.safeParse(value).success).toBe(false);
    },
  );

  it('admits exactly what the binding has always been read with (z.uuid())', () => {
    const samples = [
      randomUUID(),
      '0b9c6f1e-2a4d-4f7b-9e8a-3c5d7e9f1a2b',
      '0b9c6f1e-2a4d-9f7b-9e8a-3c5d7e9f1a2b',
      '0b9c6f1e-2a4d-4f7b-7e8a-3c5d7e9f1a2b',
      '00000000-0000-0000-0000-000000000000',
      'not-a-uuid',
    ];
    for (const value of samples) {
      expect(githubConnectionIdSchema.safeParse(value).success).toBe(z.uuid().safeParse(value).success);
    }
  });
});

describe('generateGithubConnectionId', () => {
  it('mints a UUID that parses, a new one each time', () => {
    const first = generateGithubConnectionId();
    expect(z.uuid().safeParse(first).success).toBe(true);
    expect(generateGithubConnectionId()).not.toBe(first);
  });
});

describe('readGithubConnectionId', () => {
  it.each([undefined, null, 7, ['a'], 'connection-1'])('reads %j as none', (value) => {
    expect(readGithubConnectionId(value)).toBeUndefined();
  });

  it('reads a UUID as the kind', () => {
    const id = randomUUID();
    expect(readGithubConnectionId(id)).toBe(id);
  });
});
