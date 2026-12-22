import { describe, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import { idPrefix } from '#id-prefix.js';
import { opaqueIdFormat, prefixedIdFormat } from '#id-formats.js';
import { idSchema } from '#id-schema.js';
import type { Id, IdSchema } from '#id-schema.js';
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
const storedRunIdSchema: z.ZodType<RunId | LegacyRunId, string> = z.union([runIdSchema, legacyRunIdSchema]);

const resume = (runId: RunId): RunId => runId;

describe('stored reads', () => {
  it('should read a kind, or a kind or its legacy kind', () => {
    expectTypeOf(readStored(runIdSchema, 'x')).toEqualTypeOf<RunId | undefined>();
    expectTypeOf(readStored(storedRunIdSchema, 'x')).toEqualTypeOf<RunId | LegacyRunId | undefined>();
  });

  it('should keep a legacy id out of what takes the current one', () => {
    const leased = readStored(storedRunIdSchema, 'req_old');
    if (leased !== undefined) {
      // @ts-expect-error -- a legacy run name settles its lease but is no current run
      resume(leased);
    }
  });

  it('should make a field that may read as absent an optional key', () => {
    const rowSchema = z.object({ projectId: projectIdSchema, runId: absentIfRefused(runIdSchema, () => undefined) });
    type Row = { projectId: ProjectId; runId?: RunId | undefined };
    expectTypeOf<z.output<typeof rowSchema>>().toEqualTypeOf<Row>();
    expectTypeOf(readStoredRows(rowSchema, []).rows).toEqualTypeOf<readonly Row[]>();
  });
});

describe('exampleId', () => {
  it("should give the schema's kind", () => {
    expectTypeOf(exampleId(projectIdSchema, 'a')).toEqualTypeOf<ProjectId>();
    // @ts-expect-error -- the example is of the schema's kind
    resume(exampleId(projectIdSchema, 'a'));
    // @ts-expect-error -- a plain string schema has no kind to give an example of
    exampleId(z.string(), 'a');
  });
});
