import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  legacyShellExecutionIdSchema,
  parseLeasedShellExecutionName,
  shellExecutionIdSchema,
} from '#shell-execution-id.js';

describe('shell execution ids', () => {
  it.each([
    ['a v4 UUID', '22222222-2222-4222-8222-222222222222'],
    ['an upper-case UUID', '0B6F1C1E-6A4E-4A4E-9D55-0C1F3C1E2A4B'],
    ['the nil UUID', '00000000-0000-0000-0000-000000000000'],
    ['the max UUID', 'ffffffff-ffff-ffff-ffff-ffffffffffff'],
  ])('should accept %s', (_case, executionId) => {
    expect(shellExecutionIdSchema.parse(executionId)).toBe(executionId);
  });

  it.each([
    ['an empty id', ''],
    ['a name', 'probe'],
    ['a path', '../escape'],
    ['a UUID with a suffix', '22222222-2222-4222-8222-222222222222.json'],
    ['the max UUID in upper case', 'FFFFFFFF-FFFF-FFFF-FFFF-FFFFFFFFFFFF'],
    ['a version 0 UUID', '22222222-2222-0222-8222-222222222222'],
    ['a version 9 UUID', '22222222-2222-9222-8222-222222222222'],
    ['a UUID of the wrong variant', '22222222-2222-4222-c222-222222222222'],
  ])('should refuse %s', (_case, executionId) => {
    const result = shellExecutionIdSchema.safeParse(executionId);

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.message)).toContain('Expected a shell execution id: a UUID.');
  });

  /* Custody records are read with `z.uuid()`; the kind admits exactly its set, neither more nor less. */
  it.each([
    '22222222-2222-4222-8222-222222222222',
    '0B6F1C1E-6A4E-4A4E-9D55-0C1F3C1E2A4B',
    '0b6f1c1e-6A4E-4a4e-9D55-0c1f3c1e2a4b',
    '00000000-0000-0000-0000-000000000000',
    'ffffffff-ffff-ffff-ffff-ffffffffffff',
    'FFFFFFFF-FFFF-FFFF-FFFF-FFFFFFFFFFFF',
    'Ffffffff-ffff-ffff-ffff-ffffffffffff',
    '22222222-2222-1222-a222-222222222222',
    '22222222-2222-8222-B222-222222222222',
    '22222222-2222-0222-8222-222222222222',
    '22222222-2222-4222-7222-222222222222',
    '22222222-2222-4222-8222-22222222222g',
    '22222222222242228222222222222222',
    '{22222222-2222-4222-8222-222222222222}',
    ' 22222222-2222-4222-8222-222222222222',
  ])('should agree with z.uuid() on %s', (value) => {
    expect(shellExecutionIdSchema.safeParse(value).success).toBe(z.uuid().safeParse(value).success);
  });
});

/* A turn lease read any non-empty text as an execution; every such lease still reads. */
describe('leased shell execution names', () => {
  it('should read a UUID as a shell execution id', () => {
    const executionId = '22222222-2222-4222-8222-222222222222';

    expect(parseLeasedShellExecutionName(executionId)).toBe(executionId);
    expect(shellExecutionIdSchema.safeParse(parseLeasedShellExecutionName(executionId)).success).toBe(true);
  });

  it.each([
    ['a name', 'one'],
    ['a path-like name', 'a/b c'],
    ['8192 characters', 'e'.repeat(8192)],
  ])('should read %s as a legacy execution', (_case, executionId) => {
    expect(parseLeasedShellExecutionName(executionId)).toBe(executionId);
    expect(legacyShellExecutionIdSchema.safeParse(executionId).success).toBe(true);
  });

  it.each([
    ['an empty name', ''],
    ['8193 characters', 'e'.repeat(8193)],
    ['a number', 7],
    ['nothing', undefined],
  ])('should read %s as no execution', (_case, value) => {
    expect(parseLeasedShellExecutionName(value)).toBeUndefined();
  });
});
