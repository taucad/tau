import { describe, expect, expectTypeOf, it } from 'vitest';
import { examplePrefixedId } from '@taucad/ids/testing';
import { computeRunIdSchema, generateComputeRunId } from '#cache/compute-run-id.js';
import type { ComputeRunId } from '#cache/compute-run-id.js';
import { generateLogId, logIdSchema, runtimeLogBatchArgsSchema } from '#types/runtime-wire-common.schemas.js';
import type { LogId } from '#types/runtime-wire-common.schemas.js';

describe('runtime-owned id kinds', () => {
  it('mints log ids that are log_ and 21 letters or digits', () => {
    const id = generateLogId();
    expect(id).toMatch(/^log_[\dA-Za-z]{21}$/u);
    expect(generateLogId()).not.toBe(id);
    expect(logIdSchema.parse(id)).toBe(id);
  });

  it('refuses a log id of another shape, naming the expected one', () => {
    const result = logIdSchema.safeParse('log-1');
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe('Expected a log id: log_ followed by 21 letters or digits.');
    expect(logIdSchema.safeParse(examplePrefixedId('run', 'a')).success).toBe(false);
  });

  it('refuses a log batch whose entry carries a malformed id, and admits a minted one', () => {
    const entry = { timestamp: 1, level: 'info', message: 'm' } as const;
    expect(runtimeLogBatchArgsSchema.safeParse({ entries: [{ ...entry, id: 'log-1' }] }).success).toBe(false);
    expect(runtimeLogBatchArgsSchema.safeParse({ entries: [{ ...entry, id: generateLogId() }] }).success).toBe(true);
  });

  it('mints and reads compute cache collection pass ids as v4 UUIDs, as every build wrote them', () => {
    const id = generateComputeRunId();
    expect(computeRunIdSchema.parse(id)).toBe(id);
    expect(computeRunIdSchema.parse('0b9f4c1e-5d1a-4e7a-9c2b-3f6d8e1a2b3c')).toBe(
      '0b9f4c1e-5d1a-4e7a-9c2b-3f6d8e1a2b3c',
    );
    expect(computeRunIdSchema.safeParse('run-1').success).toBe(false);
  });

  it('keeps the kinds apart from each other and from plain text', () => {
    expectTypeOf<LogId>().not.toEqualTypeOf<ComputeRunId>();
    expectTypeOf<string>().not.toExtend<LogId>();
    expectTypeOf<string>().not.toExtend<ComputeRunId>();
    expectTypeOf<LogId>().toExtend<string>();
  });
});
