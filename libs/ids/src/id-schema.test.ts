import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { idPrefix } from '#id-prefix.js';
import { opaqueIdFormat, prefixedIdFormat, sha256DigestFormat } from '#id-formats.js';
import { idSchema } from '#id-schema.js';
import type { Id, IdSchema } from '#id-schema.js';

type ProjectId = Id<'ProjectId'>;
type RequestId = Id<'RequestId'>;

const projectIdSchema: IdSchema<ProjectId> = idSchema(
  prefixedIdFormat({ prefix: idPrefix.project, noun: 'project id' }),
);
const requestIdSchema: IdSchema<RequestId> = idSchema(opaqueIdFormat({ noun: 'request id', maxLength: 8 }));

describe('idSchema', () => {
  it('should accept a value of its format and return it unchanged', () => {
    expect(projectIdSchema.parse('proj_aaaaaaaaaaaaaaaaaaaaa')).toBe('proj_aaaaaaaaaaaaaaaaaaaaa');
    expect(requestIdSchema.parse('req-1')).toBe('req-1');
  });

  it("should refuse a value outside its format with the format's message", () => {
    const result = projectIdSchema.safeParse('p1');
    expect(result.success).toBe(false);
    expect(result.error?.issues).toEqual([
      expect.objectContaining({
        code: 'invalid_format',
        message: 'Expected a project id: proj_ followed by 21 letters or digits.',
      }),
    ]);
  });

  it('should refuse a value that is not a string', () => {
    const result = projectIdSchema.safeParse(1);
    expect(result.error?.issues).toEqual([expect.objectContaining({ code: 'invalid_type' })]);
  });

  it('should return the format itself, so a brand changes no runtime behaviour', () => {
    const format = prefixedIdFormat({ prefix: idPrefix.chat, noun: 'chat id' });
    expect(idSchema(format)).toBe(format);
  });

  it('should leave JSON Schema output unchanged', () => {
    const format = sha256DigestFormat({ noun: 'content digest' });
    const plain = z.toJSONSchema(z.object({ digest: sha256DigestFormat({ noun: 'content digest' }) }));
    expect(z.toJSONSchema(z.object({ digest: idSchema(format) }))).toEqual(plain);
  });

  it('should keep a format described with .describe() or .meta(), in parsing and in JSON Schema', () => {
    const described: IdSchema<ProjectId> = idSchema(
      prefixedIdFormat({ prefix: idPrefix.project, noun: 'project id' }).describe('The project.'),
    );
    const annotated: IdSchema<ProjectId> = idSchema(
      prefixedIdFormat({ prefix: idPrefix.project, noun: 'project id' }).meta({ title: 'Project' }),
    );

    expect(described.parse('proj_a00000000000000000000')).toBe('proj_a00000000000000000000');
    expect(annotated.safeParse('wc_a00000000000000000000').success).toBe(false);
    expect(z.toJSONSchema(described)).toMatchObject({ description: 'The project.' });
    expect(z.toJSONSchema(described)).toHaveProperty('pattern');
    expect(z.toJSONSchema(annotated)).toMatchObject({ title: 'Project' });
    expect(z.toJSONSchema(annotated)).toHaveProperty('pattern');
  });

  it('should compose into object schemas and report the field path', () => {
    const wire = z.object({ projectId: projectIdSchema, requestId: requestIdSchema.optional() });
    expect(wire.parse({ projectId: 'proj_aaaaaaaaaaaaaaaaaaaaa' })).toEqual({
      projectId: 'proj_aaaaaaaaaaaaaaaaaaaaa',
    });
    const result = wire.safeParse({ projectId: 'x' });
    expect(result.error?.issues).toEqual([expect.objectContaining({ path: ['projectId'] })]);
  });
});
