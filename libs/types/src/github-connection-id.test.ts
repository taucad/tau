import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  generateGithubConnectionId,
  githubAttemptIdSchema,
  githubConnectionIdSchema,
  readGithubConnectionId,
} from '#github-connection-id.js';

describe('githubConnectionIdSchema', () => {
  it.each([
    randomUUID(),
    randomUUID().toUpperCase(),
    '00000000-0000-0000-0000-000000000000',
    'ffffffff-ffff-ffff-ffff-ffffffffffff',
  ])('admits %s', (value) => {
    expect(githubConnectionIdSchema.safeParse(value).success).toBe(true);
  });

  it.each([
    '',
    'connection-1',
    `${randomUUID()}x`,
    '0b9c6f1e-2a4d-0f7b-9e8a-3c5d7e9f1a2b',
    'proj_abc',
    'FFFFFFFF-FFFF-FFFF-FFFF-FFFFFFFFFFFF',
  ])('refuses %j', (value) => {
    expect(githubConnectionIdSchema.safeParse(value).success).toBe(false);
  });

  /* The binding has always been read with `z.uuid()`; the kind admits exactly its set, neither more nor less. */
  it.each([
    randomUUID(),
    '0b9c6f1e-2a4d-4f7b-9e8a-3c5d7e9f1a2b',
    '0B6F1C1E-6A4E-4A4E-9D55-0C1F3C1E2A4B',
    '0b6f1c1e-6A4E-4a4e-9D55-0c1f3c1e2a4b',
    '0b9c6f1e-2a4d-9f7b-9e8a-3c5d7e9f1a2b',
    '0b9c6f1e-2a4d-4f7b-7e8a-3c5d7e9f1a2b',
    '22222222-2222-1222-a222-222222222222',
    '22222222-2222-8222-B222-222222222222',
    '00000000-0000-0000-0000-000000000000',
    'ffffffff-ffff-ffff-ffff-ffffffffffff',
    'FFFFFFFF-FFFF-FFFF-FFFF-FFFFFFFFFFFF',
    'Ffffffff-ffff-ffff-ffff-ffffffffffff',
    '22222222-2222-4222-8222-22222222222g',
    '22222222222242228222222222222222',
    '{22222222-2222-4222-8222-222222222222}',
    ' 22222222-2222-4222-8222-222222222222',
    'not-a-uuid',
  ])('agrees with z.uuid() on %s', (value) => {
    expect(githubConnectionIdSchema.safeParse(value).success).toBe(z.uuid().safeParse(value).success);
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

describe('githubAttemptIdSchema', () => {
  it.each([
    randomUUID(),
    randomUUID().toUpperCase(),
    '22222222-2222-1222-a222-222222222222',
    '22222222-2222-8222-B222-222222222222',
  ])('admits %s', (value) => {
    expect(githubAttemptIdSchema.safeParse(value).success).toBe(true);
  });

  it.each(['', 'attempt-1', '00000000-0000-0000-0000-000000000000', '22222222-2222-4222-7222-222222222222'])(
    'refuses %j',
    (value) => {
      expect(githubAttemptIdSchema.safeParse(value).success).toBe(false);
    },
  );
});
