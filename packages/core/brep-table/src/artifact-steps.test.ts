/**
 * One read of the table per artifact: a table read once is written without another check of its records, in steps, with
 * the bytes and the refusals of the writer that reads it. That those bytes validate strict is this file's check, not
 * the writer's.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ParametricInput } from '#artifact.js';
import { readParametricArtifact } from '#artifact-read.js';
import { anchorsCubeInput, tableCubeInput, tracedCubeInput } from '#artifact.test-support.js';
import { writeParametricArtifact, writeParametricArtifactSteps } from '#artifact-write.js';
import { encode, tableInput } from '#synthetic.test-support.js';
import type { FaceTable } from '#table.js';
import { readFaceTable } from '#validate.js';
import type * as ValidateRecords from '#validate-records.js';

const calls = vi.hoisted(() => ({ records: 0 }));

vi.mock('#validate-records.js', async (importOriginal) => {
  const original = await importOriginal<typeof ValidateRecords>();
  return {
    ...original,
    checkPartRecords(...parameters: Parameters<typeof original.checkPartRecords>) {
      calls.records++;
      return original.checkPartRecords(...parameters);
    },
  };
});

afterEach(() => {
  calls.records = 0;
});

const trusted = (bytes: Uint8Array<ArrayBuffer>): FaceTable => {
  const read = readFaceTable(bytes, { trusted: true });
  if (!read.ok) {
    throw new TypeError(read.issues[0].message);
  }
  return read.value;
};

const inputs: ReadonlyArray<readonly [string, () => ParametricInput]> = [
  ['table', tableCubeInput],
  ['anchors', anchorsCubeInput],
  ['traced', tracedCubeInput],
];

describe('a table the caller vouches for', () => {
  it.each(inputs)('gives a %s artifact with the same bytes, valid strict, and no check of its records', (_, make) => {
    const input = make();
    const fromBytes = writeParametricArtifact(input);
    expect(calls.records).toBe(1);
    const table = trusted(input.table as Uint8Array<ArrayBuffer>);
    const fromTable = writeParametricArtifact({ ...input, table }, { trusted: true });
    expect(calls.records).toBe(1);
    expect(fromBytes.ok && fromTable.ok).toBe(true);
    if (fromBytes.ok && fromTable.ok) {
      expect(fromTable.value).toEqual(fromBytes.value);
      expect(readParametricArtifact(fromTable.value, { strict: true }).issues).toEqual([]);
    }
  });

  it('still has everything the writer adds checked', () => {
    const input = tracedCubeInput();
    const table = trusted(input.table as Uint8Array<ArrayBuffer>);
    const guards = [{ reg: 99, margin: 1e-4, source: 'rule', slots: [0] }] as const;
    const written = writeParametricArtifact({ ...input, table, guards }, { trusted: true });
    expect(written.issues.map((issue) => issue.code)).toEqual(['GUARD_INVALID']);
  });

  it('is checked when the caller does not', () => {
    const input = tracedCubeInput();
    const table = trusted(input.table as Uint8Array<ArrayBuffer>);
    expect(writeParametricArtifact({ ...input, table }).ok).toBe(true);
    expect(calls.records).toBe(1);
    table.floats(0, 'surfaces')[0] = Number.NaN;
    expect(writeParametricArtifact({ ...input, table }).issues.map(({ code }) => code)).toContain('TABLE_NONFINITE');
  });

  it('reads as the full read does', () => {
    const bytes = encode(tableInput());
    const full = readFaceTable(bytes, { strict: true });
    const table = trusted(bytes);
    expect(full.ok && table.header).toEqual(full.ok && full.value.header);
    expect(full.ok && table.words(0, 'faces')).toEqual(full.ok && full.value.words(0, 'faces'));
  });

  it('is refused all the same when its bytes are no table', () => {
    expect(readFaceTable(new Uint8Array(64), { trusted: true }).ok).toBe(false);
    expect(readFaceTable(encode(tableInput()).slice(0, 200), { trusted: true }).ok).toBe(false);
  });
});

describe('writeParametricArtifactSteps', () => {
  it.each(inputs)('returns what the writer returns, a %s artifact in several pieces', (_, make) => {
    const input = make();
    const steps = writeParametricArtifactSteps(input);
    let pieces = 0;
    let step = steps.next();
    while (!step.done) {
      pieces += 1;
      step = steps.next();
    }
    expect(pieces).toBeGreaterThan(1);
    expect(step.value).toEqual(writeParametricArtifact(input));
  });
});
