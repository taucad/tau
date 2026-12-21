import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { Id, IdSchema } from '#id-schema.js';
import { idSchema } from '#id-schema.js';
import { idPrefix } from '#id-prefix.js';
import { opaqueIdFormat, prefixedIdFormat } from '#id-formats.js';
import { absentIfRefused, readStored, readStoredRows } from '#stored-read.js';
import { exampleId } from '#testing.js';

type ProjectId = Id<'ProjectId'>;
const projectIdSchema: IdSchema<ProjectId> = idSchema(
  prefixedIdFormat({ prefix: idPrefix.project, noun: 'project id' }),
);
type RunId = Id<'RunId'>;
const runIdSchema: IdSchema<RunId> = idSchema(prefixedIdFormat({ prefix: idPrefix.run, noun: 'run id' }));
type LegacyRunId = Id<'LegacyRunId'>;
const legacyRunIdSchema: IdSchema<LegacyRunId> = idSchema(opaqueIdFormat({ noun: 'run name', maxLength: 94 }));
const storedRunIdSchema = z.union([runIdSchema, legacyRunIdSchema]);

const project = exampleId(projectIdSchema, 'a');
const run = exampleId(runIdSchema, 'a');

describe('readStored', () => {
  it('should read a value of the kind', () => {
    expect(readStored(projectIdSchema, project)).toBe(project);
  });

  it.each([
    ['an older shape', 'p1'],
    ['nothing stored', undefined],
    ['a null', null],
    ['another type', { id: project }],
  ])('should read %s as absent, never throwing', (_case, value) => {
    expect(readStored(projectIdSchema, value)).toBeUndefined();
  });

  it('should read an older run through its legacy kind', () => {
    expect(readStored(storedRunIdSchema, 'req_old')).toBe('req_old');
    expect(readStored(runIdSchema, 'req_old')).toBeUndefined();
  });
});

describe('absentIfRefused', () => {
  it('should keep the record and read the refused field as absent, telling the caller the value', () => {
    const onSetAside = vi.fn();
    const rowSchema = z.object({ projectId: projectIdSchema, runId: absentIfRefused(runIdSchema, onSetAside) });

    expect(rowSchema.parse({ projectId: project, runId: 'req_old' })).toEqual({ projectId: project });
    expect(onSetAside.mock.calls).toEqual([['req_old']]);
    expect(rowSchema.parse({ projectId: project, runId: run })).toEqual({ projectId: project, runId: run });
    expect(onSetAside).toHaveBeenCalledTimes(1);
  });

  it('should set nothing aside for a record without the field', () => {
    const onSetAside = vi.fn();
    const rowSchema = z.object({ runId: absentIfRefused(runIdSchema, onSetAside) });

    expect(rowSchema.parse({})).toEqual({});
    expect(rowSchema.parse({ runId: undefined })).toEqual({});
    expect(onSetAside).not.toHaveBeenCalled();
  });

  it('should tell the caller the value as stored, even where its schema rebuilds what it reads', () => {
    const onSetAside = vi.fn();
    const stored = [run, 'req_old'];

    expect(absentIfRefused(z.array(runIdSchema), onSetAside).parse(stored)).toBeUndefined();
    expect(onSetAside).toHaveBeenCalledWith([run, 'req_old']);
  });
});

describe('readStoredRows', () => {
  const rowSchema = z.object({ projectId: projectIdSchema, runId: absentIfRefused(runIdSchema) });

  it('should set aside a row alone, with its place, its value and why, and read the others in order', () => {
    const other = exampleId(projectIdSchema, 'b');
    const old = { projectId: 'p1', runId: run };
    const { rows, setAside } = readStoredRows(rowSchema, [
      { projectId: project, runId: run },
      old,
      { projectId: other, runId: 'req_old' },
    ]);

    expect(rows).toEqual([{ projectId: project, runId: run }, { projectId: other }]);
    expect(setAside).toEqual([{ index: 1, value: old, issues: [expect.objectContaining({ path: ['projectId'] })] }]);
  });

  it('should read an empty store, and one whose every row is refused', () => {
    expect(readStoredRows(rowSchema, [])).toEqual({ rows: [], setAside: [] });
    expect(readStoredRows(rowSchema, [null, 'x']).setAside.map(({ index }) => index)).toEqual([0, 1]);
  });
});
