import { describe, expect, expectTypeOf, it } from 'vitest';
import { examplePrefixedId } from '@taucad/ids/testing';
import { computeRunIdSchema, generateComputeRunId } from '#cache/compute-run-id.js';
import type { ComputeRunId } from '#cache/compute-run-id.js';
import { runtimeLogBatchArgsSchema } from '#types/runtime-wire-common.schemas.js';
import {
  evaluateOperationId,
  generateLogId,
  generateRuntimeOperationId,
  logIdSchema,
  renderOperationId,
  runtimeDocumentIdSchema,
  runtimeEvaluationIdSchema,
  runtimeOperationIdSchema,
  runtimeRequestIdSchema,
  runtimeSessionIdSchema,
  runtimeSubscriptionIdSchema,
} from '#types/runtime-ids.js';
import type { LogId } from '#types/runtime-ids.js';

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

  it('reads every token an earlier client or worker sent, and refuses an empty one', () => {
    for (const token of [
      '1',
      '0b9f4c1e-5d1a-4e7a-9c2b-3f6d8e1a2b3c',
      'describe:3',
      'render:view::request',
      'x'.repeat(900),
    ]) {
      expect(runtimeOperationIdSchema.parse(token)).toBe(token);
      expect(runtimeEvaluationIdSchema.parse(token)).toBe(token);
    }
    expect(runtimeOperationIdSchema.safeParse('').success).toBe(false);
  });

  it('derives the operation a client and its worker both name, in the wire form every build has used', () => {
    const documentId = runtimeDocumentIdSchema.parse('doc');
    const subscriptionId = runtimeSubscriptionIdSchema.parse('view');
    const requestId = runtimeRequestIdSchema.parse('request');
    const evaluationId = runtimeEvaluationIdSchema.parse('7');
    expect(evaluateOperationId(documentId, evaluationId)).toBe('evaluate:doc:7');
    expect(renderOperationId({ subscriptionId, evaluationId, requestId })).toBe('render:view:7:request');
    expect(renderOperationId({ subscriptionId, evaluationId: undefined, requestId })).toBe('render:view::request');
    expect(generateRuntimeOperationId('describe')).toMatch(/^describe:[\da-f-]{36}$/u);
  });

  it('derives an operation from the longest tokens the wire admits, so an admitted id never fails later', () => {
    const longest = 'x'.repeat(1024);
    const documentId = runtimeDocumentIdSchema.parse(longest);
    const subscriptionId = runtimeSubscriptionIdSchema.parse(longest);
    const requestId = runtimeRequestIdSchema.parse(longest);
    const evaluationId = runtimeEvaluationIdSchema.parse(longest);
    expect(evaluateOperationId(documentId, evaluationId)).toBe(`evaluate:${longest}:${longest}`);
    expect(renderOperationId({ subscriptionId, evaluationId, requestId })).toBe(
      `render:${longest}:${longest}:${longest}`,
    );
  });

  it('admits a token of 1,024 characters and an operation of 4,096, and refuses one more', () => {
    for (const [schema, limit] of [
      [runtimeDocumentIdSchema, 1024],
      [runtimeEvaluationIdSchema, 1024],
      [runtimeSubscriptionIdSchema, 1024],
      [runtimeRequestIdSchema, 1024],
      [runtimeSessionIdSchema, 1024],
      [runtimeOperationIdSchema, 4096],
    ] as const) {
      expect(schema.safeParse('x'.repeat(limit)).success).toBe(true);
      expect(schema.safeParse('x'.repeat(limit + 1)).success).toBe(false);
    }
  });

  it('keeps the kinds apart from each other and from plain text', () => {
    expectTypeOf<LogId>().not.toEqualTypeOf<ComputeRunId>();
    expectTypeOf<string>().not.toExtend<LogId>();
    expectTypeOf<string>().not.toExtend<ComputeRunId>();
    expectTypeOf<LogId>().toExtend<string>();
  });
});
