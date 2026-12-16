import { describe, expect, it } from 'vitest';

import {
  legacyShellExecutionIdSchema,
  parseLeasedShellExecutionName,
  shellExecutionIdSchema,
} from '#shell-execution-id.js';

describe('shell execution ids', () => {
  it.each([
    ['a v4 UUID', '22222222-2222-4222-8222-222222222222'],
    ['an upper-case UUID', '0B6F1C1E-6A4E-4A4E-9D55-0C1F3C1E2A4B'],
  ])('should accept %s', (_case, executionId) => {
    expect(shellExecutionIdSchema.parse(executionId)).toBe(executionId);
  });

  it.each([
    ['an empty id', ''],
    ['a name', 'probe'],
    ['a path', '../escape'],
    ['a UUID with a suffix', '22222222-2222-4222-8222-222222222222.json'],
  ])('should refuse %s', (_case, executionId) => {
    const result = shellExecutionIdSchema.safeParse(executionId);

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.message)).toContain('Expected a shell execution id: a UUID.');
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
